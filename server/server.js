'use strict';

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const morgan = require('morgan');
const db = require('./db');
const {
  localSetupOnly,
  installNetworkOnly,
  apiAccessGate
} = require('./middleware/auth');
const { createSetupRouter } = require('./routes/setup');
const { createInstallRouter } = require('./routes/install');
const assistantApi = require('./routes/assistant');

const app = express();
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const PRODUCT_VERSION = '1';
const PRODUCT_BUILD = '20261130.01';

app.disable('x-powered-by');
app.set('trust proxy', false);
app.set('productVersion', PRODUCT_VERSION);
app.set('productBuild', PRODUCT_BUILD);

app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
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

// Protected Clinical Assistant API
app.use('/api', apiAccessGate);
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
