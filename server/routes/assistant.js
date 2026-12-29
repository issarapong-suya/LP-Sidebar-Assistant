'use strict';

const crypto = require('crypto');
const express = require('express');
const { getPool, getConfig } = require('../db');
const auditLog = require('../audit-log');
const {
  companionSessions,
  manualSessions,
  COMPANION_SESSION_TTL_MS,
  AVAILABLE_FONTS,
  normalizeUiConfig,
  requestClientIp,
  requestIsSecure,
  sanitizeDeviceId,
  getPairedDeviceId,
  resolveSessionKeyForRequest,
  persistConfig,
  getManualSession,
  clearManualSession,
  setSessionCookie,
  authenticateCompanionToken
} = require('../middleware/auth');
const { thaiDate, buildVisitPayload } = require('../services/clinical-engine');
const { submitFeedback } = require('../services/feedback');

const router = express.Router();
const activePatients = new Map();
const sseClients = new Map();
const unpairedSseClients = new Map();
const autoRegisteredDevices = new Set();
router.activePatients = activePatients;
const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const recentCompanionSearchAudits = new Map();
const COMPANION_SEARCH_AUDIT_TTL_MS = 60 * 1000;

function audit(req, action, patient = {}) {
  const session = req.assistantSession || {};
  return auditLog.record({
    requestId: req.requestId,
    action,
    actor: session.user || '',
    workstation: session.computer || req.get('x-workstation') || '',
    clientIp: requestClientIp(req),
    resourceType: patient.vn ? 'visit' : patient.hn ? 'patient' : '',
    resourceRef: patient.vn || patient.hn || '',
    outcome: 'success'
  });
}

function capLimit(value, fallback = 10) {
  return Math.min(Math.max(parseInt(value, 10) || fallback, 1), 100);
}

function loginRateState(ip, now = Date.now()) {
  let state = loginAttempts.get(ip);
  if (!state || now - state.windowStartedAt >= LOGIN_WINDOW_MS) {
    state = { failures: 0, windowStartedAt: now, blockedUntil: 0 };
    loginAttempts.set(ip, state);
  }
  return state;
}

router.get('/ui-config', (req, res) => {
  const ui = normalizeUiConfig(getConfig()?.ui);
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.json({
    ...ui,
    availableFonts: [...AVAILABLE_FONTS]
  });
});

