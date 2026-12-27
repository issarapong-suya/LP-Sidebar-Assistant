// server/public/assistant/js/charts.js — SVG Trend Chart Renderer
import { state } from './state.js';
import { escapeHtml } from './ui-utils.js';

function formatShortChartDate(str) {
  if (!str) return '';
  const s = String(str).trim();
  // เช่น "28 ต.ค. 2569" หรือ "28 ต.ค. 69" -> "28 ต.ค."
  const mThai = s.match(/([0-9]{1,2})\s+([ก-๙a-zA-Z.]+)/);
  if (mThai) {
    const day = mThai[1];
    const month = mThai[2].replace(/\./g, '');
    return `${day} ${month}`;
  }
  // เช่น "2026-10-28" -> "28/10"
  const mIso = s.match(/[0-9]{4}-([0-9]{2})-([0-9]{2})/);
  if (mIso) {
    return `${mIso[2]}/${mIso[1]}`;
  }
  return s.slice(0, 7);
}

function renderHistoryTrendChart(type, data) {
  const card = document.getElementById('histChartCard');
  const titleEl = document.getElementById('histChartTitle');
  const legendEl = document.getElementById('histChartLegend');
  const svgEl = document.getElementById('histChartSvg');
  if (!card || !svgEl) return;

  if (!data || data.length === 0) {
    card.style.display = 'none';
    return;
  }

  let title = 'กราฟแนวโน้ม';
  const seriesList = [];
  const refLines = [];

  if (type === 'renal') {
    title = 'แนวโน้มการทำงานของไต (eGFR & Serum Creatinine)';
    const chrono = [...data].reverse();
    const egfrPts = [];
    const crPts = [];

    chrono.forEach(v => {
      const dt = formatShortChartDate(v.order_date_thai || v.order_date);
      if (v.egfr !== null && !isNaN(v.egfr)) {
        egfrPts.push({
          date: dt,
          val: parseFloat(v.egfr),
          displayVal: parseFloat(v.egfr).toFixed(1),
          unit: 'mL/min',
          tip: `${dt}: eGFR ${parseFloat(v.egfr).toFixed(1)} mL/min/1.73m²`
        });
      }
      if (v.cr !== null && !isNaN(v.cr)) {
        crPts.push({
          date: dt,
          val: parseFloat(v.cr),
          displayVal: parseFloat(v.cr).toFixed(2),
          unit: 'mg/dL',
          tip: `${dt}: Serum Cr ${parseFloat(v.cr).toFixed(2)} mg/dL`
        });
      }
    });

    if (egfrPts.length >= 2 || crPts.length >= 2) {
      if (egfrPts.length >= 2) {
        seriesList.push({
          id: 'egfr',
          name: 'eGFR',
          color: '#10b981',
          data: egfrPts,
          unit: 'mL/min',
          yAxis: 'primary',
          valPos: 'top'
        });
      }
      if (crPts.length >= 2) {
        seriesList.push({
          id: 'cr',
          name: 'Serum Cr',
          color: '#f59e0b',
          data: crPts,
          unit: 'mg/dL',
          yAxis: 'secondary',
          valPos: 'bottom'
        });
      }
      refLines.push({ yVal: 60, yAxis: 'primary', label: 'eGFR 60 (เกณฑ์ CKD)', color: '#d97706' });
    }

  } else if (type === 'bp') {
    title = 'แนวโน้มความดันโลหิต & ชีพจร (BP & Heart Rate Trend)';
    const chrono = [...data].reverse();
    const sbpPts = [];
    const dbpPts = [];
    const prPts = [];

    chrono.forEach(r => {
      const dt = formatShortChartDate(r.vstdate_thai || r.vstdate);
      const s = parseInt(r.bps) || 0;
      const d = parseInt(r.bpd) || 0;
      const p = parseInt(r.pulse) || 0;

      if (s > 0) sbpPts.push({ date: dt, val: s, displayVal: s, unit: 'mmHg', tip: `${dt}: SBP ${s} mmHg`, valPos: 'top' });
      if (d > 0) dbpPts.push({ date: dt, val: d, displayVal: d, unit: 'mmHg', tip: `${dt}: DBP ${d} mmHg`, valPos: 'bottom' });
      if (p > 0) prPts.push({ date: dt, val: p, displayVal: p, unit: 'bpm', tip: `${dt}: ชีพจร ${p} bpm`, valPos: 'top' });
    });

    if (sbpPts.length >= 2) {
      seriesList.push({ id: 'sbp', name: 'SBP (ตัวบน)', color: '#0284c7', data: sbpPts, unit: 'mmHg', yAxis: 'primary', valPos: 'top' });
    }
    if (dbpPts.length >= 2) {
      seriesList.push({ id: 'dbp', name: 'DBP (ตัวล่าง)', color: '#8b5cf6', data: dbpPts, unit: 'mmHg', yAxis: 'primary', valPos: 'bottom' });
    }
    if (prPts.length >= 2) {
      seriesList.push({ id: 'pr', name: 'ชีพจร (PR)', color: '#10b981', data: prPts, unit: 'bpm', yAxis: 'primary', valPos: 'top' });
    }
    refLines.push({ yVal: 140, yAxis: 'primary', label: 'เกณฑ์ 140 mmHg', color: '#ef4444' });
    refLines.push({ yVal: 90, yAxis: 'primary', label: 'เกณฑ์ 90 mmHg', color: '#f59e0b' });

  } else if (type === 'bw') {
    title = 'แนวโน้มน้ำหนักตัว & ค่าดัชนีมวลกาย (BMI Trend)';
    const chrono = [...data].reverse();
    const bwPts = [];
    const bmiPts = [];

    chrono.forEach(r => {
      const dt = formatShortChartDate(r.vstdate_thai || r.vstdate);
      const bw = parseFloat(r.bw);
      const bmi = parseFloat(r.bmi);

      if (!isNaN(bw) && bw > 0) bwPts.push({ date: dt, val: bw, displayVal: bw.toFixed(1), unit: 'kg', tip: `${dt}: น้ำหนัก ${bw.toFixed(1)} kg`, valPos: 'top' });
      if (!isNaN(bmi) && bmi > 0) bmiPts.push({ date: dt, val: bmi, displayVal: bmi.toFixed(1), unit: '', tip: `${dt}: BMI ${bmi.toFixed(1)}`, valPos: 'bottom' });
    });

    if (bwPts.length >= 2) {
      seriesList.push({ id: 'bw', name: 'น้ำหนัก (kg)', color: '#4f46e5', data: bwPts, unit: 'kg', yAxis: 'primary', valPos: 'top' });
    }
    if (bmiPts.length >= 2) {
      seriesList.push({ id: 'bmi', name: 'BMI', color: '#059669', data: bmiPts, unit: '', yAxis: 'secondary', valPos: 'bottom' });
      refLines.push({ yVal: 23, yAxis: 'secondary', label: 'BMI 23 (น้ำหนักเกิน)', color: '#d97706' });
    }

  } else if (type === 'sugar') {
    title = 'แนวโน้มระดับน้ำตาลในเลือด & HbA1c';
    const chrono = [...data].reverse();
    const fbsPts = [];
    const a1cPts = [];

    chrono.forEach(r => {
      const dt = formatShortChartDate(r.order_date_thai || r.order_date);
      const val = parseFloat(r.lab_order_result);
      const isA1c = /hba1c|a1c/i.test(r.lab_items_name || '');

      if (!isNaN(val) && val > 0) {
        if (isA1c) {
          a1cPts.push({ date: dt, val: val, displayVal: val.toFixed(1), unit: '%', tip: `${dt}: HbA1c ${val.toFixed(1)}%`, valPos: 'bottom' });
        } else {
          fbsPts.push({ date: dt, val: val, displayVal: Math.round(val), unit: 'mg/dL', tip: `${dt}: FBS ${Math.round(val)} mg/dL`, valPos: 'top' });
        }
      }
    });

    if (fbsPts.length >= 2) {
      seriesList.push({ id: 'fbs', name: 'น้ำตาล FBS (mg/dL)', color: '#d97706', data: fbsPts, unit: 'mg/dL', yAxis: 'primary', valPos: 'top' });
      refLines.push({ yVal: 126, yAxis: 'primary', label: 'FBS 126 (เบาหวาน)', color: '#ef4444' });
    }
    if (a1cPts.length >= 2) {
      seriesList.push({ id: 'a1c', name: 'HbA1c (%)', color: '#7c3aed', data: a1cPts, unit: '%', yAxis: 'secondary', valPos: 'bottom' });
      refLines.push({ yVal: 7.0, yAxis: 'secondary', label: 'HbA1c 7.0%', color: '#d97706' });
    }

  } else if (type.startsWith('lab_')) {
    const rawTarget = type.replace('lab_', '').trim();
    const targetKey = rawTarget.toLowerCase();
    const displayTargetName = (/^hematocrit\d*$|^hct\d*$/i.test(targetKey)) ? 'HCT (HEMATOCRIT)' :
                              (targetKey === 'ldl') ? 'LDL-C (ไขมันเลว)' :
                              (targetKey === 'uacr') ? 'uACR (โปรตีนรั่วในปัสสาวะ)' :
                              (targetKey === 'hba1c' || targetKey === 'a1c') ? 'HbA1c (น้ำตาลสะสม)' :
                              (targetKey === 'cr' || targetKey === 'creatinine') ? 'CREATININE (ค่าไต)' :
                              (targetKey === 'potassium' || targetKey === 'k') ? 'POTASSIUM (K)' :
                              rawTarget.toUpperCase();
    title = `แนวโน้มผลตรวจทางห้องปฏิบัติการ: ${displayTargetName}`;
    const chrono = [...data].reverse();

    // จัดกลุ่มตามชื่อรายการแล็บจริง (lab_items_name) เพื่อไม่นำค่าคนละตัวมาต่อเส้นเดียวกัน
    const itemMap = new Map();
    const palette = ['#0f766e', '#d97706', '#2563eb', '#7c3aed', '#dc2626'];

    chrono.forEach(r => {
      const itemName = String(r.lab_items_name || targetKey).trim();
      const itemLower = itemName.toLowerCase();
      const rawRes = String(r.lab_order_result || '').replace(/,/g, '').trim();
      const val = parseFloat(rawRes);
      if (isNaN(val)) return;

      // กรองเฉพาะรายการที่สัมพันธ์กับที่เลือก (เช่น ถ้าเลือก wbc ไม่ดึง platelet หรือ urine มาปน)
      if (targetKey !== 'cbc') {
        const isHctMatch = (/^hematocrit\d*$|^hct\d*$/i.test(itemLower) && /^hematocrit\d*$|^hct\d*$/i.test(targetKey));
        const isKMatch = ((/potassium|^k$/i.test(itemLower) && /potassium|^k$/i.test(targetKey)) && !itemLower.includes('gap'));
        const isNaMatch = (/sodium|^na$/i.test(itemLower) && /sodium|^na$/i.test(targetKey));
        const isPltMatch = (/platelet|plt/i.test(itemLower) && /platelet|plt/i.test(targetKey));
        const isAstMatch = (/ast|sgot/i.test(itemLower) && /ast|sgot/i.test(targetKey));
        const isAltMatch = (/alt|sgpt/i.test(itemLower) && /alt|sgpt/i.test(targetKey));
        const isCrMatch = (/creatinine|^cr\b/i.test(itemLower) && !/uacr|albumin|ratio|urine/i.test(itemLower) && /^creatinine$|^cr$/i.test(targetKey));
        const isLdlMatch = (/^ldl|cholesterol.*ldl/i.test(itemLower) && /ldl/i.test(targetKey));
        const isUacrMatch = (/uacr|u-acr|microalb|albumin.*creatinine|urine.*albumin/i.test(itemLower) && /uacr|microalb/i.test(targetKey));
        const isA1cMatch = (/a1c|hba1c/i.test(itemLower) && /a1c|hba1c/i.test(targetKey));

        const isSubstringSafe = targetKey.length >= 3 && itemLower.length >= 3 && (itemLower.includes(targetKey) || targetKey.includes(itemLower));
        const matchesTarget = isHctMatch || isKMatch || isNaMatch || isPltMatch || isAstMatch || isAltMatch || isCrMatch || isLdlMatch || isUacrMatch || isA1cMatch || isSubstringSafe;

        if (!matchesTarget) return;
        if (targetKey === 'wbc' && (itemLower.includes('ua') || itemLower.includes('urine'))) return;
        if (targetKey === 'k' && itemLower.includes('gap')) return;
        if (targetKey === 'ldl' && !itemLower.includes('ldl')) return;
      }

      // สำหรับ Hct ให้จัดกลุ่มรวมทั้ง Hematocrit และ Hematocrit2 เพื่อพล็อตเป็นเส้นแนวโน้มเดียวกัน
      const groupKey = (/^hematocrit\d*$|^hct\d*$/i.test(itemName)) ? 'Hematocrit' : itemName;

      if (!itemMap.has(groupKey)) {
        let nMin = null, nMax = null;
        if (r.lab_items_normal_value) {
          const m = String(r.lab_items_normal_value).match(/([0-9.]+)\s*[-–—]\s*([0-9.]+)/);
          if (m) {
            nMin = parseFloat(m[1]);
            nMax = parseFloat(m[2]);
          }
        }
        itemMap.set(groupKey, {
          name: groupKey,
          unit: r.lab_items_unit || (groupKey === 'Hematocrit' ? '%' : ''),
          normMin: nMin,
          normMax: nMax,
          pts: []
        });
      }

      const dt = formatShortChartDate(r.order_date_thai || r.order_date);
      itemMap.get(groupKey).pts.push({
        date: dt,
        val: val,
        displayVal: Number.isInteger(val) ? val : (val >= 100 ? Math.round(val) : val.toFixed(1)),
        unit: r.lab_items_unit || (groupKey === 'Hematocrit' ? '%' : ''),
        tip: `${dt}: ${itemName} = ${val} ${r.lab_items_unit || (groupKey === 'Hematocrit' ? '%' : '')}`
      });
    });

    let sIdx = 0;
    itemMap.forEach((grp, name) => {
      if (grp.pts.length >= 2 && sIdx < 3) {
        const sColor = palette[sIdx % palette.length];
        seriesList.push({
          id: `lab_${sIdx}`,
          name: name,
          color: sColor,
          data: grp.pts,
          unit: grp.unit,
          yAxis: (sIdx === 1 && itemMap.size > 1) ? 'secondary' : 'primary',
          valPos: sIdx % 2 === 0 ? 'top' : 'bottom'
        });
        if (sIdx === 0) {
          if (grp.normMin !== null && !isNaN(grp.normMin)) {
            refLines.push({ yVal: grp.normMin, yAxis: 'primary', label: `ต่ำสุด (${grp.normMin})`, color: '#10b981' });
          }
          if (grp.normMax !== null && !isNaN(grp.normMax)) {
            refLines.push({ yVal: grp.normMax, yAxis: 'primary', label: `สูงสุด (${grp.normMax})`, color: '#ef4444' });
          } else if (targetKey === 'ldl') {
            refLines.push({ yVal: 100, yAxis: 'primary', label: 'เกณฑ์ปกติ (<100)', color: '#10b981' });
          } else if (targetKey === 'hba1c' || targetKey === 'a1c') {
            refLines.push({ yVal: 7.0, yAxis: 'primary', label: 'เป้าหมาย DM (7.0%)', color: '#d97706' });
          } else if (targetKey === 'uacr') {
            refLines.push({ yVal: 30, yAxis: 'primary', label: 'Microalbuminuria (30)', color: '#d97706' });
          }
        }
        sIdx++;
      }
    });
  }

  // หากไม่มีข้อมูลเพียงพอสำหรับพล็อตเส้น
  if (seriesList.length === 0 || seriesList.every(s => s.data.length < 2)) {
    card.style.display = 'none';
    return;
  }

  card.style.display = 'block';
  if (titleEl) titleEl.textContent = title;

  // เรนเดอร์ Legend
  if (legendEl) {
    legendEl.innerHTML = seriesList.map(s => {
      const lastPt = s.data[s.data.length - 1];
      const valStr = lastPt ? ` (${lastPt.displayVal} ${lastPt.unit || ''})`.trim() : '';
      return `
        <span class="hist-legend-item">
          <span class="hist-legend-dot" style="background-color: ${s.color};"></span>
          <span>${escapeHtml(s.name)}</span>
          <b style="color: ${s.color}; font-size: 10.5px;">${escapeHtml(valStr)}</b>
        </span>
      `;
    }).join('');
  }

  // วาด SVG
  drawSvgChart(svgEl, seriesList, refLines);
}

