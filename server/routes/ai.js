'use strict';

const express = require('express');
const { getPool, getConfig } = require('../db');
const auditLog = require('../audit-log');
const { requestClientIp } = require('../middleware/auth');
const { buildVisitPayload, fetchLongitudinalHistory } = require('../services/clinical-engine');
const {
  VALID_TASKS,
  getLocalAiConfig,
  sanitizeClinicalContext,
  streamCompletion
} = require('../services/local-ai');

const router = express.Router();

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Exposes non-sensitive Local AI availability & model label to the Sidebar UI
router.get('/status', (req, res) => {
  const aiCfg = getLocalAiConfig(getConfig());
  const configured = Boolean(aiCfg.endpoint && aiCfg.model);
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.json({
    success: true,
    enabled: Boolean(aiCfg.enabled && configured),
    configured,
    engine: aiCfg.engine,
    model: aiCfg.enabled && configured ? aiCfg.model : '',
    tasks: Array.from(VALID_TASKS)
  });
});

// On-demand streaming clinical summary / patient counseling draft (de-identified!)
router.post('/analyze', express.json({ limit: '16kb' }), async (req, res) => {
  const config = getConfig();
  const aiCfg = getLocalAiConfig(config);
  if (!aiCfg.enabled || !aiCfg.endpoint || !aiCfg.model) {
    return res.status(503).json({ success: false, error: 'Local AI ยังไม่ได้เปิดใช้งานหรือยังตั้งค่าไม่ครบ' });
  }

  const vn = String(req.body?.vn || '').trim();
  const task = String(req.body?.task || 'summary360').trim();
  const liveDiag = String(req.body?.liveDiag || '').slice(0, 200);

  if (!/^\d+$/.test(vn)) {
    return res.status(400).json({ success: false, error: 'รูปแบบ VN ไม่ถูกต้อง' });
  }
  if (!VALID_TASKS.has(task)) {
    return res.status(400).json({ success: false, error: 'ไม่รองรับประเภทคำขอ AI นี้' });
  }

  const auditAction = task === 'patient_counseling' ? 'AI_PATIENT_COUNSELING' : 'AI_SUMMARY_360';
  const session = req.assistantSession || {};
  const clientIp = requestClientIp(req);

  let visitResult;
  try {
    visitResult = await buildVisitPayload(getPool(), vn, config);
  } catch (err) {
    console.error('[local-ai] Failed to load visit payload:', err.code || err.name || 'error');
    auditLog.record({
      requestId: req.requestId, action: auditAction, actor: session.user || '',
      workstation: session.computer || '', clientIp, resourceType: 'visit', resourceRef: vn, outcome: 'error'
    });
    return res.status(500).json({ success: false, error: 'ดึงข้อมูลผู้ป่วยเพื่อวิเคราะห์ไม่สำเร็จ' });
  }

  if (!visitResult) {
    return res.status(404).json({ success: false, error: 'ไม่พบ Visit ในฐานข้อมูล HOSxP' });
  }

  // Fetch longitudinal clinical history on demand (only for Local AI, never slows /visit-data)
  let history = { pastVisits: [], historicalLabs: [], historicalVitals: [], pastMeds: [] };
  try {
    history = await fetchLongitudinalHistory(getPool(), visitResult.payload.visit, vn, config);
  } catch (histErr) {
    console.warn('[local-ai] Failed to fetch longitudinal history:', histErr.code || histErr.name || 'error');
  }

  const historyCounts = {
    pastVisits: Array.isArray(history?.pastVisits) ? history.pastVisits.length : 0,
    historicalLabs: Array.isArray(history?.historicalLabs) ? history.historicalLabs.length : 0,
    historicalVitals: Array.isArray(history?.historicalVitals) ? history.historicalVitals.length : 0,
    pastMeds: Array.isArray(history?.pastMeds) ? history.pastMeds.length : 0
  };

  // Strictly de-identify clinical context before sending to Local AI server
  const safeContext = sanitizeClinicalContext(visitResult.payload, liveDiag, history);

  // Switch to SSE stream response
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders?.();

  const abortController = new AbortController();
  const onClose = () => abortController.abort();
  res.on('close', onClose);

  sendSse(res, 'meta', {
    task,
    model: aiCfg.model,
    engine: aiCfg.engine,
    deidentified: true,
    historyCounts
  });

  try {
    const metrics = await streamCompletion({
      config,
      task,
      safeContext,
      signal: abortController.signal,
      onToken: (token) => {
        if (!res.writableEnded) sendSse(res, 'token', { text: token });
      }
    });

    // Metadata-only audit log (NEVER store prompt or output clinical text)
    auditLog.record({
      requestId: req.requestId, action: auditAction, actor: session.user || '',
      workstation: session.computer || '', clientIp, resourceType: 'visit', resourceRef: vn, outcome: 'success'
    });

    if (!res.writableEnded) {
      sendSse(res, 'done', {
        model: metrics.model,
        latencyMs: metrics.latencyMs,
        outputChars: metrics.outputChars,
        finishReason: metrics.finishReason
      });
      res.end();
    }
  } catch (err) {
    const outcome = err.code === 'CLIENT_ABORTED' ? 'denied' : 'error';
    auditLog.record({
      requestId: req.requestId, action: auditAction, actor: session.user || '',
      workstation: session.computer || '', clientIp, resourceType: 'visit', resourceRef: vn, outcome
    });
    if (!res.writableEnded) {
      sendSse(res, 'error', { error: err.message || 'Local AI ไม่สามารถประมวลผลได้' });
      res.end();
    }
  } finally {
    res.off('close', onClose);
  }
});

module.exports = router;