router.post('/auth/login', async (req, res) => {
  const ip = requestClientIp(req);
  const state = loginRateState(ip);
  if (state.blockedUntil > Date.now()) {
    auditLog.record({ requestId: req.requestId, action: 'HOSXP_MANUAL_LOGIN_RATE_LIMITED', clientIp: ip, outcome: 'denied' });
    return res.status(429).json({ success: false, error: 'ลองเข้าสู่ระบบหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่' });
  }

  const config = getConfig();
  const allowInsecure = config?.security?.allowInsecureEnrollment !== false;
  const isLocalClient = ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
  if (!allowInsecure && !requestIsSecure(req) && !isLocalClient) {
    return res.status(426).json({ success: false, error: 'การเข้าสู่ระบบจากเครื่องอื่นต้องใช้ HTTPS เพื่อปกป้องรหัสผ่าน' });
  }

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!username || !password || username.length > 250 || password.length > 250) {
    return res.status(400).json({ success: false, error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
  }

  try {
    const db = getPool();
    const [rows] = await db.execute(`
      SELECT loginname, name, account_disable 
      FROM opduser 
      WHERE LOWER(loginname) = LOWER(?) 
        AND (
          (passweb IS NOT NULL AND passweb != '' AND LOWER(passweb) = LOWER(MD5(?)))
          OR (password IS NOT NULL AND password != '' AND (LOWER(password) = LOWER(MD5(?)) OR password = ?))
        )
      LIMIT 1
    `, [username, password, password, password]);
    const account = rows[0];
    const disabled = account && ['Y', '1'].includes(String(account.account_disable || '').trim().toUpperCase());
    if (!account || disabled) {
      state.failures += 1;
      if (state.failures >= LOGIN_MAX_FAILURES) state.blockedUntil = Date.now() + LOGIN_WINDOW_MS;
      auditLog.record({ requestId: req.requestId, action: 'HOSXP_MANUAL_LOGIN_FAILED', clientIp: ip, outcome: 'denied' });
      return res.status(401).json({ success: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง หรือบัญชีถูกระงับ' });
    }

    state.failures = 0;
    state.blockedUntil = 0;
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    manualSessions.set(token, {
      user: String(account.loginname),
      displayName: String(account.name || account.loginname),
      createdAt: now,
      lastActivity: now
    });
    setSessionCookie(res, token, req);
    auditLog.record({ requestId: req.requestId, action: 'HOSXP_MANUAL_LOGIN', actor: String(account.loginname), clientIp: ip, outcome: 'success' });
    return res.json({ success: true, user: String(account.loginname), displayName: String(account.name || account.loginname) });
  } catch (_) {
    auditLog.record({ requestId: req.requestId, action: 'HOSXP_MANUAL_LOGIN_ERROR', clientIp: ip, outcome: 'error' });
    return res.status(503).json({ success: false, error: 'ตรวจสอบบัญชีไม่ได้ กรุณาตรวจการเชื่อมต่อฐานข้อมูลหรือสิทธิ์อ่านตาราง opduser' });
  }
});

router.post('/auth/logout', (req, res) => {
  const session = clearManualSession(req, res);
  if (session) auditLog.record({ requestId: req.requestId, action: 'HOSXP_MANUAL_LOGOUT', actor: session.user, clientIp: requestClientIp(req), outcome: 'success' });
  res.json({ success: true });
});

function buildSyncPayloadForDeviceKey(deviceKey) {
  const state = deviceKey ? activePatients.get(deviceKey) : null;
  const now = Date.now();
  const alive = Boolean(state && state.session_active && now - state.timestamp < COMPANION_SESSION_TTL_MS);
  const uacBlocked = Boolean(!alive && state && state.uac_blocked && now - state.timestamp < COMPANION_SESSION_TTL_MS);
  return {
    vn: alive ? state.vn || null : null,
    hn: alive ? state.hn || null : null,
    user: alive ? state.user || '' : '',
    live_diag: alive ? state.live_diag || '' : '',
    last_click_id: state?.last_click_id || 0,
    last_click_vn: state?.last_click_vn || '',
    isLive: !!(alive && state.vn),
    sessionActive: !!alive,
    needsPairing: false,
    uacBlocked,
    deviceId: deviceKey || '',
    authMode: alive ? 'companion' : '',
    timestamp: now
  };
}

function buildSyncPayloadForRequest(req, res = null) {
  const ip = requestClientIp(req);
  const resolved = resolveSessionKeyForRequest(req, companionSessions, activePatients);

  if (resolved.ambiguous) {
    const manual = getManualSession(req, false);
    if (manual) {
      return {
        vn: null,
        hn: null,
        user: manual.displayName || manual.user,
        live_diag: '',
        last_click_id: 0,
        last_click_vn: '',
        isLive: false,
        sessionActive: true,
        needsPairing: false,
        uacBlocked: false,
        deviceId: '',
        authMode: 'manual',
        timestamp: Date.now()
      };
    }
    return {
      vn: null,
      hn: null,
      user: '',
      live_diag: '',
      last_click_id: 0,
      last_click_vn: '',
      isLive: false,
      sessionActive: false,
      needsPairing: true,
      uacBlocked: false,
      deviceId: '',
      authMode: '',
      timestamp: Date.now()
    };
  }

  const deviceKey = resolved.key || '';
  const state = deviceKey ? activePatients.get(deviceKey) : null;
  const now = Date.now();
  const alive = Boolean(state && state.session_active && now - state.timestamp < COMPANION_SESSION_TTL_MS);
  const uacBlocked = Boolean(!alive && state && state.uac_blocked && now - state.timestamp < COMPANION_SESSION_TTL_MS);
  let manual = null;
  if (alive) {
    manual = clearManualSession(req, res && !res.headersSent ? res : null);
    if (manual) {
      auditLog.record({
        requestId: req.requestId,
        action: 'HOSXP_MANUAL_SESSION_REPLACED_BY_COMPANION',
        actor: manual.user,
        workstation: state.computer,
        clientIp: ip,
        outcome: 'success'
      });
    }
  } else {
    manual = getManualSession(req, false);
  }
  if (manual && !alive) {
    return {
      vn: null,
      hn: null,
      user: manual.displayName || manual.user,
      live_diag: '',
      last_click_id: 0,
      last_click_vn: '',
      isLive: false,
      sessionActive: true,
      needsPairing: false,
      uacBlocked: false,
      deviceId: deviceKey,
      authMode: 'manual',
      timestamp: now
    };
  }
  return {
    vn: alive ? state.vn || null : null,
    hn: alive ? state.hn || null : null,
    user: alive ? state.user || '' : '',
    live_diag: alive ? state.live_diag || '' : '',
    last_click_id: state?.last_click_id || 0,
    last_click_vn: state?.last_click_vn || '',
    isLive: !!(alive && state.vn),
    sessionActive: !!alive,
    needsPairing: false,
    uacBlocked,
    deviceId: deviceKey,
    authMode: alive ? 'companion' : '',
    timestamp: now
  };
}

function sendSseSync(res, payload) {
  try {
    res.write(`event: sync\ndata: ${JSON.stringify(payload)}\n\n`);
    if (typeof res.flush === 'function') res.flush();
  } catch (_) {
    // Client disconnected; cleanup will run on 'close'.
  }
}

function pushSyncForDevice(deviceKey, ip) {
  const pairedSet = sseClients.get(deviceKey);
  if (pairedSet && pairedSet.size > 0) {
    for (const clientRes of pairedSet) {
      if (clientRes.writableEnded || clientRes.destroyed) continue;
      const payload = clientRes.req
        ? buildSyncPayloadForRequest(clientRes.req, null)
        : buildSyncPayloadForDeviceKey(deviceKey);
      sendSseSync(clientRes, payload);
    }
  }
  const unpairedSet = unpairedSseClients.get(ip);
  if (unpairedSet && unpairedSet.size > 0) {
    for (const clientRes of unpairedSet) {
      if (clientRes.writableEnded || clientRes.destroyed) continue;
      if (!clientRes.req) continue;
      const payload = buildSyncPayloadForRequest(clientRes.req, null);
      sendSseSync(clientRes, payload);
    }
  }
}

function maybeAutoRegisterDevice(req, { deviceKey, computerName, clientIp: ip, localIp }) {
  if (!deviceKey || autoRegisteredDevices.has(deviceKey)) return;
  const config = getConfig();
  if (!config || config.security?.allowInsecureEnrollment === false) return;
  config.security = config.security || {};
  const devices = Array.isArray(config.security.companionDevices) ? config.security.companionDevices : [];
  config.security.companionDevices = devices;
  const resolvedLocalIp = localIp || ip;
  const existing = devices.find(d =>
    d.id === deviceKey ||
    (!d.revokedAt && d.name === computerName && (d.localIp || '') === resolvedLocalIp)
  );
  if (existing) {
    autoRegisteredDevices.add(deviceKey);
    return;
  }
  devices.push({
    id: deviceKey,
    name: computerName.slice(0, 100),
    clientIp: ip,
    localIp: resolvedLocalIp,
    tokenHash: '',
    createdAt: new Date().toISOString(),
    revokedAt: null,
    autoRegistered: true
  });
  try {
    persistConfig(config);
    autoRegisteredDevices.add(deviceKey);
    auditLog.record({
      requestId: req.requestId,
      action: 'COMPANION_DEVICE_AUTO_REGISTERED',
      actor: computerName,
      workstation: computerName,
      clientIp: ip,
      outcome: 'success'
    });
  } catch (err) {
    console.warn('[assistant] auto-register device failed:', err.code || err.message || 'error');
  }
}

router.get('/sync-patient', (req, res) => {
  res.json(buildSyncPayloadForRequest(req, res));
});

router.get('/sync-stream', (req, res) => {
  const ip = requestClientIp(req);
  const pairedId = getPairedDeviceId(req);
  const initialPayload = buildSyncPayloadForRequest(req, res);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const bucketMap = pairedId ? sseClients : unpairedSseClients;
  const bucketKey = pairedId || ip;
  if (!bucketMap.has(bucketKey)) bucketMap.set(bucketKey, new Set());
  bucketMap.get(bucketKey).add(res);

  sendSseSync(res, initialPayload);

  const keepaliveTimer = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(': keepalive\n\n');
      if (typeof res.flush === 'function') res.flush();
    } catch (_) {}
  }, 20000);
  if (typeof keepaliveTimer.unref === 'function') keepaliveTimer.unref();

  const cleanup = () => {
    clearInterval(keepaliveTimer);
    const set = bucketMap.get(bucketKey);
    if (set) {
      set.delete(res);
      if (set.size === 0) bucketMap.delete(bucketKey);
    }
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
});

router.post('/notify-patient', express.json({ limit: '32kb' }), (req, res) => {
  const body = req.body || {};
  const ip = requestClientIp(req);
  const providedToken = String(req.get('x-companion-token') || '');
  const companionAuth = authenticateCompanionToken(providedToken, ip);
  if (!companionAuth.valid) {
    auditLog.record({ requestId: req.requestId, action: 'COMPANION_HEARTBEAT_REJECTED', clientIp: ip, outcome: 'denied' });
    return res.status(401).json({ success: false, error: 'Companion ไม่ได้รับอนุญาต' });
  }
  const authDeviceId = String(companionAuth.deviceId || '').trim();
  const hasEnrolledDeviceId = Boolean(authDeviceId && !authDeviceId.startsWith('lan-'));
  const bodyDeviceId = sanitizeDeviceId(body.device_id || body.deviceId || req.get('x-device-id'));
  const reportedComputer = String(body.computer || '').trim();
  const localIp = String(body.ip || body.localIp || '').trim();
  const computerName = reportedComputer
    || (hasEnrolledDeviceId ? companionAuth.deviceName : '')
    || ('Workstation ' + (localIp || ip));
  const fallbackSlug = `dev-${computerName}-${localIp || ip}`.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100);
  const deviceKey = hasEnrolledDeviceId ? authDeviceId : (bodyDeviceId || fallbackSlug);

  const sessionActive = body.session_active === true && Boolean(String(body.user || '').trim());
  const previous = activePatients.get(deviceKey) || {};
  const isClick = body.trigger === 'click' || body.click_id;
  const newVn = sessionActive ? String(body.vn || '') : '';
  const newHn = sessionActive ? String(body.hn || '') : '';
  const patientChanged = (previous.vn || '') !== newVn || (previous.hn || '') !== newHn;

  let liveDiag = '';
  if (patientChanged || body.live_diag !== undefined) {
    liveDiag = String(body.live_diag || '');
  } else {
    liveDiag = String(previous.live_diag || '');
  }

  const state = {
    vn: newVn, hn: newHn, user: sessionActive ? String(body.user || '').slice(0, 100) : '',
    live_diag: liveDiag,
    computer: computerName.slice(0, 100),
    device_id: deviceKey,
    client_ip: ip,
    local_ip: localIp,
    uac_blocked: Boolean(body.uac_blocked),
    session_active: sessionActive,
    last_click_id: Number(body.click_id) || (isClick ? Date.now() : previous.last_click_id || 0),
    last_click_vn: isClick ? String(body.vn || '') : previous.last_click_vn || '',
    timestamp: Date.now()
  };
  const sessionChanged = Boolean(previous.session_active) !== sessionActive || (sessionActive && previous.user !== state.user);
  activePatients.set(deviceKey, state);
  if (sessionActive) {
    companionSessions.set(deviceKey, {
      active: true, user: state.user, computer: state.computer,
      deviceId: deviceKey, clientIp: ip, localIp, timestamp: state.timestamp
    });
  } else {
    companionSessions.delete(deviceKey);
  }
  maybeAutoRegisterDevice(req, { deviceKey, computerName: state.computer, clientIp: ip, localIp });
  pushSyncForDevice(deviceKey, ip);
  if (sessionChanged) {
    auditLog.record({
      requestId: req.requestId,
      action: sessionActive ? 'HOSXP_SESSION_STARTED' : 'HOSXP_SESSION_ENDED',
      actor: state.user || previous.user,
      workstation: state.computer,
      clientIp: ip,
      outcome: 'success'
    });
  }
  if (patientChanged && (previous.vn || previous.hn || state.vn || state.hn)) {
    auditLog.record({
      requestId: req.requestId,
      action: state.vn || state.hn ? 'PATIENT_CONTEXT_SELECTED' : 'PATIENT_CONTEXT_CLEARED',
      actor: state.user || previous.user,
      workstation: state.computer || previous.computer,
      clientIp: ip,
      resourceType: state.vn || previous.vn ? 'visit' : 'patient',
      resourceRef: state.vn || previous.vn || state.hn || previous.hn,
      outcome: 'success'
    });
  }
  res.json({ success: true, deviceId: deviceKey, vn: state.vn, timestamp: state.timestamp, last_click_id: state.last_click_id });
});

