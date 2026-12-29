// server/public/assistant/js/history-modal.js — Patient History Modal, Lab Trend Modal & Renal Dose Guide
import { state } from './state.js';
import { RENAL_DOSE_GUIDELINES, evaluateLabResult } from './clinical-data.js';
import { escapeHtml, showAppNotice } from './ui-utils.js';
import { renderHistoryTrendChart } from './charts.js';

function openHistoryModal(type, title, subtitle, preferredTab = null) {
  if (!state.currentHn) {
    showAppNotice('กรุณาเลือกหรือรอโหลดข้อมูลผู้ป่วยก่อนเปิดดูประวัติย้อนหลัง', 'warning');
    return;
  }
  // เคลียร์และซ่อนกราฟเดิมเสมอ ป้องกันกราฟค้างข้ามผู้ป่วยหรือข้ามเมนู
  const chartCard = document.getElementById('histChartCard');
  const svgEl = document.getElementById('histChartSvg');
  if (chartCard) chartCard.style.display = 'none';
  if (svgEl) svgEl.innerHTML = '';

  state.currentModalMode = type;
  state.currentHistoryLimit = 10;
  state.currentHistoryTitle = title;
  state.currentHistorySubtitle = subtitle;

  const modal = document.getElementById('historyModal');
  if (!modal) return;

  document.getElementById('histTitle').textContent = title;
  const subText = subtitle ? ` · ${subtitle}` : '';
  document.getElementById('histSubtitle').textContent = `HN: ${state.currentHn} · ผู้ป่วย: ${state.currentPatientName || '-'}${subText}`;

  const modalTabs = document.getElementById('histModalTabs');
  const tab1 = document.getElementById('tabHist1');
  const tab2 = document.getElementById('tabHist2');
  const wrapTable = document.getElementById('wrapHistTable');
  const wrapDose = document.getElementById('wrapRenalDose');
  const btnLoadMore = document.getElementById('btnHistLoadMore');

  if (type === 'renal') {
    if (modalTabs) modalTabs.style.display = 'flex';
    if (tab1) tab1.textContent = '📈 แนวโน้มค่าไต';
    if (tab2) {
      tab2.textContent = '💊 การปรับขนาดยา';
      tab2.style.display = 'inline-flex';
    }
    if (preferredTab === 'dose' || subtitle.includes('CrCl') || title.includes('CrCl')) {
      switchModalTab('dose');
    } else {
      switchModalTab('trend');
    }
  } else if (type === 'vitals') {
    if (modalTabs) modalTabs.style.display = 'flex';
    if (tab1) tab1.textContent = '💓 ความดัน & ชีพจร';
    if (tab2) {
      tab2.textContent = '⚖️ น้ำหนัก & ส่วนสูง';
      tab2.style.display = 'inline-flex';
    }
    if (preferredTab === 'bw') {
      switchModalTab('bw');
    } else {
      switchModalTab('bp');
    }
  } else {
    // sugar หรือ lab_*
    if (modalTabs) modalTabs.style.display = 'none';
    if (wrapTable) wrapTable.style.display = 'block';
    if (wrapDose) wrapDose.style.display = 'none';
    const wrapLoadMore = document.getElementById('wrapTableLoadMore');
    if (btnLoadMore) {
      btnLoadMore.style.display = 'inline-flex';
      btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
    }
    if (wrapLoadMore) wrapLoadMore.style.display = 'block';
    state.currentHistoryType = type;
    fetchAndRenderHistory(type, 10);
  }

  modal.style.display = 'flex';
};

function closeHistoryModal() {
  const modal = document.getElementById('historyModal');
  if (modal) modal.style.display = 'none';
  const chartCard = document.getElementById('histChartCard');
  const svgEl = document.getElementById('histChartSvg');
  if (chartCard) chartCard.style.display = 'none';
  if (svgEl) svgEl.innerHTML = '';
};

function loadMoreHistory() {
  state.currentHistoryLimit += 10;
  fetchAndRenderHistory(state.currentHistoryType, state.currentHistoryLimit);
};

function openLabHistory(labName) {
  if (!labName) return;
  const lKey = String(labName).toLowerCase().trim();
  let displayTitle = labName;
  if (/^hematocrit\d*$|^hct\d*$/i.test(lKey)) displayTitle = 'Hct (Hematocrit)';
  else if (lKey === 'hba1c' || lKey === 'a1c') displayTitle = 'HbA1c (น้ำตาลสะสม)';
  else if (lKey === 'cr' || lKey === 'creatinine') displayTitle = 'Creatinine (การทำงานของไต)';
  else if (lKey === 'ldl') displayTitle = 'LDL-C (ไขมันเลว)';
  else if (lKey === 'uacr') displayTitle = 'uACR (โปรตีนรั่วในปัสสาวะ)';
  else if (lKey === 'potassium' || lKey === 'k') displayTitle = 'Potassium (K)';
  openHistoryModal('lab_' + labName, `ประวัติผลตรวจแล็บ: ${displayTitle}`, 'ติดตามแนวโน้มผลตรวจทางห้องปฏิบัติการย้อนหลัง');
};

