'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const morgan = require('morgan');
const crypto = require('crypto');
const db = require('./db');
const audit = require('./audit-log');

const app = express();
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const PRODUCT_VERSION = '1';
const PRODUCT_BUILD = '20261201.01';
const companionSessions = new Map();
const manualSessions = new Map();
const setupAdminSessions = new Map();
const enrollmentCodes = new Map();
const enrollmentAttempts = new Map();
const ENROLLMENT_TTL_MS = 30 * 60 * 1000;
const COMPANION_SESSION_TTL_MS = 35000;
const DEVICE_ID_RE = /^[a-zA-Z0-9._-]{4,100}$/;
app.disable('x-powered-by');
app.set('trust proxy', false);
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  originAgentCluster: false
}));
app.use((req, res, next) => {
  req.requestId = crypto.randomUUID();
  res.set('X-Request-ID', req.requestId);
  next();
});
// Avoid writing query strings, which can contain patient identifiers, to routine access logs.
app.use(morgan((tokens, req, res) => `${tokens.method(req, res)} ${tokens.status(req, res)} ${tokens['response-time'](req, res)} ms`));
app.use(express.json({ limit: '64kb' }));

function cleanIp(value) {
  let ip = String(value || '').split(',')[0].trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip === '::1' ? '127.0.0.1' : ip;
}

function isPrivateIp(value) {
  if (!value) return false;
  const ip = cleanIp(value);
  if (ip === '127.0.0.1' || ip === 'localhost' || ip === '::1') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  return false;
}

function isLocal(req) {
  const ip = cleanIp(req.socket?.remoteAddress || req.ip);
  return ip === '127.0.0.1' || ip === 'localhost';
}

function requestClientIp(req) {
  const socketIp = cleanIp(req.socket?.remoteAddress || req.ip);
  if ((socketIp === '127.0.0.1' || socketIp === 'localhost') && req.get('x-forwarded-for')) {
    const forwarded = String(req.get('x-forwarded-for')).split(',').map(value => value.trim()).filter(Boolean);
    if (forwarded.length) return cleanIp(forwarded[forwarded.length - 1]);
  }
  return socketIp;
}

function requestIsSecure(req) {
  if (req.secure) return true;
  const proxyIp = cleanIp(req.socket?.remoteAddress || req.ip);
  return (proxyIp === '127.0.0.1' || proxyIp === 'localhost')
    && String(req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase() === 'https';
}

function getManualSession(req, touch = false) {
  const cookie = String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('doctor_session='));
  const token = cookie ? cookie.slice('doctor_session='.length) : '';
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const session = manualSessions.get(token);
  if (!session) return null;
  const now = Date.now();
  if (now - session.createdAt > 8 * 60 * 60 * 1000 || now - session.lastActivity > 30 * 60 * 1000) {
    manualSessions.delete(token);
    return null;
  }
  if (touch) session.lastActivity = now;
  return session;
}