function drawSvgChart(svgEl, seriesList, refLines) {
  const W = 540;
  const H = 135;
  const padLeft = 40;
  const padRight = 30;
  const padTop = 18;
  const padBottom = 24;
  const plotW = W - padLeft - padRight;
  const plotH = H - padTop - padBottom;

  // แยกชุดข้อมูลตามแกน Y (Primary / Secondary)
  const primarySeries = seriesList.filter(s => s.yAxis !== 'secondary');
  const secondarySeries = seriesList.filter(s => s.yAxis === 'secondary');
  const hasSecondary = secondarySeries.length > 0;

  // 1. คำนวณช่วงค่าแกนหลัก (Primary Y-axis)
  let pMin = Infinity, pMax = -Infinity;
  primarySeries.forEach(s => {
    s.data.forEach(pt => {
      if (pt.val < pMin) pMin = pt.val;
      if (pt.val > pMax) pMax = pt.val;
    });
  });
  refLines.filter(r => r.yAxis !== 'secondary').forEach(r => {
    if (r.yVal < pMin) pMin = r.yVal;
    if (r.yVal > pMax) pMax = r.yVal;
  });
  if (pMin === Infinity) { pMin = 0; pMax = 100; }
  if (pMin === pMax) { pMin = Math.max(0, pMin - 10); pMax = pMax + 10; }
  const pSpan = pMax - pMin;
  pMin = Math.max(0, Math.floor(pMin - pSpan * 0.12));
  pMax = Math.ceil(pMax + pSpan * 0.15);
  if (pMax <= pMin) pMax = pMin + 10;

  // 2. คำนวณช่วงค่าแกนรอง (Secondary Y-axis)
  let sMin = Infinity, sMax = -Infinity;
  if (hasSecondary) {
    secondarySeries.forEach(s => {
      s.data.forEach(pt => {
        if (pt.val < sMin) sMin = pt.val;
        if (pt.val > sMax) sMax = pt.val;
      });
    });
    refLines.filter(r => r.yAxis === 'secondary').forEach(r => {
      if (r.yVal < sMin) sMin = r.yVal;
      if (r.yVal > sMax) sMax = r.yVal;
    });
    if (sMin === Infinity) { sMin = 0; sMax = 10; }
    if (sMin === sMax) { sMin = Math.max(0, sMin - 1); sMax = sMax + 1; }
    const sSpan = sMax - sMin;
    sMin = Math.max(0, Math.floor((sMin - sSpan * 0.1) * 10) / 10);
    sMax = Math.ceil((sMax + sSpan * 0.15) * 10) / 10;
    if (sMax <= sMin) sMax = sMin + 1;
  }

  // ฟังก์ชันสเกล Y
  const scaleY = (val, isSec) => {
    const min = isSec ? sMin : pMin;
    const max = isSec ? sMax : pMax;
    const norm = (val - min) / (max - min || 1);
    return padTop + plotH - (norm * plotH);
  };

  // 4. เส้น Grid แนวนอน (3 เส้น)
  let gridHtml = '';
  [0, 0.5, 1].forEach(ratio => {
    const y = padTop + plotH * (1 - ratio);
    const pTickVal = Math.round(pMin + ratio * (pMax - pMin));
    gridHtml += `<line x1="${padLeft}" y1="${y}" x2="${padLeft + plotW}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3,3" stroke-width="1"/>`;
    gridHtml += `<text x="${padLeft - 5}" y="${y + 3.5}" font-size="8.5" font-weight="600" fill="#94a3b8" text-anchor="end">${pTickVal}</text>`;

    if (hasSecondary) {
      const sTickVal = (sMin + ratio * (sMax - sMin)).toFixed(1);
      const sColor = secondarySeries[0]?.color || '#94a3b8';
      gridHtml += `<text x="${padLeft + plotW + 5}" y="${y + 3.5}" font-size="8.5" font-weight="600" fill="${sColor}" text-anchor="start">${sTickVal}</text>`;
    }
  });

  // 5. เส้นอ้างอิงทางคลินิก (Reference Lines)
  let refLinesHtml = '';
  refLines.forEach(ref => {
    const isSec = (ref.yAxis === 'secondary');
    const y = scaleY(ref.yVal, isSec);
    if (y >= padTop - 2 && y <= padTop + plotH + 2) {
      refLinesHtml += `
        <line x1="${padLeft}" y1="${y}" x2="${padLeft + plotW}" y2="${y}" stroke="${ref.color}" stroke-dasharray="4,3" stroke-width="1.2" opacity="0.85"/>
        <text x="${padLeft + plotW - 4}" y="${y - 3.5}" font-size="8.5" font-weight="700" fill="${ref.color}" text-anchor="end">${escapeHtml(ref.label)}</text>
      `;
    }
  });

  // 6. Gradient Defs
  let defsHtml = '<defs>';
  seriesList.forEach(s => {
    defsHtml += `
      <linearGradient id="grad_${s.id}" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="${s.color}" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="${s.color}" stop-opacity="0.01"/>
      </linearGradient>
    `;
  });
  defsHtml += '</defs>';

  // 7. พล็อตเส้นแต่ละ Series
  let seriesHtml = '';
  const xLabelsMap = new Map();

  seriesList.forEach(s => {
    const isSec = (s.yAxis === 'secondary');
    const pts = s.data;
    const n = pts.length;
    if (n === 0) return;

    const coords = pts.map((pt, i) => {
      const x = (n === 1) ? (padLeft + plotW / 2) : (padLeft + (i / (n - 1)) * plotW);
      const y = scaleY(pt.val, isSec);
      if (!xLabelsMap.has(i)) {
        xLabelsMap.set(i, { x, date: pt.date });
      }
      return { x, y, pt };
    });

    // Path เส้น
    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');

    // Path แรเงาใต้เส้น
    const firstX = coords[0].x.toFixed(1);
    const lastX = coords[coords.length - 1].x.toFixed(1);
    const bottomY = (padTop + plotH).toFixed(1);
    const areaPath = `M ${firstX} ${bottomY} L ${coords.map(c => `${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' L ')} L ${lastX} ${bottomY} Z`;

    seriesHtml += `
      <path d="${areaPath}" fill="url(#grad_${s.id})"/>
      <path d="${linePath}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    `;

    // จุดวงกลมและตัวเลข
    coords.forEach(c => {
      const isTop = (s.valPos !== 'bottom');
      const textY = isTop ? (c.y - 6.5) : (c.y + 13.5);

      seriesHtml += `
        <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4.2" fill="#ffffff" stroke="${s.color}" stroke-width="2.2" class="chart-point" data-tooltip="${escapeHtml(c.pt.tip)}"/>
        <text x="${c.x.toFixed(1)}" y="${textY.toFixed(1)}" font-size="9.5" font-weight="700" fill="${s.color}" text-anchor="middle" style="pointer-events: none;">${c.pt.displayVal}</text>
      `;
    });
  });

  // 8. วันที่บนแกน X ด้านล่าง
  let xLabelsHtml = '';
  xLabelsMap.forEach(({ x, date }) => {
    xLabelsHtml += `<text x="${x.toFixed(1)}" y="${H - 5}" font-size="9" font-weight="600" fill="#64748b" text-anchor="middle">${escapeHtml(date)}</text>`;
  });

  svgEl.innerHTML = `
    ${defsHtml}
    ${gridHtml}
    ${refLinesHtml}
    ${seriesHtml}
    ${xLabelsHtml}
  `;
}



export { formatShortChartDate, renderHistoryTrendChart, drawSvgChart };
