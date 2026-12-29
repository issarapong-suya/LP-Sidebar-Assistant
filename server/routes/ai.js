'use strict';

const express = require('express');
const { getPool, getConfig } = require('../db');
const auditLog = require('../audit-log');
const { requestClientIp } = require('../middleware/auth');
const {
  buildVisitPayload,
  detectClinicalFocus,
  buildQuickQuestionsForFocus,
  fetchChronicRegistry,
  fetchHighAlertAndChronicMeds24m,
  fetchMajorHistory24m,
  fetchLongitudinalHistory
} = require('../services/clinical-engine');
const {
  VALID_TASKS,
  getLocalAiConfig,
  buildContextRedactor,
  sanitizeClinicalContext,
  streamCompletion
} = require('../services/local-ai');

const router = express.Router();

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Exposes non-sensitive Local AI availability, model label & history window defaults to the Sidebar UI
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
    tasks: Array.from(VALID_TASKS),
    historyDefaults: {
      historyMonths: aiCfg.historyMonths,
      pastVisitsLimit: aiCfg.pastVisitsLimit,
      labsPerItemLimit: aiCfg.labsPerItemLimit,
      medHistoryDays: aiCfg.medHistoryDays
    }
  });
});

// Lightweight disease-aware quick question chips for the active visit
router.get('/suggestions/:vn', async (req, res) => {
  const vn = String(req.params.vn || '').trim();
  if (!/^\d+$/.test(vn)) {
    return res.status(400).json({ success: false, error: 'รูปแบบ VN ไม่ถูกต้อง' });
  }
  const config = getConfig();
  const liveDiag = String(req.query.liveDiag || '').slice(0, 200);
  try {
    const db = getPool();
    const visitResult = await buildVisitPayload(db, vn, config);
    if (!visitResult) {
      return res.status(404).json({ success: false, error: 'ไม่พบ Visit ในฐานข้อมูล HOSxP' });
    }
    const chronicRegistry = await fetchChronicRegistry(db, visitResult.hn);
    const focus = detectClinicalFocus(visitResult.payload, liveDiag, chronicRegistry);
    const quickQuestions = buildQuickQuestionsForFocus(focus, visitResult.payload);
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.json({
      success: true,
      focus,
      quickQuestions
    });
  } catch (err) {
    console.error('[local-ai] Failed to load suggestions:', err.code || err.name || 'error');
    res.status(500).json({ success: false, error: 'ดึงคำถามแนะนำไม่สำเร็จ' });
  }
});