router.get('/visit-data/:vn', async (req, res) => {
  const vn = String(req.params.vn || '');
  if (!/^\d+$/.test(vn)) return res.status(400).json({ success: false, error: 'รูปแบบ VN ไม่ถูกต้อง' });
  try {
    const result = await buildVisitPayload(getPool(), vn, getConfig());
    if (!result) return res.status(404).json({ success: false, error: 'ไม่พบ Visit ใน HOSxP' });
    if (!audit(req, 'ASSISTANT_VISIT', { hn: result.hn, vn })) {
      return res.status(503).json({ success: false, error: 'ระบบบันทึก audit ไม่พร้อม จึงระงับการส่งข้อมูลผู้ป่วยชั่วคราว' });
    }
    res.json(result.payload);
  } catch (error) {
    auditLog.record({
      requestId: req.requestId, action: 'ASSISTANT_VISIT',
      actor: req.assistantSession?.user, workstation: req.assistantSession?.computer,
      clientIp: requestClientIp(req), resourceType: 'visit', resourceRef: vn, outcome: 'error'
    });
    console.error('[assistant] visit-data failed:', error.code || error.name || 'error');
    res.status(500).json({ success: false, error: 'อ่านข้อมูล Visit ไม่สำเร็จ ตรวจสอบ schema และสิทธิ์ฐานข้อมูล HOSxP' });
  }
});

