'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const audit = require('../audit-log');
const { testAiConnection } = require('../services/local-ai');
const {
  companionSessions,
  setupAdminSessions,
  COMPANION_SESSION_TTL_MS,
  AVAILABLE_FONTS,
  normalizeUiConfig,
  normalizeSubnetRule,
  isLocal,
  requestClientIp,
  requestIsSecure,
  getSetupAdminSession,
  persistConfig,
  companionDeviceRecords,
  localSetupOnly
} = require('../middleware/auth');

function createSetupRouter({ productVersion, productBuild, getCurrentPort, restartServerOnPort }) {
  const router = express.Router();

  router.all('/api/setup/auto-detect-labs', localSetupOnly, async (req, res) => {
    let tempConn = null;
    try {
      let items = [];
      const h = req.body?.hosxp;
      if (h?.host && h?.database && h?.user) {
        const mysql = require('mysql2/promise');
        const previous = db.getConfig();
        const password = h.password || previous?.hosxp?.password || '';
        tempConn = await mysql.createConnection({
          host: String(h.host).trim(),
          port: Number(h.port) || 3306,
          database: String(h.database).trim(),
          user: String(h.user).trim(),
          password,
          connectTimeout: 7000,
          charset: 'utf8mb4'
        });
        const [rows] = await tempConn.execute('SELECT lab_items_code, lab_items_name, lab_items_unit, lab_items_normal_value FROM lab_items WHERE lab_items_name IS NOT NULL AND lab_items_name != ""');
        items = rows;
      } else {
        const pool = db.getPool();
        const [rows] = await pool.execute('SELECT lab_items_code, lab_items_name, lab_items_unit, lab_items_normal_value FROM lab_items WHERE lab_items_name IS NOT NULL AND lab_items_name != ""');
        items = rows;
      }

      const keys = ['creatinine', 'potassium', 'sodium', 'bun', 'ast', 'alt', 'uric', 'ldl', 'hct', 'platelet', 'uacr'];
      const detected = Object.fromEntries(keys.map(k => [k, []]));
      const details = Object.fromEntries(keys.map(k => [k, []]));

      items.forEach(item => {
        const code = String(item.lab_items_code).trim();
        const name = String(item.lab_items_name || '').trim();
        const nameLower = name.toLowerCase();

        if (/ยกเลิก|ไม่ใช้|delete/i.test(name)) return;

        if ((/^creatinine$/i.test(name) || /^serum\s*creatinine$/i.test(name) || /^creatinine\s*\(cr\)$/i.test(name)) && !/clearance|urine|fluid|ratio/i.test(nameLower)) {
          detected.creatinine.push(code); details.creatinine.push({ code, name });
        }
        if ((/^potassium(\s*\(k\))?$/i.test(name) || /^k\s*(\(potassium\))?$/i.test(name) || /^serum\s*potassium$/i.test(name)) && !/urine|fluid/i.test(nameLower)) {
          detected.potassium.push(code); details.potassium.push({ code, name });
        }
        if ((/^sodium(\s*\(na\))?$/i.test(name) || /^na\s*(\(sodium\))?$/i.test(name) || /^serum\s*sodium$/i.test(name)) && !/urine|fluid/i.test(nameLower)) {
          detected.sodium.push(code); details.sodium.push({ code, name });
        }
        if ((/^bun$/i.test(name) || /^blood\s*urea\s*nitrogen$/i.test(name)) && !/fluid/i.test(nameLower)) {
          detected.bun.push(code); details.bun.push({ code, name });
        }
        if (/^sgot(\s*\(ast\))?$/i.test(name) || /^ast(\s*\(sgot\))?$/i.test(name)) {
          detected.ast.push(code); details.ast.push({ code, name });
        }
        if (/^sgpt(\s*\(alt\))?$/i.test(name) || /^alt(\s*\(sgpt\))?$/i.test(name)) {
          detected.alt.push(code); details.alt.push({ code, name });
        }
        if (/^(serum\s*)?uric(\s*acid)?$/i.test(name) && !/crystal|fluid|urine/i.test(nameLower)) {
          detected.uric.push(code); details.uric.push({ code, name });
        }
        if (/^ldl(-c)?(\s*cholesterol)?$/i.test(name) || /direct\s*ldl/i.test(name) || /^ldl\s*-\s*chol/i.test(name)) {
          detected.ldl.push(code); details.ldl.push({ code, name });
        }
        if ((/^hct\d*$/i.test(name) || /^h[ae]?matocrit\d*$/i.test(name)) && !/gas/i.test(nameLower)) {
          detected.hct.push(code); details.hct.push({ code, name });
        }
        if ((/^platelet\s*count$/i.test(name) || /^plt\s*count$/i.test(name) || /^platelet$/i.test(name)) && !/smear|conc|single\s*donor|rich/i.test(nameLower)) {
          detected.platelet.push(code); details.platelet.push({ code, name });
        }
        if (/^uacr$/i.test(name) || /urine\s*microalbumin/i.test(name) || /^microalbumin$/i.test(name) || /albumin.*creatinine\s*ratio/i.test(name)) {
          detected.uacr.push(code); details.uacr.push({ code, name });
        }
      });

      res.json({ success: true, detected, details });
    } catch (error) {
      console.error('[setup] auto-detect-labs error:', error);
      res.status(500).json({ success: false, error: 'ไม่สามารถตรวจจับรหัสแล็ปได้: ' + (error.message || error) });
    } finally {
      if (tempConn) {
        try { await tempConn.end(); } catch (_) {}
      }
    }
  });

  router.post('/api/setup/resolve-lab-names', localSetupOnly, async (req, res) => {
    let tempConn = null;
    try {
      const rawCodes = Array.isArray(req.body?.codes) ? req.body.codes : [];
      const codes = [...new Set(
        rawCodes
          .filter(code => code !== null && code !== undefined)
          .map(code => String(code).trim())
          .filter(code => /^[A-Za-z0-9._-]{1,30}$/.test(code))
      )].slice(0, 100);

      if (codes.length === 0) {
        return res.json({ success: true, items: {} });
      }

      const placeholders = codes.map(() => '?').join(', ');
      const sql = `SELECT lab_items_code, lab_items_name, lab_items_unit, lab_items_normal_value FROM lab_items WHERE lab_items_code IN (${placeholders})`;

      let rows = [];
      const h = req.body?.hosxp;
      if (h?.host && h?.database && h?.user) {
        const mysql = require('mysql2/promise');
        const previous = db.getConfig();
        const password = h.password || previous?.hosxp?.password || '';
        tempConn = await mysql.createConnection({
          host: String(h.host).trim(),
          port: Number(h.port) || 3306,
          database: String(h.database).trim(),
          user: String(h.user).trim(),
          password,
          connectTimeout: 7000,
          charset: 'utf8mb4'
        });
        const [resultRows] = await tempConn.execute(sql, codes);
        rows = resultRows;
      } else {
        const pool = db.getPool();
        const [resultRows] = await pool.execute(sql, codes);
        rows = resultRows;
      }

      const items = {};
      for (const row of rows) {
        const code = String(row.lab_items_code ?? '').trim();
        if (!code) continue;
        items[code] = {
          code,
          name: String(row.lab_items_name || '').trim(),
          unit: String(row.lab_items_unit || '').trim(),
          normalValue: String(row.lab_items_normal_value || '').trim()
        };
      }

      res.json({ success: true, items });
    } catch (error) {
      console.error('[setup] resolve-lab-names error:', error);
      res.status(500).json({ success: false, error: 'ไม่สามารถดึงชื่อรายการแล็ปได้: ' + (error.message || error) });
    } finally {
      if (tempConn) {
        try { await tempConn.end(); } catch (_) {}
      }
    }
  });

  router.post('/api/setup/auth/login', async (req, res) => {
    const ip = requestClientIp(req);
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (!username || !password) {
      return res.status(400).json({ success: false, error: 'กรอกชื่อผู้ใช้และรหัสผ่าน HOSxP ให้ครบถ้วน' });
    }

    const config = db.getConfig();
    if (!config?.hosxp?.host) {
      return res.status(503).json({ success: false, error: 'ยังไม่ได้ตั้งค่าการเชื่อมต่อฐานข้อมูล HOSxP' });
    }

    try {
      const pool = db.getPool();
      const [rows] = await pool.execute(`
        SELECT loginname, name, account_disable, groupname, accessright
        FROM opduser
        WHERE LOWER(loginname) = LOWER(?) AND (
          (passweb IS NOT NULL AND passweb != '' AND LOWER(passweb) = LOWER(MD5(?))) OR
          (password IS NOT NULL AND password != '' AND (LOWER(password) = LOWER(MD5(?)) OR password = ?))
        )
        LIMIT 1
      `, [username, password, password, password]);

      const user = rows[0];
      const disabled = user && ['Y', '1'].includes(String(user.account_disable || '').trim().toUpperCase());
      if (!user || disabled) {
        audit.record({ requestId: req.requestId, action: 'SETUP_ADMIN_LOGIN_FAILED', actor: username, clientIp: ip, outcome: 'denied' });
        return res.status(401).json({ success: false, error: 'ชื่อผู้ใช้หรือรหัสผ่าน HOSxP ไม่ถูกต้อง หรือบัญชีนี้ถูกระงับการใช้งาน' });
      }

      const group = String(user.groupname || '').toLowerCase();
      const right = String(user.accessright || '').toLowerCase();
      const login = String(user.loginname || '').toLowerCase();
      const isAdmin = login === 'admin' || login === 'administrator' || login === 'sa'
        || group.includes('admin') || group.includes('it') || group.includes('system')
        || right.includes('admin') || right.includes('sys_admin');

      if (!isAdmin) {
        audit.record({ requestId: req.requestId, action: 'SETUP_ADMIN_ACCESS_DENIED_NOT_ADMIN', actor: username, clientIp: ip, outcome: 'denied' });
        return res.status(403).json({
          success: false,
          error: `บัญชี "${user.name || user.loginname}" ไม่มีสิทธิ์ระดับ Administrator ใน HOSxP (ต้องมีกลุ่มสิทธิ์ Admin หรือ IT)`
        });
      }

      const token = crypto.randomBytes(32).toString('hex');
      const now = Date.now();
      setupAdminSessions.set(token, {
        user: String(user.loginname),
        displayName: String(user.name || user.loginname),
        groupname: String(user.groupname || 'Administrator'),
        createdAt: now,
        lastActivity: now
      });

      const secure = requestIsSecure(req) ? '; Secure' : '';
      res.set('Set-Cookie', `doctor_setup_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800${secure}`);
      audit.record({ requestId: req.requestId, action: 'SETUP_ADMIN_LOGIN', actor: username, clientIp: ip, outcome: 'success' });
      res.json({
        success: true,
        token,
        user: String(user.loginname),
        displayName: String(user.name || user.loginname),
        groupname: String(user.groupname || 'Administrator')
      });
    } catch (error) {
      console.error('[setup/auth] Login error:', error.message || error);
      res.status(500).json({ success: false, error: 'ตรวจสอบสิทธิ์กับ HOSxP ไม่สำเร็จ: ' + (error.message || error) });
    }
  });

  router.post('/api/setup/auth/logout', (req, res) => {
    const cookie = String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('doctor_setup_session='));
    const token = cookie ? cookie.slice('doctor_setup_session='.length) : (req.get('x-setup-token') || '');
    if (token) setupAdminSessions.delete(token);
    res.set('Set-Cookie', 'doctor_setup_session=; Path=/; HttpOnly; Max-Age=0');
    res.json({ success: true });
  });

  router.get('/api/setup/auth/session', (req, res) => {
    const config = db.getConfig();
    const session = getSetupAdminSession(req);
    const isLocalClient = isLocal(req) && !req.get('x-forwarded-for');
    res.json({
      configured: !!config,
      authenticated: Boolean(session || isLocalClient || !config),
      isLocal: isLocalClient,
      adminUser: session ? session.user : (isLocalClient ? 'server-console' : null),
      displayName: session ? session.displayName : (isLocalClient ? 'ผู้ดูแลระบบ (Server Console)' : null),
      groupname: session ? session.groupname : null
    });
  });

  router.get('/api/setup/status', (req, res) => {
    const config = db.getConfig();
    const clientIp = requestClientIp(req);
    const currentPort = getCurrentPort();
    const session = getSetupAdminSession(req);
    const isLocalClient = isLocal(req) && !req.get('x-forwarded-for');
    const authenticated = Boolean(session || isLocalClient || !config);

    res.json({
      configured: !!config,
      authenticated,
      clientIp,
      currentPort,
      config: config ? {
        port: config.port,
        hospitalName: config.hospitalName || '',
        hospitalCode: config.hospitalCode || '',
        hosxp: authenticated ? {
          host: config.hosxp?.host || '',
          port: config.hosxp?.port || 3306,
          database: config.hosxp?.database || '',
          user: config.hosxp?.user || ''
        } : {
          host: config.hosxp?.host ? '***' : '',
          port: config.hosxp?.port || 3306,
          database: config.hosxp?.database || '',
          user: config.hosxp?.user || ''
        },
        security: {
          allowedLanSubnets: config.security?.allowedLanSubnets || ['127.0.0.1', '::1'],
          allowInsecureEnrollment: config.security?.allowInsecureEnrollment !== false,
          allowRemoteSetup: config.security?.allowRemoteSetup !== false
        },
        schema: {
          creatinineLabCode: config.schema?.creatinineLabCode || '155',
          searchCharset: config.schema?.searchCharset || 'tis620',
          recentMedsDays: Math.min(Math.max(Math.round(Number(config.schema?.recentMedsDays) || 30), 7), 365),
          labTrendCodes: config.schema?.labTrendCodes || {}
        },
        localAi: {
          enabled: Boolean(config.localAi?.enabled),
          engine: config.localAi?.engine || 'vllm',
          endpoint: authenticated ? (config.localAi?.endpoint || '') : (config.localAi?.endpoint ? '***' : ''),
          model: config.localAi?.model || '',
          hasApiKey: Boolean(config.localAi?.apiKey),
          timeoutMs: Number(config.localAi?.timeoutMs) || 90000,
          maxTokens: Number(config.localAi?.maxTokens) || 1200,
          temperature: Number.isFinite(Number(config.localAi?.temperature)) ? Number(config.localAi.temperature) : 0.2,
          historyMonths: Math.min(Math.max(Number(config.localAi?.historyMonths) || 12, 1), 36),
          pastVisitsLimit: Math.min(Math.max(Number(config.localAi?.pastVisitsLimit) || 10, 4), 20),
          labsPerItemLimit: Math.min(Math.max(Number(config.localAi?.labsPerItemLimit) || 4, 2), 8),
          medHistoryDays: Math.min(Math.max(Number(config.localAi?.medHistoryDays) || 90, 14), 365)
        },
        ui: {
          ...normalizeUiConfig(config.ui),
          availableFonts: [...AVAILABLE_FONTS]
        },
        demoMode: {
          enabled: Boolean(config.demoMode?.enabled)
        }
      } : null
    });
  });

  router.get('/api/setup/companion/devices', localSetupOnly, (req, res) => {
    const sessions = Array.from(companionSessions.values());
    const now = Date.now();
    const registered = companionDeviceRecords().map(device => {
      const active = !device.revokedAt
        ? sessions.find(s =>
            s.active &&
            (now - s.timestamp <= COMPANION_SESSION_TTL_MS) &&
            (
              (s.deviceId && s.deviceId === device.id) ||
              (s.computer && s.computer === device.name && (!device.localIp || !s.localIp || s.localIp === device.localIp))
            )
          )
        : null;
      return {
        id: device.id,
        name: device.name,
        createdAt: device.createdAt,
        revokedAt: device.revokedAt || null,
        isOnline: Boolean(active),
        currentUser: active ? (active.user || '') : '',
        clientIp: active?.clientIp || device.clientIp || '',
        localIp: active?.localIp || device.localIp || ''
      };
    });

    for (const session of sessions) {
      if (session.active && (now - session.timestamp <= COMPANION_SESSION_TTL_MS)) {
        const already = registered.some(d =>
          !d.revokedAt && (
            (session.deviceId && d.id === session.deviceId) ||
            (session.computer && d.name === session.computer && (!d.localIp || !session.localIp || d.localIp === session.localIp))
          )
        );
        if (!already) {
          registered.unshift({
            id: session.deviceId || `session-${session.localIp || session.clientIp || 'device'}`,
            name: session.computer || `Workstation ${session.localIp || session.clientIp}`,
            createdAt: new Date(session.timestamp).toISOString(),
            revokedAt: null,
            isOnline: true,
            currentUser: session.user || '',
            clientIp: session.clientIp || '',
            localIp: session.localIp || '',
            isLegacy: !session.deviceId || session.deviceId === 'legacy'
          });
        }
      }
    }

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.json({ success: true, devices: registered });
  });

  router.post('/api/setup/companion/devices/:id/delete', localSetupOnly, (req, res) => {
    try {
      const config = db.getConfig();
      if (config?.security?.companionDevices) {
        const initial = config.security.companionDevices.length;
        config.security.companionDevices = config.security.companionDevices.filter(d => d.id !== req.params.id);
        if (config.security.companionDevices.length !== initial) {
          persistConfig(config);
          audit.record({ requestId: req.requestId, action: 'COMPANION_DEVICE_DELETED', actor: 'local-setup', outcome: 'success' });
        }
      }
      res.json({ success: true });
    } catch (_) {
      res.status(500).json({ success: false, error: 'ลบรายการอุปกรณ์ไม่สำเร็จ' });
    }
  });

  router.post('/api/setup/companion/devices/:id/revoke', localSetupOnly, (req, res) => {
    try {
      const config = db.getConfig();
      const device = companionDeviceRecords(config).find(item => item.id === req.params.id);
      if (!device) return res.status(404).json({ success: false, error: 'ไม่พบอุปกรณ์นี้' });
      if (!device.revokedAt) {
        device.revokedAt = new Date().toISOString();
        persistConfig(config);
        companionSessions.delete(device.id);
        for (const [key, session] of companionSessions) {
          if (session.deviceId === device.id) companionSessions.delete(key);
        }
        audit.record({ requestId: req.requestId, action: 'COMPANION_DEVICE_REVOKED', actor: 'local-setup', workstation: device.name, outcome: 'success' });
      }
      res.json({
        success: true,
        devices: companionDeviceRecords(config).map(item => ({
          id: item.id, name: item.name, createdAt: item.createdAt, revokedAt: item.revokedAt || null
        }))
      });
    } catch (_) {
      res.status(500).json({ success: false, error: 'เพิกถอนอุปกรณ์ไม่สำเร็จ ตรวจสอบไฟล์ตั้งค่าระบบ' });
    }
  });

  router.get('/api/setup/audit', localSetupOnly, (req, res) => {
    try {
      const result = audit.listEvents();
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? String(req.query.from) : '';
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? String(req.query.to) : '';
      const action = String(req.query.action || '').slice(0, 80);
      const outcome = ['success', 'denied', 'error'].includes(String(req.query.outcome || '')) ? String(req.query.outcome) : '';
      const q = String(req.query.q || '').trim().slice(0, 120).toLocaleLowerCase();
      const filtered = result.events.filter(event => {
        const localDate = new Date(event.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
        if (from && localDate < from) return false;
        if (to && localDate > to) return false;
        if (action && event.action !== action) return false;
        if (outcome && event.outcome !== outcome) return false;
        if (q && ![event.actor, event.workstation, event.client_ip, event.action, event.resource_type, event.resource_ref]
          .some(value => String(value || '').toLocaleLowerCase().includes(q))) return false;
        return true;
      });
      const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 200);
      const offset = Math.min(Math.max(Number.parseInt(req.query.offset, 10) || 0, 0), 1000000);
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.json({
        success: true,
        events: filtered.slice(offset, offset + limit),
        total: filtered.length,
        offset,
        limit,
        sources: {
          sqlite: result.sqliteCount,
          sqliteAvailable: result.sqliteAvailable,
          sqliteTruncated: result.sqliteTruncated,
          jsonl: result.fallbackCount,
          jsonlAvailable: result.fallbackAvailable,
          jsonlTruncated: result.fallbackTruncated
        },
        productVersion,
        build: productBuild
      });
    } catch (error) {
      console.error('[Audit] viewer could not read logs:', error.code || error.name || 'error');
      res.status(500).json({ success: false, error: 'อ่านประวัติระบบไม่สำเร็จ ตรวจสอบไฟล์ audit log และสิทธิ์เข้าถึง' });
    }
  });

  router.post('/api/setup/test-database', localSetupOnly, async (req, res) => {
    try {
      const settings = req.body?.hosxp || {};
      if (!settings.host || !settings.database || !settings.user) {
        return res.status(400).json({ success: false, error: 'กรอก Host, Database และ User ให้ครบ' });
      }
      const previous = db.getConfig();
      if (!settings.password && previous?.hosxp?.password) settings.password = previous.hosxp.password;
      res.json(await db.testConnection(settings));
    } catch (error) {
      res.status(400).json({ success: false, error: `ตรวจสอบฐานข้อมูลไม่ผ่าน: ${error.message}`, readOnly: false, grantDetails: error.grantCheck || null });
    }
  });

  router.post('/api/setup/test-ai', localSetupOnly, async (req, res) => {
    try {
      const incoming = req.body?.localAi || {};
      const previous = db.getConfig();
      const apiKey = String(incoming.apiKey || '').trim() || String(previous?.localAi?.apiKey || '');
      const result = await testAiConnection({
        endpoint: incoming.endpoint,
        model: incoming.model,
        apiKey
      });
      res.json(result);
    } catch (error) {
      res.status(400).json({ success: false, error: `ตรวจสอบ Local AI ไม่ผ่าน: ${error.message}` });
    }
  });

  router.post('/api/setup/save-ai', localSetupOnly, (req, res) => {
    try {
      const config = db.getConfig();
      if (!config) {
        return res.status(400).json({ success: false, error: 'กรุณาตั้งค่าการเชื่อมต่อฐานข้อมูล HOSxP ในหน้า Setup หลักให้เสร็จก่อน' });
      }
      const submitted = req.body?.localAi || {};
      const previous = config.localAi || {};
      const engine = ['vllm', 'ollama'].includes(String(submitted.engine || '').toLowerCase())
        ? String(submitted.engine).toLowerCase()
        : (previous.engine || 'vllm');
      const endpoint = String(submitted.endpoint || '').trim().replace(/\/+$/, '').slice(0, 200);
      if (endpoint) {
        // Validate private LAN only via local-ai service
        require('../services/local-ai').normalizeBaseUrl(endpoint);
      }
      const model = String(submitted.model || '').trim().slice(0, 120);
      const apiKey = submitted.clearApiKey
        ? ''
        : (String(submitted.apiKey || '').trim() || String(previous.apiKey || ''));
      const timeoutMs = Math.min(Math.max(Number(submitted.timeoutMs) || Number(previous.timeoutMs) || 90000, 10000), 180000);
      const maxTokens = Math.min(Math.max(Number(submitted.maxTokens) || Number(previous.maxTokens) || 1200, 200), 2048);
      const temperature = Number.isFinite(Number(submitted.temperature))
        ? Math.min(Math.max(Number(submitted.temperature), 0), 1.0)
        : (Number.isFinite(Number(previous.temperature)) ? Number(previous.temperature) : 0.2);
      const historyMonths = Math.min(Math.max(Math.round(Number(submitted.historyMonths) || Number(previous.historyMonths) || 12), 1), 36);
      const pastVisitsLimit = Math.min(Math.max(Math.round(Number(submitted.pastVisitsLimit) || Number(previous.pastVisitsLimit) || 10), 4), 20);
      const labsPerItemLimit = Math.min(Math.max(Math.round(Number(submitted.labsPerItemLimit) || Number(previous.labsPerItemLimit) || 4), 2), 8);
      const medHistoryDays = Math.min(Math.max(Math.round(Number(submitted.medHistoryDays) || Number(previous.medHistoryDays) || 90), 14), 365);

      if (submitted.enabled && (!endpoint || !model)) {
        return res.status(400).json({ success: false, error: 'กรุณาระบุทั้ง URL และชื่อโมเดลก่อนเปิดใช้งาน Local AI' });
      }

      config.localAi = {
        enabled: Boolean(submitted.enabled),
        engine,
        endpoint,
        model,
        apiKey,
        timeoutMs,
        maxTokens,
        temperature,
        historyMonths,
        pastVisitsLimit,
        labsPerItemLimit,
        medHistoryDays
      };
      persistConfig(config);
      audit.record({ requestId: req.requestId, action: 'LOCAL_AI_CONFIG_UPDATED', actor: 'local-setup', outcome: 'success' });
      res.json({
        success: true,
        message: 'บันทึกการตั้งค่า Local AI เรียบร้อยแล้ว',
        localAi: {
          enabled: config.localAi.enabled,
          engine: config.localAi.engine,
          endpoint: config.localAi.endpoint,
          model: config.localAi.model,
          hasApiKey: Boolean(config.localAi.apiKey),
          timeoutMs: config.localAi.timeoutMs,
          maxTokens: config.localAi.maxTokens,
          temperature: config.localAi.temperature,
          historyMonths: config.localAi.historyMonths,
          pastVisitsLimit: config.localAi.pastVisitsLimit,
          labsPerItemLimit: config.localAi.labsPerItemLimit,
          medHistoryDays: config.localAi.medHistoryDays
        }
      });
    } catch (error) {
      res.status(400).json({ success: false, error: `บันทึกการตั้งค่า Local AI ไม่สำเร็จ: ${error.message}` });
    }
  });

  router.post('/api/setup/save-ui', localSetupOnly, (req, res) => {
    try {
      const config = db.getConfig();
      if (!config) {
        return res.status(400).json({ success: false, error: 'กรุณาตั้งค่าการเชื่อมต่อฐานข้อมูล HOSxP ในหน้า Setup หลักให้เสร็จก่อน' });
      }
      const submitted = req.body?.ui && typeof req.body.ui === 'object' ? req.body.ui : (req.body || {});
      const normalized = normalizeUiConfig(submitted, config.ui || {});
      config.ui = normalized;
      persistConfig(config);
      audit.record({ requestId: req.requestId, action: 'DISPLAY_CONFIG_UPDATED', actor: 'local-setup', outcome: 'success' });
      res.json({
        success: true,
        message: 'บันทึกการตั้งค่าการแสดงผลเรียบร้อยแล้ว',
        ui: {
          ...normalized,
          availableFonts: [...AVAILABLE_FONTS]
        }
      });
    } catch (error) {
      res.status(400).json({ success: false, error: `บันทึกการตั้งค่าการแสดงผลไม่สำเร็จ: ${error.message}` });
    }
  });

  router.post('/api/setup/save-demo', localSetupOnly, (req, res) => {
    try {
      const config = db.getConfig();
      if (!config) {
        return res.status(400).json({ success: false, error: 'กรุณาตั้งค่าการเชื่อมต่อฐานข้อมูล HOSxP ในหน้า Setup หลักให้เสร็จก่อน' });
      }
      const rawEnabled = req.body?.demoMode && typeof req.body.demoMode === 'object'
        ? req.body.demoMode.enabled
        : req.body?.enabled;
      const enabled = Boolean(rawEnabled);
      config.demoMode = { enabled };
      persistConfig(config);
      audit.record({ requestId: req.requestId, action: 'DEMO_MODE_CONFIG_UPDATED', actor: 'local-setup', outcome: 'success' });
      res.json({
        success: true,
        message: enabled
          ? 'เปิดใช้งานโหมดนำเสนอเคสตัวอย่าง (Demo Mode) เรียบร้อยแล้ว'
          : 'ปิดใช้งานโหมดนำเสนอเคสตัวอย่าง (Demo Mode) เรียบร้อยแล้ว',
        demoMode: { enabled }
      });
    } catch (error) {
      res.status(400).json({ success: false, error: `บันทึกการตั้งค่าโหมดนำเสนอไม่สำเร็จ: ${error.message}` });
    }
  });

  router.post('/api/setup/save', localSetupOnly, async (req, res) => {
    try {
      const body = req.body || {};
      const old = db.getConfig();
      const h = body.hosxp || {};
      if (!h.host || !h.database || !h.user) return res.status(400).json({ success: false, error: 'กรอกค่าฐานข้อมูล HOSxP ให้ครบ' });
      if (!h.password && old?.hosxp?.password) h.password = old.hosxp.password;
      const dbCheck = await db.testConnection(h);
      const rawAllow = Array.isArray(body.allowedLanSubnets)
        ? body.allowedLanSubnets.join(',')
        : String(body.allowedLanSubnets || '127.0.0.1,::1');
      const parsedAllow = rawAllow
        .split(/[,;\s]+/)
        .map(normalizeSubnetRule)
        .filter(Boolean);
      const allow = Array.from(new Set(['127.0.0.1', '::1', ...parsedAllow]));
      const config = {
        port: Math.min(Math.max(Number(body.port) || 3030, 1), 65535),
        hospitalName: String(body.hospitalName || '').trim().slice(0, 120),
        hospitalCode: String(body.hospitalCode || '').trim().slice(0, 20),
        hosxp: {
          host: String(h.host).trim(),
          port: Number(h.port) || 3306,
          database: String(h.database).trim(),
          user: String(h.user).trim(),
          password: String(h.password || ''),
          connectionLimit: 10
        },
        security: {
          allowedLanSubnets: allow,
          allowInsecureEnrollment: body.allowInsecureEnrollment !== undefined ? Boolean(body.allowInsecureEnrollment) : true,
          allowRemoteSetup: body.allowRemoteSetup !== undefined ? Boolean(body.allowRemoteSetup) : (old?.security?.allowRemoteSetup !== false),
          apiKey: old?.security?.apiKey || '',
          companionToken: old?.security?.companionToken || crypto.randomBytes(32).toString('hex'),
          companionDevices: old?.security?.companionDevices || [],
          auditHashKey: old?.security?.auditHashKey || crypto.randomBytes(32).toString('hex')
        },
        schema: {
          creatinineLabCode: String(body.creatinineLabCode || old?.schema?.creatinineLabCode || '155').trim(),
          searchCharset: ['tis620', 'utf8mb4'].includes(String(body.searchCharset).toLowerCase()) ? String(body.searchCharset).toLowerCase() : (old?.schema?.searchCharset || 'tis620'),
          recentMedsDays: (() => {
            const raw = Number(body.recentMedsDays);
            if (Number.isFinite(raw) && raw > 0) return Math.min(Math.max(Math.round(raw), 7), 365);
            const prev = Number(old?.schema?.recentMedsDays);
            return Number.isFinite(prev) && prev > 0 ? Math.min(Math.max(Math.round(prev), 7), 365) : 30;
          })(),
          labTrendCodes: (() => {
            const submitted = body.labTrendCodes || {};
            const previous = old?.schema?.labTrendCodes || {};
            const result = {};
            for (const key of ['ldl', 'hct', 'platelet', 'uacr', 'potassium', 'sodium', 'bun', 'ast', 'alt', 'uric']) {
              if (submitted[key] !== undefined && String(submitted[key]).trim()) {
                result[key] = [...new Set(String(submitted[key]).split(',').map(code => code.trim()).filter(code => /^[A-Za-z0-9._-]{1,30}$/.test(code)))].slice(0, 20);
              } else if (Array.isArray(previous[key]) && previous[key].length > 0) {
                result[key] = previous[key];
              } else {
                result[key] = [];
              }
            }
            return result;
          })()
        },
        localAi: (() => {
          const submitted = body.localAi;
          const previous = old?.localAi || {};
          if (!submitted || typeof submitted !== 'object') return previous;
          const engine = ['vllm', 'ollama'].includes(String(submitted.engine || '').toLowerCase())
            ? String(submitted.engine).toLowerCase()
            : (previous.engine || 'vllm');
          const endpoint = String(submitted.endpoint || '').trim().replace(/\/+$/, '').slice(0, 200);
          const model = String(submitted.model || '').trim().slice(0, 120);
          const apiKey = String(submitted.apiKey || '').trim() || String(previous.apiKey || '');
          const timeoutMs = Math.min(Math.max(Number(submitted.timeoutMs) || Number(previous.timeoutMs) || 90000, 10000), 180000);
          return {
            ...previous,
            enabled: Boolean(submitted.enabled),
            engine,
            endpoint,
            model,
            apiKey,
            timeoutMs
          };
        })(),
        ui: normalizeUiConfig(body.ui || {}, old?.ui || {}),
        demoMode: {
          enabled: body.demoMode && typeof body.demoMode === 'object' && body.demoMode.enabled !== undefined
            ? Boolean(body.demoMode.enabled)
            : Boolean(old?.demoMode?.enabled)
        }
      };
      await db.closePool();
      fs.mkdirSync(path.dirname(db.CONFIG_PATH), { recursive: true });
      persistConfig(config);
      audit.record({ action: old ? 'SETUP_UPDATED' : 'SETUP_INITIALIZED', actor: 'local-setup', outcome: 'success' });
      const portChanged = getCurrentPort() !== config.port;
      res.json({
        success: true,
        message: portChanged ? 'บันทึกค่าแล้ว กำลังเปลี่ยนพอร์ตบริการ' : 'บันทึกค่าและเริ่มระบบเรียบร้อย',
        port: config.port,
        restartRequired: portChanged,
        databaseReadOnly: dbCheck.readOnly,
        productVersion,
        build: productBuild
      });
      if (portChanged && typeof restartServerOnPort === 'function') {
        setTimeout(() => restartServerOnPort(config.port), 500);
      }
    } catch (error) {
      audit.record({ requestId: req.requestId, action: 'SETUP_UPDATE', actor: 'local-setup', outcome: 'denied' });
      res.status(400).json({ success: false, error: `บันทึกการตั้งค่าไม่สำเร็จ: ${error.message}`, grantDetails: error.grantCheck || null });
    }
  });

  return router;
}

module.exports = { createSetupRouter };
