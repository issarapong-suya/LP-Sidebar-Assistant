// server/public/assistant/js/clinical-data.js — Clinical Reference Tables & Pure Lab Evaluator

// ─── ฐานข้อมูลแนวทางการปรับขนาดยาตามค่าการทำงานของไต (CrCl / eGFR Dosage Adjustment Guidelines) ───
const RENAL_DOSE_GUIDELINES = [
  {
    id: 'metformin',
    name: 'Metformin',
    category: 'dm',
    catName: 'ยารักษาเบาหวาน',
    matchRegex: /metformin|glifor|glucophage/i,
    evaluate: (crcl) => {
      if (crcl < 30) {
        return {
          status: 'contraindicated',
          badgeText: '🚫 ห้ามใช้เด็ดขาด (Contraindicated)',
          recommendation: 'ต้องหยุดยา Metformin ทันที เสี่ยงเกิดภาวะ Lactic Acidosis รุนแรงถึงแก่ชีวิต',
          caution: 'เมื่อ eGFR/CrCl < 30 mL/min แนะนำเปลี่ยนไปใช้กลุ่ม Insulin หรือยาที่ไม่ขับทางไต'
        };
      } else if (crcl < 45) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับลดขนาดยา (Max 1,000 mg/d)',
          recommendation: 'ปรับลดขนาดไม่เกิน 1,000 mg/วัน (แบ่งให้วันละ 500 mg x 2 ครั้ง) และห้ามเริ่มยาในผู้ป่วยรายใหม่',
          caution: 'ติดตามค่า Creatinine และ eGFR ทุก 3 เดือน'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: 'สามารถใช้ขนาดยามาตรฐานได้ (สูงสุดไม่เกิน 2,000 mg/วัน)',
        caution: 'ระวังหากมีภาวะขาดน้ำเฉียบพลัน หรือก่อนฉีดสารทึบรังสี'
      };
    }
  },
  {
    id: 'glibenclamide',
    name: 'Glibenclamide',
    category: 'dm',
    catName: 'ยารักษาเบาหวาน',
    matchRegex: /glibenclamide|daonil/i,
    evaluate: (crcl) => {
      if (crcl < 50) {
        return {
          status: 'contraindicated',
          badgeText: '🚫 หลีกเลี่ยงการใช้ (Avoid)',
          recommendation: 'หลีกเลี่ยงการใช้เด็ดขาด เนื่องจากสารเมทาบอไลต์ออกฤทธิ์ขับทางไต ทำให้เกิดภาวะน้ำตาลในเลือดต่ำรุนแรงและยาวนาน (Severe Prolonged Hypoglycemia)',
          caution: 'แนะนำเปลี่ยนเป็น Glipizide (ขับทางตับ) หรือ Insulin'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: 'ขนาดยาปกติ 2.5 - 10 mg/วัน ก่อนอาหารเช้า',
        caution: 'ระวังอาการน้ำตาลต่ำในผู้สูงอายุ'
      };
    }
  },
  {
    id: 'glipizide',
    name: 'Glipizide',
    category: 'dm',
    catName: 'ยารักษาเบาหวาน',
    matchRegex: /glipizide|minidiab/i,
    evaluate: (crcl) => {
      if (crcl < 30) {
        return {
          status: 'reduce',
          badgeText: '⚠️ เริ่มขนาดต่ำ / ระวังน้ำตาลต่ำ',
          recommendation: 'ขับทางตับเป็นหลัก แต่ควรเริ่มต้นที่ขนาดต่ำสุด 2.5 mg วันละ 1 ครั้ง ก่อนอาหารเช้า',
          caution: 'เสี่ยงน้ำตาลต่ำเพราะไตลดการกำจัดอินซูลินและลด renal gluconeogenesis ติดตามอาการเหงื่อออก ใจสั่น หน้ามืดใกล้ชิด'
        };
      } else if (crcl < 50) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ระมัดระวัง',
          recommendation: 'เริ่มต้นขนาด 2.5 - 5 mg/วัน ปรับขนาดยาอย่างระมัดระวัง',
          caution: 'ปลอดภัยกว่า Glibenclamide ในผู้ป่วยไตบกพร่อง'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: 'ขนาดยาปกติ 5 - 15 mg/วัน ก่อนอาหาร',
        caution: 'ทานยาตรงเวลาสม่ำเสมอ'
      };
    }
  },
  {
    id: 'nsaids',
    name: 'NSAIDs (Ibuprofen, Naproxen, Diclofenac, Celecoxib)',
    category: 'nsaids',
    catName: 'ยาแก้ปวด/ลดการอักเสบ',
    matchRegex: /ibuprofen|naproxen|diclofenac|celecoxib|meloxicam|mefenamic|voltaren|celebrex/i,
    evaluate: (crcl) => {
      if (crcl < 30) {
        return {
          status: 'contraindicated',
          badgeText: '🚫 ห้ามใช้เด็ดขาด (Contraindicated)',
          recommendation: 'ห้ามใช้ยาแก้ปวดกลุ่ม NSAIDs เด็ดขาด ยาจะยับยั้ง Renal Prostaglandins ส่งผลให้ไตขาดเลือดและเร่งไตวายระยะสุดท้าย (ESRD)',
          caution: 'ใช้ Paracetamol หรือ ยาทาภายนอก / กายภาพบำบัดทดแทน'
        };
      } else if (crcl < 60) {
        return {
          status: 'reduce',
          badgeText: '⚠️ หลีกเลี่ยง / ใช้สั้นที่สุด',
          recommendation: 'ควรหลีกเลี่ยงการใช้ต่อเนื่อง หากจำเป็นอย่างยิ่งให้ใช้ขนาดต่ำสุดไม่เกิน 3-5 วัน',
          caution: 'ติดตามค่า Creatinine และตรวจอาการบวมน้ำ/ความดันขึ้น'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ตามความจำเป็น',
        recommendation: 'ใช้ระยะสั้นตามอาการ ดื่มน้ำตามมากๆ',
        caution: 'ระวังการใช้ร่วมกับ ACEI/ARB (เสี่ยง Triple Whammy ทำลายไต)'
      };
    }
  },
  {
    id: 'allopurinol',
    name: 'Allopurinol',
    category: 'gout',
    catName: 'ยารักษาโรคเกาต์',
    matchRegex: /allopurinol|zyloric/i,
    evaluate: (crcl) => {
      if (crcl < 10) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับลดขนาดวิกฤต',
          recommendation: 'ขนาดยาไม่เกิน 100 mg วันเว้นวัน หรือ ทุก 3 วัน (หรือ 50 mg วันละครั้ง)',
          caution: 'เสี่ยง Allopurinol Hypersensitivity Syndrome (AHS) สูงมากในผู้ป่วยไตเสื่อม'
        };
      } else if (crcl < 20) {
        return {
          status: 'reduce',
          badgeText: '⚠️ เริ่มขนาดต่ำ / ไตเตรตช้าๆ',
          recommendation: 'เริ่มต้นขนาดต่ำ ≤ 50–100 mg/วัน แล้วค่อยๆ ปรับเพิ่มช้าๆ ตามเป้าหมาย Uric acid (< 6 mg/dL)',
          caution: 'เสี่ยง Allopurinol Hypersensitivity Syndrome (AHS) / SJS-TEN ในผู้ป่วยไตเสื่อม เฝ้าระวังผื่นคันและตุ่มน้ำ'
        };
      } else if (crcl < 50) {
        return {
          status: 'reduce',
          badgeText: '⚠️ เริ่มขนาดต่ำ (CKD ≥ 3)',
          recommendation: 'เริ่มต้นขนาดต่ำ ≤ 50–100 mg/วัน และค่อยๆ ไตเตรตเพิ่มช้าๆ ตามเป้าหมาย Uric acid (เดิมมักจำกัด 100–200 mg/วัน)',
          caution: 'ติดตาม Serum Uric Acid ค่าไต และเฝ้าระวังผื่นแพ้ยา AHS / SJS-TEN'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: 'ขนาดยาปกติ 100 - 300 mg/วัน หลังอาหารทันที',
        caution: 'ดื่มน้ำวันละอย่างน้อย 2 ลิตร'
      };
    }
  },
  {
    id: 'colchicine',
    name: 'Colchicine',
    category: 'gout',
    catName: 'ยารักษาโรคเกาต์',
    matchRegex: /colchicine/i,
    evaluate: (crcl) => {
      if (crcl < 10) {
        return {
          status: 'contraindicated',
          badgeText: '🚫 ห้ามใช้ (Contraindicated)',
          recommendation: 'ห้ามใช้ในผู้ป่วย CrCl < 10 mL/min ยาจะสะสมในเนื้อเยื่อและเกิดพิษต่อกล้ามเนื้อและประสาทรุนแรง (Neuromyopathy)',
          caution: 'พิจารณาใช้ยาลดปวดกลุ่มอื่นที่ปลอดภัย'
        };
      } else if (crcl < 30) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับลดขนาดยามาก',
          recommendation: 'ป้องกัน: 0.6 mg วันเว้นวัน หรือ 0.3 mg/วัน (Acute gout: ห้ามให้ซ้ำในรอบ 2 สัปดาห์)',
          caution: 'ห้ามใช้ร่วมกับ strong CYP3A4/P-gp inhibitors (เช่น clarithromycin) และระวังท้องเสีย/ปวดกล้ามเนื้อ'
        };
      } else if (crcl < 50) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับลดขนาดยา',
          recommendation: 'ขนาดยาไม่เกิน 0.6 mg วันละ 1 ครั้ง',
          caution: 'ระวังอาการท้องเสียและปวดกล้ามเนื้อ'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: '0.6 mg วันละ 1-2 ครั้ง ตามข้อบ่งชี้',
        caution: 'หยุดยาทันทีหากมีอาการท้องเสียรุนแรง'
      };
    }
  },
  {
    id: 'enalapril',
    name: 'Enalapril (ACEI) / Losartan (ARB)',
    category: 'cv',
    catName: 'ยาลดความดัน/หัวใจ',
    matchRegex: /enalapril|losartan|captopril|ramipril/i,
    evaluate: (crcl) => {
      if (crcl < 30) {
        return {
          status: 'reduce',
          badgeText: '⚠️ เริ่มขนาดต่ำ / ติดตาม K+ & Cr',
          recommendation: 'ยาลดความดันและชะลอไตเสื่อม (ACEI/ARB): Enalapril เริ่ม 2.5 mg/วัน · Losartan เริ่ม 25–50 mg/วัน ปรับตามความดันโลหิต (ไม่ใช่ข้อบังคับลดขนาดตายตัวเหมือน Metformin)',
          caution: 'ต้องตรวจติดตาม Serum Potassium (K+) และ Creatinine ภายใน 2–4 สัปดาห์ (หรือ 1–2 สัปดาห์หากเสี่ยงสูง); ลด/หยุดเมื่อ K+ สูงคุมไม่ได้ หรือ Cr เพิ่ม > 30%'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ชะลอไตเสื่อม (Renoprotective)',
        recommendation: 'ขนาดยา 5 - 20 mg/วัน ช่วยลดความดันและชะลอการเสื่อมของไตในระยะ 1-3',
        caution: 'ระวังการเกิดไอแห้ง (Enalapril)'
      };
    }
  },
  {
    id: 'gabapentin',
    name: 'Gabapentin',
    category: 'neuro',
    catName: 'ยาแก้ปวดปลายประสาท',
    matchRegex: /gabapentin|neurontin/i,
    evaluate: (crcl) => {
      if (crcl < 15) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับลดขนาดวิกฤต',
          recommendation: 'ขนาดยา 100 - 300 mg วันเว้นวัน หรือวันละ 1 ครั้งก่อนนอน',
          caution: 'ระวังอาการง่วงซึม สับสน กล้ามเนื้ออ่อนแรง เสี่ยงหกล้มสูง'
        };
      } else if (crcl < 30) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับลดขนาด',
          recommendation: 'ขนาดยา 200 - 700 mg วันละ 1 ครั้งก่อนนอน',
          caution: 'ไตขับออกลดลงอย่างมาก ยาสะสมในกระแสเลือด'
        };
      } else if (crcl < 60) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับลดขนาดยา',
          recommendation: 'ขนาดยา 200 - 700 mg วันละ 2 ครั้ง (BID)',
          caution: 'เริ่มจากขนาดยาต่ำแล้วค่อยๆ ปรับขึ้น'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: 'ขนาดยา 300 - 1,200 mg วันละ 3 ครั้ง (TID)',
        caution: 'ปรับขนาดยาทีละน้อยตามการตอบสนอง'
      };
    }
  },
  {
    id: 'ciprofloxacin',
    name: 'Ciprofloxacin',
    category: 'antibiotics',
    catName: 'ยาปฏิชีวนะ',
    matchRegex: /ciprofloxacin|ciprobay/i,
    evaluate: (crcl) => {
      if (crcl < 30) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับลดขนาด 50%',
          recommendation: 'ขนาดยา 250 - 500 mg ทุก 18 - 24 ชั่วโมง (วันละครั้ง)',
          caution: 'ยาสะสมเสี่ยงต่อพิษระบบประสาทและหัวใจ (QT Prolongation)'
        };
      } else if (crcl < 50) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับขนาดยา',
          recommendation: 'ขนาดยา 250 - 500 mg ทุก 12 ชั่วโมง',
          caution: 'ดื่มน้ำมากๆ เพื่อป้องกันผลึกยาในปัสสาวะ'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: 'ขนาดยา 250 - 500 mg ทุก 12 ชั่วโมง',
        caution: 'รับประทานติดต่อกันจนครบตามแผนการรักษา'
      };
    }
  },
  {
    id: 'amoxicillin',
    name: 'Amoxicillin / Augmentin',
    category: 'antibiotics',
    catName: 'ยาปฏิชีวนะ',
    matchRegex: /amoxicillin|augmentin|amoxi/i,
    evaluate: (crcl) => {
      if (crcl < 10) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับความถี่',
          recommendation: 'ขนาดยา 250 - 500 mg ทุก 24 ชั่วโมง (วันละ 1 ครั้ง)',
          caution: 'เฝ้าระวังอาการแพ้ยาและอาการทางเดินอาหาร'
        };
      } else if (crcl < 30) {
        return {
          status: 'reduce',
          badgeText: '⚠️ ปรับความถี่',
          recommendation: 'ขนาดยา 250 - 500 mg ทุก 12 ชั่วโมง',
          caution: 'หลีกเลี่ยงสูตร 875/125 mg'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: 'ขนาดยาปกติ 500 mg ทุก 8 ชั่วโมง',
        caution: 'ทานยาต่อเนื่องตามแพทย์สั่ง'
      };
    }
  },
  {
    id: 'spironolactone',
    name: 'Spironolactone',
    category: 'cv',
    catName: 'ยาขับปัสสาวะ/หัวใจ',
    matchRegex: /spironolactone|aldactone/i,
    evaluate: (crcl) => {
      if (crcl < 30) {
        return {
          status: 'contraindicated',
          badgeText: '🚫 ห้ามใช้ (Contraindicated)',
          recommendation: 'ห้ามใช้ในผู้ป่วย CrCl < 30 หรือ eGFR < 30 เสี่ยงต่อภาวะโพแทสเซียมในเลือดสูงวิกฤต (Severe Fatal Hyperkalemia)',
          caution: 'หากจำเป็นต้องใช้ยาขับปัสสาวะ ให้พิจารณา Furosemide ทดแทน'
        };
      }
      return {
        status: 'standard',
        badgeText: '🟢 ใช้ขนาดยาปกติ',
        recommendation: 'ขนาดยา 12.5 - 25 mg วันละครั้ง',
        caution: 'ตรวจระดับ Potassium สม่ำเสมอ'
      };
    }
  }
];