router.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const limit = capLimit(req.query.limit, 15);
  if (!q) return res.status(400).json({ success: false, error: 'กรุณาระบุคำค้นหา', results: [] });
  try {
    const db = getPool();
    let rows;
    if (/^\d{12}$/.test(q)) {
      [rows] = await db.execute(`SELECT o.vn,o.hn,o.an,o.vstdate,p.cid,CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname) AS patient_name,
        TIMESTAMPDIFF(YEAR,p.birthday,CURDATE()) AS age,p.sex FROM ovst o LEFT JOIN patient p ON p.hn=o.hn WHERE o.vn=? LIMIT ?`, [q, limit]);
    } else if (/^\d{9}$/.test(q)) {
      [rows] = await db.execute(`SELECT o.vn,o.hn,o.an,o.vstdate,p.cid,CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname) AS patient_name,
        TIMESTAMPDIFF(YEAR,p.birthday,CURDATE()) AS age,p.sex FROM ovst o LEFT JOIN patient p ON p.hn=o.hn WHERE o.an=? LIMIT ?`, [q, limit]);
      if (!rows.length) {
        const hn = q.padStart(7, '0');
        [rows] = await db.execute(`SELECT p.hn,p.cid,CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname) AS patient_name,
          TIMESTAMPDIFF(YEAR,p.birthday,CURDATE()) AS age,p.sex,
          (SELECT o.vn FROM ovst o WHERE o.hn=p.hn ORDER BY o.vstdate DESC,o.vsttime DESC LIMIT 1) AS vn,
          (SELECT MAX(o.vstdate) FROM ovst o WHERE o.hn=p.hn) AS vstdate
          FROM patient p WHERE p.hn=? OR p.hn LIKE ? OR p.cid LIKE ? ORDER BY p.hn=? DESC LIMIT ?`, [hn, `${q}%`, `${q}%`, hn, limit]);
      }
    } else if (/^\d+$/.test(q)) {
      const hn = q.padStart(7, '0');
      [rows] = await db.execute(`SELECT p.hn,p.cid,CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname) AS patient_name,
        TIMESTAMPDIFF(YEAR,p.birthday,CURDATE()) AS age,p.sex,
        (SELECT o.vn FROM ovst o WHERE o.hn=p.hn ORDER BY o.vstdate DESC,o.vsttime DESC LIMIT 1) AS vn,
        (SELECT MAX(o.vstdate) FROM ovst o WHERE o.hn=p.hn) AS vstdate
        FROM patient p WHERE p.hn=? OR p.hn LIKE ? OR p.cid LIKE ? ORDER BY p.hn=? DESC LIMIT ?`, [hn, `${q}%`, `${q}%`, hn, limit]);
    } else {
      const terms = q.split(/\s+/).filter(Boolean);
      const firstTerm = terms[0] || q;
      const lastTerm = terms[terms.length - 1] || q;
      const configuredCharset = String(getConfig()?.schema?.searchCharset || 'tis620').toLowerCase();
      const searchCharset = ['tis620', 'utf8mb4'].includes(configuredCharset) ? configuredCharset : 'tis620';
      const searchValue = searchCharset === 'tis620'
        ? 'CONVERT(CONVERT(UNHEX(?) USING utf8mb4) USING tis620)'
        : 'CONVERT(UNHEX(?) USING utf8mb4)';
      const qHex = Buffer.from(q, 'utf8').toString('hex');
      const firstTermHex = Buffer.from(firstTerm, 'utf8').toString('hex');
      const lastTermHex = Buffer.from(lastTerm, 'utf8').toString('hex');
      [rows] = await db.execute(`SELECT p.hn,p.cid,CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname) AS patient_name,
        TIMESTAMPDIFF(YEAR,p.birthday,CURDATE()) AS age,p.sex,
        (SELECT o.vn FROM ovst o WHERE o.hn=p.hn ORDER BY o.vstdate DESC,o.vsttime DESC LIMIT 1) AS vn,
        (SELECT MAX(o.vstdate) FROM ovst o WHERE o.hn=p.hn) AS vstdate
        FROM patient p
        WHERE LOCATE(${searchValue},CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname))>0
          OR LOCATE(${searchValue},CONCAT(IFNULL(p.fname,''),' ',IFNULL(p.lname,'')))>0
          OR LOCATE(${searchValue},IFNULL(p.pname,''))>0
          OR LOCATE(${searchValue},IFNULL(p.fname,''))>0
          OR LOCATE(${searchValue},IFNULL(p.lname,''))>0
          OR (LOCATE(${searchValue},CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname))>0
            AND LOCATE(${searchValue},CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname))>0)
        ORDER BY CASE
          WHEN LOCATE(${searchValue},CONCAT(IFNULL(p.pname,''),p.fname,' ',p.lname))>0 THEN 1
          WHEN LOCATE(${searchValue},IFNULL(p.fname,''))>0
            OR LOCATE(${searchValue},IFNULL(p.lname,''))>0 THEN 2
          ELSE 3 END,
          vstdate DESC
        LIMIT ?`, [qHex, qHex, qHex, qHex, qHex, firstTermHex, lastTermHex, qHex, firstTermHex, lastTermHex, limit]);
    }
    // Throttle repetitive background Companion auto-resolve lookups (every 0.7s per PC)
    // so Audit Log stays readable and keeps real user searches / errors / AI events intact.
    const isCompanionLookup = String(req.get('user-agent') || '').startsWith('OPDCompanion/')
      && Boolean(req.get('x-companion-token'));
    let shouldAuditSearch = true;
    if (isCompanionLookup) {
      const qHash = crypto.createHash('sha256').update(q.toLowerCase()).digest('hex').slice(0, 16);
      const cacheKey = `${requestClientIp(req)}|${req.assistantSession?.computer || ''}|${qHash}`;
      const nowMs = Date.now();
      const lastMs = recentCompanionSearchAudits.get(cacheKey) || 0;
      if (nowMs - lastMs < COMPANION_SEARCH_AUDIT_TTL_MS) {
        shouldAuditSearch = false;
      } else {
        recentCompanionSearchAudits.set(cacheKey, nowMs);
        if (recentCompanionSearchAudits.size > 500) {
          for (const [k, ts] of recentCompanionSearchAudits) {
            if (nowMs - ts >= COMPANION_SEARCH_AUDIT_TTL_MS) recentCompanionSearchAudits.delete(k);
          }
        }
      }
    }
    if (shouldAuditSearch && !audit(req, 'ASSISTANT_SEARCH')) {
      return res.status(503).json({ success: false, error: 'ระบบบันทึก audit ไม่พร้อม จึงระงับการค้นหาชั่วคราว', results: [] });
    }
    res.json({ success: true, total: rows.length, patient: rows[0] || null, vn: rows[0]?.vn || null, results: rows.map(row => ({ ...row, vstdate_formatted: row.vstdate || '' })) });
  } catch (error) {
    auditLog.record({ requestId: req.requestId, action: 'ASSISTANT_SEARCH', actor: req.assistantSession?.user, workstation: req.assistantSession?.computer, clientIp: requestClientIp(req), outcome: 'error' });
    console.error('[assistant] search failed:', error.code || error.name || 'error');
    res.status(500).json({ success: false, error: 'ค้นหาผู้ป่วยไม่สำเร็จ ตรวจสอบ schema และสิทธิ์ฐานข้อมูล HOSxP', results: [] });
  }
});

