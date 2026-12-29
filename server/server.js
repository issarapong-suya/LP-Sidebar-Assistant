'use strict';

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const morgan = require('morgan');
const db = require('./db');
const audit = require('./audit-log');
const {
  isAllowed,
  requestClientIp,
  requestIsSecure,
  sanitizeDeviceId,
  localSetupOnly,
  installNetworkOnly,
  apiAccessGate
} = require('./middleware/auth');
const { createSetupRouter } = require('./routes/setup');
const { createInstallRouter } = require('./routes/install');
const assistantApi = require('./routes/assistant');
const aiApi = require('./routes/ai');
const demoApi = require('./routes/demo');

const app = express();
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const PRODUCT_VERSION = '1';
const PRODUCT_BUILD = '20261229.02';

app.disable('x-powered-by');
app.set('trust proxy', false);
app.set('productVersion', PRODUCT_VERSION);
app.set('productBuild', PRODUCT_BUILD);
app.set('activePatients', assistantApi.activePatients);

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

let httpServer;
function getCurrentPort() {
  return Number(httpServer?.address()?.port) || Number(process.env.PORT) || 3030;
}

function startServer(port) {
  httpServer = app.listen(port, '0.0.0.0', () => {
    console.log(`[Doctor Assistant v${PRODUCT_VERSION} build ${PRODUCT_BUILD}] listening on port ${port}`);
    console.log(`Setup: http://localhost:${port}/setup`);
  });
}

function restartServerOnPort(port) {
  if (httpServer) {
    httpServer.close(() => startServer(port));
  } else {
    startServer(port);
  }
}

// Health & Version endpoints
app.get('/health', (req, res) => res.json({
  status: 'ok',
  configured: !!db.getConfig(),
  productVersion: PRODUCT_VERSION,
  build: PRODUCT_BUILD,
  time: new Date().toISOString()
}));
app.get('/api/version', (req, res) => res.json({
  product: 'Sidebar Doctor Assistant',
  version: PRODUCT_VERSION,
  build: PRODUCT_BUILD
}));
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

// Setup & Install API routes (mounted before /api session gate)
app.use(createSetupRouter({
  productVersion: PRODUCT_VERSION,
  productBuild: PRODUCT_BUILD,
  getCurrentPort,
  restartServerOnPort
}));
app.use(createInstallRouter({
  rootDir: ROOT,
  productVersion: PRODUCT_VERSION,
  productBuild: PRODUCT_BUILD
}));

// Setup & Install static pages
app.use('/setup', localSetupOnly, express.static(path.join(PUBLIC, 'setup')));
app.get('/setup', localSetupOnly, (req, res) => res.sendFile(path.join(PUBLIC, 'setup', 'index.html')));
app.use('/install', installNetworkOnly, express.static(path.join(PUBLIC, 'install')));

// PDPA-Safe Executive Demo Mode API (mounted before /api session gate; enforces allowed LAN subnet inside router, never touches HOSxP DB)
app.use('/api/demo', demoApi);

// Protected Clinical Assistant API
app.use('/api', apiAccessGate);
app.use('/api/assistant/ai', aiApi);
app.use('/api/ai', aiApi);
app.use('/api/assistant', assistantApi);
app.use('/api', assistantApi);

// Frontend static assets & default redirect
app.use('/assistant', express.static(path.join(PUBLIC, 'assistant')));
app.get('/assistant', (req, res) => res.sendFile(path.join(PUBLIC, 'assistant', 'index.html')));
app.get('/', (req, res) => res.redirect('/assistant/'));
app.use(express.static(PUBLIC));
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

if (require.main === module) {
  const config = db.getConfig();
  startServer(Number(config?.port) || Number(process.env.PORT) || 3030);
}

module.exports = { app, startServer };
