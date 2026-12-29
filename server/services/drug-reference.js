'use strict';

/**
 * Clinically audited Drug Class & Renal Dosing Reference (KDIGO 2024, ACR 2020,
 * FDA/Lexicomp, AGS Beers, Thai DM/CKD CPG).
 *
 * Strictly aligned with frontend `server/public/assistant/js/clinical-data.js`
 * (`RENAL_DOSE_GUIDELINES`) and `renderers.js`. Used read-only to ground Local AI
 * responses so it never misclassifies drug classes (e.g., calling Losartan an
 * anti-inflammatory) or invents incorrect hypoglycemia/renal mechanisms.
 */

const DRUG_REFERENCE_RULES = [
  {
    id: 'metformin',
    drug: 'Metformin',
    drug_class: 'Biguanide (ยาลดน้ำตาลในเลือด)',
    match: /metformin|glifor|glucophage/i,
    evaluate(crcl, egfr) {
      const k = egfr > 0 ? egfr : crcl;
      if (k > 0 && k < 30) return 'eGFR/CrCl < 30: ห้ามใช้เด็ดขาด (Contraindicated) เสี่ยง Lactic Acidosis รุนแรง';
      if (k >= 30 && k < 45) return 'eGFR/CrCl 30–44: ลดขนาดสูงสุดไม่เกิน 1,000 mg/วัน และห้ามเริ่มยาในรายใหม่ ติดตามค่าไตทุก 3 เดือน';
      return 'eGFR/CrCl ≥ 45: ใช้ขนาดมาตรฐานได้ (สูงสุดไม่เกิน 2,000 mg/วัน ใน CKD/ผู้สูงอายุ) ระวังภาวะขาดน้ำและก่อนฉีดสารทึบรังสี';
    }
  },
  {
    id: 'glibenclamide',
    drug: 'Glibenclamide',
    drug_class: 'Sulfonylurea รุ่นเก่า (ยาลดน้ำตาลในเลือด)',
    match: /glibenclamide|daonil/i,
    evaluate(crcl) {
      if (crcl > 0 && crcl < 50) return 'CrCl < 50: หลีกเลี่ยงการใช้เด็ดขาด เพราะเมทาบอไลต์ขับทางไต เสี่ยงน้ำตาลต่ำรุนแรงและยาวนาน';
      return 'ใช้ด้วยความระมัดระวังในผู้สูงอายุ ระวังภาวะน้ำตาลต่ำ (Hypoglycemia)';
    }
  },
  {
    id: 'glipizide',
    drug: 'Glipizide',
    drug_class: 'Sulfonylurea (ยาลดน้ำตาลในเลือด · ขับทางตับเป็นหลัก)',
    match: /glipizide|minidiab/i,
    evaluate(crcl, egfr) {
      const k = crcl > 0 ? crcl : egfr;
      if (k > 0 && k < 30) return 'CrCl/eGFR < 30: ปลอดภัยกว่า Glibenclamide แต่ควรเริ่มขนาดต่ำสุด 2.5 mg/วัน ระวังน้ำตาลต่ำเพราะไตลดการกำจัดอินซูลินและลด renal gluconeogenesis (ไม่ใช่จากภาวะโลหิตจาง; โลหิตจางจะทำให้ค่า HbA1c ต่ำกว่าความจริง)';
      if (k >= 30 && k < 50) return 'CrCl 30–49: เริ่มขนาดต่ำ 2.5–5 mg/วัน ปรับขนาดอย่างระมัดระวัง ระวังน้ำตาลต่ำ';
      return 'ขนาดปกติ 5–15 mg/วัน ก่อนอาหาร ระวังน้ำตาลต่ำในผู้สูงอายุหรือผู้ที่กินอาหารได้น้อย';
    }
  },
  {
    id: 'nsaids',
    drug: 'NSAIDs',
    drug_class: 'ยาต้านการอักเสบที่ไม่ใช่สเตียรอยด์ (Nonsteroidal Anti-Inflammatory Drugs)',
    match: /ibuprofen|naproxen|diclofenac|celecoxib|meloxicam|mefenamic|voltaren|celebrex|piroxicam|indomethacin|loxoprofen|etoricoxib/i,
    evaluate(crcl, egfr) {
      const k = egfr > 0 ? egfr : crcl;
      if (k > 0 && k < 30) return 'eGFR/CrCl < 30: ห้ามใช้เด็ดขาด เสี่ยงไตวายเฉียบพลัน (AKI) และเร่งไตเสื่อมระยะสุดท้าย';
      if (k >= 30 && k < 60) return 'eGFR/CrCl 30–59: ควรหลีกเลี่ยง หากจำเป็นต้องใช้ให้ใช้ขนาดต่ำสุดและสั้นที่สุด (≤ 3–5 วัน) ระวัง Triple Whammy ร่วมกับ ACEI/ARB + Diuretic';
      return 'ใช้ระยะสั้นตามความจำเป็น ระวัง Triple Whammy ร่วมกับ ACEI/ARB + Diuretic และระวังแผลในกระเพาะอาหาร';
    }
  },
  {
    id: 'allopurinol',
    drug: 'Allopurinol',
    drug_class: 'Xanthine Oxidase Inhibitor (ยาลดกรดยูริก/รักษาโรคเกาต์)',
    match: /allopurinol|zyloric/i,
    evaluate(crcl) {
      if (crcl > 0 && crcl < 10) return 'CrCl < 10: ตาม ACR 2020/Renal Dosing เริ่มขนาดต่ำมาก (≤ 50 mg/วัน หรือไม่เกิน 100 mg วันเว้นวัน/ทุก 3 วัน) เฝ้าระวังผื่นแพ้รุนแรง AHS/SJS-TEN';
      if (crcl >= 10 && crcl < 20) return 'CrCl 10–19: เริ่มขนาดต่ำ (≤ 50–100 mg/วัน) ไตเตรตเพิ่มช้าๆ ตามเป้าหมาย Uric acid (< 6 mg/dL) เฝ้าระวังผื่นแพ้รุนแรง AHS/SJS-TEN';
      if (crcl >= 20 && crcl < 50) return 'CrCl 20–49: ใน CKD ≥ 3 แนะนำเริ่มขนาดต่ำ ≤ 50–100 mg/วัน แล้วค่อยปรับเพิ่มช้าๆ ตาม Uric acid (เดิมมักจำกัด 100–200 mg/วัน) เฝ้าระวัง AHS/SJS-TEN';
      return 'ขนาดปกติเริ่มต้น 100 mg/วัน (ทั่วไป 100–300 mg/วัน หลังอาหาร) เฝ้าระวังผื่นแพ้ยา';
    }
  },
  {
    id: 'colchicine',
    drug: 'Colchicine',
    drug_class: 'ยารักษาโรคเกาต์/ลดการอักเสบข้อจากผลึกยูเรต',
    match: /colchicine/i,
    evaluate(crcl) {
      if (crcl > 0 && crcl < 10) return 'CrCl < 10: ห้ามใช้ (Contraindicated) เสี่ยงสะสมเกิดพิษต่อกล้ามเนื้อ/ประสาท (Neuromyopathy)';
      if (crcl >= 10 && crcl < 30) return 'CrCl 10–29: ปรับลดขนาดมาก (ป้องกัน: 0.3 mg/วัน หรือ 0.6 mg วันเว้นวัน); Acute gout ห้ามให้ซ้ำใน 2 สัปดาห์ และห้ามใช้ร่วมกับ strong CYP3A4/P-gp inhibitors (เช่น clarithromycin)';
      if (crcl >= 30 && crcl < 50) return 'CrCl 30–49: ไม่เกิน 0.6 mg วันละ 1 ครั้ง ระวังท้องเสีย/ปวดกล้ามเนื้อ และระวัง strong CYP3A4/P-gp inhibitors';
      return '0.6 mg วันละ 1–2 ครั้งตามข้อบ่งชี้ หยุดยาทันทีหากท้องเสียรุนแรง';
    }
  },
  {
    id: 'enalapril',
    drug: 'Enalapril',
    drug_class: 'ACEI (Angiotensin-Converting Enzyme Inhibitor · ยาลดความดันโลหิต/ชะลอไตเสื่อม ไม่ใช่ยาต้านการอักเสบ)',
    match: /enalapril|captopril|ramipril|lisinopril/i,
    evaluate(crcl, egfr) {
      const k = crcl > 0 ? crcl : egfr;
      if (k > 0 && k < 30) return 'CrCl/eGFR < 30: เริ่มต้นขนาดต่ำ (เช่น Enalapril 2.5 mg/วัน) ค่อยๆ ปรับตามความดัน และติดตาม SCr และ K+ ภายใน 2–4 สัปดาห์ (หรือ 1–2 สัปดาห์ในกลุ่มเสี่ยงสูง) ลด/หยุดเมื่อ K+ สูงคุมไม่ได้ หรือ Cr เพิ่ม > 30%';
      return 'ยาลดความดันและชะลอไตเสื่อม (Renoprotective) ติดตาม SCr และ K+ เป็นระยะ ระวังอาการไอแห้งและหลีกเลี่ยงใช้ร่วมกับ NSAIDs';
    }
  },
  {
    id: 'losartan',
    drug: 'Losartan',
    drug_class: 'ARB (Angiotensin II Receptor Blocker · ยาลดความดันโลหิต/ชะลอไตเสื่อม ไม่ใช่ยาต้านการอักเสบ)',
    match: /losartan|valsartan|telmisartan|irbesartan|candesartan|olmesartan/i,
    evaluate(crcl, egfr) {
      const k = crcl > 0 ? crcl : egfr;
      if (k > 0 && k < 30) return 'CrCl/eGFR < 30: ใช้ได้ใน CKD แต่เริ่ม/ปรับขนาดอย่างระมัดระวังตามความดันโลหิต (ไม่ใช่ข้อบังคับลดขนาดตายตัวเหมือน Metformin; ขนาดเริ่มต้น Losartan ทั่วไป 25–50 mg/วัน) และต้องติดตาม SCr และ K+ ภายใน 2–4 สัปดาห์ (หรือ 1–2 สัปดาห์ในกลุ่มเสี่ยงสูง) ลด/หยุดเมื่อ K+ สูงคุมไม่ได้ หรือ Cr เพิ่ม > 30%';
      return 'ยาลดความดันและชะลอไตเสื่อม (Renoprotective) ติดตาม SCr และ K+ เป็นระยะ หลีกเลี่ยงใช้ร่วมกับ NSAIDs';
    }
  },
  {
    id: 'spironolactone',
    drug: 'Spironolactone',
    drug_class: 'Mineralocorticoid Receptor Antagonist / Potassium-sparing Diuretic (ยาขับปัสสาวะ/หัวใจ)',
    match: /spironolactone|aldactone|eplerenone/i,
    evaluate(crcl, egfr) {
      const k = egfr > 0 ? egfr : crcl;
      if (k > 0 && k < 30) return 'eGFR/CrCl < 30: หลีกเลี่ยง/ห้ามใช้ เสี่ยง Hyperkalemia รุนแรงถึงแก่ชีวิต (เว้นแต่ภายใต้การดูแลใกล้ชิดและติดตาม K+ สม่ำเสมอ)';
      return 'ติดตามระดับ Potassium (K+) และค่าไตสม่ำเสมอ โดยเฉพาะหากใช้ร่วมกับ ACEI/ARB';
    }
  },
  {
    id: 'furosemide',
    drug: 'Furosemide (Lasix)',
    drug_class: 'Loop Diuretic (ยาขับปัสสาวะ)',
    match: /furosemide|lasix|torsemide/i,
    evaluate(crcl, egfr) {
      const k = egfr > 0 ? egfr : crcl;
      if (k > 0 && k < 30) return 'eGFR/CrCl < 30: เป็นยาขับปัสสาวะหลักที่ใช้ได้ใน CKD Stage 4–5 (ไม่บังคับลดขนาดตามไต บางรายอาจต้องใช้ขนาดสูงขึ้นตามการตอบสนอง) ติดตามสมดุลน้ำ อาการขาดน้ำ ความดันโลหิต และ K+/Na+/Cr เป็นระยะ (ไม่ใช่ต้องเจาะทุกครั้งที่กินยา)';
      return 'ติดตามสมดุลน้ำ ความดันโลหิต และเกลือแร่ (K+/Na+) เป็นระยะตามความเหมาะสมทางคลินิก';
    }
  },
  {
    id: 'amlodipine',
    drug: 'Amlodipine',
    drug_class: 'Dihydropyridine CCB (Calcium Channel Blocker · ยาลดความดันโลหิต)',
    match: /amlodipine|norvasc|nifedipine|felodipine/i,
    evaluate() {
      return 'ไม่ต้องปรับขนาดตามค่าการทำงานของไต ติดตามความดันโลหิตและผลข้างเคียง เช่น ขาบวมหรือเวียนศีรษะ';
    }
  },
  {
    id: 'iron_supplement',
    drug: 'Ferrous Fumarate / ธาตุเหล็ก',
    drug_class: 'ยาเสริมธาตุเหล็ก (Oral Iron Supplement)',
    match: /ferrous|iron\s*sucrose|ferric/i,
    evaluate() {
      return 'ไม่ต้องปรับขนาดตามค่าไต ติดตาม Hb/Hct และในผู้ป่วย CKD ควรประเมินสาเหตุโลหิตจางเพิ่มเติม (เช่น iron study, ferritin, TSAT) และพิจารณา ESA ตามข้อบ่งชี้';
    }
  },
  {
    id: 'gabapentin',
    drug: 'Gabapentin',
    drug_class: 'ยาแก้ปวดปลายประสาท/กันชัก (ขับทางไตเป็นหลัก)',
    match: /gabapentin|neurontin/i,
    evaluate(crcl) {
      if (crcl > 0 && crcl < 15) return 'CrCl < 15: 100–300 mg วันละครั้งหรือวันเว้นวัน ระวังง่วงซึม สับสน หกล้ม';
      if (crcl >= 15 && crcl < 30) return 'CrCl 15–29: 200–700 mg วันละครั้ง ระวังง่วงซึม สับสน หกล้ม';
      if (crcl >= 30 && crcl < 60) return 'CrCl 30–59: 200–700 mg วันละ 2 ครั้ง (BID) เริ่มขนาดต่ำค่อยๆ ปรับ';
      return 'ขนาดปกติ 300–1,200 mg วันละ 3 ครั้ง (TID) ปรับตามการตอบสนอง';
    }
  },
  {
    id: 'ciprofloxacin',
    drug: 'Ciprofloxacin',
    drug_class: 'Fluoroquinolone (ยาปฏิชีวนะ)',
    match: /ciprofloxacin|ciprobay/i,
    evaluate(crcl) {
      if (crcl > 0 && crcl < 30) return 'CrCl < 30: ลดขนาด 50% เป็น 250–500 mg ทุก 18–24 ชม. ระวัง QT prolongation และพิษต่อเส้นเอ็น/ประสาท';
      if (crcl >= 30 && crcl < 50) return 'CrCl 30–49: 250–500 mg ทุก 12 ชม.';
      return 'ขนาดปกติ 250–500 mg ทุก 12 ชม.';
    }
  },
  {
    id: 'amoxicillin',
    drug: 'Amoxicillin / Augmentin',
    drug_class: 'Beta-lactam / Penicillin (ยาปฏิชีวนะ)',
    match: /amoxicillin|augmentin|amoxi/i,
    evaluate(crcl) {
      if (crcl > 0 && crcl < 10) return 'CrCl < 10: 250–500 mg ทุก 24 ชม. (หลีกเลี่ยงสูตร 875/125 mg)';
      if (crcl >= 10 && crcl < 30) return 'CrCl 10–29: 250–500 mg ทุก 12 ชม. (หลีกเลี่ยงสูตร 875/125 mg)';
      return 'ขนาดปกติ 500 mg ทุก 8 ชม.';
    }
  },
  {
    id: 'warfarin',
    drug: 'Warfarin',
    drug_class: 'Vitamin K Antagonist / High-Alert Anticoagulant (ยาต้านการแข็งตัวของเลือด)',
    match: /warfarin|coumadin|marevan/i,
    evaluate() {
      return 'ยาความเสี่ยงสูง (HAD): ติดตามค่า INR ตามเป้าหมาย เฝ้าระวังภาวะเลือดออก และระวังอันตรกิริยากับ NSAIDs ยาปฏิชีวนะ และสมุนไพรทุกชนิด';
    }
  }
];