router.get('/patient-vitals-history/:hn', async (req, res) => {
  const hn = String(req.params.hn || '');
  const vitalsType = String(req.query.type || '').toLowerCase();
  const filters = {
    bp: '(s.bps>0 OR s.bpd>0 OR s.pulse>0)',
    bw: '(s.bw>0 OR s.height>0 OR s.bmi>0)',
    temperature: 's.temperature>0',
    fbs: 's.fbs>0'
  };
  const valueFilter = filters[vitalsType] || '(s.bps>0 OR s.bpd>0 OR s.pulse>0 OR s.bw>0 OR s.height>0 OR s.bmi>0 OR s.temperature>0 OR s.fbs>0)';
  try {
    const [rows] = await getPool().execute(`SELECT DATE_FORMAT(o.vstdate,'%Y-%m-%d') AS vstdate,o.vsttime,s.bps,s.bpd,s.pulse,s.bw,s.height,s.bmi,s.temperature,s.fbs
      FROM opdscreen s JOIN ovst o ON o.vn=s.vn WHERE o.hn=?
        AND ${valueFilter}
      ORDER BY o.vstdate DESC,o.vsttime DESC LIMIT ${capLimit(req.query.limit)}`, [hn]);
    if (!audit(req, 'PATIENT_VITALS_HISTORY', { hn })) return res.status(503).json({ success: false, error: 'ระบบบันทึก audit ไม่พร้อม', data: [] });
    res.json({ success: true, hn, count: rows.length, data: rows.map(row => ({ ...row, vstdate_thai: thaiDate(row.vstdate) })) });
  } catch (_) {
    auditLog.record({ requestId: req.requestId, action: 'PATIENT_VITALS_HISTORY', actor: req.assistantSession?.user, workstation: req.assistantSession?.computer, clientIp: requestClientIp(req), resourceType: 'patient', resourceRef: hn, outcome: 'error' });
    res.status(500).json({ success: false, error: 'อ่านประวัติสัญญาณชีพไม่สำเร็จ', data: [] });
  }
});

