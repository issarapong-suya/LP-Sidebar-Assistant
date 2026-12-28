'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const audit = require('../audit-log');
const {
  companionSessions,
  enrollmentCodes,
  enrollmentAttempts,
  COMPANION_SESSION_TTL_MS,
  isLocal,
  requestClientIp,
  sanitizeDeviceId,
  getPairedDeviceId,
  isAllowed,
  persistConfig,
  enrollmentHash,
  createInstallTicket,
  secureForEnrollment,
  companionDeviceRecords,
  installNetworkOnly
} = require('../middleware/auth');

function parseBuildSortKey(filename) {
  const m = String(filename || '').match(/_build(\d{8})(?:\.(\d+))?/i);
  if (!m) return '';
  return `${m[1]}.${String(m[2] || '0').padStart(4, '0')}`;
}

function getLatestCompanionRelease(rootDir) {
  const distDir = path.join(rootDir, '..', 'companion', 'dist');
  if (!fs.existsSync(distDir)) return null;
  const files = fs.readdirSync(distDir)
    .filter(f => /^DoctorAssistantCompanion.*\.exe$/i.test(f))
    .map(f => {
      const fullPath = path.join(distDir, f);
      return { name: f, fullPath, buildKey: parseBuildSortKey(f), mtime: fs.statSync(fullPath).mtimeMs };
    });
  if (!files.length) return null;
  files.sort((a, b) => {
    if (a.buildKey !== b.buildKey) return b.buildKey.localeCompare(a.buildKey);
    return b.mtime - a.mtime;
  });
  return files[0];
}