// On-demand streaming clinical summary / patient counseling draft / interactive Q&A (de-identified!)
router.post('/analyze', express.json({ limit: '32kb' }), async (req, res) => {
  const config = getConfig();
  const aiCfg = getLocalAiConfig(config);
  if (!aiCfg.enabled || !aiCfg.endpoint || !aiCfg.model) {
    return res.status(503).json({ success: false, error: 'Local AI ยังไม่ได้เปิดใช้งานหรือยังตั้งค่าไม่ครบ' });
  }

  const vn = String(req.body?.vn || '').trim();
  const task = String(req.body?.task || 'summary360').trim();
  const liveDiag = String(req.body?.liveDiag || '').slice(0, 200);
  const rawQuestion = String(req.body?.question || '').trim();
  const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
  const isDeep = Boolean(req.body?.deep) && task !== 'pe_suggestion';
  const deepMonths = isDeep
    ? Math.min(Math.max(Math.round(Number(req.body?.deepMonths) || 24), 12), 36)
    : aiCfg.historyMonths;

  if (!/^\d+$/.test(vn)) {
    return res.status(400).json({ success: false, error: 'รูปแบบ VN ไม่ถูกต้อง' });
  }
  if (!VALID_TASKS.has(task)) {
    return res.status(400).json({ success: false, error: 'ไม่รองรับประเภทคำขอ AI นี้' });
  }
  if (task === 'chat') {
    if (!rawQuestion) {
      return res.status(400).json({ success: false, error: 'กรุณาพิมพ์คำถามก่อนส่ง' });
    }
    if (rawQuestion.length > 500) {
      return res.status(400).json({ success: false, error: 'คำถามยาวเกิน 500 ตัวอักษร' });
    }
  }

  const chatHistory = rawHistory
    .filter(item => item && ['user', 'assistant'].includes(item.role) && typeof item.content === 'string')
    .slice(-8)
    .map(item => ({ role: item.role, content: item.content.slice(0, 1200) }));

  const auditAction = task === 'patient_counseling'
    ? 'AI_PATIENT_COUNSELING'
    : (task === 'chat'
        ? 'AI_CLINICAL_QA'
        : (task === 'pe_suggestion'
            ? 'AI_PE_SUGGESTION'
            : (isDeep ? 'AI_SUMMARY_DEEP' : 'AI_SUMMARY_360')));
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

  // For pe_suggestion, skip full longitudinal labs/visits scan but STILL load chronic registry,
  // high-alert 24m meds, major diagnoses, and recent IPD stays (fast indexed queries, zero blind spots!)
  let history = {
    chronicRegistry: [], focus: null, pastVisits: [], historicalLabs: [], historicalVitals: [], pastMeds: [],
    highAlertMeds24m: [], majorDiagnoses24m: [], recentAdmissions24m: []
  };
  if (task === 'pe_suggestion') {
    try {
      const [chronicRegistry, highAlertMeds24m, majorHistory24m] = await Promise.all([
        fetchChronicRegistry(getPool(), visitResult.hn),
        fetchHighAlertAndChronicMeds24m(getPool(), visitResult.payload.visit, vn),
        fetchMajorHistory24m(getPool(), visitResult.payload.visit, vn)
      ]);
      history.chronicRegistry = chronicRegistry;
      history.highAlertMeds24m = highAlertMeds24m;
      history.majorDiagnoses24m = majorHistory24m.majorDiagnoses || [];
      history.recentAdmissions24m = majorHistory24m.recentAdmissions || [];
      history.focus = detectClinicalFocus(visitResult.payload, liveDiag, chronicRegistry);
    } catch (histErr) {
      console.warn('[local-ai] Failed to fetch compact safety history for PE:', histErr.code || histErr.name || 'error');
    }
  } else {
    try {
      history = await fetchLongitudinalHistory(getPool(), visitResult.payload.visit, vn, config, {
        visitPayload: visitResult.payload,
        liveDiag,
        historyMonths: deepMonths,
        pastVisitsLimit: isDeep ? Math.max(aiCfg.pastVisitsLimit, 20) : aiCfg.pastVisitsLimit,
        labsPerItemLimit: isDeep ? Math.max(aiCfg.labsPerItemLimit, 8) : aiCfg.labsPerItemLimit,
        medHistoryDays: isDeep ? Math.max(aiCfg.medHistoryDays, 365) : aiCfg.medHistoryDays,
        vitalsLimit: isDeep ? 15 : 8
      });
    } catch (histErr) {
      console.warn('[local-ai] Failed to fetch longitudinal history:', histErr.code || histErr.name || 'error');
    }
  }

  const pastVisitsArr = Array.isArray(history?.pastVisits) ? history.pastVisits : [];
  const histLabsArr = Array.isArray(history?.historicalLabs) ? history.historicalLabs : [];
  const labItemsTracked = new Set(
    histLabsArr.map(r => String(r.lab_items_name || r.name || '').toLowerCase().trim()).filter(Boolean)
  ).size;
  const focus = history?.focus || detectClinicalFocus(visitResult.payload, liveDiag, history?.chronicRegistry || []);

  const historyCounts = {
    pastVisits: pastVisitsArr.length,
    relevantVisits: pastVisitsArr.filter(v => v.relevant).length,
    historicalLabs: histLabsArr.length,
    labItemsTracked,
    historicalVitals: Array.isArray(history?.historicalVitals) ? history.historicalVitals.length : 0,
    pastMeds: Array.isArray(history?.pastMeds) ? history.pastMeds.length : 0,
    highAlertMeds24m: Array.isArray(history?.highAlertMeds24m) ? history.highAlertMeds24m.length : 0,
    majorDiagnoses24m: Array.isArray(history?.majorDiagnoses24m) ? history.majorDiagnoses24m.length : 0,
    recentIpd24m: Array.isArray(history?.recentAdmissions24m) ? history.recentAdmissions24m.length : 0,
    deep: isDeep,
    historyMonths: deepMonths,
    focusTopics: focus.primaryTopics || [],
    focusLabel: focus.summaryLabel || 'OPD ทั่วไป'
  };

  // Strictly de-identify clinical context (and chat question/history) before sending to Local AI server
  const safeContext = sanitizeClinicalContext(visitResult.payload, liveDiag, history);
  const redactor = buildContextRedactor(visitResult.payload, history);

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
    deep: isDeep,
    deepMonths: isDeep ? deepMonths : null,
    historyCounts
  });

  try {
    const metrics = await streamCompletion({
      config,
      task,
      safeContext,
      options: task === 'chat'
        ? { question: rawQuestion, history: chatHistory, redactor, deep: isDeep, deepMonths }
        : { redactor, deep: isDeep, deepMonths },
      signal: abortController.signal,
      onToken: (token) => {
        if (!res.writableEnded) sendSse(res, 'token', { text: token });
      },
      onReset: () => {
        if (!res.writableEnded) sendSse(res, 'reset', {});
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