function parsePositiveNum(raw) {
  const num = parseFloat(String(raw ?? '').replace(/,/g, '').trim());
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/**
 * Matches only medications actually present in this patient's context
 * (current, recent 30d, high-alert 24m) and returns compact verified reference entries.
 */
function buildDrugReferenceForContext(safeContext) {
  if (!safeContext || typeof safeContext !== 'object') return [];
  const crcl = parsePositiveNum(safeContext.renal_function?.crcl_cockcroft_gault);
  const egfr = parsePositiveNum(safeContext.renal_function?.egfr_ckd_epi_2021);
  const medNames = [
    ...(Array.isArray(safeContext.current_medications) ? safeContext.current_medications : []),
    ...(Array.isArray(safeContext.recent_medications_30d) ? safeContext.recent_medications_30d : []),
    ...(Array.isArray(safeContext.high_alert_meds_24m) ? safeContext.high_alert_meds_24m : [])
  ]
    .map(m => String(m?.name || '').trim())
    .filter(Boolean);

  if (medNames.length === 0) return [];
  const seen = new Set();
  const refs = [];
  for (const rule of DRUG_REFERENCE_RULES) {
    if (seen.has(rule.id)) continue;
    if (medNames.some(name => rule.match.test(name))) {
      seen.add(rule.id);
      refs.push({
        drug: rule.drug,
        class: rule.drug_class,
        guideline: rule.evaluate(crcl, egfr)
      });
    }
  }
  return refs;
}

module.exports = {
  DRUG_REFERENCE_RULES,
  buildDrugReferenceForContext
};
