'use strict';

const fs = require('fs');
const crypto = require('crypto');
const db = require('../db');
const audit = require('../audit-log');

const companionSessions = new Map();
const manualSessions = new Map();
const setupAdminSessions = new Map();
const enrollmentCodes = new Map();
const enrollmentAttempts = new Map();
const ENROLLMENT_TTL_MS = 30 * 60 * 1000;
const COMPANION_SESSION_TTL_MS = 35000;
const DEVICE_ID_RE = /^[a-zA-Z0-9._-]{4,100}$/;
const AVAILABLE_FONTS = Object.freeze([
  'Sarabun',
  'Google Sans',
  'Noto Sans Thai',
  'Prompt',
  'IBM Plex Sans Thai',
  'Kanit'
]);

function normalizeUiConfig(raw = {}, fallback = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const prev = fallback && typeof fallback === 'object' ? fallback : {};
  const pickFont = (val) => {
    const trimmed = String(val || '').trim();
    return AVAILABLE_FONTS.includes(trimmed) ? trimmed : '';
  };
  const defaultFont = pickFont(src.defaultFont) || pickFont(prev.defaultFont) || 'Sarabun';
  const clamp = (val, prevVal, def, min, max) => {
    if (val !== '' && val !== null && val !== undefined) {
      const n = Number(val);
      if (Number.isFinite(n)) return Math.min(Math.max(Math.round(n), min), max);
    }
    if (prevVal !== '' && prevVal !== null && prevVal !== undefined) {
      const p = Number(prevVal);
      if (Number.isFinite(p)) return Math.min(Math.max(Math.round(p), min), max);
    }
    return def;
  };
  return {
    defaultFont,
    defaultFontScale: clamp(src.defaultFontScale, prev.defaultFontScale, 100, 85, 130),
    defaultWindowWidth: clamp(src.defaultWindowWidth, prev.defaultWindowWidth, 480, 360, 960),
    defaultWindowHeight: clamp(src.defaultWindowHeight, prev.defaultWindowHeight, 900, 560, 1200),
    fitScreenHeight: src.fitScreenHeight !== undefined
      ? Boolean(src.fitScreenHeight)
      : (prev.fitScreenHeight !== undefined ? Boolean(prev.fitScreenHeight) : true)
  };
}

