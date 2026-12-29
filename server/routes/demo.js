'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const { getConfig } = require('../db');
const auditLog = require('../audit-log');
const { isAllowed, isLocal, requestClientIp } = require('../middleware/auth');
const {
  thaiDate,
  detectClinicalFocus,
  buildQuickQuestionsForFocus
} = require('../services/clinical-engine');
const {
  VALID_TASKS,
  getLocalAiConfig,
  buildContextRedactor,
  sanitizeClinicalContext,
  streamCompletion
} = require('../services/local-ai');

const router = express.Router();
const CASES_PATH = path.join(__dirname, '..', 'demo', 'cases.json');

let cachedMtimeMs = -1;
let cachedCases = [];
let cachedById = new Map();
let cachedByHn = new Map();
let cachedByVn = new Map();

function loadDemoCases() {
  try {
    const stat = fs.statSync(CASES_PATH);
    if (stat.mtimeMs === cachedMtimeMs) {
      return { cases: cachedCases, byId: cachedById, byHn: cachedByHn, byVn: cachedByVn };
    }
    const raw = fs.readFileSync(CASES_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.cases) ? parsed.cases : []);
    const byId = new Map();
    const byHn = new Map();
    const byVn = new Map();
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '').trim();
      const hn = String(item.hn || item.payload?.patient?.hn || item.payload?.visit?.hn || '').trim();
      const vn = String(item.vn || item.payload?.visit?.vn || '').trim();
      if (id) byId.set(id, item);
      if (hn) byHn.set(hn, item);
      if (vn) byVn.set(vn, item);
    }
    cachedMtimeMs = stat.mtimeMs;
    cachedCases = list;
    cachedById = byId;
    cachedByHn = byHn;
    cachedByVn = byVn;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('[demo] Failed to load cases.json:', err.message || err.code);
    }
    cachedMtimeMs = -1;
    cachedCases = [];
    cachedById = new Map();
    cachedByHn = new Map();
    cachedByVn = new Map();
  }
  return { cases: cachedCases, byId: cachedById, byHn: cachedByHn, byVn: cachedByVn };
}

function buildCaseMeta(c) {
  return {
    id: String(c.id || ''),
    title: String(c.title || ''),
    shortLabel: String(c.shortLabel || c.title || c.id || ''),
    category: String(c.category || ''),
    badge: String(c.badge || ''),
    badgeSeverity: String(c.badgeSeverity || 'info'),
    summary: String(c.summary || ''),
    highlightTags: Array.isArray(c.highlightTags) ? c.highlightTags : [],
    hn: String(c.hn || c.payload?.patient?.hn || c.payload?.visit?.hn || ''),
    vn: String(c.vn || c.payload?.visit?.vn || '')
  };
}

function normalizeLabType(raw) {
  const cleaned = String(raw || 'cr').toLowerCase().replace(/[^a-z0-9_ -]/g, '').trim();
  const aliases = {
    hematocrit: 'hct',
    hematocrit2: 'hct',
    haematocrit: 'hct',
    haematocrit2: 'hct',
    potassium: 'k',
    sodium: 'na',
    plt: 'platelet',
    'platelet count': 'platelet',
    sgot: 'ast',
    sgpt: 'alt',
    creatinine: 'cr',
    a1c: 'hba1c',
    glucose: 'fbs',
    fpg: 'fbs'
  };
  return aliases[cleaned] || cleaned;
}

