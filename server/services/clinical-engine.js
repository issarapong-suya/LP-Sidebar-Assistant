'use strict';

const THAI_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const THAI_MONTHS_FULL = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];

function thaiDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.getDate()} ${THAI_MONTHS_SHORT[date.getMonth()]} ${date.getFullYear() + 543}`;
}

function thaiDateShort(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const yy = String(date.getFullYear() + 543).slice(-2);
  return `${date.getDate()} ${THAI_MONTHS_SHORT[date.getMonth()]} ${yy}`;
}

function thaiDateFull(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.getDate()} ${THAI_MONTHS_FULL[date.getMonth()]} ${date.getFullYear() + 543}`;
}

function isExplicitNoAllergy(value) {
  const text = String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\u200b\uFEFF]+/g, '');
  return /^(?:ปฏิเสธ|ปฎิเสธ)(?:การ)?แพ้/.test(text)
    || /^(?:ไม่มีประวัติแพ้ยา|ไม่เคยแพ้ยา|ไม่มี|ไม่แพ้ยา|n\/?a|none|n|no)(?:$|[\/,;|])/.test(text);
}

function egfr2021(creatinine, age, sex) {
  const cr = Number(creatinine);
  const years = Number(age);
  if (!(cr > 0) || !(years > 0)) return null;
  const female = String(sex) === '2' || String(sex).toLowerCase() === 'female';
  const k = female ? 0.7 : 0.9;
  const alpha = female ? -0.241 : -0.302;
  return 142 * Math.pow(Math.min(cr / k, 1), alpha) * Math.pow(Math.max(cr / k, 1), -1.2) * Math.pow(0.9938, years) * (female ? 1.012 : 1);
}

function crclCockcroftGault(creatinine, age, weight, sex) {
  if (!creatinine || !age) return null;
  const femaleFactor = String(sex) === '2' ? 0.85 : 1;
  return ((140 - age) * (Number(weight) || 56.7) * femaleFactor) / (72 * creatinine);
}

function kdigoStage(egfr) {
  if (egfr >= 90) return '1';
  if (egfr >= 60) return '2';
  if (egfr >= 30) return '3';
  if (egfr >= 15) return '4';
  return egfr ? '5' : '-';
}