router.get('/patient-lab-history/:hn', async (req, res) => {
  const hn = String(req.params.hn || '');
  const rawType = String(req.query.type || 'cr').toLowerCase().replace(/[^a-z0-9_ -]/g, '').trim();
  const typeAliases = {
    hematocrit: 'hct', hematocrit2: 'hct', haematocrit: 'hct', haematocrit2: 'hct',
    potassium: 'k', sodium: 'na', plt: 'platelet', 'platelet count': 'platelet',
    sgot: 'ast', sgpt: 'alt', creatinine: 'cr', a1c: 'hba1c'
  };
  const type = typeAliases[rawType] || rawType;
  const matches = {
    cr: "((li.lab_items_name LIKE '%Creatinine%' OR li.lab_items_name LIKE '%eGFR%' OR li.lab_items_name LIKE '%ClCr%') AND li.lab_items_name NOT LIKE '%Ratio%' AND li.lab_items_name NOT LIKE '%Albumin%' AND li.lab_items_name NOT LIKE '%Urine%' AND li.lab_items_name NOT LIKE '%UACR%')",
    creatinine: "((li.lab_items_name LIKE '%Creatinine%' OR li.lab_items_name LIKE '%eGFR%' OR li.lab_items_name LIKE '%ClCr%') AND li.lab_items_name NOT LIKE '%Ratio%' AND li.lab_items_name NOT LIKE '%Albumin%' AND li.lab_items_name NOT LIKE '%Urine%' AND li.lab_items_name NOT LIKE '%UACR%')",
    hba1c: "(li.lab_items_name LIKE '%HbA1c%' OR li.lab_items_name LIKE '%A1C%')",
    fbs: "(li.lab_items_name LIKE '%FBS%' OR li.lab_items_name LIKE '%Glucose%' OR li.lab_items_name LIKE '%FPG%')",
    ldl: "(li.lab_items_name LIKE '%LDL%' OR li.lab_items_name LIKE '%Low density%')",
    hct: "(li.lab_items_name LIKE '%Hematocrit%' OR li.lab_items_name LIKE '%Hct%')",
    uacr: "(li.lab_items_name LIKE '%UACR%' OR li.lab_items_name LIKE '%U-ACR%' OR li.lab_items_name LIKE '%Albumin Creatinine Ratio%' OR li.lab_items_name LIKE '%Albumin/Creatinine%' OR li.lab_items_name LIKE '%Albumin:Creatinine%' OR li.lab_items_name LIKE '%Albumin/Cr%' OR li.lab_items_name LIKE '%Alb/Cr%' OR li.lab_items_name LIKE '%Urine ACR%' OR li.lab_items_name LIKE '%Microalbumin%' OR li.lab_items_name LIKE '%Micro Albumin%' OR li.lab_items_name LIKE '%Microalb%' OR li.lab_items_name LIKE '%Urine Albumin%')",
    k: "((li.lab_items_name LIKE '%Potassium%' OR li.lab_items_name='K' OR li.lab_items_name LIKE 'K (%') AND li.lab_items_name NOT LIKE '%gap%')",
    potassium: "((li.lab_items_name LIKE '%Potassium%' OR li.lab_items_name='K' OR li.lab_items_name LIKE 'K (%') AND li.lab_items_name NOT LIKE '%gap%')",
    na: "(li.lab_items_name LIKE '%Sodium%' OR li.lab_items_name='Na' OR li.lab_items_name LIKE 'Na (%')",
    sodium: "(li.lab_items_name LIKE '%Sodium%' OR li.lab_items_name='Na' OR li.lab_items_name LIKE 'Na (%')",
    bun: "li.lab_items_name LIKE '%BUN%'",
    uric: "li.lab_items_name LIKE '%Uric%'",
    ast: "(li.lab_items_name LIKE '%SGOT%' OR li.lab_items_name LIKE '%AST%')",
    alt: "(li.lab_items_name LIKE '%SGPT%' OR li.lab_items_name LIKE '%ALT%')",
    wbc: "(li.lab_items_name LIKE '%WBC%' OR li.lab_items_name LIKE '%White Blood%')",
    platelet: "(li.lab_items_name LIKE '%Platelet%' OR li.lab_items_name LIKE '%Plt%')",
    cbc: "(lh.form_name LIKE '%CBC%' OR li.lab_items_name IN ('WBC','RBC','Hemoglobin','Hb','Hct','Hematocrit','Hematocrit2','Platelet Count','PMN','Lymphocyte','MCV','MCH','MCHC','Monocyte','Eosinophil','Basophil','RDW'))"
  };
  const typeKey = type === 'potassium' ? 'k' : (type === 'sodium' ? 'na' : type);
  const configuredCodes = getConfig()?.schema?.labTrendCodes?.[typeKey] || getConfig()?.schema?.labTrendCodes?.[type];
  const codeList = Array.isArray(configuredCodes) ? configuredCodes.map(code => String(code).trim()).filter(code => /^[A-Za-z0-9._-]{1,30}$/.test(code)).slice(0, 20) : [];
  let where;
  if (codeList.length) {
    // For uACR, combine configured codes with name matching so alternate uACR items are never missed
    where = (type === 'uacr' && matches.uacr)
      ? `(lo.lab_items_code IN (${codeList.map(() => '?').join(',')}) OR ${matches.uacr})`
      : `lo.lab_items_code IN (${codeList.map(() => '?').join(',')})`;
  } else {
    where = matches[type] || 'li.lab_items_name LIKE ?';
  }
  const params = [hn];
  if (codeList.length) params.push(...codeList);
  else if (!matches[type]) params.push(`%${type}%`);
  try {
    let [rows] = await getPool().execute(`SELECT DATE_FORMAT(lh.order_date,'%Y-%m-%d') AS order_date,lh.order_time,lo.lab_items_code,
      li.lab_items_name,li.lab_items_unit,lo.lab_order_result,lo.abnormal_result,lo.critical_result,
      IFNULL(lo.lab_items_normal_value_ref,li.lab_items_normal_value) AS lab_items_normal_value
      FROM lab_order lo JOIN lab_head lh ON lo.lab_order_number=lh.lab_order_number
      LEFT JOIN lab_items li ON li.lab_items_code=lo.lab_items_code WHERE lh.hn=? AND ${where}
      AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
      ORDER BY lh.order_date DESC,lh.order_time DESC LIMIT ${capLimit(req.query.limit)}`, params);
    let fallbackSource = '';
    if (type === 'uacr' && rows.length === 0) {
      // Fallback: show Urine Albumin / Protein (UA) history when quantitative uACR has never been ordered
      const [uaRows] = await getPool().execute(`SELECT DATE_FORMAT(lh.order_date,'%Y-%m-%d') AS order_date,lh.order_time,lo.lab_items_code,
        li.lab_items_name,li.lab_items_unit,lo.lab_order_result,lo.abnormal_result,lo.critical_result,
        IFNULL(lo.lab_items_normal_value_ref,li.lab_items_normal_value) AS lab_items_normal_value
        FROM lab_order lo JOIN lab_head lh ON lo.lab_order_number=lh.lab_order_number
        LEFT JOIN lab_items li ON li.lab_items_code=lo.lab_items_code
        WHERE lh.hn=?
          AND (
            lo.lab_items_code = 100
            OR ((li.lab_items_name LIKE '%Albumin%' OR li.lab_items_name LIKE '%Protein%')
                AND (li.lab_items_name LIKE '%UA%' OR li.lab_items_name LIKE '%Urine%' OR lh.form_name LIKE '%UA%' OR lh.form_name LIKE '%Urine%'))
          )
          AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
        ORDER BY lh.order_date DESC,lh.order_time DESC LIMIT ${capLimit(req.query.limit)}`, [hn]);
      if (uaRows.length > 0) {
        rows = uaRows;
        fallbackSource = 'ua_protein';
      }
    }
    if (!audit(req, 'PATIENT_LAB_HISTORY', { hn })) return res.status(503).json({ success: false, error: 'ระบบบันทึก audit ไม่พร้อม', data: [] });
    res.json({ success: true, hn, itemType: type, fallbackSource, count: rows.length, data: rows.map(row => ({ ...row, order_date_thai: thaiDate(row.order_date) })) });
  } catch (_) {
    auditLog.record({ requestId: req.requestId, action: 'PATIENT_LAB_HISTORY', actor: req.assistantSession?.user, workstation: req.assistantSession?.computer, clientIp: requestClientIp(req), resourceType: 'patient', resourceRef: hn, outcome: 'error' });
    res.status(500).json({ success: false, error: 'อ่านประวัติผลแล็บไม่สำเร็จ', data: [] });
  }
});