function matchLabName(name, type, code) {
  const itemName = String(name || '');
  const lower = itemName.toLowerCase();
  if (code) {
    return false;
  }
  switch (type) {
    case 'cr':
      return (/creatinine|egfr|clcr|crcl/.test(lower)) && !/ratio|albumin|urine|uacr/.test(lower);
    case 'hba1c':
      return /hba1c|a1c/.test(lower);
    case 'fbs':
      return /fbs|glucose|fpg/.test(lower);
    case 'ldl':
      return /ldl|low density/.test(lower);
    case 'hct':
      return /hematocrit|haematocrit|\bhct\b/.test(lower);
    case 'uacr':
      return /uacr|u-acr|albumin\s*creatinine|albumin\/cr|alb\/cr|urine\s*acr|microalb|urine\s*albumin/.test(lower);
    case 'k':
      return (/potassium/.test(lower) || lower === 'k' || lower.startsWith('k (')) && !/gap/.test(lower);
    case 'na':
      return /sodium/.test(lower) || lower === 'na' || lower.startsWith('na (');
    case 'bun':
      return /\bbun\b/.test(lower);
    case 'uric':
      return /uric/.test(lower);
    case 'ast':
      return /sgot|\bast\b/.test(lower);
    case 'alt':
      return /sgpt|\balt\b/.test(lower);
    case 'wbc':
      return /wbc|white blood/.test(lower) && !/urine|\bua\b/.test(lower);
    case 'platelet':
      return /platelet|\bplt\b/.test(lower);
    case 'cbc':
      return /wbc|rbc|hemoglobin|\bhb\b|\bhct\b|hematocrit|platelet|pmn|lymphocyte|mcv|mch|mchc|monocyte|eosinophil|basophil|rdw/.test(lower);
    default:
      return Boolean(type) && lower.includes(type);
  }
}