async function evaluateAllergies(db, hn, patient, screening) {
  let allergyRows = [];
  try {
    const [allergyColumns] = await db.execute(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='opd_allergy'`);
    const available = new Set(allergyColumns.map(column => String(column.COLUMN_NAME).toLowerCase()));
    if (available.has('hn') && available.has('agent')) {
      const fields = ['agent'];
      for (const optional of ['symptom', 'report_date', 'seriousness_id']) {
        if (available.has(optional)) fields.push(optional);
      }
      const orderBy = available.has('report_date') ? 'ORDER BY report_date DESC' : '';
      const [rows] = await db.execute(`SELECT ${fields.join(',')} FROM opd_allergy WHERE hn=? ${orderBy}`, [hn]);
      allergyRows = rows.map(row => ({
        agent: String(row.agent || '').trim(),
        symptom: String(row.symptom || '').trim(),
        report_date: row.report_date || null,
        severity: row.seriousness_id ?? null
      })).filter(row => row.agent || row.symptom);
    }
  } catch (allergyError) {
    console.warn('[assistant] allergy history unavailable:', allergyError.code || allergyError.name || 'error');
  }

  const fallbackAllergy = String(patient.drugallergy || '').trim();
  const screeningAllergy = String(screening.found_allergy || '').trim();
  const negativeAllergyRows = allergyRows.filter(row =>
    isExplicitNoAllergy(row.agent) || (!row.agent && isExplicitNoAllergy(row.symptom))
  );
  const positiveAllergyRows = allergyRows.filter(row => !negativeAllergyRows.includes(row));
  const fallbackSaysNoAllergy = isExplicitNoAllergy(fallbackAllergy);
  const screeningSaysNoAllergy = isExplicitNoAllergy(screeningAllergy);
  const fallbackHasAllergyText = Boolean(fallbackAllergy && !fallbackSaysNoAllergy);

  const allergyStatus = positiveAllergyRows.length || fallbackHasAllergyText
    ? 'recorded'
    : (negativeAllergyRows.length || fallbackSaysNoAllergy || screeningSaysNoAllergy ? 'none' : 'unknown');

  const negativeAllergyText = negativeAllergyRows
    .map(row => [row.agent, row.symptom].filter(Boolean).join(': '))
    .filter(Boolean)
    .join(' · ');
  const rawNegativeText = negativeAllergyText || (fallbackSaysNoAllergy ? fallbackAllergy : screeningAllergy);
  const cleanNegativeText = (/^(n|no|none|u|unknown|-)$/i.test(rawNegativeText.trim()))
    ? 'ไม่พบประวัติการแพ้ยาในระบบ (โปรดยืนยันกับผู้ป่วยก่อนสั่งยา)'
    : (rawNegativeText || 'ไม่พบประวัติการแพ้ยาในระบบ (โปรดยืนยันกับผู้ป่วยก่อนสั่งยา)');

  const allergyText = positiveAllergyRows.length
    ? positiveAllergyRows.map(row => [row.agent, row.symptom].filter(Boolean).join(': ')).join(' · ')
    : (fallbackHasAllergyText ? fallbackAllergy : cleanNegativeText);

  return { allergyStatus, allergies: positiveAllergyRows, allergyText };
}

async function checkErRevisit48h(db, visit, vn) {
  try {
    const curVisitDateTime = `${visit.vstdate} ${visit.vsttime || '00:00:00'}`;
    const [erRows] = await db.execute(`
      SELECT o.vn, o.hn, DATE_FORMAT(o.vstdate, '%Y-%m-%d') AS vstdate, o.vsttime,
             IFNULL(k.department, 'อุบัติเหตุ ฉุกเฉินER') AS department_name,
             IFNULL(o.diag_text, '') AS diag_text,
             IFNULL(s.cc, '') AS cc,
             IFNULL(d.name, '') AS doctor_name,
             TIMESTAMPDIFF(MINUTE, CONCAT(o.vstdate, ' ', IFNULL(o.vsttime, '00:00:00')), ?) AS minutes_diff,
             TIMESTAMPDIFF(HOUR, CONCAT(o.vstdate, ' ', IFNULL(o.vsttime, '00:00:00')), ?) AS hours_diff
      FROM ovst o
      LEFT JOIN kskdepartment k ON o.main_dep = k.depcode
      LEFT JOIN opdscreen s ON o.vn = s.vn
      LEFT JOIN doctor d ON o.doctor = d.code
      WHERE o.hn = ?
        AND o.vn != ?
        AND (k.department LIKE '%ฉุกเฉิน%' OR k.department LIKE '%ER%' OR o.main_dep = '003' OR o.cur_dep = '003')
        AND CONCAT(o.vstdate, ' ', IFNULL(o.vsttime, '00:00:00')) <= ?
        AND TIMESTAMPDIFF(HOUR, CONCAT(o.vstdate, ' ', IFNULL(o.vsttime, '00:00:00')), ?) BETWEEN 0 AND 48
      ORDER BY o.vstdate DESC, o.vsttime DESC
      LIMIT 1
    `, [curVisitDateTime, curVisitDateTime, visit.hn, vn, curVisitDateTime, curVisitDateTime]);

    if (!erRows[0]) return null;
    const er = erRows[0];
    const minutesDiff = Math.max(0, Number(er.minutes_diff) || 0);
    const hours = Math.floor(minutesDiff / 60);
    const mins = minutesDiff % 60;
    const intervalText = hours > 0
      ? (mins > 0 ? `${hours} ชม. ${mins} นาที` : `${hours} ชม.`)
      : `${mins} นาที`;
    return {
      hasRevisit: true,
      vn: String(er.vn),
      vstdate: er.vstdate,
      vstdate_thai: thaiDate(er.vstdate),
      vsttime: er.vsttime ? String(er.vsttime).slice(0, 5) : '',
      hoursAgo: Math.max(0, Number(er.hours_diff) || 0),
      minutesAgo: minutesDiff,
      intervalText,
      department: String(er.department_name || 'ห้องฉุกเฉิน'),
      diag: String(er.diag_text || ''),
      cc: String(er.cc || ''),
      doctor: String(er.doctor_name || '')
    };
  } catch (erErr) {
    console.warn('[assistant] ER revisit check error:', erErr.code || erErr.name || 'error');
    return null;
  }
}

async function checkReadmission28d(db, visit) {
  try {
    const [ipdRows] = await db.execute(`
      SELECT i.an, i.hn,
             DATE_FORMAT(i.regdate, '%Y-%m-%d') AS regdate,
             DATE_FORMAT(i.dchdate, '%Y-%m-%d') AS dchdate,
             i.dchtime,
             IFNULL(w.name, 'หอผู้ป่วยใน') AS ward_name,
             IFNULL(d.name, '') AS doctor_name,
             IFNULL(a.pdx, '') AS pdx,
             IFNULL(ic.name, '') AS pdx_name,
             IFNULL(i.prediag, '') AS prediag,
             DATEDIFF(?, i.dchdate) AS days_since_dch
      FROM ipt i
      LEFT JOIN ward w ON i.ward = w.ward
      LEFT JOIN doctor d ON i.dch_doctor = d.code
      LEFT JOIN an_stat a ON i.an = a.an
      LEFT JOIN icd101 ic ON a.pdx = ic.code
      WHERE i.hn = ?
        AND i.dchdate IS NOT NULL
        AND i.dchdate <= ?
        AND DATEDIFF(?, i.dchdate) BETWEEN 0 AND 28
        AND (i.dchstts NOT IN ('08', '09') OR i.dchstts IS NULL)
        AND (i.dchtype NOT IN ('08', '09') OR i.dchtype IS NULL)
      ORDER BY i.dchdate DESC, i.dchtime DESC
      LIMIT 1
    `, [visit.vstdate, visit.hn, visit.vstdate, visit.vstdate]);

    if (!ipdRows[0]) return null;
    const ipd = ipdRows[0];
    const diagDesc = ipd.pdx_name ? `${ipd.pdx}: ${ipd.pdx_name}` : (ipd.prediag || ipd.pdx || '');
    return {
      hasReadmission: true,
      an: String(ipd.an),
      regdate: ipd.regdate,
      regdate_thai: thaiDate(ipd.regdate),
      dchdate: ipd.dchdate,
      dchdate_thai: thaiDate(ipd.dchdate),
      dchtime: ipd.dchtime ? String(ipd.dchtime).slice(0, 5) : '',
      daysAgo: Math.max(0, Number(ipd.days_since_dch) || 0),
      ward: String(ipd.ward_name || 'หอผู้ป่วยใน'),
      diag: String(diagDesc),
      doctor: String(ipd.doctor_name || '')
    };
  } catch (ipdErr) {
    console.warn('[assistant] Readmission 28d check error:', ipdErr.code || ipdErr.name || 'error');
    return null;
  }
}

async function checkChronicCareGap(db, visit, screening, egfr, config) {
  const careGap = { hasGap: false, gaps: [] };
  try {
    const [clinics] = await db.execute(`
      SELECT cm.clinic, c.name AS clinic_name
      FROM clinicmember cm
      JOIN clinic c ON cm.clinic = c.clinic
      WHERE cm.hn = ? AND (cm.dchdate IS NULL OR cm.dchdate = '')
    `, [visit.hn]);

    const isDmClinic = clinics.some(c => String(c.clinic) === '001' || /เบาหวาน|dm\b/i.test(c.clinic_name));
    const isHtClinic = clinics.some(c => String(c.clinic) === '002' || /ความดัน|ht\b/i.test(c.clinic_name));
    const isCkdClinic = clinics.some(c => /ckd|ไต/i.test(c.clinic_name));

    let hasDmDx = isDmClinic;
    let hasHtDx = isHtClinic;
    let hasCkdDx = isCkdClinic;
    if (!isDmClinic || !isHtClinic || !hasCkdDx) {
      const [pastDx] = await db.execute(`
        SELECT icd10 FROM ovstdiag WHERE hn = ? AND (
          icd10 LIKE 'E10%' OR icd10 LIKE 'E11%' OR icd10 LIKE 'E14%'
          OR icd10 LIKE 'I10%'
          OR icd10 LIKE 'N18%'
        )
        LIMIT 15
      `, [visit.hn]);
      if (pastDx.some(d => d.icd10?.startsWith('E'))) hasDmDx = true;
      if (pastDx.some(d => d.icd10?.startsWith('I10'))) hasHtDx = true;
      if (pastDx.some(d => d.icd10?.startsWith('N18'))) hasCkdDx = true;
    }

    const egfrVal = Number(screening.egfr || egfr || 0);
    if (egfrVal > 0 && egfrVal < 60) hasCkdDx = true;

    const trendCodes = config?.schema?.labTrendCodes || {};
    const hba1cCodes = Array.isArray(trendCodes.hba1c) && trendCodes.hba1c.length ? trendCodes.hba1c : ['185'];
    const ldlCodes = Array.isArray(trendCodes.ldl) && trendCodes.ldl.length ? trendCodes.ldl : ['160', '1886'];
    const crCodes = Array.isArray(trendCodes.cr) && trendCodes.cr.length ? trendCodes.cr : [String(config?.schema?.creatinineLabCode || '155')];
    const uacrCodes = Array.isArray(trendCodes.uacr) && trendCodes.uacr.length ? trendCodes.uacr : ['199', '1985'];
    const kCodes = Array.isArray(trendCodes.potassium) && trendCodes.potassium.length ? trendCodes.potassium : ['173'];

    if (hasDmDx) {
      const [hba1cRows] = await db.execute(`
        SELECT DATE_FORMAT(lh.order_date, '%Y-%m-%d') AS order_date, lo.lab_order_result, li.lab_items_name,
               DATEDIFF(?, lh.order_date) AS days_ago
        FROM lab_head lh
        JOIN lab_order lo ON lh.lab_order_number = lo.lab_order_number
        JOIN lab_items li ON lo.lab_items_code = li.lab_items_code
        WHERE lh.hn = ?
          AND (lo.lab_items_code IN (${hba1cCodes.map(() => '?').join(',')}) OR li.lab_items_name LIKE '%a1c%' OR li.lab_items_name LIKE '%HbA1c%')
          AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
        ORDER BY lh.order_date DESC
        LIMIT 1
      `, [visit.vstdate, visit.hn, ...hba1cCodes]);

      if (!hba1cRows[0]) {
        careGap.gaps.push({ type: 'hba1c', label: 'HbA1c (น้ำตาลสะสม)', reason: 'ไม่พบประวัติตรวจ HbA1c ในระบบ', daysAgo: null, lastDate: null, lastValue: null, severity: 'warn' });
      } else if (Number(hba1cRows[0].days_ago) > 180) {
        const days = Number(hba1cRows[0].days_ago);
        careGap.gaps.push({
          type: 'hba1c', label: 'HbA1c (น้ำตาลสะสม)',
          reason: `ไม่ได้ตรวจเกิน ${Math.floor(days / 30)} เดือน (เกณฑ์: ทุก 6 เดือน)`,
          daysAgo: days, lastDate: thaiDate(hba1cRows[0].order_date), lastValue: `${hba1cRows[0].lab_order_result}%`, severity: 'warn'
        });
      }
    }

    if (hasDmDx || hasHtDx) {
      const [ldlRows] = await db.execute(`
        SELECT DATE_FORMAT(lh.order_date, '%Y-%m-%d') AS order_date, lo.lab_order_result, li.lab_items_name,
               DATEDIFF(?, lh.order_date) AS days_ago
        FROM lab_head lh
        JOIN lab_order lo ON lh.lab_order_number = lo.lab_order_number
        JOIN lab_items li ON lo.lab_items_code = li.lab_items_code
        WHERE lh.hn = ?
          AND (lo.lab_items_code IN (${ldlCodes.map(() => '?').join(',')}) OR li.lab_items_name LIKE '%ldl%')
          AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
        ORDER BY lh.order_date DESC
        LIMIT 1
      `, [visit.vstdate, visit.hn, ...ldlCodes]);

      if (!ldlRows[0]) {
        careGap.gaps.push({ type: 'ldl', label: 'LDL-C (ไขมันเลว)', reason: 'ไม่พบประวัติตรวจ LDL ในระบบ', daysAgo: null, lastDate: null, lastValue: null, severity: 'warn' });
      } else if (Number(ldlRows[0].days_ago) > 365) {
        const days = Number(ldlRows[0].days_ago);
        careGap.gaps.push({
          type: 'ldl', label: 'LDL-C (ไขมันเลว)',
          reason: `ไม่ได้ตรวจเกิน 1 ปี (${Math.floor(days / 30)} เดือน, เกณฑ์: ทุกปี)`,
          daysAgo: days, lastDate: thaiDate(ldlRows[0].order_date), lastValue: `${ldlRows[0].lab_order_result} mg/dL`, severity: 'warn'
        });
      }
    }

    if (hasDmDx || hasHtDx || hasCkdDx) {
      const [crRows] = await db.execute(`
        SELECT DATE_FORMAT(lh.order_date, '%Y-%m-%d') AS order_date, lo.lab_order_result, li.lab_items_name,
               DATEDIFF(?, lh.order_date) AS days_ago
        FROM lab_head lh
        JOIN lab_order lo ON lh.lab_order_number = lo.lab_order_number
        JOIN lab_items li ON lo.lab_items_code = li.lab_items_code
        WHERE lh.hn = ?
          AND (lo.lab_items_code IN (${crCodes.map(() => '?').join(',')}) OR li.lab_items_name LIKE '%creatinine%')
          AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
        ORDER BY lh.order_date DESC
        LIMIT 1
      `, [visit.vstdate, visit.hn, ...crCodes]);

      if (!crRows[0]) {
        careGap.gaps.push({ type: 'cr', label: 'Creatinine / eGFR (ไต)', reason: 'ไม่พบประวัติตรวจ Creatinine ในระบบ', daysAgo: null, lastDate: null, lastValue: null, severity: 'warn' });
      } else if (Number(crRows[0].days_ago) > 365) {
        const days = Number(crRows[0].days_ago);
        careGap.gaps.push({
          type: 'cr', label: 'Creatinine / eGFR (ไต)',
          reason: `ไม่ได้ตรวจเกิน 1 ปี (${Math.floor(days / 30)} เดือน, เกณฑ์: ทุกปี)`,
          daysAgo: days, lastDate: thaiDate(crRows[0].order_date), lastValue: `${crRows[0].lab_order_result} mg/dL`, severity: 'warn'
        });
      }

      const [uacrRows] = await db.execute(`
        SELECT DATE_FORMAT(lh.order_date, '%Y-%m-%d') AS order_date, lo.lab_order_result, li.lab_items_name,
               DATEDIFF(?, lh.order_date) AS days_ago
        FROM lab_head lh
        JOIN lab_order lo ON lh.lab_order_number = lo.lab_order_number
        JOIN lab_items li ON lo.lab_items_code = li.lab_items_code
        WHERE lh.hn = ?
          AND (
            lo.lab_items_code IN (${uacrCodes.map(() => '?').join(',')})
            OR li.lab_items_name LIKE '%uacr%'
            OR li.lab_items_name LIKE '%u-acr%'
            OR li.lab_items_name LIKE '%microalbumin%'
            OR li.lab_items_name LIKE '%micro albumin%'
            OR li.lab_items_name LIKE '%albumin/cr%'
            OR li.lab_items_name LIKE '%alb/cr%'
            OR li.lab_items_name LIKE '%urine acr%'
          )
          AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
        ORDER BY lh.order_date DESC
        LIMIT 1
      `, [visit.vstdate, visit.hn, ...uacrCodes]);

      if (!uacrRows[0]) {
        const [uaRows] = await db.execute(`
          SELECT DATE_FORMAT(lh.order_date, '%Y-%m-%d') AS order_date, lo.lab_order_result, li.lab_items_name,
                 DATEDIFF(?, lh.order_date) AS days_ago
          FROM lab_head lh
          JOIN lab_order lo ON lh.lab_order_number = lo.lab_order_number
          JOIN lab_items li ON lo.lab_items_code = li.lab_items_code
          WHERE lh.hn = ?
            AND lo.lab_items_code = 100
            AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
          ORDER BY lh.order_date DESC
          LIMIT 1
        `, [visit.vstdate, visit.hn]);

        if (uaRows[0] && Number(uaRows[0].days_ago) <= 365) {
          const isPos = /positive|\+/i.test(uaRows[0].lab_order_result);
          careGap.gaps.push({
            type: 'uacr', label: 'uACR (โปรตีนรั่วในปัสสาวะ)',
            reason: isPos
              ? `พบโปรตีนรั่วใน UA (${uaRows[0].lab_order_result}) เมื่อ ${thaiDate(uaRows[0].order_date)} (แนะนำตรวจ uACR ซ้ำ)`
              : `ตรวจ UA ทั่วไป (${uaRows[0].lab_order_result}) เมื่อ ${thaiDate(uaRows[0].order_date)} (เกณฑ์: ควรตรวจ uACR ทุกปี)`,
            daysAgo: Number(uaRows[0].days_ago),
            lastDate: thaiDate(uaRows[0].order_date),
            lastValue: `UA: ${uaRows[0].lab_order_result}`,
            severity: isPos ? 'warn' : 'info'
          });
        } else {
          careGap.gaps.push({ type: 'uacr', label: 'uACR (โปรตีนรั่วในปัสสาวะ)', reason: 'ไม่พบประวัติตรวจ uACR หรือโปรตีนในปัสสาวะในรอบ 1 ปี', daysAgo: null, lastDate: null, lastValue: null, severity: 'info' });
        }
      } else if (Number(uacrRows[0].days_ago) > 365) {
        const days = Number(uacrRows[0].days_ago);
        careGap.gaps.push({
          type: 'uacr', label: 'UACR (โปรตีนรั่วในปัสสาวะ)',
          reason: `ไม่ได้ตรวจเกิน 1 ปี (${Math.floor(days / 30)} เดือน, เกณฑ์: ทุกปี)`,
          daysAgo: days, lastDate: thaiDate(uacrRows[0].order_date), lastValue: uacrRows[0].lab_order_result, severity: 'info'
        });
      }
    }

    if (hasCkdDx && egfrVal > 0 && egfrVal < 30) {
      const [kRows] = await db.execute(`
        SELECT DATE_FORMAT(lh.order_date, '%Y-%m-%d') AS order_date, lo.lab_order_result, li.lab_items_name,
               DATEDIFF(?, lh.order_date) AS days_ago
        FROM lab_head lh
        JOIN lab_order lo ON lh.lab_order_number = lo.lab_order_number
        JOIN lab_items li ON lo.lab_items_code = li.lab_items_code
        WHERE lh.hn = ?
          AND (lo.lab_items_code IN (${kCodes.map(() => '?').join(',')}) OR (li.lab_items_name LIKE '%potassium%' AND li.lab_items_name NOT LIKE '%gap%'))
          AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
        ORDER BY lh.order_date DESC
        LIMIT 1
      `, [visit.vstdate, visit.hn, ...kCodes]);

      if (!kRows[0]) {
        careGap.gaps.push({ type: 'potassium', label: 'Potassium (K) ในไตเสื่อมขั้นรุนแรง', reason: 'ไม่พบประวัติตรวจ Potassium ในระบบ (eGFR < 30)', daysAgo: null, lastDate: null, lastValue: null, severity: 'warn' });
      } else if (Number(kRows[0].days_ago) > 180) {
        const days = Number(kRows[0].days_ago);
        careGap.gaps.push({
          type: 'potassium', label: 'Potassium (K) ในไตเสื่อมขั้นรุนแรง',
          reason: `ไม่ได้ตรวจเกิน ${Math.floor(days / 30)} เดือน (เกณฑ์: ทุก 6 เดือนใน eGFR < 30)`,
          daysAgo: days, lastDate: thaiDate(kRows[0].order_date), lastValue: `${kRows[0].lab_order_result} mEq/L`, severity: 'warn'
        });
      }
    }

    careGap.hasGap = careGap.gaps.length > 0;
  } catch (gapErr) {
    console.warn('[assistant] Chronic care gap check error:', gapErr.code || gapErr.name || 'error');
  }
  return careGap;
}

async function fetchRecentMeds30d(db, visit, vn) {
  try {
    const [recMeds] = await db.execute(`
      SELECT DATE_FORMAT(o.vstdate, '%Y-%m-%d') AS vstdate, o.icode, d.name, d.strength, d.units, SUM(o.qty) AS total_qty,
             CONCAT(IFNULL(u.name1,''),' ',IFNULL(u.name2,''),' ',IFNULL(u.name3,'')) AS drug_usage,
             DATEDIFF(?, o.vstdate) AS days_ago
      FROM opitemrece o
      JOIN drugitems d ON o.icode=d.icode
      LEFT JOIN drugusage u ON o.drugusage=u.drugusage
      WHERE o.hn = ?
        AND o.vn != ?
        AND o.vstdate BETWEEN DATE_SUB(?, INTERVAL 30 DAY) AND DATE_SUB(?, INTERVAL 1 DAY)
      GROUP BY o.vstdate, o.icode, d.name, d.strength, d.units, u.name1, u.name2, u.name3
      ORDER BY o.vstdate DESC, d.name ASC
      LIMIT 15
    `, [visit.vstdate, visit.hn, vn, visit.vstdate, visit.vstdate]);
    return recMeds.map(r => ({
      vstdate: r.vstdate,
      vstdate_thai: thaiDate(r.vstdate),
      daysAgo: Number(r.days_ago),
      icode: r.icode,
      name: r.name,
      strength: r.strength,
      units: r.units,
      qty: Number(r.total_qty),
      usage: r.drug_usage?.trim() || '-'
    }));
  } catch (medErr) {
    console.warn('[assistant] Recent meds check error:', medErr.code || medErr.name || 'error');
    return [];
  }
}

function evaluateSepsisQsofa(screening, diagnoses) {
  try {
    const rrVal = Number(screening.rr) || 0;
    const bpsVal = Number(screening.bps) || 0;
    const tempVal = Number(screening.temperature) || 0;
    const pulseVal = Number(screening.pulse) || 0;
    const amsLevel = Number(screening.consciousness_level_type_id) || 1;

    const textForAms = `${screening.cc || ''} ${screening.pe || ''} ${screening.pe_ga_text || ''} ${screening.pe_neuro_text || ''}`.toLowerCase();
    const amsKeyword = /ซึม|สับสน|ไม่ค่อยรู้ตัว|ไม่ตอบสนอง|ปลุกไม่ตื่น|drowsy|stupor|coma|confusion|altered mental/i.test(textForAms);
    const hasAms = (amsLevel > 1) || amsKeyword;

    const rrMet = rrVal >= 22;
    const bpsMet = bpsVal > 0 && bpsVal <= 100;

    let qsofaScore = 0;
    if (rrMet) qsofaScore++;
    if (bpsMet) qsofaScore++;
    if (hasAms) qsofaScore++;

    const hasFever = tempVal >= 38.0 || (tempVal > 0 && tempVal < 36.0);
    const hasTachycardia = pulseVal >= 90;
    const diagTextAll = diagnoses.map(d => `${d.icd10 || ''} ${d.name || ''}`).join(' ').toLowerCase();
    const isInfectionDiag = /sepsis|septic|shock|pneumonia|pyelonephritis|uti|cellulitis|bacteremia|cholangitis|appendicitis|peritonitis|ติดเชื้อ|ปอดอักเสบ|กรวยไต|หนอง|a41|j18|n390|k35|k81|k830/i.test(diagTextAll);
    const isSuspectedInfection = hasFever || hasTachycardia || isInfectionDiag || /ไข้|หนาวสั่น|fever|chills/i.test(screening.cc || '');

    if (!(qsofaScore >= 2 || (qsofaScore === 1 && isSuspectedInfection && (hasFever || rrVal >= 24 || bpsVal <= 90)))) {
      return null;
    }

    const isCritical = qsofaScore >= 2;
    return {
      hasAlert: true,
      severity: isCritical ? 'critical' : 'warning',
      qsofaScore,
      criteria: {
        rr: { met: rrMet, val: rrVal ? `${rrVal} /min` : '-' },
        bps: { met: bpsMet, val: bpsVal ? `${bpsVal} mmHg` : '-' },
        ams: {
          met: hasAms,
          val: amsLevel > 1
            ? (amsLevel === 2 ? 'สนองต่อเสียงเรียก (V)' : amsLevel === 3 ? 'ตอบสนองต่อความเจ็บปวด (P)' : 'หมดสติ (U)')
            : (amsKeyword ? 'มีภาวะซึม/สับสน' : 'ปกติ (A)')
        }
      },
      vitals: {
        temp: tempVal ? `${tempVal.toFixed(1)} °C` : '-',
        pulse: pulseVal ? `${pulseVal} bpm` : '-',
        spo2: screening.spo2 ? `${screening.spo2}%` : '-'
      },
      title: isCritical
        ? `⚠️ วิกฤต: เสี่ยงภาวะ Sepsis (qSOFA Score ${qsofaScore}/3)`
        : `⚠️ เฝ้าระวัง Sepsis เบื้องต้น (qSOFA Score ${qsofaScore}/3)`,
      message: isCritical
        ? 'ผู้ป่วยมีเกณฑ์ qSOFA ≥ 2 ข้อ ร่วมกับมีไข้/สงสัยภาวะติดเชื้อ เสี่ยงต่อภาวะช็อกและอวัยวะล้มเหลวเฉียบพลัน'
        : 'พบเกณฑ์ qSOFA ร่วมกับสัญญาณชีพติดเชื้อ ควรเฝ้าระวังการติดเชื้อในกระแสเลือดอย่างใกล้ชิด',
      guidance: isCritical
        ? 'พิจารณาเปิดเส้น IV, ส่งตรวจ CBC, Blood Culture x 2, Serum Lactate, ให้สารน้ำ และยาปฏิชีวนะตาม Sepsis Protocol โดยด่วน'
        : 'ตรวจติดตามสัญญาณชีพซ้ำทุก 1-2 ชม., ประเมินหาตำแหน่งการติดเชื้อ และพิจารณาเจาะเลือดตรวจเพิ่มเติม'
    };
  } catch (sepsisErr) {
    console.warn('[assistant] Sepsis alert error:', sepsisErr.code || sepsisErr.name || 'error');
    return null;
  }
}

async function evaluateDengueAlert(db, visit, vn, screening, diagnoses, labResults) {
  try {
    const diagTextAll = diagnoses.map(d => `${d.icd10 || ''} ${d.name || ''}`).join(' ').toLowerCase();
    const isDengueDiag = /a90|a91|a97|dengue|ไข้เลือดออก/i.test(diagTextAll);
    const ccText = String(screening.cc || '').toLowerCase();
    const isDengueCc = /dengue|ไข้เลือดออก/i.test(ccText);
    const hasFever = (Number(screening.temperature) >= 38.0) || /ไข้|fever/i.test(ccText);

    let currHct = null;
    let currPlt = null;
    let isDengueLabPositive = false;

    for (const group of labResults) {
      for (const item of (group.items || [])) {
        const itemName = String(item.name || '').toLowerCase();
        const resVal = String(item.result || '').trim();
        const numVal = parseFloat(resVal.replace(/,/g, ''));

        if (/hematocrit|hct/i.test(itemName) && !isNaN(numVal) && numVal > 0) {
          currHct = numVal;
        } else if (/platelet/i.test(itemName) && !/smear|crit/i.test(itemName) && !isNaN(numVal) && numVal > 0) {
          currPlt = numVal;
        } else if (/dengue/i.test(itemName) && /positive|reactive|พบเชื้อ/i.test(resVal)) {
          isDengueLabPositive = true;
        }
      }
    }

    const isSuspectedDengue = isDengueDiag || isDengueCc || isDengueLabPositive || (hasFever && currPlt !== null && currPlt <= 150000);
    if (!(isSuspectedDengue || (currHct !== null && currPlt !== null && currPlt <= 100000))) return null;

    let baselineHct = null;
    let baselineDate = null;
    try {
      const [baseHctRows] = await db.execute(`
        SELECT lo.lab_order_result, DATE_FORMAT(lh.order_date, '%Y-%m-%d') AS order_date
        FROM lab_order lo
        JOIN lab_head lh ON lo.lab_order_number = lh.lab_order_number
        JOIN lab_items li ON lo.lab_items_code = li.lab_items_code
        WHERE lh.hn = ? AND (lh.vn != ? OR lh.order_date < ?)
          AND (li.lab_items_name LIKE '%Hematocrit%' OR li.lab_items_name LIKE '%Hct%')
          AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result != ''
        ORDER BY lh.order_date DESC, lh.order_time DESC
        LIMIT 1
      `, [visit.hn, vn, visit.vstdate]);
      if (baseHctRows[0]) {
        const parsed = parseFloat(String(baseHctRows[0].lab_order_result).replace(/,/g, ''));
        if (!isNaN(parsed) && parsed > 0) {
          baselineHct = parsed;
          baselineDate = baseHctRows[0].order_date;
        }
      }
    } catch (_) {}

    let hctRisePct = null;
    if (currHct && baselineHct && baselineHct > 0) {
      hctRisePct = Math.round(((currHct - baselineHct) / baselineHct) * 100);
    }

    const isHemoconcentration = (hctRisePct !== null && hctRisePct >= 20) || (currHct !== null && currHct >= 48 && currPlt !== null && currPlt <= 100000);
    const isThrombocytopenia = currPlt !== null && currPlt <= 100000;
    const isSevereDrop = currPlt !== null && currPlt <= 50000;

    if (!(isHemoconcentration || isThrombocytopenia || isDengueLabPositive || isDengueDiag)) return null;

    const isCritical = isHemoconcentration || isSevereDrop;
    return {
      hasAlert: true,
      severity: isCritical ? 'critical' : 'warning',
      isDengueDiag,
      isDengueLabPositive,
      isHemoconcentration,
      currHct: currHct !== null ? `${currHct}%` : '-',
      baselineHct: baselineHct !== null ? `${baselineHct}% (${thaiDate(baselineDate)})` : 'ไม่พบประวัติเดิม',
      hctRisePct: hctRisePct !== null ? `${hctRisePct >= 0 ? '+' : ''}${hctRisePct}%` : null,
      currPlt: currPlt !== null ? `${currPlt.toLocaleString()} /uL` : '-',
      title: isCritical
        ? '🦟 วิกฤต: เฝ้าระวังไข้เลือดออกระยะวิกฤต (Plasma Leakage / DHF)'
        : '🦟 เฝ้าระวังไข้เลือดออก (Dengue with Warning Signs)',
      message: isHemoconcentration
        ? `พบภาวะ Hemoconcentration (Hct เพิ่มขึ้น ${hctRisePct !== null ? hctRisePct + '%' : 'สูงวิกฤต'}) ร่วมกับเกล็ดเลือดต่ำ (${currPlt?.toLocaleString()} /uL) สงสัยการรั่วของพลาสมาเข้าสู่ช่องเยื่อหุ้ม`
        : (isThrombocytopenia
          ? `พบเกล็ดเลือดต่ำ (${currPlt?.toLocaleString()} /uL) ในผู้ป่วยสงสัยไข้เลือดออก เฝ้าระวังสัญญาณเตือนภาวะวิกฤต`
          : (isDengueLabPositive
            ? 'ผลตรวจแอนติเจนไข้เลือดออกเป็นบวก (Dengue Positive) แนะนำติดตามการดำเนินของโรค'
            : 'ผู้ป่วยได้รับการวินิจฉัยสงสัยไข้เลือดออก ควรติดตามผลตรวจเลือดอย่างต่อเนื่อง')),
      guidance: isCritical
        ? 'ระวังภาวะ Dengue Shock Syndrome (DSS) แนะนำตรวจ CBC ติดตาม Hct ซ้ำทุก 4-6 ชม., ปรับสารน้ำอย่างระมัดระวังตามเกณฑ์ Dengue CPG, หลีกเลี่ยง Fluid Overload'
        : 'แนะนำตรวจ CBC ติดตาม Hct และ Platelet ซ้ำทุก 12-24 ชม., สังเกต Warning Signs (ปวดท้อง, อาเจียนรุนแรง, เลือดออก), ห้ามใช้ยา NSAIDs / Aspirin / สเตียรอยด์'
    };
  } catch (dengueErr) {
    console.warn('[assistant] Dengue alert error:', dengueErr.code || dengueErr.name || 'error');
    return null;
  }
}

async function buildVisitPayload(db, vn, config) {
  const [visits] = await db.execute(`
    SELECT o.vn,o.hn,o.an,DATE_FORMAT(o.vstdate,'%Y-%m-%d') AS vstdate,o.vsttime,o.oqueue,o.spclty,o.diag_text,
      o.doctor AS doctor_code,IFNULL(d.name,'') AS doctor_name,o.main_dep,o.cur_dep,
      IFNULL(k.department,'ห้องตรวจแพทย์') AS main_dep_name,IFNULL(pt.name,'') AS pttype_name
    FROM ovst o LEFT JOIN doctor d ON o.doctor=d.code
    LEFT JOIN kskdepartment k ON o.main_dep=k.depcode LEFT JOIN pttype pt ON o.pttype=pt.pttype
    WHERE o.vn=? LIMIT 1`, [vn]);
  if (!visits.length) return null;

  const visit = visits[0];
  const [[patients], [stats], [screens], [diagnoses], [medRows], [labHeads]] = await Promise.all([
    db.execute(`SELECT hn,cid,CONCAT(IFNULL(pname,''),fname,' ',lname) AS name,sex,
      TIMESTAMPDIFF(YEAR,birthday,CURDATE()) AS age,DATE_FORMAT(birthday,'%Y-%m-%d') AS birthday,drugallergy
      FROM patient WHERE hn=? LIMIT 1`, [visit.hn]),
    db.execute('SELECT age_y,age_m FROM vn_stat WHERE vn=? LIMIT 1', [vn]),
    db.execute(`SELECT cc,hpi,pmh,fh,sh,pe,bps,bpd,pulse,rr,temperature,bw,height,bmi,waist,spo2,fbs,pefr,pain_score,found_allergy,consciousness_level_type_id,pe_ga_text,pe_neuro_text
      FROM opdscreen WHERE vn=? LIMIT 1`, [vn]),
    db.execute(`SELECT od.icd10,od.diagtype,od.dx_code_note,IFNULL(i.name,'') AS name FROM ovstdiag od
      LEFT JOIN icd101 i ON od.icd10=i.code WHERE od.vn=? ORDER BY od.diagtype`, [vn]),
    db.execute(`SELECT o.icode,d.name,d.strength,d.units,o.qty,
      CONCAT(IFNULL(u.name1,''),' ',IFNULL(u.name2,''),' ',IFNULL(u.name3,'')) AS drug_usage
      FROM opitemrece o LEFT JOIN drugitems d ON o.icode=d.icode
      LEFT JOIN drugusage u ON o.drugusage=u.drugusage WHERE o.vn=? ORDER BY o.item_no`, [vn]),
    db.execute(`SELECT lab_order_number,form_name,reporter_name,
      DATE_FORMAT(order_date,'%Y-%m-%d') AS order_date,order_time
      FROM lab_head
      WHERE (vn=? OR (vn=? AND ? != '')) AND confirm_report='Y'
      ORDER BY order_date DESC, order_time DESC, lab_order_number DESC`, [vn, visit.an || '', visit.an || ''])
  ]);

  const patient = patients[0] || {};
  const screening = screens[0] || {};
  const age = Number(stats[0]?.age_y ?? patient.age ?? 0);

  const [creatinineRows] = await db.execute(`SELECT lo.lab_order_result FROM lab_head lh
    JOIN lab_order lo ON lo.lab_order_number=lh.lab_order_number
    WHERE lh.hn=? AND lo.lab_items_code=? AND lo.lab_order_result REGEXP '^[0-9]+(\\.[0-9]+)?$'
    ORDER BY lh.order_date DESC,lh.order_time DESC LIMIT 1`, [visit.hn, String(config?.schema?.creatinineLabCode || '155')]);
  const creatinine = Number(creatinineRows[0]?.lab_order_result) || null;
  const egfr = egfr2021(creatinine, age, patient.sex);
  const crcl = crclCockcroftGault(creatinine, age, screening.bw, patient.sex);

  const diagnosesOut = diagnoses.map(row => ({ ...row, type_name: row.diagtype === '1' ? 'PDx' : row.diagtype === '2' ? 'SDx' : 'Other' }));
  const medications = medRows.filter(row => row.name).map(row => ({
    icode: row.icode, name: row.name, strength: row.strength || '', units: row.units || '',
    qty: row.qty, usage: String(row.drug_usage || '').trim()
  }));

  const labResults = [];
  for (const head of labHeads) {
    const [items] = await db.execute(`SELECT lo.lab_items_code AS code,lo.lab_order_result AS result,
      lo.abnormal_result,lo.critical_result,lo.lab_items_normal_value_ref,li.lab_items_name AS name,
      li.lab_items_unit AS unit,li.lab_items_normal_value AS normal_value
      FROM lab_order lo LEFT JOIN lab_items li ON lo.lab_items_code=li.lab_items_code
      WHERE lo.lab_order_number=? AND lo.lab_order_result IS NOT NULL AND lo.lab_order_result!=''`, [head.lab_order_number]);
    if (items.length) {
      labResults.push({
        lab_order_number: head.lab_order_number,
        form_name: head.form_name || 'ผลตรวจทางห้องปฏิบัติการ',
        order_date: head.order_date,
        order_date_thai: thaiDate(head.order_date),
        order_time: head.order_time ? String(head.order_time).slice(0, 5) : '',
        reporter_name: head.reporter_name || '',
        items: items.map(item => ({
          ...item,
          abnormal: item.abnormal_result === 'Y',
          critical: item.critical_result === 'Y',
          normal_value: item.lab_items_normal_value_ref || item.normal_value || ''
        }))
      });
    }
  }

  let appointment = null;
  try {
    const [apps] = await db.execute(`SELECT DATE_FORMAT(a.nextdate,'%Y-%m-%d') AS nextdate,a.nexttime,a.endtime,a.nexttime_end,
      DATEDIFF(a.nextdate,o.vstdate) AS days_count,a.clinic,a.app_cause,a.note
      FROM oapp a LEFT JOIN ovst o ON o.vn=a.vn WHERE a.vn=? ORDER BY a.oapp_id DESC LIMIT 1`, [vn]);
    if (apps[0]) {
      appointment = {
        ...apps[0],
        nextdate_thai: thaiDate(apps[0].nextdate),
        nexttime: String(apps[0].nexttime || '08:00').slice(0, 5),
        clinic_name: apps[0].clinic || 'คลินิกผู้ป่วยนอก'
      };
    }
  } catch (_) {}

  const [allergyInfo, erRevisit48h, readmission28d, careGap, recentMeds30d, dengueAlert] = await Promise.all([
    evaluateAllergies(db, visit.hn, patient, screening),
    checkErRevisit48h(db, visit, vn),
    checkReadmission28d(db, visit),
    checkChronicCareGap(db, visit, screening, egfr, config),
    fetchRecentMeds30d(db, visit, vn),
    evaluateDengueAlert(db, visit, vn, screening, diagnoses, labResults)
  ]);

  const sepsisAlert = evaluateSepsisQsofa(screening, diagnoses);

  return {
    hn: visit.hn,
    payload: {
      success: true,
      visit: {
        ...visit,
        vstdate_thai: thaiDateFull(visit.vstdate),
        vstdate_thai_short: thaiDateShort(visit.vstdate),
        vsttime_short: visit.vsttime ? String(visit.vsttime).slice(0, 5) : '',
        appointment,
        is_on_warfarin: /warfarin/i.test(`${patient.drugallergy || ''} ${screening.pmh || ''} ${medications.map(m => m.name).join(' ')}`)
      },
      patient: {
        ...patient,
        hn: visit.hn,
        age,
        age_y: age,
        age_text: age ? `${age} ปี ${stats[0]?.age_m ? `${stats[0].age_m} เดือน` : ''}`.trim() : '',
        sex: String(patient.sex) === '1' ? 'ชาย' : String(patient.sex) === '2' ? 'หญิง' : 'ไม่ระบุ'
      },
      allergyStatus: allergyInfo.allergyStatus,
      allergies: allergyInfo.allergies,
      allergyText: allergyInfo.allergyText,
      erRevisit48h,
      readmission28d,
      careGap,
      recentMeds30d,
      sepsisAlert,
      dengueAlert,
      screening: {
        ...screening,
        cr: creatinine ? creatinine.toFixed(2) : '0',
        egfr: egfr ? egfr.toFixed(1) : '0',
        crcl: crcl ? crcl.toFixed(1) : '',
        stage: kdigoStage(egfr)
      },
      diagnoses: diagnosesOut,
      medications,
      labResults
    }
  };
}

const KEY_HISTORY_LAB_RE = /creatinine|egfr|clcr|hba1c|a1c|fbs|glucose|fpg|ldl|uacr|u-acr|microalb|albumin\/cr|alb\/cr|potassium|^k(?:\s*\(|$)|sodium|^na(?:\s*\(|$)|bun|uric|sgot|\bast\b|sgpt|\balt\b|bilirubin|albumin|wbc|white blood|hemoglobin|\bhb\b|hematocrit|\bhct\b|platelet|\bplt\b|urine|protein|ketone|\bua\b|cxr|chest|sputum|\bafb\b|\btb\b|genexpert|troponin|lactate|d-dimer|dengue|ns1|tsh|ft4/i;

/**
 * Fetches lightweight longitudinal clinical history for on-demand Local AI analysis only.
 * Never called during standard GET /visit-data/:vn so regular sidebar loads stay fast.
 */
async function fetchLongitudinalHistory(db, visit, vn, config) {
  const empty = { pastVisits: [], historicalLabs: [], historicalVitals: [], pastMeds: [] };
  if (!db || !visit?.hn) return empty;

  const hn = String(visit.hn);
  const currentVn = String(vn || visit.vn || '');
  const currentAn = String(visit.an || '');
  const visitDate = String(visit.vstdate || new Date().toISOString().slice(0, 10));

  const queryPastVisits = async () => {
    try {
      const [rows] = await db.execute(`
        SELECT DATE_FORMAT(o.vstdate, '%Y-%m-%d') AS vstdate,
               IFNULL(k.department, 'OPD') AS department_name,
               IFNULL(s.cc, '') AS cc,
               LEFT(IFNULL(s.hpi, ''), 160) AS hpi,
               IFNULL(o.diag_text, '') AS diag_text,
               (
                 SELECT GROUP_CONCAT(
                   DISTINCT CONCAT(od.icd10, IF(i.name IS NOT NULL AND i.name != '', CONCAT(' ', LEFT(i.name, 45)), ''))
                   ORDER BY od.diagtype SEPARATOR '; '
                 )
                 FROM ovstdiag od
                 LEFT JOIN icd101 i ON od.icd10 = i.code
                 WHERE od.vn = o.vn
               ) AS icd10_list
        FROM ovst o
        LEFT JOIN kskdepartment k ON o.main_dep = k.depcode
        LEFT JOIN opdscreen s ON o.vn = s.vn
        WHERE o.hn = ?
          AND o.vn != ?
          AND o.vstdate <= ?
        ORDER BY o.vstdate DESC, o.vsttime DESC
        LIMIT 8
      `, [hn, currentVn, visitDate]);

      return rows.map(r => ({
        vstdate: r.vstdate,
        vstdate_thai: thaiDate(r.vstdate),
        department: String(r.department_name || 'OPD').trim(),
        cc: String(r.cc || '').trim(),
        hpi: String(r.hpi || '').trim().slice(0, 160),
        diag_text: String(r.diag_text || '').trim(),
        icd10_list: String(r.icd10_list || '').trim()
      }));
    } catch (err) {
      console.warn('[clinical-engine] fetchLongitudinalHistory pastVisits error:', err.code || err.name || 'error');
      return [];
    }
  };

  const queryHistoricalLabs = async () => {
    try {
      const [rows] = await db.execute(`
        SELECT DATE_FORMAT(lh.order_date, '%Y-%m-%d') AS order_date,
               lh.order_time,
               IFNULL(lh.form_name, '') AS form_name,
               IFNULL(li.lab_items_name, lo.lab_items_code) AS lab_items_name,
               lo.lab_order_result,
               IFNULL(li.lab_items_unit, '') AS lab_items_unit,
               IFNULL(lo.lab_items_normal_value_ref, IFNULL(li.lab_items_normal_value, '')) AS normal_value,
               lo.abnormal_result,
               lo.critical_result
        FROM lab_head lh
        JOIN lab_order lo ON lh.lab_order_number = lo.lab_order_number
        LEFT JOIN lab_items li ON lo.lab_items_code = li.lab_items_code
        WHERE lh.hn = ?
          AND IFNULL(lh.vn, '') != ?
          AND (IFNULL(lh.vn, '') != ? OR ? = '')
          AND lh.confirm_report = 'Y'
          AND lh.order_date <= ?
          AND lo.lab_order_result IS NOT NULL
          AND lo.lab_order_result != ''
        ORDER BY lh.order_date DESC, lh.order_time DESC, lh.lab_order_number DESC
        LIMIT 180
      `, [hn, currentVn, currentAn, currentAn, visitDate]);

      const mapped = rows.map((r, idx) => ({
        idx,
        order_date: r.order_date,
        order_date_thai: thaiDate(r.order_date),
        form_name: String(r.form_name || '').trim(),
        lab_items_name: String(r.lab_items_name || '').trim(),
        lab_order_result: String(r.lab_order_result || '').trim(),
        lab_items_unit: String(r.lab_items_unit || '').trim(),
        normal_value: String(r.normal_value || '').trim(),
        abnormal_result: r.abnormal_result === 'Y' ? 'Y' : 'N',
        critical_result: r.critical_result === 'Y' ? 'Y' : 'N',
        abnormal: r.abnormal_result === 'Y',
        critical: r.critical_result === 'Y'
      }));

      let selected = mapped;
      if (mapped.length > 60) {
        const tier1 = [];
        const tier2 = [];
        const tier3 = [];
        for (const item of mapped) {
          if (item.critical || item.abnormal) {
            tier1.push(item);
          } else if (KEY_HISTORY_LAB_RE.test(item.lab_items_name) || KEY_HISTORY_LAB_RE.test(item.form_name)) {
            tier2.push(item);
          } else {
            tier3.push(item);
          }
        }
        selected = [...tier1, ...tier2, ...tier3].slice(0, 60).sort((a, b) => a.idx - b.idx);
      }

      return selected.map(({ idx, ...rest }) => rest);
    } catch (err) {
      console.warn('[clinical-engine] fetchLongitudinalHistory historicalLabs error:', err.code || err.name || 'error');
      return [];
    }
  };

  const queryHistoricalVitals = async () => {
    try {
      const [rows] = await db.execute(`
        SELECT DATE_FORMAT(o.vstdate, '%Y-%m-%d') AS vstdate,
               s.bps, s.bpd, s.pulse, s.rr, s.temperature, s.bw, s.bmi, s.spo2, s.fbs
        FROM opdscreen s
        JOIN ovst o ON o.vn = s.vn
        WHERE o.hn = ?
          AND o.vn != ?
          AND o.vstdate <= ?
          AND (s.bps > 0 OR s.bpd > 0 OR s.pulse > 0 OR s.temperature > 0 OR s.bw > 0 OR s.spo2 > 0 OR s.fbs > 0)
        ORDER BY o.vstdate DESC, o.vsttime DESC
        LIMIT 6
      `, [hn, currentVn, visitDate]);

      return rows.map(r => ({
        vstdate: r.vstdate,
        vstdate_thai: thaiDate(r.vstdate),
        bps: r.bps || null,
        bpd: r.bpd || null,
        pulse: r.pulse || null,
        rr: r.rr || null,
        temperature: r.temperature || null,
        bw: r.bw || null,
        bmi: r.bmi || null,
        spo2: r.spo2 || null,
        fbs: r.fbs || null
      }));
    } catch (err) {
      console.warn('[clinical-engine] fetchLongitudinalHistory historicalVitals error:', err.code || err.name || 'error');
      return [];
    }
  };

  const queryPastMeds = async () => {
    try {
      const [rows] = await db.execute(`
        SELECT DATE_FORMAT(o.vstdate, '%Y-%m-%d') AS vstdate,
               d.name, d.strength, d.units, SUM(o.qty) AS total_qty,
               CONCAT(IFNULL(u.name1,''),' ',IFNULL(u.name2,''),' ',IFNULL(u.name3,'')) AS drug_usage,
               DATEDIFF(?, o.vstdate) AS days_ago
        FROM opitemrece o
        JOIN drugitems d ON o.icode = d.icode
        LEFT JOIN drugusage u ON o.drugusage = u.drugusage
        WHERE o.hn = ?
          AND o.vn != ?
          AND o.vstdate BETWEEN DATE_SUB(?, INTERVAL 90 DAY) AND ?
        GROUP BY o.vstdate, o.icode, d.name, d.strength, d.units, u.name1, u.name2, u.name3
        ORDER BY o.vstdate DESC, d.name ASC
        LIMIT 20
      `, [visitDate, hn, currentVn, visitDate, visitDate]);

      return rows.map(r => ({
        vstdate: r.vstdate,
        vstdate_thai: thaiDate(r.vstdate),
        daysAgo: Number(r.days_ago),
        name: String(r.name || '').trim(),
        strength: String(r.strength || '').trim(),
        units: String(r.units || '').trim(),
        qty: Number(r.total_qty),
        usage: String(r.drug_usage || '').trim() || '-'
      }));
    } catch (err) {
      console.warn('[clinical-engine] fetchLongitudinalHistory pastMeds error:', err.code || err.name || 'error');
      return [];
    }
  };

  const [pastVisits, historicalLabs, historicalVitals, pastMeds] = await Promise.all([
    queryPastVisits(),
    queryHistoricalLabs(),
    queryHistoricalVitals(),
    queryPastMeds()
  ]);

  return { pastVisits, historicalLabs, historicalVitals, pastMeds };
}

module.exports = {
  thaiDate,
  thaiDateShort,
  thaiDateFull,
  isExplicitNoAllergy,
  egfr2021,
  crclCockcroftGault,
  kdigoStage,
  evaluateAllergies,
  checkErRevisit48h,
  checkReadmission28d,
  checkChronicCareGap,
  fetchRecentMeds30d,
  evaluateSepsisQsofa,
  evaluateDengueAlert,
  buildVisitPayload,
  fetchLongitudinalHistory
};