function setSessionCookie(res, token, req, maxAge = 8 * 60 * 60) {
  const secure = requestIsSecure(req) ? '; Secure' : '';
  res.set('Set-Cookie', `doctor_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}

function clearManualSession(req, res) {
  const cookie = String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('doctor_session='));
  if (!cookie) return null;
  const session = getManualSession(req, false);
  const token = cookie.slice('doctor_session='.length);
  if (/^[a-f0-9]{64}$/.test(token)) manualSessions.delete(token);
  if (res) setSessionCookie(res, '', req, 0);
  return session;
}

function parseIpv4Octet(part) {
  if (!/^\d{1,3}$/.test(part)) return null;
  const num = Number(part);
  return num >= 0 && num <= 255 ? num : null;
}

function ipv4ToInt(str) {
  if (typeof str !== 'string') return null;
  const parts = str.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (let i = 0; i < 4; i++) {
    const octet = parseIpv4Octet(parts[i]);
    if (octet === null) return null;
    num = ((num << 8) | octet) >>> 0;
  }
  return num >>> 0;
}

function normalizeSubnetRule(raw) {
  const item = String(raw || '').trim().replace(/^[;,]+|[;,]+$/g, '');
  if (!item) return null;
  if (item === '127.0.0.1' || item === '::1' || item === 'localhost') return item;
  if (item.includes('/')) {
    const parts = item.split('/');
    if (parts.length !== 2) return null;
    const [netStr, prefixStr] = parts;
    if (ipv4ToInt(netStr) === null || !/^\d{1,2}$/.test(prefixStr)) return null;
    const prefixLen = Number(prefixStr);
    if (prefixLen < 0 || prefixLen > 32) return null;
    return `${netStr}/${prefixLen}`;
  }
  if (item.includes('*')) {
    const parts = item.split('.');
    if (parts.length < 1 || parts.length > 4) return null;
    if (parts.length < 4 && parts[parts.length - 1] !== '*') return null;
    for (const part of parts) {
      if (part !== '*' && parseIpv4Octet(part) === null) return null;
    }
    return item;
  }
  if (item.endsWith('.')) {
    const prefix = item.slice(0, -1);
    const parts = prefix.split('.');
    if (parts.length < 1 || parts.length > 3) return null;
    if (parts.some(part => parseIpv4Octet(part) === null)) return null;
    return item;
  }
  if (ipv4ToInt(item) !== null) return item;
  const parts = item.split('.');
  if (parts.length >= 2 && parts.length <= 3 && parts.every(part => parseIpv4Octet(part) !== null)) {
    return `${item}.`;
  }
  if (item.includes(':') && /^[0-9a-fA-F:]+$/.test(item)) return item;
  return null;
}

function ipMatchesRule(ip, rule) {
  if (!ip || !rule) return false;
  const targetIp = cleanIp(ip);
  const rawRule = String(rule).trim();
  if (!targetIp || !rawRule) return false;
  const cleanRule = rawRule.startsWith('::ffff:') ? rawRule.slice(7) : rawRule;

  // Exact match (including loopback equivalence between 127.0.0.1 and ::1)
  if (cleanRule === targetIp) return true;
  if ((cleanRule === '::1' || cleanRule === 'localhost') && targetIp === '127.0.0.1') return true;
  if (cleanRule === '127.0.0.1' && (targetIp === '::1' || targetIp === 'localhost')) return true;

  // IPv4 CIDR bitmask matching (e.g. 192.168.1.0/24, 172.16.0.0/16, 10.0.0.0/8, 192.168.1.10/32, /22)
  if (cleanRule.includes('/')) {
    const parts = cleanRule.split('/');
    if (parts.length !== 2) return false;
    const [netStr, prefixStr] = parts;
    if (!/^\d{1,2}$/.test(prefixStr)) return false;
    const prefixLen = Number(prefixStr);
    if (prefixLen < 0 || prefixLen > 32) return false;
    const ipInt = ipv4ToInt(targetIp);
    const netInt = ipv4ToInt(netStr);
    if (ipInt === null || netInt === null) return false;
    if (prefixLen === 0) return true;
    const mask = (0xffffffff << (32 - prefixLen)) >>> 0;
    return ((ipInt & mask) >>> 0) === ((netInt & mask) >>> 0);
  }

  // Remaining formats apply to valid IPv4 targets
  if (ipv4ToInt(targetIp) === null) return false;
  const ipOctets = targetIp.split('.').map(Number);

  // Wildcard notation (e.g. 192.168.1.*, 172.16.*, 10.*, 172.16.*.*)
  if (cleanRule.includes('*')) {
    const ruleParts = cleanRule.split('.');
    if (ruleParts.length < 1 || ruleParts.length > 4) return false;
    if (ruleParts.length < 4 && ruleParts[ruleParts.length - 1] !== '*') return false;
    for (let i = 0; i < ruleParts.length; i++) {
      if (ruleParts[i] === '*') continue;
      const octet = parseIpv4Octet(ruleParts[i]);
      if (octet === null || ipOctets[i] !== octet) return false;
    }
    return true;
  }

  // Prefix with trailing dot (e.g. 192.168.1., 172.16., 10.)
  if (cleanRule.endsWith('.')) {
    const prefixParts = cleanRule.slice(0, -1).split('.');
    if (prefixParts.length < 1 || prefixParts.length > 3) return false;
    for (let i = 0; i < prefixParts.length; i++) {
      const octet = parseIpv4Octet(prefixParts[i]);
      if (octet === null || ipOctets[i] !== octet) return false;
    }
    return true;
  }

  // Prefix without trailing dot (2-3 octets, e.g. 192.168.1, 172.16)
  const prefixParts = cleanRule.split('.');
  if (prefixParts.length >= 2 && prefixParts.length <= 3) {
    for (let i = 0; i < prefixParts.length; i++) {
      const octet = parseIpv4Octet(prefixParts[i]);
      if (octet === null || ipOctets[i] !== octet) return false;
    }
    return true;
  }

  return false;
}

function isAllowed(req, config) {
  const ip = requestClientIp(req);
  const security = config?.security || {};
  const rules = Array.isArray(security.allowedLanSubnets) ? security.allowedLanSubnets : [];
  if (rules.some(rule => ipMatchesRule(ip, rule))) return true;
  const key = security.apiKey;
  return Boolean(key && req.get('x-api-key') === key);
}

function getSetupAdminSession(req) {
  const cookie = String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('doctor_setup_session='));
  const token = cookie ? cookie.slice('doctor_setup_session='.length) : (req.get('x-setup-token') || '');
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const session = setupAdminSessions.get(token);
  if (!session) return null;
  const now = Date.now();
  if (now - session.createdAt > 8 * 60 * 60 * 1000 || now - session.lastActivity > 60 * 60 * 1000) {
    setupAdminSessions.delete(token);
    return null;
  }
  session.lastActivity = now;
  return session;
}

function localSetupOnly(req, res, next) {
  // 1. เข้าใช้งานจาก localhost บนเซิร์ฟเวอร์โดยตรง หรือผ่าน SSH Tunnel
  if (isLocal(req) && !req.get('x-forwarded-for')) return next();

  // 2. แอดมินสั่ง override ด้วย Environment Variable (เช่น ALLOW_REMOTE_SETUP=true ใน systemd service)
  if (process.env.ALLOW_REMOTE_SETUP === 'true') return next();

  const config = db.getConfig();
  // 3. ติดตั้งใหม่บนเซิร์ฟเวอร์ (ยังไม่มี config.json): อนุญาตให้เข้าหน้า Setup เพื่อเริ่มตั้งค่าได้ทันที
  if (!config) return next();

  // 4. ตรวจสอบว่า IP มาจากวง LAN ที่อนุญาตหรือไม่ (ถ้าไม่ได้รับอนุญาต แสดงหน้าแจ้งเตือน)
  if (!isAllowed(req, config)) {
    const clientIp = requestClientIp(req);
    const rules = Array.isArray(config?.security?.allowedLanSubnets) ? config.security.allowedLanSubnets.join(', ') : 'ไม่มี';
    if (req.accepts('html') && !(req.originalUrl || '').startsWith('/api/')) {
      return res.status(403).send(`
        <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>เครือข่ายนี้ไม่ได้รับอนุญาต</title>
        <style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;}
        .card{max-width:540px;margin:20px;background:#fff;padding:32px;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,0.08);text-align:center;}
        h2{color:#0f2738;margin-top:0;}p{color:#64748b;line-height:1.6;font-size:14.5px;}
        .ip-box{background:#f1f5f9;border:1px solid #cbd5e1;padding:12px;border-radius:8px;margin:16px 0;font-size:16px;color:#0f766e;font-weight:700;}
        </style></head><body><div class="card">
        <h2>🔒 เครือข่ายนี้ไม่ได้รับอนุญาต</h2>
        <p>IP เครื่องของคุณไม่อยู่ในรายการวงเครือข่าย LAN ที่อนุญาตให้จัดการระบบ</p>
        <div class="ip-box">IP ของคุณ: ${clientIp}</div>
        <p style="font-size:13px;color:#94a3b8;">วงเครือข่ายที่อนุญาตในปัจจุบัน: <code>${rules}</code></p>
        </div></body></html>
      `);
    }
    return res.status(403).json({ success: false, error: 'เครือข่ายนี้ไม่ได้รับอนุญาต' });
  }

  // 5. สำหรับหน้าเว็บ Setup (HTML, Static files) และ API ตรวจสอบสถานะ/ล็อกอิน: อนุญาตให้โหลดได้
  const fullUrl = req.originalUrl || req.url || '';
  const isSetupAssetOrAuth = fullUrl.startsWith('/setup') || fullUrl.startsWith('/api/setup/auth') || fullUrl === '/api/setup/status' || fullUrl.includes('.') || req.path === '/' || req.path === '/index.html';
  if (isSetupAssetOrAuth) {
    return next();
  }

  // 6. สำหรับ API จัดการระบบและการตั้งค่าทั้งหมด (save, test-db, auto-detect-labs, companion devices, audit):
  // ต้องยืนยันตัวตนด้วย HOSxP Administrator
  const adminSession = getSetupAdminSession(req);
  if (adminSession) {
    return next();
  }

  return res.status(401).json({
    success: false,
    requireLogin: true,
    error: 'กรุณาเข้าสู่ระบบด้วยสิทธิ์ HOSxP Administrator ก่อนเข้าจัดการระบบ'
  });
}

function persistConfig(config) {
  const tempPath = `${db.CONFIG_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, db.CONFIG_PATH);
}

function sanitizeDeviceId(value) {
  const trimmed = String(value || '').trim();
  return DEVICE_ID_RE.test(trimmed) ? trimmed : '';
}

function getPairedDeviceId(req) {
  const fromHeader = sanitizeDeviceId(req.get?.('x-device-id'));
  if (fromHeader) return fromHeader;
  const fromQuery = sanitizeDeviceId(req.query?.device);
  if (fromQuery) return fromQuery;
  const cookie = String(req.headers?.cookie || '')
    .split(';')
    .map(part => part.trim())
    .find(part => part.startsWith('doctor_device_id='));
  if (cookie) {
    const raw = cookie.slice('doctor_device_id='.length);
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch (_) {}
    const fromCookie = sanitizeDeviceId(decoded);
    if (fromCookie) return fromCookie;
  }
  return '';
}

function resolveSessionKeyForRequest(req, sessions = companionSessions, patients = null) {
  const pairedId = getPairedDeviceId(req);
  if (pairedId) {
    return { key: pairedId, paired: true, ambiguous: false };
  }
  const ip = requestClientIp(req);
  const now = Date.now();
  const activeKeys = new Set();
  if (sessions) {
    for (const [key, session] of sessions) {
      if (!session) continue;
      const sIp = session.clientIp || session.client_ip || '';
      if (sIp === ip && session.active && (now - session.timestamp <= COMPANION_SESSION_TTL_MS)) {
        activeKeys.add(key);
      }
    }
  }
  if (patients) {
    for (const [key, state] of patients) {
      if (!state) continue;
      const pIp = state.client_ip || state.clientIp || '';
      if (pIp === ip && state.session_active && (now - state.timestamp <= COMPANION_SESSION_TTL_MS)) {
        activeKeys.add(key);
      }
    }
  }
  if (activeKeys.size === 1) {
    return { key: Array.from(activeKeys)[0], paired: false, ambiguous: false };
  }
  if (activeKeys.size >= 2) {
    return { key: null, paired: false, ambiguous: true };
  }
  if (patients) {
    const recentKeys = new Set();
    for (const [key, state] of patients) {
      if (!state) continue;
      const pIp = state.client_ip || state.clientIp || '';
      if (pIp === ip && (now - state.timestamp <= COMPANION_SESSION_TTL_MS)) {
        recentKeys.add(key);
      }
    }
    if (recentKeys.size === 1) {
      return { key: Array.from(recentKeys)[0], paired: false, ambiguous: false };
    }
  }
  return { key: null, paired: false, ambiguous: false };
}

function enrollmentHash(code) {
  return crypto.createHash('sha256').update(String(code || '').trim().toLowerCase()).digest('hex');
}

function createInstallTicket(ip) {
  const now = Date.now();
  for (const [hash, entry] of enrollmentCodes) {
    if (entry.expiresAt <= now || entry.used) enrollmentCodes.delete(hash);
  }
  while (enrollmentCodes.size >= 500) {
    const oldestKey = enrollmentCodes.keys().next().value;
    if (!oldestKey) break;
    enrollmentCodes.delete(oldestKey);
  }
  const ticket = crypto.randomBytes(16).toString('hex');
  enrollmentCodes.set(enrollmentHash(ticket), { expiresAt: now + ENROLLMENT_TTL_MS, used: false, ip });
  return { ticket, expiresAt: new Date(now + ENROLLMENT_TTL_MS).toISOString() };
}

function secureForEnrollment(req) {
  const config = db.getConfig();
  if (config?.security?.allowInsecureEnrollment !== false) return true;
  return requestIsSecure(req);
}

function getLatestCompanionRelease() {
  const distDir = path.join(ROOT, '..', 'companion', 'dist');
  if (!fs.existsSync(distDir)) return null;
  const files = fs.readdirSync(distDir)
    .filter(f => /^DoctorAssistantCompanion.*\.exe$/i.test(f))
    .map(f => {
      const fullPath = path.join(distDir, f);
      return { name: f, fullPath, mtime: fs.statSync(fullPath).mtimeMs };
    });
  if (!files.length) return null;
  files.sort((a, b) => b.mtime - a.mtime);
  return files[0];
}

function companionDeviceRecords(config = db.getConfig()) {
  return Array.isArray(config?.security?.companionDevices) ? config.security.companionDevices : [];
}

app.get('/health', (req, res) => res.json({ status: 'ok', configured: !!db.getConfig(), productVersion: PRODUCT_VERSION, build: PRODUCT_BUILD, time: new Date().toISOString() }));
app.get('/api/version', (req, res) => res.json({ product: 'Sidebar Doctor Assistant', version: PRODUCT_VERSION, build: PRODUCT_BUILD }));
app.get('/api/pair-device', (req, res) => {
  const config = db.getConfig();
  if (!config) return res.status(503).send('Server ยังไม่ได้ตั้งค่า');
  if (!isAllowed(req, config)) {
    audit.record({ requestId: req.requestId, action: 'API_ACCESS_DENIED', clientIp: requestClientIp(req), outcome: 'denied' });
    return res.status(403).send('เครื่องนี้ไม่ได้อยู่ในวงเครือข่ายที่อนุญาต');
  }
  const d = sanitizeDeviceId(req.query.d);
  if (!d) {
    return res.status(400).send('รหัสอุปกรณ์ไม่ถูกต้อง');
  }
  const secure = requestIsSecure(req) ? '; Secure' : '';
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Set-Cookie', `doctor_device_id=${encodeURIComponent(d)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
  return res.redirect(302, '/assistant/');
});

app.all('/api/setup/auto-detect-labs', localSetupOnly, async (req, res) => {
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
    
    const detected = {
      creatinine: [],
      potassium: [],
      sodium: [],
      bun: [],
      ast: [],
      alt: [],
      uric: [],
      ldl: [],
      hct: [],
      platelet: [],
      uacr: []
    };

    const details = {
      creatinine: [],
      potassium: [],
      sodium: [],
      bun: [],
      ast: [],
      alt: [],
      uric: [],
      ldl: [],
      hct: [],
      platelet: [],
      uacr: []
    };

    items.forEach(item => {
      const code = String(item.lab_items_code).trim();
      const name = String(item.lab_items_name || '').trim();
      const nameLower = name.toLowerCase();

      if (/ยกเลิก|ไม่ใช้|delete/i.test(name)) return;

      if (/^creatinine$/i.test(name) || /^serum\s*creatinine$/i.test(name) || /^creatinine\s*\(cr\)$/i.test(name)) {
        if (!/clearance|urine|fluid|ratio/i.test(nameLower)) {
          detected.creatinine.push(code);
          details.creatinine.push({ code, name });
        }
      }

      if (/^potassium(\s*\(k\))?$/i.test(name) || /^k\s*(\(potassium\))?$/i.test(name) || /^serum\s*potassium$/i.test(name)) {
        if (!/urine|fluid/i.test(nameLower)) {
          detected.potassium.push(code);
          details.potassium.push({ code, name });
        }
      }

      if (/^sodium(\s*\(na\))?$/i.test(name) || /^na\s*(\(sodium\))?$/i.test(name) || /^serum\s*sodium$/i.test(name)) {
        if (!/urine|fluid/i.test(nameLower)) {
          detected.sodium.push(code);
          details.sodium.push({ code, name });
        }
      }

      if (/^bun$/i.test(name) || /^blood\s*urea\s*nitrogen$/i.test(name)) {
        if (!/fluid/i.test(nameLower)) {
          detected.bun.push(code);
          details.bun.push({ code, name });
        }
      }

      if (/^sgot(\s*\(ast\))?$/i.test(name) || /^ast(\s*\(sgot\))?$/i.test(name)) {
        detected.ast.push(code);
        details.ast.push({ code, name });
      }

      if (/^sgpt(\s*\(alt\))?$/i.test(name) || /^alt(\s*\(sgpt\))?$/i.test(name)) {
        detected.alt.push(code);
        details.alt.push({ code, name });
      }

      if (/^(serum\s*)?uric(\s*acid)?$/i.test(name)) {
        if (!/crystal|fluid|urine/i.test(nameLower)) {
          detected.uric.push(code);
          details.uric.push({ code, name });
        }
      }

      if (/^ldl(-c)?(\s*cholesterol)?$/i.test(name) || /direct\s*ldl/i.test(name) || /^ldl\s*-\s*chol/i.test(name)) {
        detected.ldl.push(code);
        details.ldl.push({ code, name });
      }

      if (/^hct\d*$/i.test(name) || /^h[ae]?matocrit\d*$/i.test(name)) {
        if (!/gas/i.test(nameLower)) {
          detected.hct.push(code);
          details.hct.push({ code, name });
        }
      }

      if (/^platelet\s*count$/i.test(name) || /^plt\s*count$/i.test(name) || /^platelet$/i.test(name)) {
        if (!/smear|conc|single\s*donor|rich/i.test(nameLower)) {
          detected.platelet.push(code);
          details.platelet.push({ code, name });
        }
      }

      if (/^uacr$/i.test(name) || /urine\s*microalbumin/i.test(name) || /^microalbumin$/i.test(name) || /albumin.*creatinine\s*ratio/i.test(name)) {
        detected.uacr.push(code);
        details.uacr.push({ code, name });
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

app.post('/api/setup/resolve-lab-names', localSetupOnly, async (req, res) => {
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

app.post('/api/setup/auth/login', async (req, res) => {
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

app.post('/api/setup/auth/logout', (req, res) => {
  const cookie = String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('doctor_setup_session='));
  const token = cookie ? cookie.slice('doctor_setup_session='.length) : (req.get('x-setup-token') || '');
  if (token) setupAdminSessions.delete(token);
  res.set('Set-Cookie', 'doctor_setup_session=; Path=/; HttpOnly; Max-Age=0');
  res.json({ success: true });
});

app.get('/api/setup/auth/session', (req, res) => {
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

app.get('/api/setup/status', (req, res) => {
  const config = db.getConfig();
  const clientIp = requestClientIp(req);
  const currentPort = Number(httpServer?.address()?.port) || Number(process.env.PORT) || 3030;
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
        labTrendCodes: config.schema?.labTrendCodes || {}
      }
    } : null
  });
});

app.get('/api/setup/companion/devices', localSetupOnly, (req, res) => {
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

  // Include any actively connected companion session not yet in the registered list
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

app.post('/api/setup/companion/devices/:id/delete', localSetupOnly, (req, res) => {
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
  } catch (error) {
    res.status(500).json({ success: false, error: 'ลบรายการอุปกรณ์ไม่สำเร็จ' });
  }
});

app.post('/api/install/ticket', (req, res) => {
  const config = db.getConfig();
  if (!config) return res.status(503).json({ success: false, error: 'Server ยังไม่ได้ตั้งค่า' });
  if (!isAllowed(req, config)) return res.status(403).json({ success: false, error: 'เครือข่ายนี้ไม่ได้รับอนุญาต' });
  if (!isLocal(req) && !secureForEnrollment(req)) return res.status(426).json({ success: false, error: 'การติดตั้งจากเครื่องอื่นต้องเปิดผ่าน HTTPS' });
  const { ticket, expiresAt } = createInstallTicket(requestClientIp(req));
  audit.record({ requestId: req.requestId, action: 'COMPANION_INSTALL_TICKET_ISSUED', outcome: 'success' });
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.json({ success: true, ticket, expiresAt });
});

app.get('/api/install/status', (req, res) => {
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

app.post('/api/setup/companion/devices/:id/revoke', localSetupOnly, (req, res) => {
  try {
    const config = db.getConfig();
    const device = companionDeviceRecords(config).find(item => item.id === req.params.id);
    if (!device) return res.status(404).json({ success: false, error: 'ไม่พบอุปกรณ์นี้' });
    if (!device.revokedAt) {
      device.revokedAt = new Date().toISOString();
      persistConfig(config);
      const sessions = req.app.get('companionSessions');
      sessions.delete(device.id);
      for (const [key, session] of sessions) if (session.deviceId === device.id) sessions.delete(key);
      audit.record({ requestId: req.requestId, action: 'COMPANION_DEVICE_REVOKED', actor: 'local-setup', workstation: device.name, outcome: 'success' });
    }
    res.json({ success: true, devices: companionDeviceRecords(config).map(item => ({ id: item.id, name: item.name, createdAt: item.createdAt, revokedAt: item.revokedAt || null })) });
  } catch (error) {
    res.status(500).json({ success: false, error: 'เพิกถอนอุปกรณ์ไม่สำเร็จ ตรวจสอบไฟล์ตั้งค่าระบบ' });
  }
});

app.post('/api/install/enroll', (req, res) => {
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
    res.json({ success: true, token, deviceId: device.id, deviceName: device.name, productVersion: PRODUCT_VERSION, build: PRODUCT_BUILD });
  } catch (error) {
    if (previousSnapshot) {
      Object.assign(existing, previousSnapshot);
    } else {
      config.security.companionDevices = config.security.companionDevices.filter(item => item.id !== device.id);
    }
    res.status(500).json({ success: false, error: 'บันทึกอุปกรณ์ไม่สำเร็จ กรุณาลองเปิด Companion อีกครั้ง' });
  }
});

app.get('/api/setup/audit', localSetupOnly, (req, res) => {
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
      productVersion: PRODUCT_VERSION,
      build: PRODUCT_BUILD
    });
  } catch (error) {
    console.error('[Audit] viewer could not read logs:', error.code || error.name || 'error');
    res.status(500).json({ success: false, error: 'อ่านประวัติระบบไม่สำเร็จ ตรวจสอบไฟล์ audit log และสิทธิ์เข้าถึง' });
  }
});

app.post('/api/setup/test-database', localSetupOnly, async (req, res) => {
  try {
    const settings = req.body?.hosxp || {};
    if (!settings.host || !settings.database || !settings.user) return res.status(400).json({ success: false, error: 'กรอก Host, Database และ User ให้ครบ' });
    const previous = db.getConfig();
    if (!settings.password && previous?.hosxp?.password) settings.password = previous.hosxp.password;
    res.json(await db.testConnection(settings));
  } catch (error) {
    res.status(400).json({ success: false, error: `ตรวจสอบฐานข้อมูลไม่ผ่าน: ${error.message}`, readOnly: false, grantDetails: error.grantCheck || null });
  }
});

app.post('/api/setup/save', localSetupOnly, async (req, res) => {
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
      hosxp: { host: String(h.host).trim(), port: Number(h.port) || 3306, database: String(h.database).trim(), user: String(h.user).trim(), password: String(h.password || ''), connectionLimit: 10 },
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
      }
    };
    await db.closePool();
    fs.mkdirSync(path.dirname(db.CONFIG_PATH), { recursive: true });
    fs.writeFileSync(db.CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    audit.record({ action: old ? 'SETUP_UPDATED' : 'SETUP_INITIALIZED', actor: 'local-setup', outcome: 'success' });
    const portChanged = Number(httpServer?.address()?.port) !== config.port;
    res.json({ success: true, message: portChanged ? 'บันทึกค่าแล้ว กำลังเปลี่ยนพอร์ตบริการ' : 'บันทึกค่าและเริ่มระบบเรียบร้อย', port: config.port, restartRequired: portChanged, databaseReadOnly: dbCheck.readOnly, productVersion: PRODUCT_VERSION, build: PRODUCT_BUILD });
    if (portChanged) {
      setTimeout(() => httpServer.close(() => startServer(config.port)), 500);
    }
  } catch (error) {
    audit.record({ requestId: req.requestId, action: 'SETUP_UPDATE', actor: 'local-setup', outcome: 'denied' });
    res.status(400).json({ success: false, error: `บันทึกการตั้งค่าไม่สำเร็จ: ${error.message}`, grantDetails: error.grantCheck || null });
  }
});

app.use('/setup', localSetupOnly, express.static(path.join(PUBLIC, 'setup')));
app.get('/setup', localSetupOnly, (req, res) => res.sendFile(path.join(PUBLIC, 'setup', 'index.html')));

function installNetworkOnly(req, res, next) {
  const config = db.getConfig();
  if (!config) return res.status(503).send('Server ยังไม่ได้ตั้งค่า');
  if (!isAllowed(req, config)) {
    const clientIp = requestClientIp(req);
    const rules = Array.isArray(config?.security?.allowedLanSubnets) ? config.security.allowedLanSubnets.join(', ') : 'ไม่มี';
    if (req.accepts('html')) {
      return res.status(403).send(`
        <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>เครือข่ายนี้ไม่ได้รับอนุญาต</title>
        <style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;}
        .card{max-width:540px;margin:20px;background:#fff;padding:32px;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,0.08);text-align:center;}
        h2{color:#0f2738;margin-top:0;}p{color:#64748b;line-height:1.6;font-size:14.5px;}
        .ip-box{background:#f1f5f9;border:1px solid #cbd5e1;padding:12px;border-radius:8px;margin:16px 0;font-size:16px;color:#0f766e;font-weight:700;}
        .rules-box{background:#fefce8;border:1px solid #fef08a;padding:10px;border-radius:8px;font-size:13px;color:#854d0e;word-break:break-all;}
        </style></head><body><div class="card">
        <h2>🚫 เครือข่ายนี้ไม่ได้รับอนุญาต</h2>
        <p>เซิร์ฟเวอร์ตรวจพบว่าเครื่องของคุณเชื่อมต่อมาจาก IP:</p>
        <div class="ip-box">${clientIp}</div>
        <p>วงเครือข่ายที่อนุญาตในระบบขณะนี้:</p>
        <div class="rules-box">${rules}</div>
        <p style="margin-top:16px;font-size:13px;color:#64748b;">
          หากต้องการให้เครื่องนี้เปิดใช้งานได้ ให้แอดมินเปิดหน้า Setup เพื่อเพิ่มวง <b>${clientIp.split('.').slice(0, 3).join('.')}.</b> (หรือ IP ด้านบน) ลงในช่อง "วงเครือข่ายที่อนุญาต" แล้วกดบันทึก
        </p>
        </div></body></html>
      `);
    }
    return res.status(403).send(`เครือข่ายนี้ไม่ได้รับอนุญาต (IP เครื่องของคุณที่เซิร์ฟเวอร์ตรวจพบคือ: ${clientIp})`);
  }
  return next();
}

app.get('/install/companion-setup.exe', installNetworkOnly, (req, res) => {
  if (!isLocal(req) && !secureForEnrollment(req)) return res.status(426).send('การติดตั้งจากเครื่องอื่นต้องเปิดผ่าน HTTPS');
  const { ticket } = createInstallTicket(requestClientIp(req));
  return res.redirect(302, `/install/companion.exe?ticket=${encodeURIComponent(ticket)}`);
});

app.get('/install/companion.exe', installNetworkOnly, (req, res) => {
  if (!isLocal(req) && !secureForEnrollment(req)) return res.status(426).send('การติดตั้งจากเครื่องอื่นต้องเปิดผ่าน HTTPS');
  const release = getLatestCompanionRelease();
  if (!release || !fs.existsSync(release.fullPath)) return res.status(404).send('ยังไม่มีไฟล์ Companion สำหรับรุ่นนี้');
  res.set('Cache-Control', 'no-store');
  res.download(release.fullPath, release.name);
});

app.use('/install', installNetworkOnly, express.static(path.join(PUBLIC, 'install')));

function authenticateCompanionToken(providedToken, clientIp) {
  const normalized = String(providedToken || '').trim().toLowerCase();
  const config = db.getConfig() || {};
  const sharedToken = String(config.security?.companionToken || '').toLowerCase();
  if (/^[a-f0-9]{64}$/.test(sharedToken) && /^[a-f0-9]{64}$/.test(normalized)) {
    const provided = Buffer.from(normalized);
    const expected = Buffer.from(sharedToken);
    if (provided.length === expected.length && crypto.timingSafeEqual(provided, expected)) return { valid: true, deviceId: '', deviceName: '' };
  }
  if (/^[a-f0-9]{64}$/.test(normalized)) {
    const tokenHash = crypto.createHash('sha256').update(normalized).digest();
    for (const device of companionDeviceRecords(config)) {
      if (device.revokedAt || !/^[a-f0-9]{64}$/i.test(String(device.tokenHash || ''))) continue;
      const expectedHash = Buffer.from(String(device.tokenHash).toLowerCase(), 'hex');
      if (tokenHash.length === expectedHash.length && crypto.timingSafeEqual(tokenHash, expectedHash)) {
        return { valid: true, deviceId: device.id, deviceName: device.name || '' };
      }
    }
  }
  if (clientIp && config?.security?.allowInsecureEnrollment !== false) {
    const rules = Array.isArray(config?.security?.allowedLanSubnets) ? config.security.allowedLanSubnets : [];
    const isLanAllowed = rules.some(rule => ipMatchesRule(clientIp, rule));
    if (isLanAllowed) {
      return { valid: true, deviceId: 'lan-' + clientIp, deviceName: 'Workstation ' + clientIp };
    }
  }
  return { valid: false };
}

app.use('/api', (req, res, next) => {
  // Patient lookup results must always reflect the current database response,
  // never a cached empty result from an earlier search attempt.
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  const config = db.getConfig();
  if (!config) return res.status(503).json({ success: false, error: 'ยังไม่ได้ตั้งค่าระบบ กรุณาเปิดหน้า Setup บนเครื่อง Server' });
  if (!isAllowed(req, config)) {
    audit.record({ requestId: req.requestId, action: 'API_ACCESS_DENIED', clientIp: requestClientIp(req), outcome: 'denied' });
    return res.status(403).json({ success: false, error: 'เครื่องนี้ไม่ได้อยู่ในวงเครือข่ายที่อนุญาต' });
  }
  // These endpoints carry Companion's short-lived HOSxP session heartbeat, report lock state, or submit feedback.
  if (req.path.endsWith('/sync-patient') || req.path.endsWith('/sync-stream') || req.path.endsWith('/notify-patient') || req.path.endsWith('/pair-device') || req.path.endsWith('/version') || req.path.endsWith('/auth/login') || req.path.endsWith('/auth/logout') || req.path.endsWith('/feedback')) return next();
  const clientIp = requestClientIp(req);
  const resolved = resolveSessionKeyForRequest(req, companionSessions, req.app.get('activePatients'));
  const companion = resolved.key ? companionSessions.get(resolved.key) : null;
  if (companion?.active && Date.now() - companion.timestamp <= COMPANION_SESSION_TTL_MS) {
    const replacedManual = clearManualSession(req, res);
    if (replacedManual) audit.record({ requestId: req.requestId, action: 'HOSXP_MANUAL_SESSION_REPLACED_BY_COMPANION', actor: replacedManual.user, workstation: companion.computer, clientIp, outcome: 'success' });
    req.assistantSession = { ...companion, authType: 'companion' };
    return next();
  }
  const manual = getManualSession(req, true);
  if (manual) {
    req.assistantSession = { user: manual.user, displayName: manual.displayName, authType: 'manual' };
    return next();
  }
  const companionToken = String(req.get('x-companion-token') || '').trim();
  if (companionToken) {
    const auth = authenticateCompanionToken(companionToken, clientIp);
    if (auth.valid) {
      req.assistantSession = {
        user: companion?.user || auth.deviceName || 'companion',
        computer: companion?.computer || auth.deviceName || '',
        authType: 'companion-token'
      };
      return next();
    }
  }
  if (!companion || !companion.active || Date.now() - companion.timestamp > COMPANION_SESSION_TTL_MS) {
    audit.record({ requestId: req.requestId, action: 'API_SESSION_REQUIRED', clientIp: requestClientIp(req), outcome: 'denied' });
    return res.status(423).json({ success: false, locked: true, error: 'ต้องเปิดและเข้าสู่ระบบ HOSxP พร้อม Companion ก่อนใช้งาน' });
  }
  req.assistantSession = { ...companion, authType: 'companion' };
  next();
});

// All clinical endpoints are owned by this product; no Paperless or Writer routes are mounted.
const assistantApi = require('./routes/assistant');
app.set('companionSessions', companionSessions);
app.set('activePatients', assistantApi.activePatients);
app.set('manualSessions', manualSessions);
app.set('getManualSession', getManualSession);
app.set('clearManualSession', clearManualSession);
app.set('setSessionCookie', setSessionCookie);
app.set('requestClientIp', requestClientIp);
app.set('requestIsSecure', requestIsSecure);
app.set('sanitizeDeviceId', sanitizeDeviceId);
app.set('getPairedDeviceId', getPairedDeviceId);
app.set('resolveSessionKeyForRequest', resolveSessionKeyForRequest);
app.set('persistConfig', persistConfig);
app.set('companionDeviceRecords', companionDeviceRecords);
app.set('productVersion', PRODUCT_VERSION);
app.set('productBuild', PRODUCT_BUILD);
app.set('companionToken', () => db.getConfig()?.security?.companionToken || '');
app.set('authenticateCompanionToken', authenticateCompanionToken);
app.use('/api/assistant', assistantApi);
app.use('/api', assistantApi);

app.use('/assistant', express.static(path.join(PUBLIC, 'assistant')));
app.get('/assistant', (req, res) => res.sendFile(path.join(PUBLIC, 'assistant', 'index.html')));
app.get('/', (req, res) => res.redirect('/assistant/'));
app.use(express.static(PUBLIC));
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

let httpServer;
function startServer(port) {
  httpServer = app.listen(port, '0.0.0.0', () => {
    console.log(`[Doctor Assistant v${PRODUCT_VERSION} build ${PRODUCT_BUILD}] listening on port ${port}`);
    console.log(`Setup: http://localhost:${port}/setup (local Server only)`);
  });
}
const config = db.getConfig();
startServer(Number(config?.port) || Number(process.env.PORT) || 3030);