router.get('/patient-visits/:hn', async (req, res) => {
  try {
    const [rows] = await getPool().execute(`SELECT o.vn,o.hn,DATE_FORMAT(o.vstdate,'%Y-%m-%d') AS vstdate,o.vsttime,
      IFNULL(k.department,'OPD') AS department_name,IFNULL(o.diag_text,'') AS diag_text,IFNULL(d.name,'') AS doctor_name,IFNULL(s.cc,'') AS cc
      FROM ovst o LEFT JOIN kskdepartment k ON o.main_dep=k.depcode LEFT JOIN doctor d ON o.doctor=d.code
      LEFT JOIN opdscreen s ON o.vn=s.vn WHERE o.hn=? ORDER BY o.vstdate DESC,o.vsttime DESC,o.vn DESC LIMIT ${capLimit(req.query.limit, 12)}`,
    [String(req.params.hn)]);
    if (!audit(req, 'PATIENT_VISIT_HISTORY', { hn: req.params.hn })) return res.status(503).json({ success: false, error: 'ระบบบันทึก audit ไม่พร้อม', visits: [] });
    res.json({ success: true, hn: req.params.hn, count: rows.length, visits: rows.map(row => ({ ...row, vstdate_thai: thaiDate(row.vstdate) })) });
  } catch (_) {
    auditLog.record({ requestId: req.requestId, action: 'PATIENT_VISIT_HISTORY', actor: req.assistantSession?.user, workstation: req.assistantSession?.computer, clientIp: requestClientIp(req), resourceType: 'patient', resourceRef: req.params.hn, outcome: 'error' });
    res.status(500).json({ success: false, error: 'อ่านรายการ Visit ไม่สำเร็จ', visits: [] });
  }
});

