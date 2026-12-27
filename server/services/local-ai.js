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
  const maxTokens = Math.min(Math.max(Number(raw.maxTokens) || 1200, 200), 2048);
  const temperature = Number.isFinite(Number(raw.temperature))
    ? Math.min(Math.max(Number(raw.temperature), 0), 1.0)
    : 0.2;
  return { enabled, engine, endpoint, model, apiKey, timeoutMs, maxTokens, temperature };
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

/**
 * Strips all direct patient & clinician identifiers before building LLM prompt.
 */
function sanitizeClinicalContext(visitPayload, liveDiag = '', history = null) {
  const p = visitPayload?.patient || {};
  const v = visitPayload?.visit || {};
  const s = visitPayload?.screening || {};
  const redact = buildContextRedactor(visitPayload, history);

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
      const isCritical = Boolean(item.critical || item.critical_result === 'Y');
      const isAbnormal = Boolean(item.abnormal || item.abnormal_result === 'Y');
      return {
        name: redact(item.name || item.lab_items_name || item.code || '', 80),
        result: redact(item.result || item.lab_order_result || '', 40),
        unit: redact(item.unit || item.lab_items_unit || '', 25),
        normal_value: redact(item.normal_value || '', 40),
        flag: isCritical ? 'CRITICAL' : (isAbnormal ? 'ABNORMAL' : 'normal')
      };
    });
    if (items.length) {
      currentVisitLabs.push({
        order_date: group.order_date_thai || group.order_date || '',
        form: redact(group.form_name || '', 80),
        items
      });
    }
  }

  // Group longitudinal historical labs compactly by date so AI immediately sees trends
  const historicalLabsMap = new Map();
  for (const row of (history?.historicalLabs || []).slice(0, 60)) {
    if (!row) continue;
    const dateKey = String(row.order_date_thai || row.order_date || row.date || 'ไม่ระบุวันที่').trim();
    const isCritical = Boolean(row.critical || row.critical_result === 'Y');
    const isAbnormal = Boolean(row.abnormal || row.abnormal_result === 'Y');
    const name = redact(row.lab_items_name || row.name || '', 80);
    const result = redact(row.lab_order_result || row.result || '', 40);
    if (!name || !result) continue;
    const entry = {
      name,
      result,
      unit: redact(row.lab_items_unit || row.unit || '', 25),
      normal_value: redact(row.normal_value || '', 40),
      flag: isCritical ? 'CRITICAL' : (isAbnormal ? 'ABNORMAL' : 'normal')
    };
    if (row.form_name) entry.form = redact(row.form_name, 50);
    if (!historicalLabsMap.has(dateKey)) historicalLabsMap.set(dateKey, []);
    historicalLabsMap.get(dateKey).push(entry);
  }
  const historicalLabsByDate = Array.from(historicalLabsMap.entries()).map(([date, items]) => ({
    date,
    items
  }));

  const historicalVisits = (history?.pastVisits || []).slice(0, 8).map(hv => ({
    date: hv.vstdate_thai || hv.vstdate || hv.date || '',
    department: redact(hv.department || hv.department_name || '', 60),
    cc: redact(hv.cc || '', 160),
    hpi: redact(hv.hpi || '', 160),
    diag: redact(hv.diag_text || hv.diag || '', 140),
    icd10: redact(hv.icd10_list || hv.icd10 || '', 140)
  })).filter(hv => hv.date || hv.cc || hv.diag || hv.icd10);

  const historicalVitalsTrend = (history?.historicalVitals || []).slice(0, 6).map(vt => ({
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

  const historicalMedications = (history?.pastMeds || []).slice(0, 20).map(m => ({
    date: m.vstdate_thai || m.vstdate || m.date || '',
    days_ago: m.daysAgo ?? m.days_ago ?? null,
    name: redact(m.name || '', 100),
    strength: redact(m.strength || '', 40),
    qty: m.qty ?? m.total_qty ?? null,
    units: redact(m.units || '', 30),
    usage: redact(m.usage || m.drug_usage || '', 100)
  })).filter(m => m.name);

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

  return {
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
    historical_labs_by_date: historicalLabsByDate,
    historical_visits: historicalVisits,
    historical_vitals_trend: historicalVitalsTrend,
    historical_medications: historicalMedications,
    chronic_care_gaps: careGaps,
    rule_engine_alerts: alerts,
    appointment: v.appointment ? {
      next_date: v.appointment.nextdate_thai || v.appointment.nextdate || '',
      days_count: v.appointment.days_count ?? null,
      clinic: redact(v.appointment.clinic_name || '', 80),
      cause: redact(v.appointment.app_cause || '', 120)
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
          '1. ใช้เฉพาะข้อเท็จจริงจากข้อมูล JSON ที่ให้มาเท่านั้น (รวมถึงแนวโน้มผลแล็บและโรคประจำตัวเดิมใน historical_labs_by_date, historical_visits, historical_vitals_trend, historical_medications) ห้ามแต่งเติมโรค ผลแล็บ หรือขนาดยาขึ้นเองโดยเด็ดขาด',
          '2. ใช้ภาษาไทยสุภาพ เข้าใจง่าย กระชับ เหมาะสำหรับให้แพทย์/พยาบาลปรับใช้คุยกับผู้ป่วยหรือส่งให้ญาติอ่าน',
          '3. หากผู้ป่วยแพ้ยา ใช้ Warfarin ไตเสื่อม (eGFR < 60) มีแนวโน้มผลแล็บ/ความดัน/น้ำตาลที่เปลี่ยนแปลง หรือมีโรคประจำตัวเดิมในประวัติย้อนหลัง ให้เชื่อมโยงคำแนะนำการดูแลตนเองและอาการเตือนอย่างเป็นธรรมชาติและตรงจุด',
          '4. ห้ามแนะนำให้หยุด/ปรับขนาดยาเองโดยไม่ปรึกษาแพทย์',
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
  return [
    {
      role: 'system',
      content: [
        'คุณคือผู้ช่วยแพทย์วิเคราะห์และสรุปประวัติทางคลินิกแบบ 360 องศา พร้อมเชื่อมโยงแนวโน้มผลแล็บและประวัติย้อนหลัง (Longitudinal Clinical Summary Assistant) ทำงานภายในเครือข่ายโรงพยาบาลเท่านั้น',
        'กฎเหล็กด้านความปลอดภัย:',
        '1. อ้างอิงเฉพาะตัวเลข วันที่ ผลแล็บ ยา สัญญาณชีพ และประวัติที่มีใน JSON เท่านั้น ห้ามคาดเดาหรือสร้างข้อมูลใหม่',
        '2. แยกคำให้แม่นยำเด็ดขาด: ใช้ "วิกฤต (CRITICAL)" เฉพาะค่าที่มี flag="CRITICAL" หรือ Alert ระดับ critical เท่านั้น ส่วนค่าที่ flag="ABNORMAL" ให้ใช้คำว่า "ผิดปกติ (ABNORMAL)" ห้ามปะปนกัน',
        '3. แยกให้ชัดเจนระหว่าง "ผลแล็บวันนี้ (current_visit_labs)" กับ "ผลแล็บย้อนหลัง (historical_labs_by_date)" พร้อมระบุวันที่และตัวเลขจริงเสมอ หากวันนี้ยังไม่มีผลแล็บแต่มีผลเดิมให้ระบุชัดเจน',
        '4. การเชื่อมโยงประวัติ/แล็บ/ยาเดิมกับอาการวันนี้ให้ระบุในเชิง "ข้อสังเกตประกอบการพิจารณา" เท่านั้น ห้ามวินิจฉัยโรคแทนแพทย์และห้ามสั่ง/ปรับขนาดยาเอง',
        '5. หากข้อมูลใดไม่มีใน JSON ให้ระบุสั้นๆ ว่า "ไม่มีข้อมูล"',
        '6. ตอบภาษาไทยกระชับ มีโครงสร้างชัดเจน ประมาณ 250–350 คำ อ่านจบได้ภายใน 15 วินาทีหน้าห้องตรวจ OPD',
        '7. ลงท้ายด้วยบรรทัดสั้นๆ ว่า: "_สรุปโดย Local AI เพื่อให้แพทย์พิจารณาตัดสินใจ ไม่ใช่การสั่งการรักษาอัตโนมัติ_"'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        'วิเคราะห์และสรุปข้อมูลผู้ป่วย 360° รายนี้แบบเชื่อมโยงประวัติย้อนหลัง ตามโครงสร้าง 4 หัวข้อต่อไปนี้:',
        '**1. อาการ/โรคที่มาวันนี้:** อายุ เพศ แผนก อาการสำคัญ (CC/HPI/live_typing), วินิจฉัยปัจจุบัน และสัญญาณชีพวันนี้เทียบกับแนวโน้มเดิม (historical_vitals_trend)',
        '**2. วิเคราะห์ผลแล็บวันนี้ + แนวโน้มย้อนหลัง:** แยกชัดระหว่างผลแล็บวันนี้ (current_visit_labs) กับผลย้อนหลัง (historical_labs_by_date) อ้างวันที่+ตัวเลขจริง แยกคำว่า วิกฤต (CRITICAL) กับ ผิดปกติ (ABNORMAL) แม่นยำ ชี้แนวโน้มดีขึ้น/แย่ลง (เช่น Cr, eGFR, HbA1c, K, Hct, Plt, uACR ฯลฯ) และระบุชัดหากวันนี้ไม่มีผลแล็บแต่มีผลเดิม',
        '**3. ความเชื่อมโยงกับอาการป่วยวันนี้:** สรุปประวัติโรค/การรักษาย้อนหลัง (historical_visits), ผลแล็บเดิม และยาเดิม (historical_medications) ที่อาจเกี่ยวข้องหรือช่วยอธิบายอาการที่มาวันนี้ได้ (เชิงข้อสังเกต ไม่วินิจฉัยแทนแพทย์)',
        '**4. ความปลอดภัยด้านยา & Care Gaps & ข้อมูลที่ขาด:** ประวัติแพ้ยา, ยาวันนี้เทียบยาเดิม/ยาซ้ำซ้อน, การทำงานของไต/ตับ และ Rule Alerts (ER Revisit, Readmission, Sepsis, Dengue, Warfarin), รวมถึงรายการตรวจที่ค้างติดตาม (chronic_care_gaps) และข้อมูลสำคัญที่ยังขาด',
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
