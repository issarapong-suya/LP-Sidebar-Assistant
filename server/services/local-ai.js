'use strict';

/**
 * Local AI Service (On-Premise OpenAI-Compatible Client)
 * Supports vLLM and Ollama running strictly inside the hospital LAN.
 * Enforces:
 *   1. Private/local network only (never sends clinical data to public cloud APIs).
 *   2. Strict de-identification (strips HN, VN, CID, names, doctor identity, contact info).
 *   3. Streaming SSE responses with timeout & graceful fallback.
 */

const { detectClinicalFocus } = require('./clinical-engine');
const { buildDrugReferenceForContext } = require('./drug-reference');

const VALID_TASKS = new Set(['summary360', 'patient_counseling', 'chat', 'pe_suggestion']);

function isPrivateOrLocalHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.internal')) {
    return true;
  }
  // Simple internal single-label hostname (e.g. "ai-server")
  if (/^[a-z0-9-]+$/.test(host)) return true;
  // IPv4 private / loopback ranges
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 169 && b === 254) return true; // link-local
    return false;
  }
  // IPv6 ULA (fc00::/7) / link-local (fe80::/10)
  if (host.includes(':') && (/^f[cd]/i.test(host) || /^fe[89ab]/i.test(host))) return true;
  return false;
}

function normalizeBaseUrl(rawUrl) {
  const text = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!text) return '';
  let parsed;
  try {
    parsed = new URL(text);
  } catch (_) {
    throw new Error('รูปแบบ URL ของ Local AI Server ไม่ถูกต้อง');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Local AI URL ต้องขึ้นต้นด้วย http:// หรือ https://');
  }
  if (!isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error('เพื่อความปลอดภัยตาม PDPA ไม่อนุญาตให้ส่งข้อมูลผู้ป่วยไปยัง Public Cloud AI ภายนอกเครือข่ายโรงพยาบาล');
  }
  // Strip trailing /v1 if admin pasted full /v1 base
  const cleanPath = parsed.pathname.replace(/\/v1(\/.*)?$/i, '').replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${cleanPath}`;
}

function getLocalAiConfig(config) {
  const raw = config?.localAi || {};
  const enabled = Boolean(raw.enabled);
  const endpoint = String(process.env.LOCAL_AI_URL || raw.endpoint || '').trim();
  const model = String(process.env.LOCAL_AI_MODEL || raw.model || '').trim();
  const apiKey = String(process.env.LOCAL_AI_API_KEY || raw.apiKey || '').trim();
  const engine = ['vllm', 'ollama'].includes(String(raw.engine || '').toLowerCase())
    ? String(raw.engine).toLowerCase()
    : 'vllm';
  const timeoutMs = Math.min(Math.max(Number(raw.timeoutMs) || 90000, 10000), 180000);
  const maxTokens = Math.min(Math.max(Number(raw.maxTokens) || 1200, 200), 2048);
  const temperature = Number.isFinite(Number(raw.temperature))
    ? Math.min(Math.max(Number(raw.temperature), 0), 1.0)
    : 0.2;
  const historyMonths = Math.min(Math.max(Math.round(Number(raw.historyMonths) || 12), 1), 36);
  const pastVisitsLimit = Math.min(Math.max(Math.round(Number(raw.pastVisitsLimit) || 10), 4), 20);
  const labsPerItemLimit = Math.min(Math.max(Math.round(Number(raw.labsPerItemLimit) || 4), 2), 8);
  const medHistoryDays = Math.min(Math.max(Math.round(Number(raw.medHistoryDays) || 90), 14), 365);
  return {
    enabled, engine, endpoint, model, apiKey, timeoutMs, maxTokens, temperature,
    historyMonths, pastVisitsLimit, labsPerItemLimit, medHistoryDays
  };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactFreeText(text, maxLen = 400) {
  if (!text) return '';
  return String(text)
    .replace(/\b\d{1}[-\s]?\d{4}[-\s]?\d{5}[-\s]?\d{2}[-\s]?\d{1}\b/g, '[CID_REDACTED]')
    .replace(/\b\d{13}\b/g, '[ID_REDACTED]')
    .replace(/\b0\d{1,2}[-\s]?\d{3}[-\s]?\d{4}\b/g, '[PHONE_REDACTED]')
    .replace(/\b(?:hn|vn|an)\s*[:#]?\s*\d{5,14}\b/gi, '[REF_REDACTED]')
    .replace(/(?:นพ\.|พญ\.|ทพ\.|ทพญ\.|ภก\.|ภญ\.|พว\.|ดร\.|Dr\.)\s*[ก-๙a-zA-Z]+(?:\s+[ก-๙a-zA-Z]+)?/gi, '[CLINICIAN_REDACTED]')
    .replace(/(?:นาย|นางสาว|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.|เด็กชาย|เด็กหญิง)(?:\s+[ก-๙]{2,}(?:\s+[ก-๙]{2,})?|[ก-๙]{2,}\s+[ก-๙]{2,})/g, '[NAME_REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function buildContextRedactor(visitPayload, history) {
  const tokens = new Set();
  const addExact = (value) => {
    const clean = String(value || '').trim();
    if (clean.length >= 4) tokens.add(clean);
  };
  const addNameParts = (rawName) => {
    const clean = String(rawName || '').trim();
    if (!clean) return;
    if (clean.length >= 3) tokens.add(clean);
    const stripped = clean
      .replace(/^(?:นาย|นางสาว|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.|เด็กชาย|เด็กหญิง|คุณ|นพ\.|พญ\.|ทพ\.|ทพญ\.|ภก\.|ภญ\.|พว\.|ดร\.|Mr\.|Mrs\.|Ms\.|Dr\.)\s*/gi, '')
      .trim();
    if (stripped.length >= 3) tokens.add(stripped);
    for (const part of stripped.split(/\s+/)) {
      const p = part.trim();
      if (p.length >= 3) tokens.add(p);
    }
  };

  const p = visitPayload?.patient || {};
  const v = visitPayload?.visit || {};
  addExact(p.hn);
  addExact(p.cid);
  addExact(p.birthday);
  addExact(p.phone);
  addExact(p.hometel);
  addNameParts(p.name);
  addExact(v.vn);
  addExact(v.hn);
  addExact(v.an);
  addNameParts(v.doctor_name);
  if (visitPayload?.erRevisit48h?.doctor) addNameParts(visitPayload.erRevisit48h.doctor);
  if (visitPayload?.readmission28d?.doctor) addNameParts(visitPayload.readmission28d.doctor);
  for (const group of (visitPayload?.labResults || [])) {
    if (group?.reporter_name) addNameParts(group.reporter_name);
  }
  if (history && typeof history === 'object') {
    for (const item of [...(history.pastVisits || []), ...(history.historicalLabs || []), ...(history.historicalVitals || []), ...(history.pastMeds || [])]) {
      if (!item || typeof item !== 'object') continue;
      addExact(item.hn);
      addExact(item.vn);
      addExact(item.an);
      addExact(item.cid);
      addExact(item.birthday);
      addExact(item.phone);
      addNameParts(item.patient_name);
      addNameParts(item.doctor_name);
      addNameParts(item.doctor);
      addNameParts(item.reporter_name);
    }
  }

  const sortedTokens = Array.from(tokens).sort((a, b) => b.length - a.length);
  const dynamicRegex = sortedTokens.length
    ? new RegExp(sortedTokens.map(escapeRegExp).join('|'), 'gi')
    : null;

  return (text, maxLen = 400) => {
    let out = redactFreeText(text, maxLen * 2);
    if (!out) return '';
    if (dynamicRegex) {
      out = out.replace(dynamicRegex, '[REDACTED]');
    }
    return out.replace(/\s+/g, ' ').trim().slice(0, maxLen);
  };
}

function parseNumericValue(raw) {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).replace(/,/g, '').trim();
  const match = cleaned.match(/^[-+]?\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

function parseUpperNormalLimit(normalStr) {
  const s = String(normalStr || '').replace(/,/g, '').trim();
  if (!s) return null;
  const rangeMatch = s.match(/(\d+(?:\.\d+)?)\s*[-–—~]\s*(\d+(?:\.\d+)?)/);
  if (rangeMatch) return Number(rangeMatch[2]);
  const ltMatch = s.match(/(?:<=?|≤|น้อยกว่า)\s*(\d+(?:\.\d+)?)/);
  if (ltMatch) return Number(ltMatch[1]);
  return null;
}

/**
 * Evaluates lab flag (CRITICAL / ABNORMAL / normal) and direction (high / low)
 * consistently with the sidebar UI (clinical-data.js evaluateLabResult), even when
 * HOSxP's abnormal_result / critical_result flags are blank or 'N'.
 */
function evaluateLabFlagForAi({ name = '', result = '', normalValue = '', abnormal = false, critical = false } = {}) {
  const resultStr = String(result ?? '').trim();
  const val = parseNumericValue(resultStr);
  const hasNum = val !== null;
  const lowerName = String(name || '').toLowerCase();
  const normStr = String(normalValue || '').trim();
  const cleanNorm = normStr.replace(/,/g, '');

  let isAbnormal = Boolean(abnormal || critical);
  let isCritical = Boolean(critical);
  let direction = isCritical ? 'critical' : '';

  // 1. Compare numeric result against HOSxP reference range string
  if (cleanNorm && hasNum) {
    const rangeMatch = cleanNorm.match(/(\d+(?:\.\d+)?)\s*[-–—~]\s*(\d+(?:\.\d+)?)/);
    if (rangeMatch) {
      const min = Number(rangeMatch[1]);
      const max = Number(rangeMatch[2]);
      if (Number.isFinite(min) && val < min) {
        isAbnormal = true;
        direction = 'low';
      } else if (Number.isFinite(max) && val > max) {
        isAbnormal = true;
        direction = 'high';
      }
    } else {
      const lessMatch = cleanNorm.match(/(?:<=?|≤|น้อยกว่า)\s*(\d+(?:\.\d+)?)/);
      if (lessMatch) {
        const max = Number(lessMatch[1]);
        if (Number.isFinite(max) && val > max) {
          isAbnormal = true;
          direction = 'high';
        }
      }
      const greaterMatch = cleanNorm.match(/(?:>=?|≥|มากกว่า)\s*(\d+(?:\.\d+)?)/);
      if (greaterMatch) {
        const min = Number(greaterMatch[1]);
        if (Number.isFinite(min) && val < min) {
          isAbnormal = true;
          direction = 'low';
        }
      }
    }
  }

  // 2. Qualitative / text results
  if (!hasNum && /positive|reactive|detected|พบเชื้อ|[1-4]\+/i.test(resultStr)) {
    isAbnormal = true;
    if (!direction) direction = 'abnormal';
  }

  // 3. Standard hospital clinical knowledge fallback (mirrors frontend evaluateLabResult + eGFR)
  if (hasNum) {
    if (!/gap/i.test(lowerName) && (/potassium/i.test(lowerName) || /^\s*k(\+)?\s*$/i.test(lowerName) || /^\s*k\s*\(/i.test(lowerName))) {
      if (val < 3.5) { isAbnormal = true; direction = 'low'; if (val < 2.8) isCritical = true; }
      else if (val > 5.1) { isAbnormal = true; direction = 'high'; if (val > 6.0) isCritical = true; }
    } else if (/gap with k|anion gap/i.test(lowerName)) {
      if (val >= 28) { isAbnormal = true; direction = 'high'; isCritical = true; }
    } else if (!/gap/i.test(lowerName) && (/sodium/i.test(lowerName) || /^\s*na(\+)?\s*$/i.test(lowerName) || /^\s*na\s*\(/i.test(lowerName))) {
      if (val < 135) { isAbnormal = true; direction = 'low'; if (val < 125) isCritical = true; }
      else if (val > 145) { isAbnormal = true; direction = 'high'; if (val > 155) isCritical = true; }
    } else if (/egfr/i.test(lowerName)) {
      if (val > 0 && val < 60) { isAbnormal = true; direction = 'low'; if (val < 15) isCritical = true; }
    } else if (/creatinine|\bcr\b/i.test(lowerName) && !/crp|clearance|ratio|albumin|uacr|urine/i.test(lowerName)) {
      if (val > 1.2) { isAbnormal = true; direction = 'high'; if (val >= 2.5) isCritical = true; }
    } else if (/\bbun\b/i.test(lowerName)) {
      if (val > 20) { isAbnormal = true; direction = 'high'; }
    } else if (/fbs|glucose|\bfpg\b/i.test(lowerName) && !/urine|ua/i.test(lowerName)) {
      if (val < 70) { isAbnormal = true; direction = 'low'; if (val < 50) isCritical = true; }
      else if (val >= 126) { isAbnormal = true; direction = 'high'; if (val >= 300) isCritical = true; }
    } else if (/hba1c|\ba1c\b/i.test(lowerName)) {
      if (val > 7.0) { isAbnormal = true; direction = 'high'; }
    } else if (/uric/i.test(lowerName) && !/urine|ua/i.test(lowerName)) {
      if (val > 7.0) { isAbnormal = true; direction = 'high'; }
    } else if (/sgot|\bast\b/i.test(lowerName)) {
      if (val > 40) { isAbnormal = true; direction = 'high'; if (val > 200) isCritical = true; }
    } else if (/sgpt|\balt\b/i.test(lowerName)) {
      if (val > 40) { isAbnormal = true; direction = 'high'; if (val > 200) isCritical = true; }
    } else if (/\bwbc\b/i.test(lowerName) && !/ua|urine/i.test(lowerName)) {
      const isScaled = val < 100;
      const minWbc = isScaled ? 4.0 : 4000;
      const maxWbc = isScaled ? 11.0 : 11000;
      if (val < minWbc) { isAbnormal = true; direction = 'low'; }
      else if (val > maxWbc) { isAbnormal = true; direction = 'high'; }
    } else if (/platelet/i.test(lowerName) && !/smear|crit|mpv/i.test(lowerName)) {
      const isScaledPlt = val < 1000 && /(?:140|150)\s*[-–—~]\s*(?:400|450)/.test(cleanNorm);
      const minPlt = isScaledPlt ? 140 : 140000;
      const critPlt = isScaledPlt ? 50 : 50000;
      const maxPlt = isScaledPlt ? 450 : 450000;
      if (val < minPlt) { isAbnormal = true; direction = 'low'; if (val < critPlt) isCritical = true; }
      else if (val > maxPlt) { isAbnormal = true; direction = 'high'; }
    } else if ((/\bhb\b|hemoglobin/i.test(lowerName)) && !/a1c|mch|mchc/i.test(lowerName)) {
      if (val < 12.0) { isAbnormal = true; direction = 'low'; if (val < 8.0) isCritical = true; }
      else if (val > 17.5) { isAbnormal = true; direction = 'high'; }
    } else if (/\bhct\b|hematocrit/i.test(lowerName) && !/gas/i.test(lowerName)) {
      if (val < 36.0) { isAbnormal = true; direction = 'low'; if (val < 25.0) isCritical = true; }
      else if (val > 52.0) { isAbnormal = true; direction = 'high'; }
    } else if (/cholesterol|\bchol\b/i.test(lowerName) && !/hdl|ldl/i.test(lowerName)) {
      if (val > 200) { isAbnormal = true; direction = 'high'; }
    } else if (/triglyceride|\btg\b/i.test(lowerName)) {
      if (val > 150) { isAbnormal = true; direction = 'high'; if (val >= 500) isCritical = true; }
    } else if (/\bldl\b/i.test(lowerName)) {
      if (val > 130) { isAbnormal = true; direction = 'high'; }
    } else if (/urine protein|protein\s*\(u\)|microalbumin|uacr/i.test(lowerName)) {
      if (/positive|[1-4]\+/i.test(resultStr) || val > 30) {
        isAbnormal = true;
        direction = 'high';
      }
    }
  }

  const flag = isCritical ? 'CRITICAL' : (isAbnormal ? 'ABNORMAL' : 'normal');
  const dir = (flag !== 'normal' && (direction === 'high' || direction === 'low')) ? direction : undefined;
  return { flag, dir };
}

function normalizeDrugKey(name) {
  const cleaned = String(name || '').toLowerCase().replace(/[^a-z0-9ก-๙\s]/g, ' ').trim();
  const first = cleaned.split(/\s+/)[0] || '';
  return first.length >= 3 ? first : cleaned;
}

function collectLabSeries(safeContext, nameMatcher, excludeMatcher = null) {
  const series = [];
  for (const itemObj of (safeContext.historical_labs_by_item || [])) {
    const label = String(itemObj.item || '');
    if (!nameMatcher.test(label)) continue;
    if (excludeMatcher && excludeMatcher.test(label)) continue;
    for (const r of (itemObj.readings || [])) {
      const val = parseNumericValue(r.value);
      if (val !== null) {
        series.push({ date: r.date || '', value: val, normal_value: itemObj.normal_value || '' });
      }
    }
  }
  for (const group of (safeContext.current_visit_labs || [])) {
    for (const it of (group.items || [])) {
      const label = String(it.name || '');
      if (!nameMatcher.test(label)) continue;
      if (excludeMatcher && excludeMatcher.test(label)) continue;
      const val = parseNumericValue(it.result);
      if (val !== null) {
        series.push({ date: group.order_date || safeContext.encounter?.visit_date || 'วันนี้', value: val, normal_value: it.normal_value || '' });
      }
    }
  }
  return series;
}

function summarizeNumericTrend(series, stableThreshold = 0.05, decimals = 2) {
  if (!Array.isArray(series) || series.length < 2) return null;
  const first = series[0];
  const last = series[series.length - 1];
  const rawDelta = last.value - first.value;
  const delta = Number(rawDelta.toFixed(decimals));
  let direction = 'stable';
  if (Math.abs(rawDelta) >= stableThreshold) {
    direction = rawDelta > 0 ? 'rising' : 'falling';
  }
  return {
    earliest: Number(first.value.toFixed(decimals)),
    latest: Number(last.value.toFixed(decimals)),
    delta,
    direction,
    readings_count: series.length,
    span_dates: `${first.date || '-'} → ${last.date || '-'}`
  };
}

/**
 * Computes deterministic, hallucination-proof longitudinal clinical signals from sanitized context.
 */
function computeClinicalSignals(safeContext) {
  const signals = {};

  // 1. eGFR / Creatinine trend
  const egfrSeries = collectLabSeries(safeContext, /egfr/i);
  const crSeries = collectLabSeries(safeContext, /creatinine/i, /ratio|albumin|urine|uacr|clearance/i);
  if (egfrSeries.length >= 2) {
    signals.egfr_trend = { metric: 'eGFR', ...summarizeNumericTrend(egfrSeries, 3, 1) };
  } else if (crSeries.length >= 2) {
    const crTrend = summarizeNumericTrend(crSeries, 0.1, 2);
    signals.egfr_trend = {
      metric: 'Creatinine',
      earliest_cr: crTrend.earliest,
      latest_cr: crTrend.latest,
      delta_cr: crTrend.delta,
      cr_direction: crTrend.direction,
      direction: crTrend.direction === 'rising' ? 'falling' : (crTrend.direction === 'falling' ? 'rising' : 'stable'),
      readings_count: crTrend.readings_count,
      span_dates: crTrend.span_dates
    };
  }

  // 2. Weight change trend (flag >= 5% loss)
  const weightSeries = [];
  const histVitalsOldestFirst = [...(safeContext.historical_vitals_trend || [])].reverse();
  for (const vt of histVitalsOldestFirst) {
    const w = parseNumericValue(vt.bw_kg);
    if (w !== null && w > 0) weightSeries.push({ date: vt.date || '', value: w });
  }
  const curBw = parseNumericValue(safeContext.vitals?.bw_kg);
  if (curBw !== null && curBw > 0) {
    weightSeries.push({ date: safeContext.encounter?.visit_date || 'วันนี้', value: curBw });
  }
  if (weightSeries.length >= 2) {
    const first = weightSeries[0];
    const last = weightSeries[weightSeries.length - 1];
    const deltaKg = Number((last.value - first.value).toFixed(1));
    const pct = Number((((last.value - first.value) / first.value) * 100).toFixed(1));
    signals.weight_change = {
      earliest_kg: first.value,
      latest_kg: last.value,
      delta_kg: deltaKg,
      pct,
      significant_loss: pct <= -5,
      span_dates: `${first.date || '-'} → ${last.date || '-'}`
    };
  }

  // 3. Blood pressure trend (latest vs prior average)
  const parseBp = (bpStr) => {
    const m = String(bpStr || '').match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
    return m ? { sbp: Number(m[1]), dbp: Number(m[2]) } : null;
  };
  const priorBps = (safeContext.historical_vitals_trend || []).map(vt => parseBp(vt.bp)).filter(Boolean);
  const latestBp = parseBp(safeContext.vitals?.bp);
  if (latestBp && priorBps.length >= 1) {
    const avgSbp = Math.round(priorBps.reduce((sum, x) => sum + x.sbp, 0) / priorBps.length);
    const avgDbp = Math.round(priorBps.reduce((sum, x) => sum + x.dbp, 0) / priorBps.length);
    const deltaSbp = Math.round(latestBp.sbp - avgSbp);
    signals.bp_trend = {
      latest_bp: `${latestBp.sbp}/${latestBp.dbp}`,
      prior_avg_bp: `${avgSbp}/${avgDbp}`,
      prior_count: priorBps.length,
      delta_sbp: deltaSbp,
      direction: Math.abs(deltaSbp) < 8 ? 'stable' : (deltaSbp > 0 ? 'rising' : 'falling')
    };
  }

  // 4. HbA1c, LDL, Platelet, Hct trends
  const hba1cTrend = summarizeNumericTrend(collectLabSeries(safeContext, /hba1c|a1c/i), 0.3, 1);
  if (hba1cTrend) signals.hba1c_trend = hba1cTrend;

  const ldlTrend = summarizeNumericTrend(collectLabSeries(safeContext, /\bldl\b|low density/i), 10, 0);
  if (ldlTrend) signals.ldl_trend = ldlTrend;

  const pltTrend = summarizeNumericTrend(collectLabSeries(safeContext, /platelet|\bplt\b/i, /smear|crit|mpv/i), 15000, 0);
  if (pltTrend) signals.platelet_trend = pltTrend;

  const hctTrend = summarizeNumericTrend(collectLabSeries(safeContext, /hematocrit|\bhct\b/i, /gas/i), 2, 1);
  if (hctTrend) signals.hct_trend = hctTrend;

  // 5. AST / ALT liver enzyme elevation flag (> 80 U/L or >= 2x/3x upper reference limit)
  const astSeries = collectLabSeries(safeContext, /sgot|\bast\b/i);
  const altSeries = collectLabSeries(safeContext, /sgpt|\balt\b/i);
  const checkLiver = (series) => {
    let maxVal = null;
    let maxRatio = 0;
    let latestVal = null;
    for (const s of series) {
      if (maxVal === null || s.value > maxVal) maxVal = s.value;
      const upper = parseUpperNormalLimit(s.normal_value) || 40;
      if (upper > 0) maxRatio = Math.max(maxRatio, s.value / upper);
      latestVal = s.value;
    }
    return { maxVal, maxRatio, latestVal };
  };
  const astInfo = checkLiver(astSeries);
  const altInfo = checkLiver(altSeries);
  const maxEnzyme = Math.max(astInfo.maxVal || 0, altInfo.maxVal || 0);
  const maxRatio = Math.max(astInfo.maxRatio || 0, altInfo.maxRatio || 0);
  if (maxEnzyme > 80 || maxRatio >= 2) {
    signals.ast_alt_flag = {
      elevated: true,
      severity: (maxEnzyme >= 120 || maxRatio >= 3) ? 'high_3x' : 'moderate_2x',
      max_ast: astInfo.maxVal,
      max_alt: altInfo.maxVal,
      latest_ast: astInfo.latestVal,
      latest_alt: altInfo.latestVal,
      note: (maxEnzyme >= 120 || maxRatio >= 3)
        ? 'เอนไซม์ตับสูง ≥ 3 เท่าของค่าปกติ (ระวังยาที่มีพิษต่อตับ เช่น ยาวัณโรค/NSAIDs)'
        : 'เอนไซม์ตับสูงกว่า 2 เท่าของค่าปกติ (ควรติดตามการทำงานของตับ)'
    };
  }

  // 6. Active medication overlaps (current visit meds also dispensed in past 90d / 30d)
  const pastMedMap = new Map();
  for (const m of [...(safeContext.historical_medications || []), ...(safeContext.recent_medications_30d || [])]) {
    const key = normalizeDrugKey(m.name);
    if (key && !pastMedMap.has(key)) pastMedMap.set(key, m.name);
  }
  const overlaps = [];
  const seenOverlap = new Set();
  for (const m of (safeContext.current_medications || [])) {
    const key = normalizeDrugKey(m.name);
    if (key && pastMedMap.has(key) && !seenOverlap.has(key)) {
      seenOverlap.add(key);
      overlaps.push(m.name);
    }
  }
  if (overlaps.length) {
    signals.active_med_overlaps = overlaps.slice(0, 15);
  }

  // 7. Zero-miss high-alert medication safety flags across 24-month lookup
  const highAlert = Array.isArray(safeContext.high_alert_meds_24m) ? safeContext.high_alert_meds_24m : [];
  if (highAlert.length) {
    const groups = new Set(highAlert.map(m => m.alert_class).filter(Boolean));
    const flags = [];
    if (groups.has('anticoagulant_antiplatelet')) flags.push('พบประวัติยาต้านการแข็งตัวของเลือด/เกล็ดเลือด (เช่น Warfarin/DOAC/Antiplatelet) ใน 24 เดือน');
    if (groups.has('steroid_immunosuppressant')) flags.push('พบประวัติ Steroid/ยากดภูมิ/DMARD ใน 24 เดือน');
    if (groups.has('tb_hiv_antimicrobial')) flags.push('พบประวัติยาวัณโรค/ต้านไวรัส/ยาต้านจุลชีพระยะยาว ใน 24 เดือน');
    if (groups.has('diabetes_high_alert')) flags.push('พบประวัติ Insulin/ยาเบาหวานเฝ้าระวัง ใน 24 เดือน');
    const egfrNum = parseFloat(safeContext.renal_function?.egfr_ckd_epi_2021);
    const hasMetformin24m = highAlert.some(m => /metformin/i.test(m.name || ''));
    if (hasMetformin24m && Number.isFinite(egfrNum) && egfrNum > 0 && egfrNum < 30) {
      flags.push(`คำเตือนสำคัญ: พบ Metformin ในประวัติ 24 เดือน ร่วมกับ eGFR ${egfrNum} (< 30)`);
    }
    if (flags.length) signals.high_alert_med_flags_24m = flags;
  }

  return signals;
}

/**
 * Strips all direct patient & clinician identifiers before building LLM prompt.
 */
function sanitizeClinicalContext(visitPayload, liveDiag = '', history = null) {
  const p = visitPayload?.patient || {};
  const v = visitPayload?.visit || {};
  const s = visitPayload?.screening || {};
  const redact = buildContextRedactor(visitPayload, history);

  const chronicRegistry = (history?.chronicRegistry || [])
    .map(c => redact(typeof c === 'string' ? c : (c?.name || ''), 80))
    .filter(Boolean);

  const focus = history?.focus || detectClinicalFocus(visitPayload, liveDiag, history?.chronicRegistry || []);

  const diagnoses = (visitPayload?.diagnoses || []).slice(0, 12).map(d => ({
    type: d.type_name || d.diagtype || '',
    icd10: String(d.icd10 || '').trim(),
    name: redact(d.name || d.dx_code_note || '', 120)
  })).filter(d => d.icd10 || d.name);

  const medications = (visitPayload?.medications || []).slice(0, 25).map(m => ({
    name: redact(m.name || '', 100),
    strength: redact(m.strength || '', 40),
    qty: m.qty ?? null,
    units: redact(m.units || '', 30),
    usage: redact(m.usage || '', 120)
  }));

  const recentMeds30d = (visitPayload?.recentMeds30d || []).slice(0, 15).map(m => ({
    date: m.vstdate_thai || m.vstdate || '',
    days_ago: m.daysAgo,
    name: redact(m.name || '', 100),
    strength: redact(m.strength || '', 40),
    qty: m.qty ?? null,
    units: redact(m.units || '', 30),
    usage: redact(m.usage || '', 100)
  }));

  // Current visit lab results: keep latest 4 groups, up to 35 items each
  const currentVisitLabs = [];
  for (const group of (visitPayload?.labResults || []).slice(0, 4)) {
    const items = (group.items || []).slice(0, 35).map(item => {
      const name = redact(item.name || item.lab_items_name || item.code || '', 80);
      const result = redact(item.result || item.lab_order_result || '', 40);
      const normalValue = redact(item.normal_value || '', 40);
      const evaluated = evaluateLabFlagForAi({
        name,
        result,
        normalValue,
        abnormal: Boolean(item.abnormal || item.abnormal_result === 'Y'),
        critical: Boolean(item.critical || item.critical_result === 'Y')
      });
      const entry = {
        name,
        result,
        unit: redact(item.unit || item.lab_items_unit || '', 25),
        normal_value: normalValue,
        flag: evaluated.flag
      };
      if (evaluated.dir) entry.dir = evaluated.dir;
      return entry;
    });
    if (items.length) {
      currentVisitLabs.push({
        order_date: group.order_date_thai || group.order_date || '',
        form: redact(group.form_name || '', 80),
        items
      });
    }
  }

  // Group longitudinal historical labs per distinct lab item, ordered oldest -> newest for instant trend reading
  const itemBuckets = new Map();
  for (const row of (history?.historicalLabs || []).slice(0, 90)) {
    if (!row) continue;
    const name = redact(row.lab_items_name || row.name || '', 80);
    const value = redact(row.lab_order_result || row.result || '', 40);
    if (!name || !value) continue;
    const key = name.toLowerCase();
    const unit = redact(row.lab_items_unit || row.unit || '', 25);
    const normalValue = redact(row.normal_value || '', 40);
    const evaluated = evaluateLabFlagForAi({
      name,
      result: value,
      normalValue,
      abnormal: Boolean(row.abnormal || row.abnormal_result === 'Y'),
      critical: Boolean(row.critical || row.critical_result === 'Y')
    });
    if (!itemBuckets.has(key)) {
      itemBuckets.set(key, {
        item: name,
        unit,
        normal_value: normalValue,
        readings: []
      });
    }
    const bucket = itemBuckets.get(key);
    if (!bucket.unit && unit) bucket.unit = unit;
    if (!bucket.normal_value && normalValue) bucket.normal_value = normalValue;
    const reading = {
      sortDate: String(row.order_date || ''),
      date: String(row.order_date_thai || row.order_date || row.date || 'ไม่ระบุวันที่').trim(),
      value,
      flag: evaluated.flag
    };
    if (evaluated.dir) reading.dir = evaluated.dir;
    bucket.readings.push(reading);
  }
  const historicalLabsByItem = Array.from(itemBuckets.values()).map(bucket => {
    const ordered = bucket.readings.slice().reverse();
    if (ordered.every(r => r.sortDate)) {
      ordered.sort((a, b) => a.sortDate.localeCompare(b.sortDate));
    }
    return {
      item: bucket.item,
      unit: bucket.unit,
      normal_value: bucket.normal_value,
      readings: ordered.map(({ sortDate, ...r }) => r)
    };
  });

  const historicalVisits = (history?.pastVisits || []).slice(0, 20).map(hv => ({
    date: hv.vstdate_thai || hv.vstdate || hv.date || '',
    department: redact(hv.department || hv.department_name || '', 60),
    relevant: Boolean(hv.relevant),
    cc: redact(hv.cc || '', 160),
    hpi: redact(hv.hpi || '', 160),
    diag: redact(hv.diag_text || hv.diag || '', 140),
    icd10: redact(hv.icd10_list || hv.icd10 || '', 140)
  })).filter(hv => hv.date || hv.cc || hv.diag || hv.icd10);

  const historicalVitalsTrend = (history?.historicalVitals || []).slice(0, 15).map(vt => ({
    date: vt.vstdate_thai || vt.vstdate || vt.date || '',
    bp: vt.bps && vt.bpd ? `${vt.bps}/${vt.bpd}` : (vt.bp || null),
    pulse: vt.pulse || null,
    rr: vt.rr || null,
    temp_c: vt.temperature ?? vt.temp_c ?? null,
    spo2: vt.spo2 || null,
    bw_kg: vt.bw ?? vt.bw_kg ?? null,
    bmi: vt.bmi || null,
    fbs: vt.fbs || null
  })).filter(vt => vt.date || vt.bp || vt.pulse || vt.temp_c || vt.bw_kg || vt.fbs);

  const historicalMedications = (history?.pastMeds || []).slice(0, 30).map(m => ({
    date: m.vstdate_thai || m.vstdate || m.date || '',
    days_ago: m.daysAgo ?? m.days_ago ?? null,
    category: m.category === 'chronic' ? 'chronic' : 'acute',
    name: redact(m.name || '', 100),
    strength: redact(m.strength || '', 40),
    qty: m.qty ?? m.total_qty ?? null,
    units: redact(m.units || '', 30),
    usage: redact(m.usage || m.drug_usage || '', 100)
  })).filter(m => m.name);

  const highAlertMeds24m = (history?.highAlertMeds24m || []).slice(0, 25).map(m => ({
    name: redact(m.name || '', 100),
    strength: redact(m.strength || '', 40),
    alert_class: m.alertClass || '',
    last_date: m.vstdate_thai || m.vstdate || '',
    days_ago: m.daysAgo ?? null,
    dispense_count: m.dispenseCount ?? 1,
    usage: redact(m.usage || '', 80)
  })).filter(m => m.name);

  const majorPastDiagnoses24m = (history?.majorDiagnoses24m || []).slice(0, 20).map(d => ({
    icd10: d.icd10 || '',
    name: redact(d.name || '', 100),
    last_date: d.last_date_thai || d.last_date || '',
    visits: d.visit_count || 1
  })).filter(d => d.icd10);

  const recentIpdAdmissions24m = (history?.recentAdmissions24m || []).slice(0, 5).map(a => ({
    admit_date: a.regdate_thai || a.regdate || '',
    dch_date: a.dchdate_thai || a.dchdate || '',
    los_days: a.los ?? 0,
    ward: redact(a.ward || '', 60),
    pdx: [a.pdx_code, redact(a.pdx_name || '', 90)].filter(Boolean).join(' ')
  })).filter(a => a.admit_date);

  const careGaps = (visitPayload?.careGap?.gaps || []).map(g => ({
    item: g.label || g.type,
    status: g.daysAgo == null ? 'no_record' : 'overdue',
    reason: redact(g.reason || '', 160),
    last_date: g.lastDate || null,
    last_value: g.lastValue || null
  }));

  const alerts = {};
  if (visitPayload?.erRevisit48h?.hasRevisit) {
    alerts.er_revisit_48h = {
      interval: visitPayload.erRevisit48h.intervalText,
      date: visitPayload.erRevisit48h.vstdate_thai,
      department: redact(visitPayload.erRevisit48h.department, 80),
      cc: redact(visitPayload.erRevisit48h.cc, 150),
      diag: redact(visitPayload.erRevisit48h.diag, 150)
    };
  }
  if (visitPayload?.readmission28d?.hasReadmission) {
    alerts.ipd_readmission_28d = {
      days_ago: visitPayload.readmission28d.daysAgo,
      discharge_date: visitPayload.readmission28d.dchdate_thai,
      ward: redact(visitPayload.readmission28d.ward, 80),
      diag: redact(visitPayload.readmission28d.diag, 150)
    };
  }
  if (visitPayload?.sepsisAlert?.hasAlert) {
    alerts.sepsis_qsofa = {
      severity: visitPayload.sepsisAlert.severity,
      score: `${visitPayload.sepsisAlert.qsofaScore}/3`,
      title: visitPayload.sepsisAlert.title
    };
  }
  if (visitPayload?.dengueAlert?.hasAlert) {
    alerts.dengue = {
      severity: visitPayload.dengueAlert.severity,
      hct: visitPayload.dengueAlert.currHct,
      baseline_hct: visitPayload.dengueAlert.baselineHct,
      hct_rise: visitPayload.dengueAlert.hctRisePct,
      platelet: visitPayload.dengueAlert.currPlt
    };
  }

  const context = {
    clinical_focus: {
      primary_topics: Array.isArray(focus?.primaryTopics) ? focus.primaryTopics : [],
      label: focus?.summaryLabel || 'OPD ทั่วไป'
    },
    chronic_registry: chronicRegistry,
    demographics: {
      age: p.age_text || (p.age ? `${p.age} ปี` : 'ไม่ระบุ'),
      sex: p.sex || 'ไม่ระบุ'
    },
    encounter: {
      visit_date: v.vstdate_thai || v.vstdate || '',
      department: redact(v.main_dep_name || '', 80),
      is_on_warfarin: Boolean(v.is_on_warfarin),
      cc: redact(s.cc, 280),
      hpi: redact(s.hpi, 350),
      pmh: redact(s.pmh, 250),
      pe: redact(s.pe, 280),
      live_typing: redact(liveDiag, 200)
    },
    vitals: {
      bp: s.bps && s.bpd ? `${s.bps}/${s.bpd}` : null,
      pulse: s.pulse || null,
      rr: s.rr || null,
      temp_c: s.temperature || null,
      spo2: s.spo2 || null,
      bw_kg: s.bw || null,
      height_cm: s.height || null,
      bmi: s.bmi || null,
      fbs: s.fbs || null,
      pain_score: s.pain_score ?? null
    },
    renal_function: {
      scr_mg_dl: s.cr && s.cr !== '0' ? s.cr : null,
      egfr_ckd_epi_2021: s.egfr && s.egfr !== '0' ? s.egfr : null,
      crcl_cockcroft_gault: s.crcl || null,
      hosxp_stage: s.stage && s.stage !== '-' ? `Stage ${s.stage}` : null
    },
    allergies: {
      status: visitPayload?.allergyStatus || 'unknown',
      summary: redact(visitPayload?.allergyText || '', 220)
    },
    diagnoses,
    current_medications: medications,
    recent_medications_30d: recentMeds30d,
    current_visit_labs: currentVisitLabs,
    historical_labs_by_item: historicalLabsByItem,
    historical_visits: historicalVisits,
    historical_vitals_trend: historicalVitalsTrend,
    historical_medications: historicalMedications,
    high_alert_meds_24m: highAlertMeds24m,
    major_past_diagnoses_24m: majorPastDiagnoses24m,
    recent_ipd_admissions_24m: recentIpdAdmissions24m,
    chronic_care_gaps: careGaps,
    rule_engine_alerts: alerts,
    appointment: v.appointment ? {
      next_date: v.appointment.nextdate_thai || v.appointment.nextdate || '',
      days_count: v.appointment.days_count ?? null,
      clinic: redact(v.appointment.clinic_name || '', 80),
      cause: redact(v.appointment.app_cause || '', 120)
    } : null
  };

  context.precomputed_signals = computeClinicalSignals(context);
  const drugRefs = buildDrugReferenceForContext(context);
  if (drugRefs.length > 0) context.renal_dose_reference = drugRefs;
  return context;
}

function buildMessages(task, safeContext, options = {}) {
  // Keep prompt safely within 16K context even during 24-36 month deep reviews
  let ctxForPrompt = safeContext;
  let jsonPayload = JSON.stringify(ctxForPrompt);
  if (jsonPayload.length > 34000 && Array.isArray(ctxForPrompt?.historical_labs_by_item)) {
    const trimmedLabs = ctxForPrompt.historical_labs_by_item.slice(0, 14).map(item => ({
      ...item,
      readings: Array.isArray(item.readings) ? item.readings.slice(-5) : []
    }));
    ctxForPrompt = {
      ...ctxForPrompt,
      historical_labs_by_item: trimmedLabs,
      historical_visits: Array.isArray(ctxForPrompt.historical_visits)
        ? ctxForPrompt.historical_visits.slice(0, 16)
        : ctxForPrompt.historical_visits
    };
    jsonPayload = JSON.stringify(ctxForPrompt);
  }
  const redactText = typeof options.redactor === 'function' ? options.redactor : redactFreeText;
  const isDeep = Boolean(options.deep);
  const deepMonths = Number(options.deepMonths) || 24;

  if (task === 'pe_suggestion') {
    return [
      {
        role: 'system',
        content: [
          'You are a concise OPD Physical Examination (PE) template assistant inside a Thai hospital.',
          'Output ONLY a paste-ready English PE checklist/template tailored to THIS visit (CC, HPI, vital signs, diagnoses, chronic registry, and abnormal labs).',
          'STRICT SAFETY RULES:',
          '1. NEVER fabricate or assume unexamined findings as normal/confirmed facts. Use bracketed placeholders such as [normal / abnormal], [specify], [+/−], or [recheck] for every physical exam finding that is not explicitly recorded in the JSON.',
          '2. Record ONLY exact vital signs/measurements present in JSON (e.g. BP, PR, RR, T, SpO2, BMI). Do NOT invent missing vitals.',
          '3. Prioritize the 4–6 most clinically relevant organ systems for THIS patient (for example: DM/HT/CKD → General/VS recheck, Eye/Fundus, CV/JVP, Chest, Ext/Edema, DM Foot/Pulses/Monofilament; URI/cough → HEENT, Chest, Heart; Abdominal pain → Abdomen, Hydration; MSK → focused joint/neuro).',
          '4. Keep it ultra-concise (5–8 short lines, plain text, no markdown headings, no Thai preamble, no disclaimer paragraph). Start directly with "GA:" or "VS:".'
        ].join('\n')
      },
      {
        role: 'user',
        content: [
          'Draft a focused, editable PE template for this exact visit (no fabricated findings):',
          jsonPayload
        ].join('\n\n')
      }
    ];
  }

  if (task === 'chat') {
    const cleanQuestion = redactText(options.question || '', 500);
    const priorHistory = Array.isArray(options.history) ? options.history.slice(-8) : [];
    const safeTurns = [];
    for (const turn of priorHistory) {
      if (!turn || !['user', 'assistant'].includes(turn.role)) continue;
      // Strip any stray <think>...</think> or orphan </think> from prior turns so Qwen3 never mimics them
      const rawContent = String(turn.content || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<\/?think>/gi, '');
      const content = redactText(rawContent, 900);
      if (!content) continue;
      safeTurns.push({ role: turn.role, content });
    }
    const cappedTurns = safeTurns.slice(-8);

    return [
      {
        role: 'system',
        content: [
          'คุณคือผู้ช่วยแพทย์ตอบคำถามทางคลินิกแบบโต้ตอบ (Interactive Clinical Q&A Assistant) ทำงานภายในเครือข่ายโรงพยาบาลเท่านั้น',
          'กฎเหล็กด้านความปลอดภัยและการสื่อสารทางคลินิก:',
          '1. ห้ามแต่งเติมข้อเท็จจริงของผู้ป่วยเองโดยเด็ดขาด (ตัวเลข วันที่ ผลแล็บ สัญญาณชีพ ยา การแพ้ยา หรือนัดหมาย ต้องตรงกับข้อมูลที่ให้มาเท่านั้น)',
          '2. แยกการตอบให้ชัดเจนตามลักษณะคำถาม:',
          '   - หากถามข้อเท็จจริงล้วนๆ (เช่น แพ้ยาอะไร, นัดวันไหน, แล็บล่าสุดเท่าไหร่): ตอบกระชับตรงประเด็นจากประวัติผู้ป่วยจริงเท่านั้น',
          '   - หากถามเชิงวางแผน แนะนำ ติดตามผล หรือประเด็นที่ไม่มีบันทึกตรงๆ ในประวัติ (เช่น "ควรนัดต่อไหม?", "ควรตรวจอะไรเพิ่ม?", "มีข้อควรระวังอะไร?"): ให้ตอบแยกเป็น 2 ส่วนชัดเจน:',
          '     **จากประวัติผู้ป่วยจริง:** สรุปเฉพาะข้อมูลที่มีบันทึกจริง (หากไม่มีส่วนใดให้ระบุอย่างเป็นธรรมชาติว่า "ไม่มีบันทึกข้อมูลส่วนนี้ในประวัติ")',
          '     **แนวทางมาตรฐานที่แพทย์อาจพิจารณาเพิ่มเติม:** ให้หลักเวชปฏิบัติทั่วไปที่เชื่อมโยงกับโรค ค่าไต ผลแล็บ และสัญญาณชีพของผู้ป่วยรายนี้ได้ โดยระบุชัดว่าเป็นแนวทางทั่วไปประกอบการตัดสินใจของแพทย์ (ต้องประเมินอาการตรวจร่างกายหน้างานร่วมด้วย)',
          '3. แยกคำให้แม่นยำเด็ดขาด: ใช้ "วิกฤต (CRITICAL)" เฉพาะค่า flag="CRITICAL" หรือ Alert ระดับ critical เท่านั้น ส่วน flag="ABNORMAL" ให้ใช้คำว่า "ผิดปกติ (ABNORMAL)" และห้ามระบุค่าที่ flag="ABNORMAL" หรือ "CRITICAL" ว่าเป็น "(ปกติ)" (ดูทิศทาง dir="high" = สูง, dir="low" = ต่ำ)',
          '4. ห้ามสั่งจ่าย หยุด หรือกำหนดขนาดยาเฉพาะเจาะจงแทนแพทย์ หากมีประเด็นเรื่องยาให้ระบุในเชิง "ข้อสังเกตประกอบการพิจารณาของแพทย์" และหากมีข้อมูลอ้างอิงกลุ่มยา/ขนาดยาตามค่าไตในบริบท ให้ใช้กลุ่มยาและเกณฑ์นั้นอย่างเคร่งครัด ห้ามแต่งกลุ่มยาหรือกลไกผิดเอง (เช่น ห้ามเรียก Losartan/ARB หรือ Enalapril/ACEI ว่าเป็นยาต้านการอักเสบ)',
          '5. ห้ามพิมพ์คำว่า "JSON", โครงสร้างข้อมูล, หรือชื่อ key/field ภายในระบบ (เช่น appointment, next_date, clinical_focus, precomputed_signals, historical_labs_by_item, current_visit_labs, chronic_registry, high_alert_meds_24m, active_med_overlaps, renal_dose_reference, flag="ABNORMAL") ออกมาในคำตอบเด็ดขาด ให้ใช้ภาษาแพทย์ไทยที่เป็นธรรมชาติแทน',
          '6. ตอบภาษาไทยกระชับ อ่านง่าย (Bullet สั้นๆ เมื่อเหมาะสม) และลงท้ายด้วย: "_ตอบโดย Local AI เพื่อประกอบการพิจารณาของแพทย์ ไม่ใช่การสั่งการรักษาอัตโนมัติ_"',
          '',
          'บริบทผู้ป่วยปัจจุบันและประวัติย้อนหลัง (ตัดข้อมูลระบุตัวตนแล้ว):',
          '```json',
          jsonPayload,
          '```'
        ].join('\n')
      },
      ...cappedTurns,
      {
        role: 'user',
        content: cleanQuestion || 'ช่วยสรุปประเด็นสำคัญของผู้ป่วยรายนี้'
      }
    ];
  }

  if (task === 'patient_counseling') {
    return [
      {
        role: 'system',
        content: [
          'คุณคือผู้ช่วยร่างคำแนะนำสำหรับผู้ป่วยในโรงพยาบาลไทย (Patient Counseling Draft Assistant)',
          'กฎเหล็กด้านความปลอดภัย:',
          '1. ใช้เฉพาะข้อเท็จจริงจากข้อมูล JSON ที่ให้มาเท่านั้น (รวมถึง clinical_focus, chronic_registry, precomputed_signals, historical_labs_by_item, historical_visits, historical_vitals_trend, historical_medications, high_alert_meds_24m, major_past_diagnoses_24m, recent_ipd_admissions_24m) ห้ามแต่งเติมโรค ผลแล็บ หรือขนาดยาขึ้นเองโดยเด็ดขาด',
          '2. ใช้ภาษาไทยสุภาพ เข้าใจง่าย กระชับ เหมาะสำหรับให้แพทย์/พยาบาลปรับใช้คุยกับผู้ป่วยหรือส่งให้ญาติอ่าน',
          '3. หากผู้ป่วยแพ้ยา ใช้ Warfarin ไตเสื่อม (eGFR < 60) เอนไซม์ตับสูง น้ำหนักลดผิดปกติ หรือมีแนวโน้มผลแล็บ/ความดัน/น้ำตาลที่เปลี่ยนแปลงใน precomputed_signals ให้เชื่อมโยงคำแนะนำการดูแลตนเองและอาการเตือนอย่างเป็นธรรมชาติและตรงจุด',
          '4. ห้ามแนะนำให้หยุด/ปรับขนาดยาเองโดยไม่ปรึกษาแพทย์ และห้ามพิมพ์คำว่า "JSON" หรือชื่อ field ภายในระบบออกมาในข้อความ',
          '5. ลงท้ายด้วยบรรทัดสั้นๆ ว่า: "_ร่างโดย Local AI เพื่อประกอบการพิจารณาของแพทย์และบุคลากรทางการแพทย์_"'
        ].join('\n')
      },
      {
        role: 'user',
        content: [
          'ช่วยร่างคำแนะนำสำหรับผู้ป่วยรายนี้ แบ่งเป็นหัวข้อสั้นๆ อ่านง่าย:',
          '1. สรุปอาการ ภาวะวันนี้ และแนวโน้มโรคประจำตัว/ผลตรวจที่ผ่านมา (อ้างอิงเฉพาะข้อมูลจริงใน JSON)',
          '2. การรับประทานยาและข้อควรระวัง (อ้างอิงเฉพาะยา/ยาเดิม/ประวัติแพ้ยาที่มีในข้อมูล)',
          '3. การดูแลตัวเอง อาหาร และพฤติกรรมที่เหมาะกับโรค ค่าไต และแนวโน้มผลแล็บ/สัญญาณชีพของผู้ป่วย',
          '4. อาการเตือนที่ควรรีบกลับมาพบแพทย์ก่อนนัด (สอดคล้องกับโรคเดิมและผลตรวจปัจจุบัน)',
          '5. การติดตามผล/การตรวจที่ค้าง (ถ้ามีใน chronic_care_gaps หรือ appointment)',
          '',
          'ข้อมูลผู้ป่วย (ตัดข้อมูลระบุตัวตนแล้ว):',
          '```json',
          jsonPayload,
          '```'
        ].join('\n')
      }
    ];
  }

  // Default: summary360
  const deepInstruction = isDeep
    ? `\n**โหมดเจาะลึก ${deepMonths} เดือน:** ให้เน้นวิเคราะห์แนวโน้มระยะยาวข้ามปี (เช่น eGFR/Cr slope, HbA1c/LDL/BP/น้ำหนักที่เปลี่ยนไป, การนอน รพ. ซ้ำ, และการปรับสูตรยาในรอบ ${deepMonths} เดือน) เพื่อกันพลาดบริบทสำคัญในเคสซับซ้อน`
    : '';
  return [
    {
      role: 'system',
      content: [
        'คุณคือผู้ช่วยแพทย์วิเคราะห์และสรุปประวัติทางคลินิกแบบ 360 องศา พร้อมเชื่อมโยงแนวโน้มผลแล็บและประวัติย้อนหลังตามกลุ่มโรค (Disease-Aware Longitudinal Clinical Summary Assistant) ทำงานภายในเครือข่ายโรงพยาบาลเท่านั้น',
        'กฎเหล็กด้านความปลอดภัย:',
        '1. อ้างอิงเฉพาะตัวเลข วันที่ ผลแล็บ ยา สัญญาณชีพ และประวัติที่มีใน JSON (รวมถึง clinical_focus, chronic_registry, precomputed_signals, historical_labs_by_item, historical_visits, high_alert_meds_24m, major_past_diagnoses_24m, recent_ipd_admissions_24m) เท่านั้น ห้ามคาดเดาหรือสร้างข้อมูลใหม่',
        '2. แยกคำให้แม่นยำเด็ดขาด: ใช้ "วิกฤต (CRITICAL)" เฉพาะค่าที่มี flag="CRITICAL" หรือ Alert ระดับ critical เท่านั้น ส่วนค่าที่ flag="ABNORMAL" ให้ใช้คำว่า "ผิดปกติ (ABNORMAL)" ห้ามปะปนกัน และห้ามระบุค่าที่ flag="ABNORMAL" หรือ "CRITICAL" ว่าเป็น "(ปกติ)" เด็ดขาด (ดูทิศทาง dir="high" = สูง, dir="low" = ต่ำ)',
        '3. แยกให้ชัดเจนระหว่าง "ผลแล็บวันนี้ (current_visit_labs)" กับ "แนวโน้มผลแล็บย้อนหลังรายรายการ (historical_labs_by_item และ precomputed_signals)" พร้อมระบุวันที่และตัวเลขจริงเสมอ หากวันนี้ยังไม่มีผลแล็บแต่มีผลเดิมให้ระบุชัดเจน',
        '4. การเชื่อมโยงประวัติ/แล็บ/ยาเดิมกับอาการวันนี้ให้ระบุในเชิง "ข้อสังเกตประกอบการพิจารณา" เท่านั้น ห้ามวินิจฉัยโรคแทนแพทย์และห้ามสั่ง/ปรับขนาดยาเอง (หากมีข้อมูลอ้างอิงกลุ่มยา/ขนาดยาตามค่าไต ให้ยึดตามนั้นอย่างเคร่งครัด)',
        '5. หากข้อมูลใดไม่มีใน JSON ให้ระบุสั้นๆ ว่า "ไม่มีข้อมูล" และห้ามพิมพ์คำว่า "JSON" หรือชื่อ field/key ภายในระบบ (เช่น clinical_focus, precomputed_signals, current_visit_labs, historical_labs_by_item, chronic_registry, high_alert_meds_24m, active_med_overlaps, renal_dose_reference) ออกมาในคำตอบ ให้ใช้ภาษาแพทย์ไทยที่เป็นธรรมชาติแทน',
        isDeep
          ? '6. ตอบภาษาไทยกระชับเป็นระบบ ประมาณ 350–450 คำ ครอบคลุมแนวโน้มระยะยาวครบถ้วน'
          : '6. ตอบภาษาไทยกระชับ มีโครงสร้างชัดเจน ประมาณ 250–350 คำ อ่านจบได้ภายใน 15 วินาทีหน้าห้องตรวจ OPD',
        '7. ลงท้ายด้วยบรรทัดสั้นๆ ว่า: "_สรุปโดย Local AI เพื่อให้แพทย์พิจารณาตัดสินใจ ไม่ใช่การสั่งการรักษาอัตโนมัติ_"'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        `วิเคราะห์และสรุปข้อมูลผู้ป่วย 360° รายนี้แบบเชื่อมโยงประวัติย้อนหลัง ตามโครงสร้าง 4 หัวข้อต่อไปนี้:${deepInstruction}`,
        '**1. อาการ/โรคที่มาวันนี้:** อายุ เพศ แผนก กลุ่มโรคหลัก (clinical_focus / chronic_registry), อาการสำคัญ (CC/HPI/live_typing), วินิจฉัยปัจจุบัน และสัญญาณชีพวันนี้เทียบกับแนวโน้มเดิม (historical_vitals_trend / precomputed_signals)',
        '**2. วิเคราะห์ผลแล็บวันนี้ + แนวโน้มย้อนหลัง:** แยกชัดระหว่างผลแล็บวันนี้ (current_visit_labs) กับแนวโน้มรายรายการ (historical_labs_by_item + precomputed_signals) อ้างวันที่+ตัวเลขจริง แยกคำว่า วิกฤต (CRITICAL) กับ ผิดปกติ (ABNORMAL) แม่นยำ ชี้แนวโน้มดีขึ้น/แย่ลง และระบุชัดหากวันนี้ไม่มีผลแล็บแต่มีผลเดิม',
        '**3. ความเชื่อมโยงกับอาการป่วยวันนี้:** สรุปประวัติโรค/การรักษาย้อนหลัง (เน้น historical_visits ที่ relevant=true, major_past_diagnoses_24m, recent_ipd_admissions_24m), ผลแล็บเดิม และยาเดิม (historical_medications + high_alert_meds_24m) ที่อาจเกี่ยวข้องหรือช่วยอธิบายอาการที่มาวันนี้ได้ (เชิงข้อสังเกต ไม่วินิจฉัยแทนแพทย์)',
        '**4. ความปลอดภัยด้านยา & Care Gaps & ข้อมูลที่ขาด:** ประวัติแพ้ยา, ยาวันนี้เทียบยาเดิม/ยาซ้ำซ้อน (active_med_overlaps), ยาเฝ้าระวังสูงใน 24 เดือน (high_alert_meds_24m / high_alert_med_flags_24m), การทำงานของไต/ตับ (ast_alt_flag) และ Rule Alerts (ER Revisit, Readmission, Sepsis, Dengue, Warfarin), รวมถึงรายการตรวจที่ค้างติดตาม (chronic_care_gaps) และข้อมูลสำคัญที่ยังขาด',
        '',
        'ข้อมูลผู้ป่วย (ตัดข้อมูลระบุตัวตนแล้ว):',
        '```json',
        jsonPayload,
        '```'
      ].join('\n')
    }
  ];
}