async function fetchAndRenderHistory(type, limit) {
  const thead = document.getElementById('histThead');
  const tbody = document.getElementById('histTbody');
  const statsBar = document.getElementById('histStatsBar');
  const btnLoadMore = document.getElementById('btnHistLoadMore');
  const chartCard = document.getElementById('histChartCard');
  const svgEl = document.getElementById('histChartSvg');

  // เคลียร์และซ่อนกราฟทุกครั้งที่เริ่มโหลด ป้องกันกราฟค้างข้ามแท็บ
  if (chartCard) chartCard.style.display = 'none';
  if (svgEl) svgEl.innerHTML = '';

  const critBar = document.getElementById('renalCriteriaToggleBar');
  if (critBar) {
    critBar.style.display = (type === 'renal') ? 'flex' : 'none';
  }
  const btnCritHosxp = document.getElementById('btnCriteriaHosxp');
  const btnCritKdigo = document.getElementById('btnCriteriaKdigo');
  btnCritHosxp?.classList.toggle('active', state.currentRenalCriteria === 'hosxp');
  btnCritKdigo?.classList.toggle('active', state.currentRenalCriteria === 'kdigo');

  // จัดการแถบ Quick Chips สำหรับประวัติแล็บ
  const labChipsBar = document.getElementById('labQuickChips');
  if (labChipsBar) {
    labChipsBar.style.display = (type.startsWith('lab_')) ? 'flex' : 'none';
    if (type.startsWith('lab_')) {
      const rawLabKey = type.replace('lab_', '').toLowerCase().trim();
      const activeLabKey = (/^cbc/i.test(rawLabKey)) ? 'cbc' :
                           (/^hematocrit\d*$|^hct\d*$/i.test(rawLabKey)) ? 'hct' :
                           (/^platelet|^plt/i.test(rawLabKey)) ? 'platelet' :
                           (/^potassium|^k$|^k\s*\(/i.test(rawLabKey)) ? 'potassium' :
                           (/^sodium|^na$|^na\s*\(/i.test(rawLabKey)) ? 'sodium' :
                           (/^uacr|^u-acr|microalbumin|albumin.*creatinine/i.test(rawLabKey)) ? 'uacr' :
                           (/^creatinine|^cr$|^cr\s*\(/i.test(rawLabKey)) ? 'cr' :
                           (/^hba1c|^a1c$/i.test(rawLabKey)) ? 'hba1c' :
                           (/^ldl/i.test(rawLabKey)) ? 'ldl' :
                           (/^bun\b/i.test(rawLabKey)) ? 'bun' :
                           (/^sgot|^ast\b/i.test(rawLabKey)) ? 'ast' :
                           (/^sgpt|^alt\b/i.test(rawLabKey)) ? 'alt' :
                           (/^uric/i.test(rawLabKey)) ? 'uric' :
                           rawLabKey;
      labChipsBar.querySelectorAll('.btn-toggle-pill').forEach(btn => {
        const key = (btn.dataset.lab || '').toLowerCase();
        // ใช้การเทียบแบบตรงตัว (Exact Match) เพื่อป้องกันไม่ให้ 'uacr' ไปตรงกับ 'cr'
        btn.classList.toggle('active', activeLabKey === key);
      });
    }
  }

  if (statsBar) statsBar.style.display = 'none';
  if (tbody) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 24px; color: #64748b;">กำลังโหลดข้อมูลย้อนหลัง ${limit} ครั้งล่าสุด...</td></tr>`;
  }

  const vitalsHistBase = state.demoMode ? '/api/demo/vitals-history' : '/api/assistant/patient-vitals-history';
  const labHistBase = state.demoMode ? '/api/demo/lab-history' : '/api/assistant/patient-lab-history';

  try {
    if (type === 'bp') {
      // ตารางความดัน & ชีพจร (4 คอลัมน์ กระชับ ไม่รวม นน./สส. และ แผนก)
      thead.innerHTML = `
        <tr>
          <th style="width: 24%;">วันที่</th>
          <th style="width: 26%;">ความดัน</th>
          <th style="width: 22%;">ชีพจร</th>
          <th style="width: 24%;">การประเมิน</th>
        </tr>
      `;

      const res = await fetch(`${vitalsHistBase}/${encodeURIComponent(state.currentHn)}?type=bp&limit=${limit}`);
      const json = await res.json();
      const list = json.data || [];

      if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; padding: 20px; color: #94a3b8;">ไม่พบประวัติความดันโลหิตย้อนหลัง</td></tr>`;
        if (btnLoadMore) btnLoadMore.style.display = 'none';
        if (chartCard) chartCard.style.display = 'none';
        if (svgEl) svgEl.innerHTML = '';
        return;
      }

      let sumSbp = 0, sumDbp = 0, sumPr = 0;
      let maxSbp = -1, minSbp = 999;
      let countBp = 0, countPr = 0;

      renderHistoryTrendChart('bp', list);

      tbody.innerHTML = list.map(r => {
        const bps = parseInt(r.bps) || 0;
        const bpd = parseInt(r.bpd) || 0;
        const pr = parseInt(r.pulse) || 0;

        if (bps > 0 && bpd > 0) {
          sumSbp += bps;
          sumDbp += bpd;
          countBp++;
          if (bps > maxSbp) maxSbp = bps;
          if (bps < minSbp) minSbp = bps;
        }
        if (pr > 0) {
          sumPr += pr;
          countPr++;
        }

        const isHighBp = (bps >= 140 || bpd >= 90);
        const bpBadge = (bps > 0 && bpd > 0)
          ? (isHighBp
              ? `<span class="val-text text-danger">${bps}/${bpd}</span>`
              : `<span class="val-text text-normal">${bps}/${bpd}</span>`)
          : '-';

        let prBadge = '-';
        if (pr > 100) prBadge = `<span class="val-text text-danger">${pr} bpm</span>`;
        else if (pr < 60 && pr > 0) prBadge = `<span class="val-text text-warn">${pr} bpm</span>`;
        else if (pr > 0) prBadge = `<span class="val-text text-normal">${pr} bpm</span>`;

        let evalBadge = '-';
        if (bps > 0) {
          if (isHighBp) evalBadge = `<span class="val-text text-danger">ความดันสูง</span>`;
          else if (bps < 90) evalBadge = `<span class="val-text text-warn">ความดันต่ำ</span>`;
          else evalBadge = `<span class="val-text text-normal">ปกติ</span>`;
        }

        let rowClass = '';
        if (bps >= 160 || bpd >= 100) {
          rowClass = 'row-danger';
        } else if (bps >= 140 || bpd >= 90 || (bps < 90 && bps > 0)) {
          rowClass = 'row-warn';
        }

        const timeTip = r.vsttime ? `🕒 เวลาที่มาตรวจ: ${r.vsttime.slice(0, 5)} น.` : '🕒 เวลาที่มาตรวจ: ไม่ระบุ';

        return `
          <tr class="${rowClass}">
            <td class="cell-date-tip" data-tooltip="${escapeHtml(timeTip)}">${escapeHtml(r.vstdate_thai || r.vstdate)}</td>
            <td><b>${bpBadge}</b></td>
            <td>${prBadge}</td>
            <td>${evalBadge}</td>
          </tr>
        `;
      }).join('');

      if (countBp > 0 && statsBar) {
        const avgSbp = Math.round(sumSbp / countBp);
        const avgDbp = Math.round(sumDbp / countBp);
        const avgPr = countPr > 0 ? Math.round(sumPr / countPr) : '-';
        document.getElementById('statAvg').textContent = `เฉลี่ย: ${avgSbp}/${avgDbp} · PR ${avgPr}`;
        document.getElementById('statMax').textContent = `SBP สูงสุด ${maxSbp}`;
        document.getElementById('statMin').textContent = `SBP ต่ำสุด ${minSbp}`;
        statsBar.style.display = 'flex';
      }

      const wrapLoadMore = document.getElementById('wrapTableLoadMore');
      if (btnLoadMore) {
        const hasMore = (list.length >= limit);
        if (wrapLoadMore) wrapLoadMore.style.display = hasMore ? 'block' : 'none';
        btnLoadMore.style.display = hasMore ? 'inline-flex' : 'none';
        btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
      }

    } else if (type === 'bw') {
      // ตารางประวัติน้ำหนัก ส่วนสูง และ BMI (แยกออกจาก BP/PR ตามสั่ง)
      thead.innerHTML = `
        <tr>
          <th style="width: 24%;">วันที่</th>
          <th style="width: 18%;">น้ำหนัก</th>
          <th style="width: 18%;">ส่วนสูง</th>
          <th style="width: 16%;">BMI</th>
          <th style="width: 20%;">การประเมิน</th>
        </tr>
      `;

      const res = await fetch(`${vitalsHistBase}/${encodeURIComponent(state.currentHn)}?type=bw&limit=${limit}`);
      const json = await res.json();
      const list = json.data || [];

      if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 20px; color: #94a3b8;">ไม่พบประวัติน้ำหนักส่วนสูงย้อนหลัง</td></tr>`;
        if (btnLoadMore) btnLoadMore.style.display = 'none';
        if (chartCard) chartCard.style.display = 'none';
        if (svgEl) svgEl.innerHTML = '';
        return;
      }

      renderHistoryTrendChart('bw', list);

      let maxBw = -1, minBw = 999;
      let latestBw = null;

      tbody.innerHTML = list.map((r, idx) => {
        const bwVal = parseFloat(r.bw);
        const htVal = parseFloat(r.height);
        const bmiVal = parseFloat(r.bmi);

        if (!isNaN(bwVal) && bwVal > 0) {
          if (latestBw === null) latestBw = bwVal;
          if (bwVal > maxBw) maxBw = bwVal;
          if (bwVal < minBw) minBw = bwVal;
        }

        const bwText = (!isNaN(bwVal) && bwVal > 0) ? `${bwVal.toFixed(1)} kg` : '-';
        const htText = (!isNaN(htVal) && htVal > 0) ? `${Math.round(htVal)} cm` : '-';
        const bmiText = (!isNaN(bmiVal) && bmiVal > 0) ? bmiVal.toFixed(1) : '-';

        let evalBadge = '-';
        let rowClass = '';
        if (!isNaN(bmiVal) && bmiVal > 0) {
          if (bmiVal >= 30) { evalBadge = `<span class="val-text text-danger">อ้วนมาก</span>`; rowClass = 'row-danger'; }
          else if (bmiVal >= 25) { evalBadge = `<span class="val-text text-warn">อ้วน</span>`; rowClass = 'row-warn'; }
          else if (bmiVal >= 23) { evalBadge = `<span class="val-text text-warn">น้ำหนักเกิน</span>`; rowClass = 'row-warn'; }
          else if (bmiVal >= 18.5) { evalBadge = `<span class="val-text text-normal">ปกติ</span>`; }
          else { evalBadge = `<span class="val-text text-warn">ผอม</span>`; rowClass = 'row-warn'; }
        }

        const timeTip = r.vsttime ? `🕒 เวลาที่มาตรวจ: ${r.vsttime.slice(0, 5)} น.` : '🕒 เวลาที่มาตรวจ: ไม่ระบุ';

        return `
          <tr class="${rowClass}">
            <td class="cell-date-tip" data-tooltip="${escapeHtml(timeTip)}">${escapeHtml(r.vstdate_thai || r.vstdate)}</td>
            <td><b>${bwText}</b></td>
            <td>${htText}</td>
            <td><b>${bmiText}</b></td>
            <td>${evalBadge}</td>
          </tr>
        `;
      }).join('');

      if (latestBw !== null && statsBar) {
        document.getElementById('statAvg').textContent = `ล่าสุด: ${latestBw.toFixed(1)} kg`;
        document.getElementById('statMax').textContent = maxBw > 0 ? `นน.สูงสุด ${maxBw.toFixed(1)} kg` : '-';
        document.getElementById('statMin').textContent = minBw < 999 ? `นน.ต่ำสุด ${minBw.toFixed(1)} kg` : '-';
        statsBar.style.display = 'flex';
      }

      const wrapLoadMore = document.getElementById('wrapTableLoadMore');
      if (btnLoadMore) {
        const hasMore = (list.length >= limit);
        if (wrapLoadMore) wrapLoadMore.style.display = hasMore ? 'block' : 'none';
        btnLoadMore.style.display = hasMore ? 'inline-flex' : 'none';
        btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
      }

    } else if (type === 'renal') {
      thead.innerHTML = `
        <tr>
          <th style="width: 25%;">วันที่</th>
          <th style="width: 19%;">Creatinine</th>
          <th style="width: 18%;">eGFR</th>
          <th style="width: 18%;">CrCl</th>
          <th style="width: 20%;">${state.currentRenalCriteria === 'kdigo' ? 'KDIGO' : 'สภาวะไต'}</th>
        </tr>
      `;

      const res = await fetch(`${labHistBase}/${encodeURIComponent(state.currentHn)}?type=cr&limit=${limit * 3}`);
      const json = await res.json();
      const list = json.data || [];

      if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 20px; color: #94a3b8;">ไม่พบประวัติผลตรวจการทำงานของไต (Serum Cr / eGFR)</td></tr>`;
        if (btnLoadMore) btnLoadMore.style.display = 'none';
        if (chartCard) chartCard.style.display = 'none';
        if (svgEl) svgEl.innerHTML = '';
        return;
      }

      const visitMap = new Map();
      list.forEach(item => {
        const key = `${item.order_date}_${item.order_time || ''}`;
        if (!visitMap.has(key)) {
          visitMap.set(key, {
            order_date: item.order_date,
            order_date_thai: item.order_date_thai,
            order_time: item.order_time,
            cr: null,
            egfr: null,
            clcr: null
          });
        }
        const v = visitMap.get(key);
        const name = (item.lab_items_name || '').toLowerCase();
        const resVal = parseFloat(item.lab_order_result);

        if (!isNaN(resVal)) {
          if (name.includes('creatinine') || name === 'cr' || name.startsWith('cr (')) {
            v.cr = resVal;
          } else if (name.includes('egfr')) {
            v.egfr = resVal;
          } else if (name.includes('clcr') || name.includes('crcl')) {
            v.clcr = resVal;
          }
        }
      });

      const visits = Array.from(visitMap.values()).slice(0, limit);
      const chronological = [...visits].reverse();
      const rawAkiFlags = new Map();
      const kdigoAkiFlags = new Map();

      // คำนวณการเปรียบเทียบ AKI ทั้ง 2 เกณฑ์
      for (let i = 0; i < chronological.length; i++) {
        const cur = chronological[i];
        if (cur.cr === null) continue;

        // 1. Raw Comparison กับครั้งก่อนหน้า (โหมด HOSxP ดั้งเดิม)
        if (i > 0) {
          const prev = chronological[i - 1];
          if (prev.cr !== null && prev.cr > 0) {
            const rawDelta = cur.cr - prev.cr;
            const rawRatio = cur.cr / prev.cr;
            if (rawDelta >= 0.3 || rawRatio >= 1.5) {
              rawAkiFlags.set(`${cur.order_date}_${cur.order_time || ''}`, {
                isAki: true,
                label: `🚨 สงสัย AKI (+${rawDelta.toFixed(2)})`,
                criterion: `เปรียบเทียบกับครั้งก่อนหน้า: Cr เพิ่มขึ้น ${rawDelta.toFixed(2)} mg/dL (จาก ${prev.cr} สู่ ${cur.cr})`
              });
            }
          }
        }

        // 2. KDIGO 2012 สากล (เกณฑ์ 48 ชม. Cr เพิ่มขึ้น >= 0.3 หรือ 7 วัน Cr เพิ่มขึ้น >= 1.5 เท่า)
        const curDate = new Date(`${cur.order_date}T${cur.order_time || '00:00:00'}`);
        const curTime = curDate.getTime();
        if (isNaN(curTime)) continue;

        for (let j = i - 1; j >= 0; j--) {
          const prev = chronological[j];
          if (prev.cr === null) continue;

          const prevDate = new Date(`${prev.order_date}T${prev.order_time || '00:00:00'}`);
          const prevTime = prevDate.getTime();
          if (isNaN(prevTime)) continue;

          const diffHours = (curTime - prevTime) / (1000 * 60 * 60);
          if (diffHours < 0) continue;

          const delta = cur.cr - prev.cr;
          const ratio = cur.cr / prev.cr;

          if (diffHours <= 48 && delta >= 0.3) {
            kdigoAkiFlags.set(`${cur.order_date}_${cur.order_time || ''}`, {
              isAki: true,
              label: `สงสัย AKI (+${delta.toFixed(2)} ใน ${Math.round(diffHours)}ชม.)`,
              criterion: `KDIGO 48h: Cr เพิ่มขึ้น ${delta.toFixed(2)} mg/dL (จาก ${prev.cr} สู่ ${cur.cr}) ภายใน ${Math.round(diffHours)} ชม.`,
              delta: delta.toFixed(2),
              prevCr: prev.cr
            });
            break;
          } else if (diffHours <= 168 && ratio >= 1.5) {
            kdigoAkiFlags.set(`${cur.order_date}_${cur.order_time || ''}`, {
              isAki: true,
              label: `สงสัย AKI (x${ratio.toFixed(1)} ใน ${Math.round(diffHours / 24)}วัน)`,
              criterion: `KDIGO 7d: Cr เพิ่มขึ้น ${ratio.toFixed(1)} เท่าของ Baseline (จาก ${prev.cr} สู่ ${cur.cr}) ภายใน ${Math.round(diffHours / 24)} วัน`,
              delta: delta.toFixed(2),
              prevCr: prev.cr
            });
            break;
          } else if (diffHours > 168) {
            break;
          }
        }
      }

      // ตรวจสอบการยืนยันโรคไตเรื้อรัง (CKD) ตามเกณฑ์ KDIGO (eGFR < 60 นานกว่า 90 วัน)
      const sub60Visits = visits.filter(v => v.egfr !== null && v.egfr < 60);
      let ckdConfirmedText = '';
      if (sub60Visits.length >= 2) {
        const dOldest = new Date(sub60Visits[sub60Visits.length - 1].order_date);
        const dNewest = new Date(sub60Visits[0].order_date);
        const daySpan = Math.round((dNewest - dOldest) / (1000 * 60 * 60 * 24));
        if (daySpan >= 90) {
          ckdConfirmedText = `เข้าเกณฑ์ CKD (eGFR < 60 นาน ${daySpan} วัน > 3 เดือน)`;
        }
      }

      let maxCr = -1, minCr = 999;
      let countCr = 0, latestCr = null;

      renderHistoryTrendChart('renal', visits);

      tbody.innerHTML = visits.map((v, idx) => {
        const key = `${v.order_date}_${v.order_time || ''}`;
        const crVal = v.cr;
        const egfrVal = v.egfr;

        if (crVal !== null) {
          countCr++;
          if (idx === 0) latestCr = crVal;
          if (crVal > maxCr) maxCr = crVal;
          if (crVal < minCr) minCr = crVal;
        }

        // ประเมินสภาวะไต (Stage 1-5 สำหรับ HOSxP หรือ Cat. G1-G5 สำหรับ KDIGO)
        let stageBadge = '<span class="val-text text-muted">-</span>';
        if (egfrVal !== null && egfrVal > 0) {
          if (state.currentRenalCriteria === 'kdigo') {
            if (egfrVal >= 90) stageBadge = '<span class="val-text text-normal">Cat. G1</span>';
            else if (egfrVal >= 60) stageBadge = '<span class="val-text text-normal">Cat. G2</span>';
            else if (egfrVal >= 45) stageBadge = '<span class="val-text text-warn">Cat. G3a</span>';
            else if (egfrVal >= 30) stageBadge = '<span class="val-text text-warn">Cat. G3b</span>';
            else if (egfrVal >= 15) stageBadge = '<span class="val-text text-danger">Cat. G4</span>';
            else stageBadge = '<span class="val-text text-danger">Cat. G5</span>';
          } else {
            // HOSxP ดั้งเดิม (Stage 1-5)
            if (egfrVal >= 90) stageBadge = '<span class="val-text text-normal">Stage 1</span>';
            else if (egfrVal >= 60) stageBadge = '<span class="val-text text-normal">Stage 2</span>';
            else if (egfrVal >= 45) stageBadge = '<span class="val-text text-warn">Stage 3a</span>';
            else if (egfrVal >= 30) stageBadge = '<span class="val-text text-warn">Stage 3b</span>';
            else if (egfrVal >= 15) stageBadge = '<span class="val-text text-danger">Stage 4</span>';
            else stageBadge = '<span class="val-text text-danger">Stage 5</span>';
          }
        }

        const activeAki = (state.currentRenalCriteria === 'kdigo') ? kdigoAkiFlags.get(key) : rawAkiFlags.get(key);

        let evalHtml = stageBadge;
        if (activeAki && activeAki.isAki) {
          const akiTip = activeAki.criterion ? `title="${escapeHtml(activeAki.criterion)}"` : '';
          evalHtml = `
            <div style="display: flex; flex-direction: column; gap: 2px;">
              <span class="val-text text-danger" ${akiTip}>${escapeHtml(activeAki.label)}</span>
              ${stageBadge}
            </div>
          `;
        }

        const crDisplay = crVal !== null
          ? (crVal > 1.3 ? `<span class="val-text text-danger">${crVal.toFixed(2)}</span>` : `<span class="val-text text-normal">${crVal.toFixed(2)}</span>`)
          : '-';

        let rowClass = '';
        if (activeAki?.isAki || (egfrVal !== null && egfrVal < 30) || (crVal !== null && crVal >= 2.0)) {
          rowClass = 'row-danger';
        } else if ((egfrVal !== null && egfrVal < 60) || (crVal !== null && crVal > 1.3)) {
          rowClass = 'row-warn';
        }

        const timeTip = v.order_time ? `🕒 เวลาสั่งตรวจแล็บ: ${v.order_time.slice(0, 5)} น.` : '🕒 เวลาสั่งตรวจแล็บ: ไม่ระบุ';

        return `
          <tr class="${rowClass}">
            <td class="cell-date-tip" data-tooltip="${escapeHtml(timeTip)}">${escapeHtml(v.order_date_thai || v.order_date)}</td>
            <td><b>${crDisplay}</b></td>
            <td><b>${egfrVal !== null ? egfrVal.toFixed(1) : '-'}</b></td>
            <td>${v.clcr !== null ? v.clcr.toFixed(1) : '-'}</td>
            <td>${evalHtml}</td>
          </tr>
        `;
      }).join('');

      if (countCr > 0 && statsBar) {
        document.getElementById('statAvg').textContent = latestCr !== null ? `ล่าสุด: Cr ${latestCr.toFixed(2)}` : '-';
        document.getElementById('statMax').textContent = `Cr สูงสุด ${maxCr.toFixed(2)}`;
        if (state.currentRenalCriteria === 'kdigo' && ckdConfirmedText) {
          document.getElementById('statMin').textContent = ckdConfirmedText;
        } else {
          document.getElementById('statMin').textContent = `Cr ต่ำสุด ${minCr.toFixed(2)}`;
        }
        statsBar.style.display = 'flex';
      }

      const wrapLoadMore = document.getElementById('wrapTableLoadMore');
      if (btnLoadMore) {
        const hasMore = (visits.length >= limit);
        if (wrapLoadMore) wrapLoadMore.style.display = hasMore ? 'block' : 'none';
        btnLoadMore.style.display = hasMore ? 'inline-flex' : 'none';
        btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
      }

    } else if (type === 'sugar') {
      thead.innerHTML = `
        <tr>
          <th style="width: 26%;">วันที่</th>
          <th style="width: 20%;">รายการ</th>
          <th style="width: 18%;">ผลตรวจ</th>
          <th style="width: 16%;">หน่วย</th>
          <th style="width: 20%;">การประเมิน</th>
        </tr>
      `;

      const [resHba1c, resFbs] = await Promise.all([
        fetch(`${labHistBase}/${encodeURIComponent(state.currentHn)}?type=hba1c&limit=${limit}`).then(r => r.json()).catch(() => ({ data: [] })),
        fetch(`${labHistBase}/${encodeURIComponent(state.currentHn)}?type=fbs&limit=${limit}`).then(r => r.json()).catch(() => ({ data: [] }))
      ]);

      const combined = [...(resHba1c.data || []), ...(resFbs.data || [])];
      combined.sort((a, b) => {
        const da = `${a.order_date} ${a.order_time || ''}`;
        const db = `${b.order_date} ${b.order_time || ''}`;
        return db.localeCompare(da);
      });

      const list = combined.slice(0, limit);

      if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 20px; color: #94a3b8;">ไม่พบประวัติผลตรวจน้ำตาล / HbA1c</td></tr>`;
        if (btnLoadMore) btnLoadMore.style.display = 'none';
        if (chartCard) chartCard.style.display = 'none';
        if (svgEl) svgEl.innerHTML = '';
        return;
      }

      renderHistoryTrendChart('sugar', list);

      tbody.innerHTML = list.map(r => {
        const name = r.lab_items_name || 'Glucose';
        const val = parseFloat(r.lab_order_result);
        const isHba1c = /hba1c|a1c/i.test(name);
        let evalBadge = '-';

        let rowClass = '';
        if (!isNaN(val)) {
          if (isHba1c) {
            if (val < 6.5) evalBadge = `<span class="val-text text-normal">ดีมาก (&lt;6.5)</span>`;
            else if (val <= 7.0) evalBadge = `<span class="val-text text-normal">ตามเป้า (&le;7.0)</span>`;
            else if (val <= 8.0) { evalBadge = `<span class="val-text text-warn">สูง (7.1-8.0)</span>`; rowClass = 'row-warn'; }
            else { evalBadge = `<span class="val-text text-danger">สูงมาก (&gt;8.0)</span>`; rowClass = 'row-danger'; }
          } else {
            if (val < 100 && val >= 70) evalBadge = `<span class="val-text text-normal">ปกติ</span>`;
            else if (val < 126 && val >= 100) { evalBadge = `<span class="val-text text-warn">เสี่ยงเบาหวาน</span>`; rowClass = 'row-warn'; }
            else if (val >= 126) { evalBadge = `<span class="val-text text-danger">เบาหวาน (&ge;126)</span>`; rowClass = 'row-danger'; }
            else { evalBadge = `<span class="val-text text-warn">น้ำตาลต่ำ</span>`; rowClass = 'row-warn'; }
          }
        }

        const timeTip = r.order_time ? `🕒 เวลาสั่งตรวจแล็บ: ${r.order_time.slice(0, 5)} น.` : '🕒 เวลาสั่งตรวจแล็บ: ไม่ระบุ';

        return `
          <tr class="${rowClass}">
            <td class="cell-date-tip" data-tooltip="${escapeHtml(timeTip)}">${escapeHtml(r.order_date_thai || r.order_date)}</td>
            <td><b>${escapeHtml(name)}</b></td>
            <td><b>${escapeHtml(r.lab_order_result)}</b></td>
            <td>${escapeHtml(r.lab_items_unit || (isHba1c ? '%' : 'mg/dL'))}</td>
            <td>${evalBadge}</td>
          </tr>
        `;
      }).join('');

      const wrapLoadMore = document.getElementById('wrapTableLoadMore');
      if (btnLoadMore) {
        const hasMore = (list.length >= limit);
        if (wrapLoadMore) wrapLoadMore.style.display = hasMore ? 'block' : 'none';
        btnLoadMore.style.display = hasMore ? 'inline-flex' : 'none';
        btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
      }

    } else if (type.startsWith('lab_')) {
      const rawLabName = type.replace('lab_', '');
      const queryLab = (/^hematocrit\d*$|^hct\d*$/i.test(rawLabName)) ? 'hct' : rawLabName;
      thead.innerHTML = `
        <tr>
          <th style="width: 24%;">วันที่</th>
          <th style="width: 28%;">รายการแล็บ</th>
          <th style="width: 18%;">ผลตรวจ</th>
          <th style="width: 14%;">หน่วย</th>
          <th style="width: 16%;">ค่าปกติ</th>
        </tr>
      `;

      const res = await fetch(`${labHistBase}/${encodeURIComponent(state.currentHn)}?type=${encodeURIComponent(queryLab)}&limit=${limit}`);
      const json = await res.json();
      const list = json.data || [];

      const wrapLoadMore = document.getElementById('wrapTableLoadMore');
      if (list.length === 0) {
        const displayLabName = (/^hematocrit\d*$|^hct\d*$/i.test(rawLabName)) ? 'Hct / Hematocrit' :
                               (/^uacr$/i.test(rawLabName)) ? 'uACR / Microalbumin (รวมถึงโปรตีนในปัสสาวะ UA)' :
                               rawLabName;
        tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 20px; color: #94a3b8;">ไม่พบประวัติผลตรวจแล็บ ${escapeHtml(displayLabName)}</td></tr>`;
        if (wrapLoadMore) wrapLoadMore.style.display = 'none';
        if (btnLoadMore) btnLoadMore.style.display = 'none';
        if (chartCard) chartCard.style.display = 'none';
        if (svgEl) svgEl.innerHTML = '';
        return;
      }

      renderHistoryTrendChart(type, list);

      const fallbackNoticeRow = (json.fallbackSource === 'ua_protein')
        ? `<tr><td colspan="5" style="background: #fffbeb; color: #92400e; font-size: 11.5px; padding: 7px 10px; border-bottom: 1px solid #fde68a;">ℹ️ ไม่พบประวัติตรวจ uACR เชิงปริมาณโดยตรง — แสดงประวัติผลตรวจโปรตีนในปัสสาวะ (UA) แทน</td></tr>`
        : '';

      tbody.innerHTML = fallbackNoticeRow + list.map(r => {
        const timeTip = r.order_time ? `🕒 เวลาสั่งตรวจแล็บ: ${r.order_time.slice(0, 5)} น.` : '🕒 เวลาสั่งตรวจแล็บ: ไม่ระบุ';
        const labEval = evaluateLabResult({
          item_name: r.lab_items_name || rawLabName,
          result: r.lab_order_result,
          normal_value: r.lab_items_normal_value,
          abnormal: r.abnormal_result === 'Y',
          critical: r.critical_result === 'Y'
        });

        let rowClass = '';
        let badgeHtml = `<span class="val-text text-normal">${escapeHtml(r.lab_order_result)}</span>`;
        if (labEval.isCritical) {
          rowClass = 'row-danger';
          badgeHtml = `<span class="val-text text-danger">${escapeHtml(r.lab_order_result)} (วิกฤต)</span>`;
        } else if (labEval.isAbnormal) {
          rowClass = 'row-warn';
          badgeHtml = `<span class="val-text text-warn">${escapeHtml(r.lab_order_result)}</span>`;
        }

        return `
          <tr class="${rowClass}">
            <td class="cell-date-tip" data-tooltip="${escapeHtml(timeTip)}">${escapeHtml(r.order_date_thai || r.order_date)}</td>
            <td><b>${escapeHtml(r.lab_items_name || rawLabName)}</b></td>
            <td>${badgeHtml}</td>
            <td>${escapeHtml(r.lab_items_unit || '')}</td>
            <td style="color: #64748b;">${escapeHtml(r.lab_items_normal_value || '-')}</td>
          </tr>
        `;
      }).join('');

      if (btnLoadMore) {
        const hasMore = (list.length >= limit);
        if (wrapLoadMore) wrapLoadMore.style.display = hasMore ? 'block' : 'none';
        btnLoadMore.style.display = hasMore ? 'inline-flex' : 'none';
        btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
      }
    }

  } catch (err) {
    console.error('fetchAndRenderHistory error:', err);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 20px; color: #dc2626;">เกิดข้อผิดพลาดในการโหลดข้อมูล: ${escapeHtml(err.message)}</td></tr>`;
    }
  }
}