// ─── ฐานข้อมูลยาสมุนไพรและอุปกรณ์กายภาพบำบัด (National Essential Drugs & Reimbursement) ───
const HERB_DATABASE = {
  'fah_talai_jone': {
    title: 'แคปซูลฟ้าทะลายโจร (Andrographis)',
    scientific: 'Andrographis paniculata (Burm.f.) Nees',
    badge: 'บัญชียาหลักแห่งชาติ (สมุนไพร)',
    indication: 'บรรเทาอาการเจ็บคอ และอาการของโรคหวัด (Common Cold) เช่น ไอ เจ็บคอ มีน้ำมูก อ่อนเพลีย ช่วยลดการใช้ยาปฏิชีวนะ (Antibiotics) เกินความจำเป็น โดยรับประทานวันละ 1.5 - 3 กรัม แบ่งให้วันละ 3-4 ครั้ง (ไม่เกิน 5 วัน)',
    contraindication: '• ห้ามใช้ในหญิงตั้งครรภ์ และหญิงให้นมบุตร (อาจทำให้ทารกวิรูปได้)\n• ห้ามใช้ในผู้ที่เคยมีประวัติแพ้ฟ้าทะลายโจร หรือมีอาการผื่น ลมพิษ แน่นหน้าอก หายใจลำบากหลังรับประทาน',
    precaution: '• ระวังการใช้ร่วมกับสารกันเลือดเป็นลิ่ม (Warfarin) และยาต้านการจับตัวของเกล็ดเลือด (Aspirin, Clopidogrel)\n• ระวังการใช้ร่วมกับยาลดความดันโลหิต เพราะอาจเสริมฤทธิ์กันได้\n• หากใช้ติดต่อกันเกิน 3 วัน แล้วอาการไม่ดีขึ้นหรือรุนแรงขึ้น ควรหยุดใช้และพบแพทย์',
    reference: 'บัญชียาหลักแห่งชาติ ด้านสมุนไพร พ.ศ. 2566 · สปสช. สนับสนุนการสั่งใช้ทดแทนยาปฏิชีวนะในโรคระบบทางเดินหายใจส่วนบน'
  },
  'makham_pom': {
    title: 'ยาอมมะขามป้อม (Emblica lozenge)',
    scientific: 'Phyllanthus emblica L.',
    badge: 'บัญชียาหลักแห่งชาติ (สมุนไพร)',
    indication: 'บรรเทาอาการไอ ขับเสมหะ ชุ่มคอ ให้ความชุ่มชื้นแก่เยื่อบุทางเดินหายใจ อมครั้งละ 1-2 เม็ด เมื่อมีอาการไอหรือระคายคอ',
    contraindication: '• ผู้ป่วยที่มีภาวะท้องเสียรุนแรง (เนื่องจากมะขามป้อมมีฤทธิ์ระบายอ่อนๆ)',
    precaution: '• ระวังในผู้ป่วยเบาหวานกรณีสูตรผสมน้ำตาล (ควรเลือกชนิด Sugar-free)\n• สตรีมีครรภ์ควรปรึกษาแพทย์ก่อนใช้ขนาดสูง',
    reference: 'บัญชียาหลักแห่งชาติ ด้านสมุนไพร'
  },
  'thao_wan_priang': {
    title: 'ยาแคปซูลสารสกัดเถาวัลย์เปรียง',
    scientific: 'Derris scandens (Roxb.) Benth.',
    badge: 'บัญชียาหลักแห่งชาติ (สมุนไพร)',
    indication: 'บรรเทาอาการปวดกล้ามเนื้อ ลดการอักเสบ บรรเทาอาการปวดหลังส่วนล่าง (Low back pain) และข้อเข่าเสื่อม (Osteoarthritis) มีประสิทธิภาพบรรเทาปวดเทียบเท่ายา NSAIDs โดยระคายเคืองกระเพาะอาหารและไตน้อยกว่า',
    contraindication: '• สตรีมีครรภ์ หญิงให้นมบุตร และเด็ก\n• ผู้ที่มีประวัติแพ้เถาวัลย์เปรียง',
    precaution: '• ระวังการใช้ในผู้ป่วยโรคแผลเปื่อยเปปติก (Peptic ulcer)\n• อาจทำให้เกิดการระคายเคืองระบบทางเดินอาหาร คลื่นไส้ แน่นท้องในบางราย',
    reference: 'บัญชียาหลักแห่งชาติ ด้านสมุนไพร พ.ศ. 2566 · แนะนำสั่งจ่ายทดแทนยาแก้ปวด NSAIDs ในผู้สูงอายุและผู้ป่วยโรคไต'
  },
  'plai_cream': {
    title: 'ครีมไพล / น้ำมันไพล / ยาหม่องไพล (GPO)',
    scientific: 'Zingiber cassumunar Roxb.',
    badge: 'บัญชียาหลักแห่งชาติ (สมุนไพร)',
    indication: 'บรรเทาอาการปวดเมื่อย บวม เคล็ดขัดยอก ฟกช้ำ และกล้ามเนื้ออักเสบ ทาและถูนวดเบาๆ บริเวณที่มีอาการ วันละ 2 - 3 ครั้ง',
    contraindication: '• ห้ามทาบริเวณผิวหนังที่มีบาดแผลเปิด แผลสด หรือผิวหนังที่อักเสบติดเชื้อ',
    precaution: '• ยาใช้ภายนอกเท่านั้น ห้ามรับประทาน และระวังอย่าให้เข้าตา\n• หากเกิดผื่นคันหรือระคายเคืองควรหยุดใช้',
    reference: 'บัญชียาหลักแห่งชาติ ด้านสมุนไพร'
  },
  'ls_support': {
    title: 'เสื้อพยุงหลัง (Lumbosacral Support / LS Support)',
    scientific: 'Physical Therapy Equipment / Medical Instrument',
    badge: 'อุปกรณ์กายภาพบำบัด (สปสช. เคลมชดเชยได้)',
    indication: 'จำกัดการเคลื่อนไหวของกระดูกสันหลังส่วนเอว บรรเทาอาการปวดหลังเฉียบพลันและเรื้อรัง (Low Back Pain), หมอนรองกระดูกสันหลังเสื่อมหรือกดทับเส้นประสาท, กล้ามเนื้อหลังอักเสบรุนแรง',
    contraindication: '• ผู้ป่วยที่มีแผลกดทับ แผลติดเชื้อบริเวณลำตัว หรือกระดูกสันหลังหักที่ไม่คงที่ (Unstable spine fracture)',
    precaution: '• ไม่ควรใส่ตลอด 24 ชั่วโมง และไม่ควรใส่ขณะนอนหลับ\n• ควรฝึกบริหารกล้ามเนื้อแกนกลางลำตัว (Core muscles) ควบคู่ เพื่อป้องกันกล้ามเนื้อลีบจากการพึ่งพาอุปกรณ์นานเกินไป',
    reference: 'สปสช. กองทุนอุปกรณ์และกายอุปกรณ์เทียม: อัตราจ่ายชดเชยอุปกรณ์ 1,000 บาท/ชิ้น (ต้นทุน รพ. ประมาณ 200 - 250 บาท) ช่วยเพิ่มรายได้ให้โรงพยาบาลและลดภาระค่าใช้จ่ายของผู้ป่วย (ตามโมเดล รพ.บ้านด่านลานหอย หน้า 20)'
  },
  'sahastara': {
    title: 'สหัสธาราแคปซูล (Sahastara)',
    scientific: 'Traditional Thai Polyherbal Formula',
    badge: 'บัญชียาหลักแห่งชาติ (สมุนไพร)',
    indication: 'ขับลมในเส้น บรรเทาอาการปวดกล้ามเนื้อ ปวดข้อ ชาตามปลายมือปลายเท้า กล้ามเนื้อตึงตัว',
    contraindication: '• ผู้ที่มีไข้, สตรีมีครรภ์\n• ผู้ที่มีประวัติแพ้พืชวงศ์ขิงข่า หรือส่วนประกอบในตำรับ',
    precaution: '• ระวังการใช้ในผู้ป่วยความดันโลหิตสูงและโรคหัวใจ (ตำรับมีพริกไทยและดีปลีเป็นตัวยาขับลมร้อน)\n• ระวังการใช้ร่วมกับยาต้านการแข็งตัวของเลือด',
    reference: 'บัญชียาหลักแห่งชาติ ด้านสมุนไพร'
  },
  'khamin_chan': {
    title: 'แคปซูลขมิ้นชัน (Turmeric)',
    scientific: 'Curcuma longa L.',
    badge: 'บัญชียาหลักแห่งชาติ (สมุนไพร)',
    indication: 'บรรเทาอาการท้องอืด ท้องเฟ้อ จุกเสียด แน่นท้อง ขับลม รักษาแผลในกระเพาะอาหารและกรดไหลย้อน (GERD/Dyspepsia) รับประทานครั้งละ 2 แคปซูล วันละ 4 ครั้ง หลังอาหารและก่อนนอน',
    contraindication: '• ห้ามใช้ในผู้ป่วยที่มีการอุดตันท่อน้ำดี (Biliary obstruction) หรือมีนิ่วในท่อน้ำดี\n• หญิงตั้งครรภ์',
    precaution: '• ระวังการใช้ร่วมกับยาวาร์ฟาริน (Warfarin) และยาต้านเกล็ดเลือด เพราะอาจเสริมฤทธิ์การต้านการแข็งตัวของเลือด\n• ระวังการใช้ร่วมกับยารักษาโรคมะเร็งบางชนิด',
    reference: 'บัญชียาหลักแห่งชาติ ด้านสมุนไพร · แนะนำใช้ทดแทนยาขับลม/ยาลดกรดแผนปัจจุบัน'
  },
  'chumhet_thet': {
    title: 'ยาชงชุมเห็ดเทศ (Senna alata)',
    scientific: 'Senna alata (L.) Roxb.',
    badge: 'บัญชียาหลักแห่งชาติ (สมุนไพร)',
    indication: 'ยาระบายสมุนไพรอ่อนๆ บรรเทาอาการท้องผูก (Constipation) ชงน้ำร้อนดื่มก่อนนอนเมื่อมีอาการ',
    contraindication: '• ผู้ป่วยที่มีภาวะลำไส้อุดตัน หรือปวดท้องรุนแรงโดยไม่ทราบสาเหตุ\n• หญิงตั้งครรภ์และหญิงให้นมบุตร',
    precaution: '• ไม่ควรใช้ติดต่อกันนานเกิน 1 สัปดาห์ เพราะอาจทำให้สูญเสียสมดุลเกลือแร่ (Electrolytes)\n• ดื่มน้ำตามมากๆ หลังรับประทาน',
    reference: 'บัญชียาหลักแห่งชาติ ด้านสมุนไพร'
  }
};

