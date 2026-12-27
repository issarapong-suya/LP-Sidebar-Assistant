'use strict';

/**
 * Local AI Service (On-Premise OpenAI-Compatible Client)
 * Supports vLLM and Ollama running strictly inside the hospital LAN.
 * Enforces:
 *   1. Private/local network only (never sends clinical data to public cloud APIs).
 *   2. Strict de-identification (strips HN, VN, CID, names, doctor identity, contact info).
 *   3. Streaming SSE responses with timeout & graceful fallback.
 */

const VALID_TASKS = new Set(['summary360', 'patient_counseling']);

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
  const maxTokens = Math.min(Math.max(Number(raw.maxTokens) || 700, 200), 2048);
  const temperature = Number.isFinite(Number(raw.temperature))
    ? Math.min(Math.max(Number(raw.temperature), 0), 1.0)
    : 0.2;
  return { enabled, engine, endpoint, model, apiKey, timeoutMs, maxTokens, temperature };
}

function redactFreeText(text, maxLen = 400) {
  if (!text) return '';
  return String(text)
    .replace(/\b\d{1}[-\s]?\d{4}[-\s]?\d{5}[-\s]?\d{2}[-\s]?\d{1}\b/g, '[CID_REDACTED]')
    .replace(/\b\d{13}\b/g, '[ID_REDACTED]')
    .replace(/\b0\d{1,2}[-\s]?\d{3}[-\s]?\d{4}\b/g, '[PHONE_REDACTED]')
    .replace(/\b(?:hn|vn|an)\s*[:#]?\s*\d{5,14}\b/gi, '[REF_REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Strips all direct patient & clinician identifiers before building LLM prompt.
 */
function sanitizeClinicalContext(visitPayload, liveDiag = '') {
  const p = visitPayload?.patient || {};
  const v = visitPayload?.visit || {};
  const s = visitPayload?.screening || {};

  const diagnoses = (visitPayload?.diagnoses || []).slice(0, 12).map(d => ({
    type: d.type_name || d.diagtype || '',
    icd10: String(d.icd10 || '').trim(),
    name: redactFreeText(d.name || d.dx_code_note || '', 120)
  })).filter(d => d.icd10 || d.name);

  const medications = (visitPayload?.medications || []).slice(0, 25).map(m => ({
    name: String(m.name || '').trim(),
    strength: String(m.strength || '').trim(),
    qty: m.qty ?? null,
    units: String(m.units || '').trim(),
    usage: redactFreeText(m.usage || '', 120)
  }));

  const recentMeds30d = (visitPayload?.recentMeds30d || []).slice(0, 15).map(m => ({
    date: m.vstdate_thai || m.vstdate || '',
    days_ago: m.daysAgo,
    name: String(m.name || '').trim(),
    strength: String(m.strength || '').trim(),
    qty: m.qty ?? null,
    units: String(m.units || '').trim(),
    usage: redactFreeText(m.usage || '', 100)
  }));

  // Compact lab results: keep latest 3 groups, prioritize abnormal/critical + key clinical labs
  const labSummary = [];
  for (const group of (visitPayload?.labResults || []).slice(0, 3)) {
    const items = (group.items || []).slice(0, 35).map(item => ({
      name: String(item.name || item.code || '').trim(),
      result: redactFreeText(item.result, 40),
      unit: String(item.unit || '').trim(),
      normal_value: String(item.normal_value || '').trim(),
      flag: item.critical ? 'CRITICAL' : (item.abnormal ? 'ABNORMAL' : 'normal')
    }));
    if (items.length) {
      labSummary.push({
        order_date: group.order_date_thai || group.order_date || '',
        form: String(group.form_name || '').trim(),
        items
      });
    }
  }

  const careGaps = (visitPayload?.careGap?.gaps || []).map(g => ({
    item: g.label || g.type,
    status: g.daysAgo == null ? 'no_record' : 'overdue',
    reason: g.reason || '',
    last_date: g.lastDate || null,
    last_value: g.lastValue || null
  }));

  const alerts = {};
  if (visitPayload?.erRevisit48h?.hasRevisit) {
    alerts.er_revisit_48h = {
      interval: visitPayload.erRevisit48h.intervalText,
      date: visitPayload.erRevisit48h.vstdate_thai,
      department: visitPayload.erRevisit48h.department,
      cc: redactFreeText(visitPayload.erRevisit48h.cc, 150),
      diag: redactFreeText(visitPayload.erRevisit48h.diag, 150)
    };
  }
  if (visitPayload?.readmission28d?.hasReadmission) {
    alerts.ipd_readmission_28d = {
      days_ago: visitPayload.readmission28d.daysAgo,
      discharge_date: visitPayload.readmission28d.dchdate_thai,
      ward: visitPayload.readmission28d.ward,
      diag: redactFreeText(visitPayload.readmission28d.diag, 150)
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

  return {
    demographics: {
      age: p.age_text || (p.age ? `${p.age} ปี` : 'ไม่ระบุ'),
      sex: p.sex || 'ไม่ระบุ'
    },
    encounter: {
      visit_date: v.vstdate_thai || v.vstdate || '',
      department: v.main_dep_name || '',
      is_on_warfarin: Boolean(v.is_on_warfarin),
      cc: redactFreeText(s.cc, 280),
      hpi: redactFreeText(s.hpi, 350),
      pmh: redactFreeText(s.pmh, 250),
      pe: redactFreeText(s.pe, 280),
      live_typing: redactFreeText(liveDiag, 200)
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
      summary: redactFreeText(visitPayload?.allergyText || '', 220)
    },
    diagnoses,
    current_medications: medications,
    recent_medications_30d: recentMeds30d,
    lab_results: labSummary,
    chronic_care_gaps: careGaps,
    rule_engine_alerts: alerts,
    appointment: v.appointment ? {
      next_date: v.appointment.nextdate_thai || v.appointment.nextdate || '',
      days_count: v.appointment.days_count ?? null,
      clinic: v.appointment.clinic_name || '',
      cause: redactFreeText(v.appointment.app_cause || '', 120)
    } : null
  };
}

function buildMessages(task, safeContext) {
  const jsonPayload = JSON.stringify(safeContext, null, 2);
  if (task === 'patient_counseling') {
    return [
      {
        role: 'system',
        content: [
          'คุณคือผู้ช่วยร่างคำแนะนำสำหรับผู้ป่วยในโรงพยาบาลไทย (Patient Counseling Draft Assistant)',
          'กฎเหล็กด้านความปลอดภัย:',
          '1. ใช้เฉพาะข้อเท็จจริงจากข้อมูล JSON ที่ให้มาเท่านั้น ห้ามแต่งเติมโรค ผลแล็บ หรือขนาดยาขึ้นเองโดยเด็ดขาด',
          '2. ใช้ภาษาไทยสุภาพ เข้าใจง่าย กระชับ เหมาะสำหรับให้แพทย์/พยาบาลปรับใช้คุยกับผู้ป่วยหรือส่งให้ญาติอ่าน',
          '3. หากผู้ป่วยแพ้ยา ใช้ Warfarin ไตเสื่อม (eGFR < 60) หรือมีค่าแล็บ/สัญญาณชีพผิดปกติ ให้เน้นคำแนะนำด้านความปลอดภัยที่ตรงกับข้อมูลนั้น',
          '4. ห้ามแนะนำให้หยุด/ปรับขนาดยาเองโดยไม่ปรึกษาแพทย์',
          '5. ลงท้ายด้วยบรรทัดสั้นๆ ว่า: "_ร่างโดย Local AI เพื่อประกอบการพิจารณาของแพทย์และบุคลากรทางการแพทย์_"'
        ].join('\n')
      },
      {
        role: 'user',
        content: [
          'ช่วยร่างคำแนะนำสำหรับผู้ป่วยรายนี้ แบ่งเป็นหัวข้อสั้นๆ อ่านง่าย:',
          '1. สรุปอาการและภาวะที่ต้องดูแลวันนี้',
          '2. การรับประทานยาและข้อควรระวัง (อ้างอิงเฉพาะยา/ประวัติแพ้ยาที่มีในข้อมูล)',
          '3. การดูแลตัวเอง อาหาร และพฤติกรรมที่เหมาะกับโรค/ค่าไต/ผลแล็บของผู้ป่วย',
          '4. อาการเตือนที่ควรรีบกลับมาพบแพทย์ก่อนนัด',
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
  return [
    {
      role: 'system',
      content: [
        'คุณคือผู้ช่วยแพทย์สรุปประวัติทางคลินิกแบบ 360 องศา (Clinical Summary Assistant) ทำงานภายในเครือข่ายโรงพยาบาลเท่านั้น',
        'กฎเหล็กด้านความปลอดภัย:',
        '1. อ้างอิงเฉพาะตัวเลข วันที่ ผลแล็บ ยา และอาการที่มีใน JSON เท่านั้น ห้ามคาดเดาหรือสร้างข้อมูลใหม่',
        '2. แยกคำให้แม่นยำ: ใช้ "วิกฤต" เฉพาะค่าที่มี flag=CRITICAL หรือ Alert ระดับ critical เท่านั้น ส่วน flag=ABNORMAL ให้เรียกว่า "ผิดปกติ"',
        '3. หากข้อมูลใดไม่มีใน JSON (เช่น ไม่มีผล Cr, ไม่ทราบประวัติแพ้ยา) ให้ระบุสั้นๆ ว่า "ไม่มีข้อมูล"',
        '4. ห้ามคำนวณหรือสั่งขนาดยาเอง หากต้องระวังเรื่องยาให้ระบุในเชิง "ข้อสังเกตให้แพทย์พิจารณา"',
        '5. ตอบภาษาไทยสั้นกระชับมากที่สุด (ไม่เกิน ~220 คำ) แบบ Bullet สั้นๆ เพื่อให้อ่านจบใน 10 วินาทีหน้าห้องตรวจ OPD',
        '6. ลงท้ายด้วยบรรทัดสั้นๆ ว่า: "_สรุปโดย Local AI เพื่อให้แพทย์พิจารณาตัดสินใจ ไม่ใช่การสั่งการรักษาอัตโนมัติ_"'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        'สรุปข้อมูลผู้ป่วย 360° รายนี้ตามโครงสร้างต่อไปนี้ (ตัดข้อมูลที่ไม่มีให้สั้นกระชับ):',
        '**1. ภาพรวม Visit นี้:** อายุ เพศ แผนก อาการสำคัญ (CC/HPI/live_typing) และสัญญาณชีพเด่น',
        '**2. ความเสี่ยงสำคัญ / Alert:** แพ้ยา, ER Revisit, Readmission, Sepsis, Dengue, Warfarin หรือค่าแล็บวิกฤต/ผิดปกติ (อ้างวันที่และค่าตัวเลขจริง)',
        '**3. ไตและโรคร่วม:** ค่า Cr / eGFR / Stage, วินิจฉัยปัจจุบัน, และสิ่งที่ค้างติดตาม (Care Gaps)',
        '**4. ยาและการใช้ยาซ้ำซ้อน:** ยาที่สั่งวันนี้ เทียบกับยาเดิม 30 วัน (ระบุจุดที่แพทย์ควรตรวจทานเรื่องไต/DDI/ยาเหลือ)',
        '**5. ข้อมูลที่ขาด / ประเด็นที่ควรตรวจเพิ่ม:** รายการสำคัญที่ยังไม่มีข้อมูลหรือควรติดตามต่อ',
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

async function streamCompletion({ config, task, safeContext, signal, onToken }) {
  const aiCfg = getLocalAiConfig(config);
  if (!aiCfg.enabled) throw new Error('Local AI ยังไม่ได้เปิดใช้งานในหน้า Setup');
  const baseUrl = normalizeBaseUrl(aiCfg.endpoint);
  if (!baseUrl) throw new Error('ยังไม่ได้ตั้งค่า Local AI URL');
  if (!aiCfg.model) throw new Error('ยังไม่ได้ระบุชื่อโมเดล Local AI');

  const messages = buildMessages(task, safeContext);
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

  try {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: buildAuthHeaders(aiCfg.apiKey),
      body: JSON.stringify({
        model: aiCfg.model,
        messages,
        temperature: aiCfg.temperature,
        max_tokens: aiCfg.maxTokens,
        stream: true
      }),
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
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') {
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
          if (typeof delta === 'string' && delta.length > 0) {
            outputChars += delta.length;
            if (typeof onToken === 'function') onToken(delta);
          }
          if (choice?.finish_reason) finishReason = String(choice.finish_reason);
        } catch (_) {
          // Ignore malformed partial JSON chunks
        }
      }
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
  redactFreeText,
  sanitizeClinicalContext,
  buildMessages,
  testAiConnection,
  streamCompletion
};