function setupModalTabsAndDoseFilter() {
  const tab1 = document.getElementById('tabHist1');
  const tab2 = document.getElementById('tabHist2');
  const filterChips = document.querySelectorAll('.chip-filter');

  tab1?.addEventListener('click', () => {
    if (state.currentModalMode === 'renal') {
      switchModalTab('trend');
    } else if (state.currentModalMode === 'vitals') {
      switchModalTab('bp');
    }
  });

  tab2?.addEventListener('click', () => {
    if (state.currentModalMode === 'renal') {
      switchModalTab('dose');
    } else if (state.currentModalMode === 'vitals') {
      switchModalTab('bw');
    }
  });

  // Toggle สลับเกณฑ์การแสดงผลค่าไตใน History Modal (HOSxP ทั่วไป vs KDIGO สากล)
  const btnCritHosxp = document.getElementById('btnCriteriaHosxp');
  const btnCritKdigo = document.getElementById('btnCriteriaKdigo');

  btnCritHosxp?.addEventListener('click', () => {
    state.currentRenalCriteria = 'hosxp';
    btnCritHosxp.classList.add('active');
    btnCritKdigo?.classList.remove('active');
    fetchAndRenderHistory('renal', state.currentHistoryLimit);
  });

  btnCritKdigo?.addEventListener('click', () => {
    state.currentRenalCriteria = 'kdigo';
    btnCritKdigo.classList.add('active');
    btnCritHosxp?.classList.remove('active');
    fetchAndRenderHistory('renal', state.currentHistoryLimit);
  });

  // Toggle สลับน้ำหนักคำนวณ Cockcroft-Gault (Actual BW vs AdjBW vs IBW)
  const btnWtAbw = document.getElementById('btnWeightAbw');
  const btnWtAdjbw = document.getElementById('btnWeightAdjbw');
  const btnWtIbw = document.getElementById('btnWeightIbw');

  btnWtAbw?.addEventListener('click', () => {
    state.currentDoseWeightChoice = 'abw';
    renderRenalDoseGuide();
  });

  btnWtAdjbw?.addEventListener('click', () => {
    state.currentDoseWeightChoice = 'adjbw';
    renderRenalDoseGuide();
  });

  btnWtIbw?.addEventListener('click', () => {
    state.currentDoseWeightChoice = 'ibw';
    renderRenalDoseGuide();
  });

  filterChips.forEach(chip => {
    chip.addEventListener('click', () => {
      filterChips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      state.currentDoseFilter = chip.dataset.cat || 'all';
      renderRenalDoseGuide();
    });
  });

  // ปุ่มสลับรายการผลแล็บ Quick Chips ใน Modal
  document.querySelectorAll('#labChipGroup .btn-toggle-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      const labKey = btn.dataset.lab;
      if (labKey) openLabHistory(labKey);
    });
  });

  // ปุ่ม ดูกราฟแล็บ ที่ส่วนหัวแจ้งเตือนผลแล็บ
  document.getElementById('btnLabTrendHeader')?.addEventListener('click', () => {
    openGeneralLabHistory();
  });

  // ปุ่มย่อ/ขยายกราฟแนวโน้มใน Modal
  const btnToggleChart = document.getElementById('btnToggleChart');
  const chartBody = document.getElementById('histChartBody');
  btnToggleChart?.addEventListener('click', () => {
    state.isHistoryChartVisible = !state.isHistoryChartVisible;
    if (chartBody) {
      chartBody.style.display = state.isHistoryChartVisible ? 'block' : 'none';
    }
    btnToggleChart.textContent = state.isHistoryChartVisible ? '📉 ซ่อนกราฟ' : '📈 แสดงกราฟ';
  });
}