function createInstallRouter({ rootDir, productVersion, productBuild }) {
  const router = express.Router();

  router.post('/api/install/ticket', (req, res) => {
    const config = db.getConfig();
    if (!config) return res.status(503).json({ success: false, error: 'Server ยังไม่ได้ตั้งค่า' });
    if (!isAllowed(req, config)) return res.status(403).json({ success: false, error: 'เครือข่ายนี้ไม่ได้รับอนุญาต' });
    if (!isLocal(req) && !secureForEnrollment(req)) return res.status(426).json({ success: false, error: 'การติดตั้งจากเครื่องอื่นต้องเปิดผ่าน HTTPS' });
    const { ticket, expiresAt } = createInstallTicket(requestClientIp(req));
    audit.record({ requestId: req.requestId, action: 'COMPANION_INSTALL_TICKET_ISSUED', outcome: 'success' });
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.json({ success: true, ticket, expiresAt });
  });

  router.get('/api/install/status', (req, res) => {
    const config = db.getConfig();
    if (!config) return res.status(503).json({ success: false, error: 'Server ยังไม่ได้ตั้งค่า' });
    const ip = requestClientIp(req);
    const now = Date.now();
    const requestedDeviceId = sanitizeDeviceId(req.query.d) || getPairedDeviceId(req);
    let session = null;
    if (requestedDeviceId) {
      const direct = companionSessions.get(requestedDeviceId);
      if (direct?.active && (now - direct.timestamp <= COMPANION_SESSION_TTL_MS)) {
        session = direct;
      }
    }
    if (!session) {
      for (const candidate of companionSessions.values()) {
        if (candidate?.active && candidate.clientIp === ip && (now - candidate.timestamp <= COMPANION_SESSION_TTL_MS)) {
          if (!session || candidate.timestamp > session.timestamp) {
            session = candidate;
          }
        }
      }
    }
    const isConnected = Boolean(session);
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.json({
      success: true,
      ip,
      connected: isConnected,
      deviceId: isConnected ? (session.deviceId || '') : '',
      workstation: isConnected ? (session.computer || '') : '',
      user: isConnected ? (session.user || '') : '',
      timestamp: now
    });
  });

  router.post('/api/install/enroll', (req, res) => {
    const config = db.getConfig();
    if (!config) return res.status(503).json({ success: false, error: 'Server ยังไม่ได้ตั้งค่า' });
    if (!isAllowed(req, config)) return res.status(403).json({ success: false, error: 'เครือข่ายนี้ไม่ได้รับอนุญาต' });
    const ip = requestClientIp(req);
    if (!isLocal(req) && !secureForEnrollment(req)) return res.status(426).json({ success: false, error: 'การลงทะเบียนจากเครื่องอื่นต้องใช้ HTTPS เพื่อปกป้อง token' });

    const now = Date.now();
    const name = String(req.body?.deviceName || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 100) || 'HOSxP workstation';
    const localIp = String(req.body?.localIp || '').trim().slice(0, 50);
    const rateLimitKey = `${ip}:${name.toLowerCase()}`;
    const attempts = enrollmentAttempts.get(rateLimitKey) || { count: 0, resetAt: now + 10 * 60 * 1000 };
    if (attempts.resetAt <= now) { attempts.count = 0; attempts.resetAt = now + 10 * 60 * 1000; }
    if (attempts.count >= 8) return res.status(429).json({ success: false, error: 'ลองลงทะเบียนหลายครั้งเกินไป กรุณารอ 10 นาที' });

    const ticket = String(req.body?.ticket || '').trim().toLowerCase();
    const ticketHash = enrollmentHash(ticket);
    const ticketEntry = enrollmentCodes.get(ticketHash);
    if (!/^[a-f0-9]{32}$/.test(ticket) || !ticketEntry || ticketEntry.used || ticketEntry.expiresAt <= now || ticketEntry.ip !== ip) {
      attempts.count += 1;
      enrollmentAttempts.set(rateLimitKey, attempts);
      audit.record({ requestId: req.requestId, action: 'COMPANION_ENROLLMENT_REJECTED', clientIp: ip, outcome: 'denied' });
      return res.status(401).json({ success: false, error: 'ลิงก์ติดตั้งหมดอายุหรือใช้ไปแล้ว กรุณาดาวน์โหลด Companion ใหม่จากหน้า Install' });
    }

    ticketEntry.used = true;
    enrollmentCodes.delete(ticketHash);
    attempts.count += 1;
    enrollmentAttempts.set(rateLimitKey, attempts);

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const resolvedLocalIp = localIp || ip;
    config.security = config.security || {};
    config.security.companionDevices = companionDeviceRecords(config);
    const requestedDeviceId = sanitizeDeviceId(req.body?.deviceId);
    const revokedConflict = requestedDeviceId && config.security.companionDevices.some(item => item.id === requestedDeviceId && item.revokedAt);
    const deviceId = (requestedDeviceId && !revokedConflict) ? requestedDeviceId : crypto.randomUUID();
    const existing = config.security.companionDevices.find(item =>
      !item.revokedAt && (
        item.id === deviceId ||
        (item.autoRegistered && item.name === name && (item.localIp || '') === resolvedLocalIp)
      )
    );
    let device;
    let previousSnapshot = null;
    if (existing) {
      previousSnapshot = { ...existing };
      existing.id = deviceId;
      existing.name = name;
      existing.clientIp = ip;
      existing.localIp = resolvedLocalIp;
      existing.tokenHash = tokenHash;
      delete existing.autoRegistered;
      device = existing;
    } else {
      device = {
        id: deviceId,
        name,
        clientIp: ip,
        localIp: resolvedLocalIp,
        tokenHash,
        createdAt: new Date(now).toISOString(),
        revokedAt: null
      };
      config.security.companionDevices.push(device);
    }
    try {
      persistConfig(config);
      audit.record({ requestId: req.requestId, action: 'COMPANION_DEVICE_ENROLLED', actor: name, workstation: name, clientIp: ip, outcome: 'success' });
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.json({ success: true, token, deviceId: device.id, deviceName: device.name, productVersion, build: productBuild });
    } catch (_) {
      if (previousSnapshot) {
        Object.assign(existing, previousSnapshot);
      } else {
        config.security.companionDevices = config.security.companionDevices.filter(item => item.id !== device.id);
      }
      res.status(500).json({ success: false, error: 'บันทึกอุปกรณ์ไม่สำเร็จ กรุณาลองเปิด Companion อีกครั้ง' });
    }
  });

  router.get('/install/companion-setup.exe', installNetworkOnly, (req, res) => {
    if (!isLocal(req) && !secureForEnrollment(req)) return res.status(426).send('การติดตั้งจากเครื่องอื่นต้องเปิดผ่าน HTTPS');
    const { ticket } = createInstallTicket(requestClientIp(req));
    return res.redirect(302, `/install/companion.exe?ticket=${encodeURIComponent(ticket)}`);
  });

  router.get('/install/companion.exe', installNetworkOnly, (req, res) => {
    if (!isLocal(req) && !secureForEnrollment(req)) return res.status(426).send('การติดตั้งจากเครื่องอื่นต้องเปิดผ่าน HTTPS');
    const release = getLatestCompanionRelease(rootDir);
    if (!release || !fs.existsSync(release.fullPath)) return res.status(404).send('ยังไม่มีไฟล์ Companion สำหรับรุ่นนี้');
    res.set('Cache-Control', 'no-store');
    res.download(release.fullPath, release.name);
  });

  return router;
}

module.exports = { createInstallRouter, getLatestCompanionRelease };