function resolveDemoLabRows(demoCase, type, code, limit) {
  const series = demoCase?.labHistorySeries;
  const rawCode = String(code || '').trim();
  const canonicalKeys = {
    cr: ['cr', 'creatinine', 'renal'],
    hba1c: ['hba1c', 'a1c'],
    fbs: ['fbs', 'glucose', 'fpg'],
    ldl: ['ldl'],
    hct: ['hct', 'hematocrit'],
    uacr: ['uacr', 'microalbumin'],
    k: ['k', 'potassium'],
    na: ['na', 'sodium'],
    bun: ['bun'],
    uric: ['uric'],
    ast: ['ast', 'sgot'],
    alt: ['alt', 'sgpt'],
    wbc: ['wbc'],
    platelet: ['platelet', 'plt'],
    cbc: ['cbc']
  };
  const candidateKeys = Array.from(new Set([type, ...(canonicalKeys[type] || [])]));
  let rows = [];
  let fallbackSource = '';

  const normalizeRow = (row) => ({
    ...row,
    order_date_thai: row.order_date_thai || thaiDate(row.order_date)
  });

  if (series && typeof series === 'object' && !Array.isArray(series)) {
    // Exact key lookup for requested code or canonical lab type aliases
    if (rawCode && Array.isArray(series[rawCode])) {
      rows = series[rawCode];
    } else {
      for (const key of candidateKeys) {
        if (Array.isArray(series[key]) && series[key].length > 0) {
          rows = series[key];
          break;
        }
      }
      // Case-insensitive lookup fallback
      if (rows.length === 0) {
        const entries = Object.entries(series);
        for (const [k, val] of entries) {
          if (!Array.isArray(val) || val.length === 0) continue;
          const kl = k.toLowerCase();
          if (candidateKeys.includes(kl) || (rawCode && kl === rawCode.toLowerCase())) {
            rows = val;
            break;
          }
        }
      }
      // Also merge matching rows across all series arrays (excluding vitals) if still empty
      if (rows.length === 0) {
        const pool = [];
        for (const [k, val] of Object.entries(series)) {
          if (k === 'vitals' || !Array.isArray(val)) continue;
          pool.push(...val);
        }
        rows = pool.filter(r => {
          if (!r || typeof r !== 'object') return false;
          if (rawCode && String(r.lab_items_code || '').trim() === rawCode) return true;
          return matchLabName(r.lab_items_name || r.name, type, rawCode);
        });
      }
    }
  } else if (Array.isArray(series)) {
    rows = series.filter(r => {
      if (!r || typeof r !== 'object') return false;
      if (rawCode && String(r.lab_items_code || '').trim() === rawCode) return true;
      return matchLabName(r.lab_items_name || r.name, type, rawCode);
    });
  }

  // Fallback to history.historicalLabs if labHistorySeries didn't have entries
  if (rows.length === 0 && Array.isArray(demoCase?.history?.historicalLabs)) {
    rows = demoCase.history.historicalLabs.filter(r => {
      if (!r || typeof r !== 'object') return false;
      if (rawCode && String(r.lab_items_code || '').trim() === rawCode) return true;
      return matchLabName(r.lab_items_name || r.name, type, rawCode);
    });
  }

  // uACR fallback to UA protein/albumin if no quantitative uACR exists
  if (type === 'uacr' && rows.length === 0 && series && typeof series === 'object' && !Array.isArray(series)) {
    const uaRows = Array.isArray(series.ua_protein) ? series.ua_protein
      : (Array.isArray(series.ua) ? series.ua : []);
    if (uaRows.length > 0) {
      rows = uaRows;
      fallbackSource = 'ua_protein';
    }
  }
  if (type === 'uacr' && rows.length === 0 && Array.isArray(demoCase?.history?.historicalLabs)) {
    const uaRows = demoCase.history.historicalLabs.filter(r => {
      const n = String(r?.lab_items_name || r?.name || '').toLowerCase();
      return String(r?.lab_items_code || '') === '100' || ((n.includes('albumin') || n.includes('protein')) && (n.includes('ua') || n.includes('urine')));
    });
    if (uaRows.length > 0) {
      rows = uaRows;
      fallbackSource = 'ua_protein';
    }
  }

  const deduped = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const key = `${row.order_date || ''}|${row.order_time || ''}|${row.lab_items_code || ''}|${row.lab_items_name || ''}|${row.lab_order_result ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(normalizeRow(row));
  }

  deduped.sort((a, b) => {
    const da = `${a.order_date || ''} ${a.order_time || ''}`;
    const db = `${b.order_date || ''} ${b.order_time || ''}`;
    return db.localeCompare(da);
  });

  return {
    rows: deduped.slice(0, limit),
    fallbackSource
  };
}

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function capLimit(value, fallback = 10) {
  return Math.min(Math.max(parseInt(value, 10) || fallback, 1), 100);
}

// Always set no-store headers and enforce hospital LAN allowlist (never requires HOSxP login)
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  const config = getConfig();
  if (config) {
    if (!isAllowed(req, config)) {
      auditLog.record({
        requestId: req.requestId,
        action: 'DEMO_ACCESS_DENIED',
        clientIp: requestClientIp(req),
        outcome: 'denied'
      });
      return res.status(403).json({ success: false, error: 'เครื่องนี้ไม่ได้อยู่ในวงเครือข่ายที่อนุญาต' });
    }
  } else if (!isLocal(req)) {
    return res.status(403).json({ success: false, error: 'เครื่องนี้ไม่ได้อยู่ในวงเครือข่ายที่อนุญาต' });
  }
  return next();
});

// Status endpoint always returns 200 (never 403 just because demoMode is disabled)
router.get('/status', (req, res) => {
  const config = getConfig();
  const enabled = Boolean(config?.demoMode?.enabled);
  if (!enabled) {
    return res.json({
      success: true,
      enabled: false,
      caseCount: 0,
      localAiEnabled: false
    });
  }
  const { cases } = loadDemoCases();
  const aiCfg = getLocalAiConfig(config);
  const localAiEnabled = Boolean(aiCfg.enabled && aiCfg.endpoint && aiCfg.model);
  return res.json({
    success: true,
    enabled: true,
    caseCount: cases.length,
    localAiEnabled,
    model: localAiEnabled ? aiCfg.model : ''
  });
});

// Gate all remaining /api/demo endpoints on config.demoMode.enabled === true
router.use((req, res, next) => {
  const config = getConfig();
  if (config?.demoMode?.enabled !== true) {
    return res.status(403).json({
      success: false,
      error: 'โหมดนำเสนอถูกปิดใช้งาน กรุณาเปิดในหน้า Setup'
    });
  }
  return next();
});

router.get('/cases', (req, res) => {
  const { cases } = loadDemoCases();
  return res.json({
    success: true,
    count: cases.length,
    cases: cases.map(buildCaseMeta)
  });
});

router.get('/visit/:id', (req, res) => {
  const id = String(req.params.id || '').trim();
  const { byId, byVn } = loadDemoCases();
  const demoCase = byId.get(id) || byVn.get(id);
  if (!demoCase) {
    return res.status(404).json({ success: false, error: 'ไม่พบเคสตัวอย่างที่ระบุ' });
  }
  return res.json({
    ...demoCase.payload,
    demo: true,
    demoMeta: buildCaseMeta(demoCase)
  });
});

router.get('/lab-history/:hn', (req, res) => {
  const hn = String(req.params.hn || '').trim();
  const rawType = req.query.type || req.query.code || 'cr';
  const type = normalizeLabType(rawType);
  const code = String(req.query.code || '').trim();
  const limit = capLimit(req.query.limit, 10);

  const { byHn, byId } = loadDemoCases();
  const demoCase = byHn.get(hn) || byId.get(hn);
  if (!demoCase) {
    return res.status(404).json({
      success: false,
      error: 'ไม่พบประวัติผลแล็บจำลองสำหรับเคสนี้',
      hn,
      itemType: type,
      data: []
    });
  }

  const { rows, fallbackSource } = resolveDemoLabRows(demoCase, type, code, limit);
  return res.json({
    success: true,
    demo: true,
    hn: String(demoCase.hn || demoCase.payload?.patient?.hn || hn),
    itemType: type,
    fallbackSource,
    count: rows.length,
    data: rows
  });
});

router.get('/vitals-history/:hn', (req, res) => {
  const hn = String(req.params.hn || '').trim();
  const limit = capLimit(req.query.limit, 10);
  const vitalsType = String(req.query.type || '').toLowerCase();

  const { byHn, byId } = loadDemoCases();
  const demoCase = byHn.get(hn) || byId.get(hn);
  if (!demoCase) {
    return res.status(404).json({
      success: false,
      error: 'ไม่พบประวัติสัญญาณชีพจำลองสำหรับเคสนี้',
      hn,
      data: []
    });
  }

  const source = Array.isArray(demoCase.labHistorySeries?.vitals)
    ? demoCase.labHistorySeries.vitals
    : (Array.isArray(demoCase.vitalsHistory)
        ? demoCase.vitalsHistory
        : (Array.isArray(demoCase.history?.historicalVitals) ? demoCase.history.historicalVitals : []));

  const filtered = source.filter(r => {
    if (!r || typeof r !== 'object') return false;
    if (vitalsType === 'bp') return Number(r.bps) > 0 || Number(r.bpd) > 0 || Number(r.pulse) > 0;
    if (vitalsType === 'bw') return Number(r.bw) > 0 || Number(r.height) > 0 || Number(r.bmi) > 0;
    if (vitalsType === 'temperature') return Number(r.temperature) > 0;
    if (vitalsType === 'fbs') return Number(r.fbs) > 0;
    return true;
  }).slice(0, limit).map(row => ({
    ...row,
    vstdate_thai: row.vstdate_thai || thaiDate(row.vstdate)
  }));

  return res.json({
    success: true,
    demo: true,
    hn: String(demoCase.hn || demoCase.payload?.patient?.hn || hn),
    count: filtered.length,
    data: filtered
  });
});

router.get('/ai/suggestions/:id', (req, res) => {
  const id = String(req.params.id || '').trim();
  const liveDiag = String(req.query.liveDiag || '').slice(0, 200);
  const { byId, byVn } = loadDemoCases();
  const demoCase = byId.get(id) || byVn.get(id);
  if (!demoCase) {
    return res.status(404).json({ success: false, error: 'ไม่พบเคสตัวอย่างที่ระบุ' });
  }
  const chronicRegistry = Array.isArray(demoCase.history?.chronicRegistry) ? demoCase.history.chronicRegistry : [];
  const focus = detectClinicalFocus(demoCase.payload, liveDiag, chronicRegistry);
  const quickQuestions = buildQuickQuestionsForFocus(focus, demoCase.payload);
  return res.json({
    success: true,
    demo: true,
    focus,
    quickQuestions
  });
});

router.post('/ai/analyze', express.json({ limit: '32kb' }), async (req, res) => {
  const config = getConfig();
  const aiCfg = getLocalAiConfig(config);
  if (!aiCfg.enabled || !aiCfg.endpoint || !aiCfg.model) {
    return res.status(503).json({ success: false, error: 'Local AI ยังไม่ได้เปิดใช้งานหรือยังตั้งค่าไม่ครบ' });
  }

  const caseKey = String(req.body?.id || req.body?.caseId || req.body?.vn || '').trim();
  const task = String(req.body?.task || 'summary360').trim();
  const liveDiag = String(req.body?.liveDiag || '').slice(0, 200);
  const rawQuestion = String(req.body?.question || '').trim();
  const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
  const isDeep = Boolean(req.body?.deep) && task !== 'pe_suggestion';
  const deepMonths = isDeep
    ? Math.min(Math.max(Math.round(Number(req.body?.deepMonths) || 24), 12), 36)
    : aiCfg.historyMonths;

  if (!caseKey) {
    return res.status(400).json({ success: false, error: 'กรุณาระบุรหัสเคสตัวอย่าง (id)' });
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

  const { byId, byVn } = loadDemoCases();
  const demoCase = byId.get(caseKey) || byVn.get(caseKey);
  if (!demoCase) {
    return res.status(404).json({ success: false, error: 'ไม่พบเคสตัวอย่างที่ระบุ' });
  }

  const chatHistory = rawHistory
    .filter(item => item && ['user', 'assistant'].includes(item.role) && typeof item.content === 'string')
    .slice(-8)
    .map(item => ({ role: item.role, content: item.content.slice(0, 1200) }));

  const history = demoCase.history && typeof demoCase.history === 'object'
    ? demoCase.history
    : {
        chronicRegistry: [],
        focus: null,
        pastVisits: [],
        historicalLabs: [],
        historicalVitals: [],
        pastMeds: [],
        highAlertMeds24m: [],
        majorDiagnoses24m: [],
        recentAdmissions24m: []
      };

  const pastVisitsArr = Array.isArray(history.pastVisits) ? history.pastVisits : [];
  const histLabsArr = Array.isArray(history.historicalLabs) ? history.historicalLabs : [];
  const labItemsTracked = new Set(
    histLabsArr.map(r => String(r?.lab_items_name || r?.name || '').toLowerCase().trim()).filter(Boolean)
  ).size;
  const focus = history.focus || detectClinicalFocus(demoCase.payload, liveDiag, history.chronicRegistry || []);

  const historyCounts = {
    pastVisits: pastVisitsArr.length,
    relevantVisits: pastVisitsArr.filter(v => v?.relevant).length,
    historicalLabs: histLabsArr.length,
    labItemsTracked,
    historicalVitals: Array.isArray(history.historicalVitals) ? history.historicalVitals.length : 0,
    pastMeds: Array.isArray(history.pastMeds) ? history.pastMeds.length : 0,
    highAlertMeds24m: Array.isArray(history.highAlertMeds24m) ? history.highAlertMeds24m.length : 0,
    majorDiagnoses24m: Array.isArray(history.majorDiagnoses24m) ? history.majorDiagnoses24m.length : 0,
    recentIpd24m: Array.isArray(history.recentAdmissions24m) ? history.recentAdmissions24m.length : 0,
    deep: isDeep,
    historyMonths: deepMonths,
    focusTopics: focus.primaryTopics || [],
    focusLabel: focus.summaryLabel || 'OPD ทั่วไป'
  };

  const safeContext = sanitizeClinicalContext(demoCase.payload, liveDiag, history);
  const redactor = buildContextRedactor(demoCase.payload, history);
  const clientIp = requestClientIp(req);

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
    demo: true,
    task,
    caseId: String(demoCase.id || caseKey),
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

    // Metadata-only audit log under DEMO_AI_ANALYZE (never pollutes real patient audit rows)
    auditLog.record({
      requestId: req.requestId,
      action: 'DEMO_AI_ANALYZE',
      actor: 'demo-presenter',
      workstation: 'demo-mode',
      clientIp,
      resourceType: 'demo_case',
      resourceRef: String(demoCase.id || caseKey),
      outcome: 'success'
    });

    if (!res.writableEnded) {
      sendSse(res, 'done', {
        demo: true,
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
      requestId: req.requestId,
      action: 'DEMO_AI_ANALYZE',
      actor: 'demo-presenter',
      workstation: 'demo-mode',
      clientIp,
      resourceType: 'demo_case',
      resourceRef: String(demoCase.id || caseKey),
      outcome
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