function switchModalTab(tabKey) {
  state.currentActiveModalTab = tabKey;
  const tab1 = document.getElementById('tabHist1');
  const tab2 = document.getElementById('tabHist2');
  const wrapTable = document.getElementById('wrapHistTable');
  const wrapDose = document.getElementById('wrapRenalDose');
  const statsBar = document.getElementById('histStatsBar');
  const btnLoadMore = document.getElementById('btnHistLoadMore');
  const wrapLoadMore = document.getElementById('wrapTableLoadMore');

  if (tabKey === 'dose') {
    tab1?.classList.remove('active');
    tab2?.classList.add('active');
    if (wrapTable) wrapTable.style.display = 'none';
    if (wrapDose) wrapDose.style.display = 'flex';
    if (statsBar) statsBar.style.display = 'none';
    if (wrapLoadMore) wrapLoadMore.style.display = 'none';
    if (btnLoadMore) btnLoadMore.style.display = 'none';
    const chartCard = document.getElementById('histChartCard');
    if (chartCard) chartCard.style.display = 'none';
    renderRenalDoseGuide(state.currentCrcl, state.currentEgfr);
  } else if (tabKey === 'trend') {
    tab2?.classList.remove('active');
    tab1?.classList.add('active');
    if (wrapTable) wrapTable.style.display = 'block';
    if (wrapDose) wrapDose.style.display = 'none';
    if (btnLoadMore) btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
    state.currentHistoryType = 'renal';
    fetchAndRenderHistory('renal', state.currentHistoryLimit);
  } else if (tabKey === 'bw') {
    tab1?.classList.remove('active');
    tab2?.classList.add('active');
    if (wrapTable) wrapTable.style.display = 'block';
    if (wrapDose) wrapDose.style.display = 'none';
    if (btnLoadMore) btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
    state.currentHistoryType = 'bw';
    fetchAndRenderHistory('bw', state.currentHistoryLimit);
  } else if (tabKey === 'bp') {
    tab2?.classList.remove('active');
    tab1?.classList.add('active');
    if (wrapTable) wrapTable.style.display = 'block';
    if (wrapDose) wrapDose.style.display = 'none';
    if (btnLoadMore) btnLoadMore.textContent = 'ดูประวัติเพิ่มเติม';
    state.currentHistoryType = 'bp';
    fetchAndRenderHistory('bp', state.currentHistoryLimit);
  }
}