router.post('/feedback', express.json({ limit: '64kb' }), async (req, res) => {
  const ip = requestClientIp(req);
  const body = req.body || {};
  const config = getConfig();

  const message = String(body.message || '').trim();
  if (!message) {
    return res.status(400).json({ success: false, error: 'กรุณากรอกข้อความรายละเอียด' });
  }

  const feedbackData = {
    timestamp: new Date().toISOString(),
    hospital: body.hospital || config?.hospital?.name || config?.hospitalName || 'ไม่ระบุโรงพยาบาล',
    category: String(body.category || 'ทั่วไป').slice(0, 50),
    message: message.slice(0, 2000),
    contact: String(body.contact || '').trim().slice(0, 100),
    user: req.assistantSession?.user || body.user || 'Guest',
    version: `${req.app?.get('productVersion') || 'v1'} · Build ${req.app?.get('productBuild') || '20261229.02'}`,
    currentTab: String(body.currentTab || '').slice(0, 80),
    clientIp: ip
  };

  const { webhookSuccess, webhookError } = await submitFeedback(feedbackData, config);
  auditLog.record({
    requestId: req.requestId,
    action: 'FEEDBACK_SUBMITTED',
    actor: feedbackData.user,
    clientIp: ip,
    outcome: 'success'
  });

  return res.json({
    success: true,
    message: 'ส่งข้อเสนอแนะเรียบร้อยแล้ว ขอบคุณสำหรับคำแนะนำครับ',
    webhookDelivered: webhookSuccess,
    note: webhookError ? 'บันทึกในเซิร์ฟเวอร์เรียบร้อย' : undefined
  });
});

module.exports = router;