function cleanIp(value) {
  let ip = String(value || '').split(',')[0].trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip === '::1' ? '127.0.0.1' : ip;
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

function companionDeviceRecords(config = db.getConfig()) {
  return Array.isArray(config?.security?.companionDevices) ? config.security.companionDevices : [];
}

function authenticateCompanionToken(providedToken, clientIp) {
  const normalized = String(providedToken || '').trim().toLowerCase();
  const config = db.getConfig() || {};
  const sharedToken = String(config.security?.companionToken || '').toLowerCase();
  if (/^[a-f0-9]{64}$/.test(sharedToken) && /^[a-f0-9]{64}$/.test(normalized)) {
    const provided = Buffer.from(normalized);
    const expected = Buffer.from(sharedToken);
    if (provided.length === expected.length && crypto.timingSafeEqual(provided, expected)) {
      return { valid: true, deviceId: '', deviceName: '' };
    }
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
    if (rules.some(rule => ipMatchesRule(clientIp, rule))) {
      return { valid: true, deviceId: 'lan-' + clientIp, deviceName: 'Workstation ' + clientIp };
    }
  }
  return { valid: false };
}

function sendNetworkDeniedHtml(res, clientIp, rules, { icon = '🔒', showAdminHint = false } = {}) {
  const subnetHint = clientIp.split('.').slice(0, 3).join('.') + '.';
  return res.status(403).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>เครือข่ายนี้ไม่ได้รับอนุญาต</title>
<style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;}
.card{max-width:540px;margin:20px;background:#fff;padding:32px;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,0.08);text-align:center;}
h2{color:#0f2738;margin-top:0;}p{color:#64748b;line-height:1.6;font-size:14.5px;}
.ip-box{background:#f1f5f9;border:1px solid #cbd5e1;padding:12px;border-radius:8px;margin:16px 0;font-size:16px;color:#0f766e;font-weight:700;}
.rules-box{background:#fefce8;border:1px solid #fef08a;padding:10px;border-radius:8px;font-size:13px;color:#854d0e;word-break:break-all;}
</style></head><body><div class="card">
<h2>${icon} เครือข่ายนี้ไม่ได้รับอนุญาต</h2>
<p>เซิร์ฟเวอร์ตรวจพบว่าเครื่องของคุณเชื่อมต่อมาจาก IP:</p>
<div class="ip-box">${clientIp}</div>
<p>วงเครือข่ายที่อนุญาตในระบบขณะนี้:</p>
<div class="rules-box">${rules}</div>
${showAdminHint ? `<p style="margin-top:16px;font-size:13px;color:#64748b;">หากต้องการให้เครื่องนี้เปิดใช้งานได้ ให้แอดมินเปิดหน้า Setup เพื่อเพิ่มวง <b>${subnetHint}</b> (หรือ IP ด้านบน) ลงในช่อง "วงเครือข่ายที่อนุญาต" แล้วกดบันทึก</p>` : ''}
</div></body></html>`);
}

function localSetupOnly(req, res, next) {
  if (isLocal(req) && !req.get('x-forwarded-for')) return next();
  if (process.env.ALLOW_REMOTE_SETUP === 'true') return next();

  const config = db.getConfig();
  if (!config) return next();

  if (!isAllowed(req, config)) {
    const clientIp = requestClientIp(req);
    const rules = Array.isArray(config?.security?.allowedLanSubnets) ? config.security.allowedLanSubnets.join(', ') : 'ไม่มี';
    if (req.accepts('html') && !(req.originalUrl || '').startsWith('/api/')) {
      return sendNetworkDeniedHtml(res, clientIp, rules, { icon: '🔒' });
    }
    return res.status(403).json({ success: false, error: 'เครือข่ายนี้ไม่ได้รับอนุญาต' });
  }

  const fullUrl = req.originalUrl || req.url || '';
  const isSetupAssetOrAuth = fullUrl.startsWith('/setup') || fullUrl.startsWith('/api/setup/auth') || fullUrl === '/api/setup/status' || fullUrl.includes('.') || req.path === '/' || req.path === '/index.html';
  if (isSetupAssetOrAuth) return next();

  const adminSession = getSetupAdminSession(req);
  if (adminSession) return next();

  return res.status(401).json({
    success: false,
    requireLogin: true,
    error: 'กรุณาเข้าสู่ระบบด้วยสิทธิ์ HOSxP Administrator ก่อนเข้าจัดการระบบ'
  });
}

function installNetworkOnly(req, res, next) {
  const config = db.getConfig();
  if (!config) return res.status(503).send('Server ยังไม่ได้ตั้งค่า');
  if (!isAllowed(req, config)) {
    const clientIp = requestClientIp(req);
    const rules = Array.isArray(config?.security?.allowedLanSubnets) ? config.security.allowedLanSubnets.join(', ') : 'ไม่มี';
    if (req.accepts('html')) {
      return sendNetworkDeniedHtml(res, clientIp, rules, { icon: '🚫', showAdminHint: true });
    }
    return res.status(403).send(`เครือข่ายนี้ไม่ได้รับอนุญาต (IP เครื่องของคุณที่เซิร์ฟเวอร์ตรวจพบคือ: ${clientIp})`);
  }
  return next();
}

function apiAccessGate(req, res, next) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  const config = db.getConfig();
  if (!config) return res.status(503).json({ success: false, error: 'ยังไม่ได้ตั้งค่าระบบ กรุณาเปิดหน้า Setup บนเครื่อง Server' });
  if (!isAllowed(req, config)) {
    audit.record({ requestId: req.requestId, action: 'API_ACCESS_DENIED', clientIp: requestClientIp(req), outcome: 'denied' });
    return res.status(403).json({ success: false, error: 'เครื่องนี้ไม่ได้อยู่ในวงเครือข่ายที่อนุญาต' });
  }
  if (
    req.path.endsWith('/sync-patient') ||
    req.path.endsWith('/sync-stream') ||
    req.path.endsWith('/notify-patient') ||
    req.path.endsWith('/pair-device') ||
    req.path.endsWith('/ui-config') ||
    req.path.endsWith('/ai/status') ||
    req.path.endsWith('/version') ||
    req.path.endsWith('/auth/login') ||
    req.path.endsWith('/auth/logout') ||
    req.path.endsWith('/feedback')
  ) {
    return next();
  }
  const clientIp = requestClientIp(req);
  const resolved = resolveSessionKeyForRequest(req, companionSessions, req.app?.get('activePatients'));
  const companion = resolved.key ? companionSessions.get(resolved.key) : null;
  if (companion?.active && Date.now() - companion.timestamp <= COMPANION_SESSION_TTL_MS) {
    const replacedManual = clearManualSession(req, res);
    if (replacedManual) {
      audit.record({
        requestId: req.requestId,
        action: 'HOSXP_MANUAL_SESSION_REPLACED_BY_COMPANION',
        actor: replacedManual.user,
        workstation: companion.computer,
        clientIp,
        outcome: 'success'
      });
    }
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
  audit.record({ requestId: req.requestId, action: 'API_SESSION_REQUIRED', clientIp, outcome: 'denied' });
  return res.status(423).json({ success: false, locked: true, error: 'ต้องเปิดและเข้าสู่ระบบ HOSxP พร้อม Companion ก่อนใช้งาน' });
}

module.exports = {
  companionSessions,
  manualSessions,
  setupAdminSessions,
  enrollmentCodes,
  enrollmentAttempts,
  COMPANION_SESSION_TTL_MS,
  AVAILABLE_FONTS,
  normalizeUiConfig,
  cleanIp,
  isLocal,
  requestClientIp,
  requestIsSecure,
  sanitizeDeviceId,
  getPairedDeviceId,
  resolveSessionKeyForRequest,
  normalizeSubnetRule,
  ipMatchesRule,
  isAllowed,
  getManualSession,
  setSessionCookie,
  clearManualSession,
  getSetupAdminSession,
  persistConfig,
  enrollmentHash,
  createInstallTicket,
  secureForEnrollment,
  companionDeviceRecords,
  authenticateCompanionToken,
  localSetupOnly,
  installNetworkOnly,
  apiAccessGate
};