// ─── ฟังก์ชันประเมินผลแล็บทุกรายการใน HOSxP ว่าผิดปกติหรือไม่ ───
function evaluateLabResult(l) {
  const resultStr = String(l.result || '').trim();
  const val = parseFloat(resultStr.replace(/,/g, ''));
  const hasNum = !isNaN(val);
  const name = (l.item_name || '').toLowerCase();
  const normStr = String(l.normal_value || '').trim();

  let isAbnormal = false;
  let isCritical = !!l.critical;
  let isWatch = false;
  let direction = ''; // 'high', 'low', 'critical', 'abnormal'

  // 1. ตรวจสอบสถานะโดยตรงจาก HOSxP (lab_order.abnormal_result หรือ critical_result)
  if (l.critical) {
    isAbnormal = true;
    isCritical = true;
    direction = 'critical';
  } else if (l.abnormal) {
    isAbnormal = true;
  }

  // 2. ตรวจสอบเทียบกับช่วงค่าปกติ (normal_value) จากระบบ HOSxP (ตัด comma ออกเพื่อรองรับเช่น 140,000-400,000)
  const cleanNorm = normStr.replace(/,/g, '');
  if (cleanNorm && hasNum) {
    // ช่วงตัวเลข min - max (เช่น 70-115, 3.50-5.50, 10 - 50, 140000 - 400000)
    const rangeMatch = cleanNorm.match(/([0-9.]+)\s*[-–—]\s*([0-9.]+)/);
    if (rangeMatch) {
      const min = parseFloat(rangeMatch[1]);
      const max = parseFloat(rangeMatch[2]);
      if (!isNaN(min) && val < min) {
        isAbnormal = true;
        direction = 'low';
      } else if (!isNaN(max) && val > max) {
        isAbnormal = true;
        direction = 'high';
      } else if (!isNaN(min) && !isNaN(max) && max > min) {
        const margin = (max - min) * 0.05;
        if (val <= min + margin || val >= max - margin) {
          isWatch = true;
        }
      }
    } else {
      // รูปแบบ < X หรือ <= X
      const lessMatch = cleanNorm.match(/[<≤]\s*([0-9.]+)/);
      if (lessMatch) {
        const max = parseFloat(lessMatch[1]);
        if (!isNaN(max) && val > max) {
          isAbnormal = true;
          direction = 'high';
        } else if (!isNaN(max) && max > 0 && val >= max * 0.9) {
          isWatch = true;
        }
      }
      // รูปแบบ > X หรือ >= X
      const greaterMatch = cleanNorm.match(/[>≥]\s*([0-9.]+)/);
      if (greaterMatch) {
        const min = parseFloat(greaterMatch[1]);
        if (!isNaN(min) && val < min) {
          isAbnormal = true;
          direction = 'low';
        } else if (!isNaN(min) && min > 0 && val <= min * 1.1) {
          isWatch = true;
        }
      }
    }
  }

  // 3. ตรวจสอบผลเชิงคุณภาพ (Qualitative / Text Results)
  if (!hasNum || isNaN(val)) {
    if (/positive|reactive|detected|พบเชื้อ|[1-4]\+/i.test(resultStr)) {
      isAbnormal = true;
      direction = 'abnormal';
    } else if (/trace|borderline|equivocal|weakly/i.test(resultStr)) {
      isWatch = true;
    }
  }

  // 4. Clinical Knowledge Fallback สำหรับแล็บสำคัญมาตรฐาน รพ.
  if (hasNum) {
    // ตรวจสอบ Potassium (ป้องกันการสับสนกับ Anion Gap with K+)
    if (!/gap/i.test(name) && (/potassium/i.test(name) || /^\s*k(\+)?\s*$/i.test(name) || /^\s*k\s*\(/i.test(name))) {
      if (val < 3.5) { isAbnormal = true; direction = 'low'; if (val < 2.8) isCritical = true; }
      else if (val > 5.1) { isAbnormal = true; direction = 'high'; if (val > 6.0) isCritical = true; }
      else if (val <= 3.6 || val >= 4.9) { isWatch = true; }
    } else if (/gap with k|anion gap/i.test(name)) {
      if (val >= 28) { isAbnormal = true; direction = 'high'; isCritical = true; }
    } else if (!/gap/i.test(name) && (/sodium/i.test(name) || /^\s*na(\+)?\s*$/i.test(name) || /^\s*na\s*\(/i.test(name))) {
      if (val < 135) { isAbnormal = true; direction = 'low'; if (val < 125) isCritical = true; }
      else if (val > 145) { isAbnormal = true; direction = 'high'; if (val > 155) isCritical = true; }
      else if (val <= 136 || val >= 144) { isWatch = true; }
    } else if (/creatinine|\bcr\b/i.test(name) && !/crp|clearance|ratio|albumin|uacr/i.test(name)) {
      if (val > 1.2) { isAbnormal = true; direction = 'high'; if (val >= 2.5) isCritical = true; }
      else if (val >= 1.05) { isWatch = true; }
    } else if (/bun\b/i.test(name)) {
      if (val > 20) { isAbnormal = true; direction = 'high'; }
      else if (val >= 18) { isWatch = true; }
    } else if (/fbs|glucose|fpg\b/i.test(name)) {
      if (val < 70) { isAbnormal = true; direction = 'low'; if (val < 50) isCritical = true; }
      else if (val >= 126) { isAbnormal = true; direction = 'high'; if (val >= 300) isCritical = true; }
      else if (val >= 100) { isWatch = true; }
    } else if (/hba1c/i.test(name)) {
      if (val > 7.0) { isAbnormal = true; direction = 'high'; }
      else if (val >= 6.5) { isWatch = true; }
    } else if (/uric/i.test(name)) {
      if (val > 7.0) { isAbnormal = true; direction = 'high'; }
      else if (val >= 6.5) { isWatch = true; }
    } else if (/sgot|ast\b/i.test(name)) {
      if (val > 40) { isAbnormal = true; direction = 'high'; if (val > 200) isCritical = true; }
    } else if (/sgpt|alt\b/i.test(name)) {
      if (val > 40) { isAbnormal = true; direction = 'high'; if (val > 200) isCritical = true; }
    } else if (/wbc/i.test(name) && !/ua|urine/i.test(name)) {
      const isScaled = (val < 100);
      const minWbc = isScaled ? 4.0 : 4000;
      const maxWbc = isScaled ? 11.0 : 11000;
      if (val < minWbc) { isAbnormal = true; direction = 'low'; }
      else if (val > maxWbc) { isAbnormal = true; direction = 'high'; }
    } else if (/platelet/i.test(name)) {
      if (val < 140000) { isAbnormal = true; direction = 'low'; if (val < 50000) isCritical = true; }
      else if (val > 450000) { isAbnormal = true; direction = 'high'; }
      else if (val <= 160000) { isWatch = true; }
    } else if (/\bhb\b|hemoglobin/i.test(name)) {
      if (val < 12.0) { isAbnormal = true; direction = 'low'; if (val < 8.0) isCritical = true; }
      else if (val > 17.5) { isAbnormal = true; direction = 'high'; }
    } else if (/hct|hematocrit/i.test(name)) {
      if (val < 36.0) { isAbnormal = true; direction = 'low'; if (val < 25.0) isCritical = true; }
      else if (val > 52.0) { isAbnormal = true; direction = 'high'; }
      else if (val <= 37.5) { isWatch = true; }
    } else if (/cholesterol|chol\b/i.test(name) && !/hdl|ldl/i.test(name)) {
      if (val > 200) { isAbnormal = true; direction = 'high'; }
    } else if (/triglyceride|tg\b/i.test(name)) {
      if (val > 150) { isAbnormal = true; direction = 'high'; if (val >= 500) isCritical = true; }
    } else if (/\bldl\b/i.test(name)) {
      if (val > 130) { isAbnormal = true; direction = 'high'; }
      else if (val >= 100) { isWatch = true; }
    } else if (/urine protein|protein\s*\(u\)|microalbumin|uacr/i.test(name)) {
      if (/positive|[1-4]\+/i.test(resultStr) || val > 30) {
        isAbnormal = true;
        direction = 'high';
      } else if (val >= 20) {
        isWatch = true;
      }
    }
  }

  if (isAbnormal) isWatch = false;
  if (isAbnormal && !direction) direction = 'high';

  return {
    isAbnormal,
    isCritical,
    isWatch,
    direction,
    normalValue: normStr
  };
}

export { RENAL_DOSE_GUIDELINES, HERB_DATABASE, evaluateLabResult };