// ─── เรนเดอร์ตารางแนวทางการปรับขนาดยาตาม CrCl ───
function renderRenalDoseGuide(crcl = null, egfr = null) {
  const container = document.getElementById('renalDoseList');
  const bannerDesc = document.getElementById('renalDoseBannerDesc');
  if (!container) return;

  // 1. ตรวจสอบน้ำหนักที่เลือกตาม Toggle (abw / adjbw / ibw)
  let weightUsed = state.currentPtActualWeight;
  let weightName = 'Actual BW';

  if (state.currentDoseWeightChoice === 'adjbw') {
    weightUsed = state.currentPtAdjBw || state.currentPtActualWeight;
    weightName = 'AdjBW';
  } else if (state.currentDoseWeightChoice === 'ibw') {
    weightUsed = state.currentPtIbw || state.currentPtActualWeight;
    weightName = 'IBW';
  } else {
    weightUsed = state.currentPtActualWeight;
    weightName = 'Actual BW';
  }

  // อัปเดตปุ่ม Toggle น้ำหนักคำนวณ Cockcroft-Gault ให้สั้นกระชับ ไม่ล้นจอ
  const btnAbw = document.getElementById('btnWeightAbw');
  const btnAdjbw = document.getElementById('btnWeightAdjbw');
  const btnIbw = document.getElementById('btnWeightIbw');

  const abwTxt = state.currentPtActualWeight > 0 ? `น้ำหนักจริง(${state.currentPtActualWeight.toFixed(1)} kg)` : 'น้ำหนักจริง(ABW)';
  const adjTxt = 'ปรับลด(AdjBW)';
  const ibwTxt = state.currentPtIbw ? `อุดมคติ(${state.currentPtIbw.toFixed(1)} kg)` : 'อุดมคติ(IBW)';

  if (btnAbw) {
    btnAbw.textContent = abwTxt;
    btnAbw.classList.toggle('active', state.currentDoseWeightChoice === 'abw');
  }
  if (btnAdjbw) {
    btnAdjbw.textContent = adjTxt;
    btnAdjbw.classList.toggle('active', state.currentDoseWeightChoice === 'adjbw');
  }
  if (btnIbw) {
    btnIbw.textContent = ibwTxt;
    btnIbw.classList.toggle('active', state.currentDoseWeightChoice === 'ibw');
  }

  // แสดงคำเตือนถ้าผู้ป่วยอ้วน (>120% IBW) และกำลังใช้น้ำหนักจริง Actual BW
  const obeseAlert = document.getElementById('doseObeseAlert');
  if (obeseAlert) {
    if (state.isPatientObese && state.currentDoseWeightChoice === 'abw') {
      obeseAlert.style.display = 'block';
    } else {
      obeseAlert.style.display = 'none';
    }
  }

  // คำนวณ CrCl แบบไดนามิกตามน้ำหนักที่เลือก
  const age = parseInt(state.currentPatientData?.age_y) || parseInt(state.currentPatientData?.age) || 50;
  const isFemale = (state.currentPatientData?.sex === '2' || state.currentPatientData?.sex === 'หญิง');
  let dynamicCrcl = null;

  if (state.currentScr && state.currentScr > 0 && weightUsed > 0 && age > 0) {
    dynamicCrcl = ((140 - age) * weightUsed) / (72 * state.currentScr);
    if (isFemale) dynamicCrcl *= 0.85;
  } else if (crcl !== null && !isNaN(crcl)) {
    dynamicCrcl = parseFloat(crcl);
  } else if (state.currentCrcl !== null) {
    dynamicCrcl = state.currentCrcl;
  }

  const validCrcl = (dynamicCrcl !== null && !isNaN(dynamicCrcl)) ? parseFloat(dynamicCrcl) : ((state.currentEgfr !== null && !isNaN(state.currentEgfr)) ? parseFloat(state.currentEgfr) : 100);
  const crclDisplay = (dynamicCrcl !== null && !isNaN(dynamicCrcl)) ? Math.round(dynamicCrcl) : '-';
  const egfrDisplay = (state.currentEgfr !== null && !isNaN(state.currentEgfr)) ? Math.round(state.currentEgfr) : '-';
  const scrDisplay = (state.currentScr !== null && !isNaN(state.currentScr)) ? state.currentScr + ' mg/dL' : '-';

  if (bannerDesc) {
    const wtLabel = `${weightName} (${weightUsed > 0 ? weightUsed.toFixed(1) + ' kg' : '-'})`;
    bannerDesc.textContent = `CrCl: ${crclDisplay} mL/min (Cockcroft-Gault, ใช้น้ำหนัก ${wtLabel}) · eGFR: ${egfrDisplay} mL/min/1.73m² (สูตร CKD-EPI) · Serum Cr: ${scrDisplay}`;
  }

  // ค้นหายาของผู้ป่วยที่ตรงกับตารางปรับยา
  const matchedPrescriptions = [];
  RENAL_DOSE_GUIDELINES.forEach(guide => {
    const foundMed = (state.currentPatientMeds || []).find(m => guide.matchRegex.test(m.name || ''));
    if (foundMed) {
      matchedPrescriptions.push({ guide, med: foundMed });
    }
  });

  // กรองตามหมวดหมู่หรือสถานะที่ต้องปรับยา
  const filtered = RENAL_DOSE_GUIDELINES.filter(item => {
    const evalResult = item.evaluate(validCrcl);
    const isPrescribed = matchedPrescriptions.some(m => m.guide.id === item.id);

    if (state.currentDoseFilter === 'action_required') {
      return evalResult.status === 'contraindicated' || evalResult.status === 'reduce' || isPrescribed;
    }
    if (state.currentDoseFilter === 'patient_meds') {
      return isPrescribed;
    }
    if (state.currentDoseFilter === 'all') return true;
    return item.category === state.currentDoseFilter;
  });

  if (filtered.length === 0) {
    if (state.currentDoseFilter === 'action_required') {
      container.innerHTML = `
        <div style="text-align: center; padding: 28px 18px; color: #065f46; background: #ecfdf5; border: 1.5px solid #a7f3d0; border-radius: 12px; margin-top: 8px;">
          <div style="font-size: 28px; margin-bottom: 6px;">🟢</div>
          <b style="font-size: 15px; color: #047857;">ไม่พบยาที่ต้องปรับลดขนาดหรือมีข้อห้ามใช้ในระดับ CrCl ปัจจุบัน</b>
          <p style="font-size: 12.5px; color: #065f46; margin-top: 6px; line-height: 1.5;">
            ผู้ป่วยมีค่าไต CrCl <b>${crclDisplay} mL/min</b> อยู่ในระดับปลอดภัย สามารถใช้ขนาดยาปกติได้ หรือกดเลือกแท็บ <b>"แสดงทั้งหมด"</b> เพื่อดูสารานุกรมขนาดยาทั้งหมด
          </p>
        </div>
      `;
    } else if (state.currentDoseFilter === 'patient_meds') {
      container.innerHTML = `
        <div style="text-align: center; padding: 28px 18px; color: #475569; background: #f8fafc; border: 1.5px dashed #cbd5e1; border-radius: 12px; margin-top: 8px;">
          <div style="font-size: 26px; margin-bottom: 6px;">💊</div>
          <b style="font-size: 14px; color: #334155;">ยังไม่พบยาในใบสั่งยาเคสนี้ที่ตรงกับตารางยาปรับตามค่าไต</b>
          <p style="font-size: 12px; color: #64748b; margin-top: 6px;">
            หากแพทย์กำลังจะสั่งจ่ายยาใหม่ สามารถเลือกดูคำแนะนำตามหมวดหมู่ยาด้านบนได้ทันที
          </p>
        </div>
      `;
    } else {
      container.innerHTML = '<div style="text-align: center; padding: 24px; color: #94a3b8; font-size: 13px;">ไม่พบรายการยาในหมวดหมู่นี้</div>';
    }
    return;
  }

  // จัดเรียง: นำยาที่ผู้ป่วยกำลังได้รับจริงมาไว้บนสุด
  filtered.sort((a, b) => {
    const aPrescribed = matchedPrescriptions.some(m => m.guide.id === a.id);
    const bPrescribed = matchedPrescriptions.some(m => m.guide.id === b.id);
    if (aPrescribed && !bPrescribed) return -1;
    if (!aPrescribed && bPrescribed) return 1;
    return 0;
  });

  container.innerHTML = filtered.map(item => {
    const evalResult = item.evaluate(validCrcl);
    const isPrescribed = matchedPrescriptions.some(m => m.guide.id === item.id);
    const prescribedMed = matchedPrescriptions.find(m => m.guide.id === item.id)?.med;

    let cardClass = 'card-standard';
    let badgeClass = 'badge-standard';
    if (evalResult.status === 'contraindicated') {
      cardClass = 'card-contraindicated';
      badgeClass = 'badge-contraindicated';
    } else if (evalResult.status === 'reduce') {
      cardClass = 'card-reduce';
      badgeClass = 'badge-reduce';
    }

    return `
      <div class="renal-drug-card ${cardClass} ${isPrescribed ? 'patient-prescribed' : ''}">
        <div class="drug-card-header">
          <div class="drug-name-group">
            <span class="drug-name">${escapeHtml(item.name)}</span>
            <span class="drug-category-tag">${escapeHtml(item.catName)}</span>
            ${isPrescribed ? `<span class="badge-prescribed-now">⚠️ ผู้ป่วยกำลังได้รับยานี้ (${escapeHtml(prescribedMed.name || '')})</span>` : ''}
          </div>
          <span class="drug-action-badge ${badgeClass}">${evalResult.badgeText}</span>
        </div>
        <div class="drug-recommendation">${escapeHtml(evalResult.recommendation)}</div>
        <div class="drug-caution">💡 ข้อควรระวัง: ${escapeHtml(evalResult.caution)}</div>
      </div>
    `;
  }).join('');
}


function openGeneralLabHistory() {
  if (!state.currentHn) {
    showAppNotice('กรุณาเลือกหรือรอโหลดข้อมูลผู้ป่วยจาก HOSxP ก่อน', 'warning');
    return;
  }
  // ถ้าใน Visit ปัจจุบันมีผลแล็บ ให้เปิดตัวแรก หรือถ้าไม่มีให้เปิด CBC เป็นค่าเริ่มต้น
  const labs = state.currentPatientData?.labs || [];
  let targetLab = 'cbc';
  if (labs.length > 0 && labs[0].item_name) {
    targetLab = labs[0].item_name;
  }
  openLabHistory(targetLab);
};



export {
  openHistoryModal, closeHistoryModal, loadMoreHistory, openLabHistory, openGeneralLabHistory,
  fetchAndRenderHistory, setupModalTabsAndDoseFilter, switchModalTab, renderRenalDoseGuide
};