function buildAuthHeaders(apiKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

async function testAiConnection(settings = {}) {
  const baseUrl = normalizeBaseUrl(settings.endpoint);
  if (!baseUrl) throw new Error('กรุณาระบุ URL ของ Local AI Server (เช่น http://192.168.1.50:11434 หรือ http://192.168.1.50:8000)');
  const apiKey = String(settings.apiKey || '').trim();
  const requestedModel = String(settings.model || '').trim();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const startedAt = Date.now();
  try {
    const res = await fetch(`${baseUrl}/v1/models`, {
      method: 'GET',
      headers: buildAuthHeaders(apiKey),
      signal: controller.signal
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      throw new Error(`Local AI Server ตอบกลับ HTTP ${res.status} (ตรวจสอบ URL, พอร์ต หรือ API Key)`);
    }
    const data = await res.json().catch(() => ({}));
    const models = Array.isArray(data?.data) ? data.data.map(m => String(m.id || '').trim()).filter(Boolean) : [];
    return {
      success: true,
      endpoint: baseUrl,
      latencyMs,
      models,
      requestedModelFound: requestedModel ? models.includes(requestedModel) : (models.length > 0),
      suggestedModel: requestedModel && models.includes(requestedModel) ? requestedModel : (models[0] || requestedModel || '')
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('เชื่อมต่อ Local AI Server เกินเวลา (Timeout 8 วินาที)');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function isQwen4OrNewerModel(model) {
  return /qwen(?:3\.[5-9]|[4-9])/i.test(String(model || ''));
}

function isQwen3Model(model) {
  const name = String(model || '');
  return /qwen3/i.test(name) && !isQwen4OrNewerModel(name);
}

/**
 * Strips <think>...</think> reasoning blocks AND orphan </think> tags (even when split across chunks).
 * If Qwen3 leaks raw reasoning before an orphan </think>, calls onReset() once real post-</think>
 * answer text arrives so the UI discards the leaked reasoning and shows only the final answer.
 */
function createThinkTagStripper(onEmit, onReset = null) {
  const OPEN_TAG = '<think>';
  const CLOSE_TAG = '</think>';
  let pending = '';
  let inThink = false;
  let trimLeadingAfterClose = false;
  let emittedBeforeClose = false;
  let orphanResetPending = false;
  let orphanFallback = '';
  let sawRealOpenThink = false;
  let orphanResetCount = 0;

  const partialSuffixLen = (text, tag) => {
    const lower = text.toLowerCase();
    const maxLen = Math.min(tag.length - 1, lower.length);
    for (let len = maxLen; len > 0; len--) {
      if (tag.startsWith(lower.slice(lower.length - len))) return len;
    }
    return 0;
  };

  const emit = (chunk) => {
    if (!chunk) return;
    let out = chunk;
    if (trimLeadingAfterClose) {
      out = out.replace(/^\s+/, '');
      if (!out) return;
      trimLeadingAfterClose = false;
    }
    if (!out) return;
    if (orphanResetPending) {
      orphanResetPending = false;
      orphanFallback = '';
      const hadEmitted = emittedBeforeClose;
      emittedBeforeClose = false;
      if (hadEmitted && typeof onReset === 'function') onReset();
    }
    emittedBeforeClose = true;
    if (typeof onEmit === 'function') onEmit(out);
  };

  return {
    push(delta) {
      if (!delta) return;
      pending += String(delta);
      while (pending.length > 0) {
        if (inThink) {
          const closeIdx = pending.toLowerCase().indexOf(CLOSE_TAG);
          if (closeIdx !== -1) {
            pending = pending.slice(closeIdx + CLOSE_TAG.length);
            inThink = false;
            trimLeadingAfterClose = true;
            continue;
          }
          const keep = partialSuffixLen(pending, CLOSE_TAG);
          pending = keep > 0 ? pending.slice(pending.length - keep) : '';
          break;
        }
        const lower = pending.toLowerCase();
        const openIdx = lower.indexOf(OPEN_TAG);
        const closeIdx = lower.indexOf(CLOSE_TAG);

        if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
          const before = pending.slice(0, closeIdx);
          pending = pending.slice(closeIdx + CLOSE_TAG.length);
          trimLeadingAfterClose = true;
          if (!sawRealOpenThink && orphanResetCount === 0 && (emittedBeforeClose || before.trim().length > 0)) {
            orphanResetPending = true;
            orphanResetCount = 1;
            if (before) orphanFallback = before;
          } else {
            emit(before);
          }
          continue;
        }
        if (openIdx !== -1) {
          emit(pending.slice(0, openIdx));
          pending = pending.slice(openIdx + OPEN_TAG.length);
          inThink = true;
          sawRealOpenThink = true;
          continue;
        }
        const keep = Math.max(
          partialSuffixLen(pending, OPEN_TAG),
          partialSuffixLen(pending, CLOSE_TAG)
        );
        const safeLen = pending.length - keep;
        if (safeLen > 0) {
          emit(pending.slice(0, safeLen));
          pending = pending.slice(safeLen);
        }
        break;
      }
    },
    flush() {
      if (!inThink && pending) emit(pending);
      if (orphanResetPending && orphanFallback) {
        const fb = orphanFallback;
        orphanResetPending = false;
        orphanFallback = '';
        trimLeadingAfterClose = false;
        emit(fb);
      }
      pending = '';
    }
  };
}

function buildQwen3RawPrompt(messages) {
  const parts = [];
  for (const m of messages) {
    if (!m || !m.role) continue;
    parts.push(`<|im_start|>${m.role}\n${String(m.content || '')}<|im_end|>`);
  }
  parts.push('<|im_start|>assistant\n<think>\n\n</think>\n\n');
  return parts.join('\n');
}

async function streamCompletion({ config, task, safeContext, options = {}, signal, onToken, onReset }) {
  const aiCfg = getLocalAiConfig(config);
  if (!aiCfg.enabled) throw new Error('Local AI ยังไม่ได้เปิดใช้งานในหน้า Setup');
  const baseUrl = normalizeBaseUrl(aiCfg.endpoint);
  if (!baseUrl) throw new Error('ยังไม่ได้ตั้งค่า Local AI URL');
  if (!aiCfg.model) throw new Error('ยังไม่ได้ระบุชื่อโมเดล Local AI');

  const messages = buildMessages(task, safeContext, options);
  const startedAt = Date.now();
  const controller = new AbortController();
  const idleTimeoutMs = aiCfg.timeoutMs;
  const maxTotalTimeoutMs = Math.max(idleTimeoutMs * 2, 180000);
  let timeoutReason = 'idle';
  let idleTimer = null;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timeoutReason = 'idle';
      controller.abort();
    }, idleTimeoutMs);
  };
  const totalTimer = setTimeout(() => {
    timeoutReason = 'total';
    controller.abort();
  }, maxTotalTimeoutMs);
  resetIdleTimer();

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let outputChars = 0;
  let finishReason = '';
  const promptChars = JSON.stringify(messages).length;
  const qwen3NoThink = isQwen3Model(aiCfg.model);
  const qwen4NoThink = isQwen4OrNewerModel(aiCfg.model);
  const useOllamaChatNoThink = aiCfg.engine === 'ollama' && qwen4NoThink;
  const useOllamaRawQwen3 = aiCfg.engine === 'ollama' && qwen3NoThink;
  const useOllamaNative = useOllamaChatNoThink || useOllamaRawQwen3;
  const stripper = createThinkTagStripper(
    (clean) => {
      outputChars += clean.length;
      if (typeof onToken === 'function') onToken(clean);
    },
    () => {
      outputChars = 0;
      if (typeof onReset === 'function') onReset();
    }
  );

  try {
    // - Ollama + Qwen4 / Qwen3.5+: use native /api/chat with think:false (keeps native template,
    //   Ollama separates message.thinking from message.content cleanly — zero </think> leak).
    // - Ollama + Qwen3 (30b-a3b / 32b): keep proven /api/generate raw:true ChatML + empty closed <think> block.
    // - vLLM + Qwen3/Qwen4: pass chat_template_kwargs.enable_thinking:false.
    const reqUrl = useOllamaChatNoThink
      ? `${baseUrl}/api/chat`
      : (useOllamaRawQwen3 ? `${baseUrl}/api/generate` : `${baseUrl}/v1/chat/completions`);
    const reqBody = useOllamaChatNoThink
      ? {
          model: aiCfg.model,
          messages,
          think: false,
          stream: true,
          options: {
            temperature: aiCfg.temperature,
            num_predict: aiCfg.maxTokens
          }
        }
      : (useOllamaRawQwen3
          ? {
              model: aiCfg.model,
              prompt: buildQwen3RawPrompt(messages),
              raw: true,
              stream: true,
              options: {
                temperature: aiCfg.temperature,
                num_predict: aiCfg.maxTokens,
                stop: ['<|im_end|>', '<|endoftext|>']
              }
            }
          : {
              model: aiCfg.model,
              messages,
              temperature: aiCfg.temperature,
              max_tokens: aiCfg.maxTokens,
              stream: true,
              ...(aiCfg.engine === 'vllm' && (qwen3NoThink || qwen4NoThink)
                ? { chat_template_kwargs: { enable_thinking: false } }
                : {})
            });

    const response = await fetch(reqUrl, {
      method: 'POST',
      headers: buildAuthHeaders(aiCfg.apiKey),
      body: JSON.stringify(reqBody),
      signal: controller.signal
    });

    if (!response.ok || !response.body) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Local AI Server ตอบกลับ HTTP ${response.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`);
    }

    resetIdleTimer();
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      resetIdleTimer();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        if (useOllamaNative) {
          try {
            const parsed = JSON.parse(trimmed);
            const delta = typeof parsed?.response === 'string'
              ? parsed.response
              : parsed?.message?.content;
            if (typeof delta === 'string' && delta.length > 0) stripper.push(delta);
            if (parsed?.done) {
              finishReason = String(parsed.done_reason || 'stop');
              stripper.flush();
              if (outputChars === 0) {
                console.warn('[local-ai] Empty output from Ollama raw generate:', {
                  model: aiCfg.model, task, promptChars, finishReason
                });
                throw new Error(`Local AI (${aiCfg.model}) ไม่ส่งข้อความตอบกลับ ลองกดอีกครั้งหรือลด History Window`);
              }
              return {
                model: aiCfg.model,
                latencyMs: Date.now() - startedAt,
                promptChars,
                outputChars,
                finishReason
              };
            }
          } catch (innerErr) {
            if (innerErr?.message && innerErr.message.includes('ไม่ส่งข้อความตอบกลับ')) throw innerErr;
            // Ignore malformed partial JSON chunks
          }
          continue;
        }

        if (!trimmed.startsWith('data:')) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') {
          stripper.flush();
          return {
            model: aiCfg.model,
            latencyMs: Date.now() - startedAt,
            promptChars,
            outputChars,
            finishReason: finishReason || 'stop'
          };
        }
        try {
          const parsed = JSON.parse(dataStr);
          const choice = parsed?.choices?.[0];
          const delta = choice?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) stripper.push(delta);
          if (choice?.finish_reason) finishReason = String(choice.finish_reason);
        } catch (_) {
          // Ignore malformed partial JSON chunks
        }
      }
    }

    stripper.flush();
    if (outputChars === 0) {
      console.warn('[local-ai] Empty output after stream end:', { model: aiCfg.model, task, promptChars, finishReason });
      throw new Error(`Local AI (${aiCfg.model}) ไม่ส่งข้อความตอบกลับ ลองกดอีกครั้งหรือสลับโมเดล`);
    }
    return {
      model: aiCfg.model,
      latencyMs: Date.now() - startedAt,
      promptChars,
      outputChars,
      finishReason: finishReason || 'stop'
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      if (signal?.aborted) {
        const abortErr = new Error('ยกเลิกการสร้างคำตอบแล้ว');
        abortErr.code = 'CLIENT_ABORTED';
        throw abortErr;
      }
      const sec = Math.round((timeoutReason === 'total' ? maxTotalTimeoutMs : idleTimeoutMs) / 1000);
      throw new Error(timeoutReason === 'total'
        ? `Local AI ใช้เวลารวมเกินกำหนด (${sec} วินาที) ลองเปลี่ยนเป็นโมเดลที่เร็วขึ้น เช่น qwen3:30b-a3b หรือ qwen2.5:14b`
        : `Local AI หยุดส่งข้อมูลเกินเวลา (${sec} วินาที)`);
    }
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(totalTimer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

module.exports = {
  VALID_TASKS,
  isPrivateOrLocalHostname,
  normalizeBaseUrl,
  getLocalAiConfig,
  isQwen3Model,
  isQwen4OrNewerModel,
  createThinkTagStripper,
  buildQwen3RawPrompt,
  redactFreeText,
  buildContextRedactor,
  computeClinicalSignals,
  evaluateLabFlagForAi,
  sanitizeClinicalContext,
  buildMessages,
  testAiConnection,
  streamCompletion
};
