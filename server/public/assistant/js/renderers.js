// server/public/assistant/js/renderers.js — Clinical Sidebar UI Renderers & Drug/Herb Rules
import { state } from './state.js';
import { evaluateLabResult } from './clinical-data.js';
import {
  escapeHtml, showPatientAlertToast, highlightDayChip, updatePillCalculation
} from './ui-utils.js';

// ─── 4. Render ข้อมูลสู่หน้าจอ Sidebar ───
function renderAssistant(d, isChanged = false) {
  const patient = d.patient || {};
  const visit = d.visit || {};
  const screening = d.screening || {};
  const appt = visit.appointment || d.appointment || {};
  const diag = d.diagnoses || [];
  const meds = d.medications || [];

  // เลื่อนหน้าต่างระบบขึ้นด้านบนสุดเสมอเมื่อเลือกคนไข้ใหม่
  const bodyEl = document.querySelector('.assistant-body');
  if (bodyEl) {
    bodyEl.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // รวมรายการ Lab จาก nested structure ให้เป็น flat array พร้อมข้อมูลค่าปกติและการประเมิน
  const labs = [];
  (d.labResults || []).forEach(group => {
    if (Array.isArray(group.items)) {
      group.items.forEach(it => {
        labs.push({
          item_code: it.code || it.lab_items_code,
          item_name: it.name || it.item_name || '',
          result: it.result || '',
          unit: it.unit || '',
          abnormal: !!(it.abnormal || it.abnormal_result === 'Y'),
          critical: !!(it.critical || it.critical_result === 'Y'),
          normal_value: it.normal_value || it.lab_items_normal_value || it.lab_items_normal_value_ref || '',
          range_min: it.range_min,
          range_max: it.range_max,
          form_name: group.form_name || 'Lab'
        });
      });
    } else if (group.item_name || group.name) {
      labs.push({
        item_code: group.code || group.lab_items_code,
        item_name: group.item_name || group.name,
        result: group.result || '',
        unit: group.unit || '',
        abnormal: !!(group.abnormal || group.abnormal_result === 'Y'),
        critical: !!(group.critical || group.critical_result === 'Y'),
        normal_value: group.normal_value || '',
        range_min: group.range_min,
        range_max: group.range_max,
        form_name: group.form_name || 'Lab'
      });
    }
  });

  // บันทึกสถานะผู้ป่วยลง Global State
  state.currentPatientData = { ...d, labs };
  state.currentPatientMeds = meds || [];
  if (patient.hn) state.currentHn = patient.hn;
  state.currentPatientName = patient.name || '';
  state.currentPatientAge = patient.age || null;
  state.currentPatientSex = patient.sex || null;

  document.getElementById('patientName').textContent = patient.name || 'ไม่ระบุชื่อ';
  
  // เปลี่ยน queue-badge เป็น HN Badge
  const hnBadge = document.getElementById('patientHnBadge');
  if (hnBadge) hnBadge.textContent = patient.hn ? `HN ${patient.hn}` : 'HN -';

  // main_dep เป็น pill ไว้ด้านขวา (เน้นแสดงแผนกหลัก ovst.main_dep ก่อน)
  const depPill = document.getElementById('patientDepPill');
  const depName = visit.main_dep_name || visit.ovst_main_dep_name || visit.dep_name || visit.cur_dep_name || 'ห้องตรวจ';
  if (depPill) depPill.textContent = depName;

  document.getElementById('patientAge').textContent = `อายุ: ${patient.age_text || (patient.age ? patient.age + ' ปี' : '-')}`;

  document.getElementById('patientVn').textContent = visit.vn || state.currentVn;
  const vnDtEl = document.getElementById('patientVnDatetime');
  if (vnDtEl) {
    if (visit.vstdate) {
      const dThai = visit.vstdate_thai_short || (typeof thaiDateShort === 'function' ? thaiDateShort(visit.vstdate) : (visit.vstdate_thai || visit.vstdate));
      const tText = visit.vsttime_short ? `${visit.vsttime_short} น.` : (visit.vsttime ? `${String(visit.vsttime).slice(0, 5)} น.` : '');
      vnDtEl.textContent = [dThai, tText].filter(Boolean).join(' ');
      vnDtEl.style.display = 'inline-block';
    } else {
      vnDtEl.textContent = '';
      vnDtEl.style.display = 'none';
    }
  }

  // แสดง Chief Complaint (CC / อาการสำคัญที่มาตรวจ)
  const ccRow = document.getElementById('patientCcRow');
  const ccVal = document.getElementById('patientCcVal');
  const ccText = (screening.cc || '').trim();
  if (ccRow && ccVal) {
    if (ccText) {
      ccRow.style.display = 'flex';
      ccVal.textContent = ccText;
    } else {
      ccRow.style.display = 'none';
    }
  }

  // แสดงประวัติแพ้ยาให้เห็นก่อนข้อมูลสุขภาพส่วนอื่น
  const allergyBanner = document.getElementById('allergyBanner');
  const allergyStatusLabel = document.getElementById('allergyStatusLabel');
  const allergyDetail = document.getElementById('allergyDetail');
  if (allergyBanner && allergyStatusLabel && allergyDetail) {
    allergyBanner.hidden = false;
    const allergyStatus = d.allergyStatus || 'unknown';
    allergyBanner.classList.remove('allergy-recorded', 'allergy-none', 'allergy-unknown');
    if (allergyStatus === 'recorded') {
      allergyBanner.classList.add('allergy-recorded');
      allergyStatusLabel.textContent = 'พบประวัติ';
      allergyDetail.textContent = d.allergyText || patient.drugallergy || 'พบประวัติแพ้ยา โปรดตรวจสอบรายละเอียดในเวชระเบียน';
    } else if (allergyStatus === 'none') {
      allergyBanner.classList.add('allergy-none');
      allergyStatusLabel.textContent = 'ไม่ทราบประวัติการแพ้';
      const detailText = String(d.allergyText || screening.found_allergy || '').trim();
      if (!detailText || /^(n|no|none|u|unknown|-)$/i.test(detailText)) {
        allergyDetail.textContent = 'ไม่พบประวัติการแพ้ยาในระบบ (โปรดยืนยันกับผู้ป่วยก่อนสั่งยา)';
      } else {
        allergyDetail.textContent = detailText;
      }
    } else {
      allergyBanner.classList.add('allergy-unknown');
      allergyStatusLabel.textContent = 'ยังไม่ทราบ';
      allergyDetail.textContent = 'ไม่พบข้อมูลประวัติแพ้ยาในช่องที่เชื่อมต่อ (ข้อมูลไม่ครบไม่ได้แปลว่าไม่มีประวัติแพ้ยา)';
    }
  }

  // แสดงการแจ้งเตือนกลับมาตรวจซ้ำที่ห้องฉุกเฉิน (ER Revisit ภายใน 48 ชม.)
  const erBanner = document.getElementById('erRevisitBanner');
  const erHoursBadge = document.getElementById('erHoursBadge');
  const erDetail = document.getElementById('erRevisitDetail');
  if (erBanner && erHoursBadge && erDetail) {
    if (d.erRevisit48h && d.erRevisit48h.hasRevisit) {
      const er = d.erRevisit48h;
      erBanner.style.display = 'block';
      const badgeText = er.intervalText ? `กลับมาใน ${er.intervalText}` : `${er.hoursAgo} ชม. ที่แล้ว`;
      erHoursBadge.textContent = badgeText;
      let infoText = `🗓️ <b>วันที่:</b> ${escapeHtml(er.vstdate_thai || er.vstdate)} (${escapeHtml(er.vsttime)} น.) · <b>แผนก:</b> ${escapeHtml(er.department)}`;
      if (er.cc) infoText += `<br>💬 <b>อาการที่มา ER:</b> ${escapeHtml(er.cc)}`;
      if (er.diag) infoText += `<br>🩺 <b>วินิจฉัย ER:</b> ${escapeHtml(er.diag)}`;
      if (er.doctor) infoText += ` <span style="color:#64748b">(${escapeHtml(er.doctor)})</span>`;
      erDetail.innerHTML = infoText;
    } else {
      erBanner.style.display = 'none';
    }
  }

  // 4. แสดงการแจ้งเตือน Sepsis / qSOFA
  const sepsisBanner = document.getElementById('sepsisBanner');
  const sepsisBadge = document.getElementById('sepsisBadge');
  const sepsisTitle = document.getElementById('sepsisTitle');
  const sepsisMessage = document.getElementById('sepsisMessage');
  const sepsisCriteria = document.getElementById('sepsisCriteria');
  const sepsisGuidance = document.getElementById('sepsisGuidance');
  if (sepsisBanner && sepsisBadge && sepsisTitle && sepsisMessage && sepsisCriteria && sepsisGuidance) {
    if (d.sepsisAlert && d.sepsisAlert.hasAlert) {
      const sa = d.sepsisAlert;
      sepsisBanner.style.display = 'block';
      sepsisBanner.className = 'clinical-alert-banner sepsis-banner ' + sa.severity;
      sepsisBadge.textContent = 'qSOFA ' + sa.qsofaScore + '/3';
      sepsisTitle.textContent = String(sa.title || '').replace(/^⚠️\s*/, '');
      sepsisMessage.textContent = sa.message;
      
      const c = sa.criteria || {};
      const v = sa.vitals || {};
      sepsisCriteria.innerHTML = 
        '<span class="alert-pill ' + (c.rr?.met ? 'met' : 'normal') + '">🫁 RR: <b>' + escapeHtml(c.rr?.val || '-') + '</b> ' + (c.rr?.met ? '⚠️' : '') + '</span>' +
        '<span class="alert-pill ' + (c.bps?.met ? 'met' : 'normal') + '">🩸 SBP: <b>' + escapeHtml(c.bps?.val || '-') + '</b> ' + (c.bps?.met ? '⚠️' : '') + '</span>' +
        '<span class="alert-pill ' + (c.ams?.met ? 'met' : 'normal') + '">🧠 สติ: <b>' + escapeHtml(c.ams?.val || '-') + '</b> ' + (c.ams?.met ? '⚠️' : '') + '</span>' +
        (v.temp && v.temp !== '-' ? '<span class="alert-pill normal">🌡️ T: ' + escapeHtml(v.temp) + '</span>' : '') +
        (v.pulse && v.pulse !== '-' ? '<span class="alert-pill normal">💓 P: ' + escapeHtml(v.pulse) + '</span>' : '');
      sepsisGuidance.innerHTML = '💡 <b>ข้อแนะนำทางคลินิก:</b> ' + escapeHtml(sa.guidance);
    } else {
      sepsisBanner.style.display = 'none';
    }
  }

  // 5. แสดงการแจ้งเตือนเฝ้าระวังไข้เลือดออก (Dengue)
  const dengueBanner = document.getElementById('dengueBanner');
  const dengueBadge = document.getElementById('dengueBadge');
  const dengueTitle = document.getElementById('dengueTitle');
  const dengueMessage = document.getElementById('dengueMessage');
  const dengueMetrics = document.getElementById('dengueMetrics');
  const dengueGuidance = document.getElementById('dengueGuidance');
  if (dengueBanner && dengueBadge && dengueTitle && dengueMessage && dengueMetrics && dengueGuidance) {
    if (d.dengueAlert && d.dengueAlert.hasAlert) {
      const da = d.dengueAlert;
      dengueBanner.style.display = 'block';
      dengueBanner.className = 'clinical-alert-banner dengue-banner ' + da.severity;
      dengueBadge.textContent = da.severity === 'critical' ? 'วิกฤต (Critical)' : 'เฝ้าระวัง (Warning)';
      dengueTitle.textContent = da.title;
      dengueMessage.textContent = da.message;
      
      dengueMetrics.innerHTML = 
        '<span class="alert-pill ' + (da.isHemoconcentration ? 'met' : 'normal') + '">🩸 Hct: <b>' + escapeHtml(da.currHct) + '</b> ' + (da.hctRisePct ? '(' + escapeHtml(da.hctRisePct) + ')' : '') + '</span>' +
        '<span class="alert-pill ' + (da.severity === 'critical' ? 'met' : 'normal') + '">🩹 เกล็ดเลือด: <b>' + escapeHtml(da.currPlt) + '</b></span>' +
        (da.baselineHct && da.baselineHct !== 'ไม่พบประวัติเดิม' ? '<span class="alert-pill normal">📊 Baseline Hct: ' + escapeHtml(da.baselineHct) + '</span>' : '');
      dengueGuidance.innerHTML = '💡 <b>ข้อแนะนำทางคลินิก:</b> ' + escapeHtml(da.guidance);
    } else {
      dengueBanner.style.display = 'none';
    }
  }

  // 1. แสดงการแจ้งเตือนเพิ่งจำหน่ายจากผู้ป่วยใน (IPD Readmission ภายใน 28 วัน)
  const readmBanner = document.getElementById('readmissionBanner');
  const readmBadge = document.getElementById('readmissionDaysBadge');
  const readmDetail = document.getElementById('readmissionDetail');
  if (readmBanner && readmBadge && readmDetail) {
    if (d.readmission28d && d.readmission28d.hasReadmission) {
      const r = d.readmission28d;
      readmBanner.style.display = 'block';
      readmBadge.textContent = `${r.daysAgo} วันที่แล้ว`;
      let infoText = `🗓️ <b>Discharge:</b> ${escapeHtml(r.dchdate_thai || r.dchdate)} (${escapeHtml(r.dchtime)} น.) · <b>ตึก:</b> ${escapeHtml(r.ward)}`;
      if (r.diag) infoText += `<br>🩺 <b>วินิจฉัยก่อนจำหน่าย:</b> ${escapeHtml(r.diag)}`;
      if (r.doctor) infoText += ` <span style="color:#64748b">(แพทย์: ${escapeHtml(r.doctor)})</span>`;
      readmDetail.innerHTML = infoText;
    } else {
      readmBanner.style.display = 'none';
    }
  }

  // 2. แสดงการแจ้งเตือนสิ่งที่ควรติดตามในโรคเรื้อรัง (Chronic Care Gap)
  const gapBanner = document.getElementById('careGapBanner');
  const gapCountBadge = document.getElementById('careGapCountBadge');
  const gapList = document.getElementById('careGapList');
  if (gapBanner && gapCountBadge && gapList) {
    if (d.careGap && d.careGap.hasGap && Array.isArray(d.careGap.gaps) && d.careGap.gaps.length > 0) {
      gapBanner.style.display = 'block';
      gapCountBadge.textContent = `${d.careGap.gaps.length} รายการ`;
      gapList.innerHTML = d.careGap.gaps.map(g => `
        <div class="care-gap-item">
          <div class="care-gap-item-left">
            <span class="care-gap-tag">${escapeHtml(g.label)}</span>
            <div class="care-gap-text">
              <b>${escapeHtml(g.reason)}</b>
              ${g.lastDate ? `<br><small style="color:#92400e;">ตรวจล่าสุด: ${escapeHtml(g.lastDate)} (ผล: <b>${escapeHtml(g.lastValue)}</b>)</small>` : ''}
            </div>
          </div>
          <button type="button" class="btn-gap-chart" onclick="openLabHistory('${escapeHtml(g.type)}')" title="คลิกเพื่อดูกราฟแนวโน้ม ${escapeHtml(g.label)}">
            📈 ดูกราฟ
          </button>
        </div>
      `).join('');
    } else {
      gapBanner.style.display = 'none';
    }
  }

  // 3. แสดงรายการยาเดิมที่ได้รับตามกรอบวันที่ตั้งค่าใน Setup (ค่าเริ่มต้น 30 วัน)
  const recentMedsDays = Math.min(Math.max(Math.round(Number(d.recentMedsDays) || 30), 7), 365);
  const secDrugsTitle = document.getElementById('secDrugsTitle');
  if (secDrugsTitle) secDrugsTitle.textContent = `ความปลอดภัยด้านยา & ยาเดิม ${recentMedsDays} วัน`;
  const recentMedsTitleText = document.getElementById('recentMedsTitleText');
  if (recentMedsTitleText) recentMedsTitleText.textContent = `💊 ยาเดิมที่ได้รับในรอบ ${recentMedsDays} วัน`;
  const drugSectionEmptyEl = document.getElementById('drugSectionEmpty');
  if (drugSectionEmptyEl) {
    drugSectionEmptyEl.textContent = `ไม่มีข้อควรระวังด้านยา และไม่พบประวัติรับยาในรอบ ${recentMedsDays} วัน`;
  }
  const recentMedsCard = document.getElementById('recentMedsCard');
  const recentMedsCount = document.getElementById('recentMedsCount');
  const recentMedsList = document.getElementById('recentMedsList');
  const recentMedsBody = document.getElementById('recentMedsBody');
  const recentMedsArrow = document.getElementById('recentMedsArrow');
  if (recentMedsCard && recentMedsCount && recentMedsList) {
    const list = d.recentMeds30d || [];
    if (list.length > 0) {
      recentMedsCard.style.display = 'block';
      if (recentMedsBody) recentMedsBody.style.display = 'block';
      recentMedsArrow?.classList.add('open');
      recentMedsCount.textContent = list.length;
      recentMedsList.innerHTML = list.map(m => `
        <div class="recent-med-item">
          <div class="recent-med-top">
            <span class="recent-med-name">${escapeHtml(m.name)} ${escapeHtml(m.strength || '')} <small style="color:#0f766e; font-weight:700;">x ${m.qty} ${escapeHtml(m.units || '')}</small></span>
            <span class="recent-med-time">${escapeHtml(m.vstdate_thai)} (${m.daysAgo} วันที่แล้ว)</span>
          </div>
          <div class="recent-med-usage">วิธีใช้: ${escapeHtml(m.usage)}</div>
        </div>
      `).join('');
    } else {
      recentMedsCard.style.display = 'none';
    }
  }

  // แถบน้ำหนัก ส่วนสูง และ BMI (vitals-strip)
  const bwVal = parseFloat(screening.bw);
  const htVal = parseFloat(screening.height);
  const bmiVal = parseFloat(screening.bmi);
  const elBw = document.getElementById('valBw');
  const elHt = document.getElementById('valHeight');
  const elBmi = document.getElementById('valBmi');
  if (elBw) elBw.textContent = (!isNaN(bwVal) && bwVal > 0) ? bwVal.toFixed(1) : '-';
  if (elHt) elHt.textContent = (!isNaN(htVal) && htVal > 0) ? Math.round(htVal) : '-';
  if (elBmi) elBmi.textContent = (!isNaN(bmiVal) && bmiVal > 0) ? bmiVal.toFixed(1) : '-';

  // คำนวณไต & สัญญาณชีพ
  const renalData = renderRenalAndVitals(patient, screening, labs);
  state.currentEgfr = renalData.egfr;
  state.currentCrcl = renalData.crcl;
  state.currentScr = renalData.cr;

  // ผลแล็บผิดปกติ (ส่งกลุ่มใบสั่งตรวจ d.labResults เพื่อจัดกลุ่มย่อ/ขยาย)
  const labAlertCount = renderLabAlerts(d.labResults || [], labs);

  // คำเตือนยา & เสนอยาสมุนไพร (ส่ง renalData เพื่อให้เกณฑ์ eGFR/Cr ตรงกับ Toast & Card 100%)
  const herbAlertData = renderDrugAndHerbs(patient, screening, labs, diag, meds, visit, d.recentMeds30d || [], renalData);

  // วันนัด & คำนวณจำนวนเม็ดยา
  renderAppointmentAndCalc(appt);

  // 🔔 แสดง Alert Toast ทุกครั้งที่มีการเปลี่ยนผู้ป่วย / สลับ VN
  showPatientAlertToast({
    patient,
    visit,
    screening,
    renal: renalData,
    labCount: labAlertCount,
    herb: herbAlertData
  });
}

// ─── 4.1 ฟังก์ชันคำนวณไต & สัญญาณชีพ ───
function renderRenalAndVitals(patient, screening, labs) {
  // 1. Serum Creatinine
  let cr = null;
  const crLab = labs.find(l => /creatinine|cr\b/i.test(l.item_name || ''));
  if (crLab && !isNaN(parseFloat(crLab.result))) {
    cr = parseFloat(crLab.result);
  } else if (screening.cr && !isNaN(parseFloat(screening.cr)) && parseFloat(screening.cr) > 0) {
    cr = parseFloat(screening.cr);
  }

  // 2. Blood Pressure
  const bps = parseInt(screening.bps) || null;
  const bpd = parseInt(screening.bpd) || null;
  const bpEl = document.getElementById('valBp');
  const bpBox = document.getElementById('boxBp');
  const bpStatus = document.getElementById('valBpStatus');
  let isHighBp = false;

  if (bps && bpd) {
    bpEl.textContent = `${bps}/${bpd}`;
    if (bps >= 140 || bpd >= 90) {
      bpBox.className = 'metric-box clickable-metric stage-warn';
      bpStatus.textContent = '⚠️ ความดันโลหิตสูง';
      isHighBp = true;
    } else {
      bpBox.className = 'metric-box clickable-metric stage-good';
      bpStatus.textContent = `ปกติ (ชีพจร: ${screening.pulse || '-'} bpm)`;
    }
  } else {
    bpEl.textContent = '-/-';
    bpBox.className = 'metric-box clickable-metric';
    bpStatus.textContent = 'รอวัดความดัน';
  }

  // 3. eGFR (CKD-EPI)
  let egfr = null;
  const egfrLab = labs.find(l => /egfr/i.test(l.item_name || ''));
  if (egfrLab && !isNaN(parseFloat(egfrLab.result))) {
    egfr = parseFloat(egfrLab.result);
  } else if (screening.egfr && !isNaN(parseFloat(screening.egfr)) && parseFloat(screening.egfr) > 0) {
    egfr = parseFloat(screening.egfr);
  }

  const age = parseInt(patient.age_y) || parseInt(patient.age) || 50;
  const isFemale = (patient.sex === '2' || patient.sex === 'หญิง');
  state.currentPtActualWeight = parseFloat(screening.bw) || parseFloat(screening.weight) || 0;
  state.currentPtHeight = parseFloat(screening.height) || 0;
  state.currentPtIbw = null;
  state.currentPtAdjBw = null;
  state.isPatientObese = false;

  if (state.currentPtHeight > 0) {
    const heightInches = state.currentPtHeight / 2.54;
    if (heightInches > 60) {
      state.currentPtIbw = isFemale ? (45.5 + 2.3 * (heightInches - 60)) : (50.0 + 2.3 * (heightInches - 60));
    } else {
      state.currentPtIbw = isFemale ? 45.5 : 50.0;
    }

    if (state.currentPtActualWeight > 0 && state.currentPtIbw > 0) {
      if (state.currentPtActualWeight > 1.2 * state.currentPtIbw) {
        state.isPatientObese = true;
        state.currentPtAdjBw = state.currentPtIbw + 0.4 * (state.currentPtActualWeight - state.currentPtIbw);
      }
    }
  }

  // ถ้าไม่มี eGFR จากแล็บแต่มี Cr ให้คำนวณสูตร CKD-EPI 2021 (Race-free equation)
  if (!egfr && cr && cr > 0) {
    const k = isFemale ? 0.7 : 0.9;
    const a = isFemale ? -0.241 : -0.302;
    egfr = 142 * Math.pow(Math.min(cr / k, 1), a) * Math.pow(Math.max(cr / k, 1), -1.200) * Math.pow(0.9938, age) * (isFemale ? 1.012 : 1.0);
    egfr = Math.round(egfr * 10) / 10;
  }

  const egfrEl = document.getElementById('valEgfr');
  const egfrBox = document.getElementById('boxEgfr');
  const ckdEl = document.getElementById('valCkdStage');
  let ckdStageText = 'ไม่มีผล Cr';

  // ค่าเริ่มต้นบน Dashboard ใช้ค่า eGFR ล่าสุดจากแล็บ HOSxP (ตรงกับหน้าประวัติ) และคำนวณ CKD-EPI 2021 เมื่อไม่มีผลแล็บ
  if (egfr && egfr > 0) {
    const rounded = Math.round(egfr);
    const stageFromVal = (v) => (v >= 90 ? 1 : v >= 60 ? 2 : v >= 45 ? 3.1 : v >= 30 ? 3.2 : v >= 15 ? 4 : 5);
    const crossesCutoff = stageFromVal(rounded) !== stageFromVal(egfr);
    egfrEl.textContent = crossesCutoff ? egfr.toFixed(1) : String(rounded);
    if (egfr >= 90) {
      ckdStageText = '🟢 Stage 1';
      egfrBox.className = 'metric-box clickable-metric stage-good';
    } else if (egfr >= 60) {
      ckdStageText = '🟡 Stage 2';
      egfrBox.className = 'metric-box clickable-metric stage-good';
    } else if (egfr >= 45) {
      ckdStageText = '🟠 Stage 3a';
      egfrBox.className = 'metric-box clickable-metric stage-warn';
    } else if (egfr >= 30) {
      ckdStageText = '🟠 Stage 3b';
      egfrBox.className = 'metric-box clickable-metric stage-warn';
    } else if (egfr >= 15) {
      ckdStageText = '🔴 Stage 4';
      egfrBox.className = 'metric-box clickable-metric stage-danger';
    } else {
      ckdStageText = '🔴 Stage 5';
      egfrBox.className = 'metric-box clickable-metric stage-danger';
    }
    ckdEl.textContent = ckdStageText;
    const alt2021 = parseFloat(screening.egfr_ckd_epi_2021);
    const dateSuffix = screening.egfr_date_thai ? ` (${screening.egfr_date_thai})` : '';
    if (screening.egfr_source === 'hosxp_lab') {
      const diffNote = (!Number.isNaN(alt2021) && alt2021 > 0 && Math.abs(alt2021 - egfr) >= 0.2)
        ? ` · เทียบสูตร CKD-EPI 2021 = ${alt2021.toFixed(1)}`
        : '';
      egfrBox.title = `ค่า eGFR จากแล็บ HOSxP ล่าสุด: ${egfr.toFixed(1)}${dateSuffix}${diffNote} (คลิกดูประวัติ หรือสลับเกณฑ์ KDIGO ในป๊อปอัป)`;
    } else {
      egfrBox.title = `คำนวณด้วยสูตร CKD-EPI 2021 จาก Cr ล่าสุด${dateSuffix} (คลิกดูประวัติ หรือสลับเกณฑ์ KDIGO ในป๊อปอัป)`;
    }
  } else {
    egfrEl.textContent = '-';
    egfrBox.className = 'metric-box clickable-metric';
    ckdEl.textContent = 'ไม่มีผล Cr';
  }

  // 4. CrCl (Cockcroft-Gault) — ใช้ค่าจากแล็บ HOSxP ล่าสุดก่อน เพื่อให้ตรงกับ Modal ประวัติ
  let crcl = null;
  if (screening.crcl && !isNaN(parseFloat(screening.crcl)) && parseFloat(screening.crcl) > 0) {
    crcl = parseFloat(screening.crcl);
  } else if (cr && cr > 0 && state.currentPtActualWeight > 0 && age > 0) {
    crcl = ((140 - age) * state.currentPtActualWeight) / (72 * cr);
    if (isFemale) crcl *= 0.85;
  }

  const crclEl = document.getElementById('valCrcl');
  const crclBox = document.getElementById('boxCrcl');
  const scrEl = document.getElementById('valScr');
  if (crcl && crcl > 0) {
    crclEl.textContent = Math.round(crcl);
    scrEl.textContent = cr ? `Cr: ${cr} mg/dL` : 'Cr: -';
    if (crclBox) {
      const altCrcl = parseFloat(screening.crcl_calculated);
      if (screening.crcl_source === 'hosxp_lab') {
        const diffNote = (!Number.isNaN(altCrcl) && altCrcl > 0 && Math.abs(altCrcl - crcl) >= 0.3)
          ? ` · เทียบ Cockcroft-Gault จากนน.วันนี้ = ${altCrcl.toFixed(1)}`
          : '';
        crclBox.title = `ค่า CrCl จากแล็บ HOSxP ล่าสุด: ${crcl.toFixed(1)}${diffNote} (คลิกดูประวัติและปรับขนาดยา)`;
      } else {
        crclBox.title = 'คำนวณด้วยสูตร Cockcroft-Gault จากน้ำหนักจริง (คลิกดูประวัติและปรับขนาดยา)';
      }
    }
  } else {
    crclEl.textContent = '-';
    scrEl.textContent = cr ? `Cr: ${cr} mg/dL` : 'Cr: -';
  }

  // 5. FBS / HbA1c
  const fbsLab = labs.find(l => /fbs|glucose/i.test(l.item_name || ''));
  const hba1cLab = labs.find(l => /hba1c/i.test(l.item_name || ''));
  const fbsVal = fbsLab ? fbsLab.result : (screening.fbs && parseFloat(screening.fbs) > 0 ? screening.fbs : '-');
  document.getElementById('valFbs').textContent = fbsVal;
  document.getElementById('valHba1c').textContent = hba1cLab ? `HbA1c: ${hba1cLab.result}%` : 'HbA1c: -';

  return {
    cr,
    egfr: egfr ? Math.round(egfr) : null,
    crcl: crcl ? Math.round(crcl) : null,
    ckdStageText,
    bps,
    bpd,
    isHighBp
  };
}

// ─── 4.2 ผลตรวจแล็บทุกรายการแบบย่อ/ขยายตามใบสั่งตรวจ (ไฮไลท์สีผิดปกติ/เฝ้าระวัง + ขอบกระพริบเมื่อวิกฤต) ───
function renderSingleLabItem(l) {
  let rowClass = 'lab-normal';
  let flagHtml = '<span class="lab-flag normal">ปกติ</span>';

  if (l.eval.isCritical) {
    rowClass = 'lab-critical';
    flagHtml = '<span class="lab-flag critical">🚨 วิกฤต</span>';
  } else if (l.eval.isAbnormal && l.eval.direction === 'high') {
    rowClass = 'lab-abnormal lab-high';
    flagHtml = '<span class="lab-flag high">🔺 สูง</span>';
  } else if (l.eval.isAbnormal && l.eval.direction === 'low') {
    rowClass = 'lab-abnormal lab-low';
    flagHtml = '<span class="lab-flag low">🔻 ต่ำ</span>';
  } else if (l.eval.isAbnormal) {
    rowClass = 'lab-abnormal lab-abnormal-text';
    flagHtml = '<span class="lab-flag abnormal">⚠️ ผิดปกติ</span>';
  } else if (l.eval.isWatch) {
    rowClass = 'lab-watch';
    flagHtml = '<span class="lab-flag watch">👀 เฝ้าระวัง</span>';
  }

  const normHtml = l.eval.normalValue ? ('<span class="lab-normal-ref">(ปกติ: ' + escapeHtml(l.eval.normalValue) + ')</span>') : '';

  return (
    '<div class="lab-item ' + rowClass + ' clickable-lab" onclick="openLabHistory(\'' + escapeHtml(l.item_name || '') + '\')" title="คลิกดูแนวโน้มผลแล็บ ' + escapeHtml(l.item_name || '') + ' ย้อนหลัง 10 ครั้ง">' +
      '<span class="lab-name">' + escapeHtml(l.item_name || 'Lab') + normHtml + '</span>' +
      '<div class="lab-vals">' +
        '<span class="lab-val">' + escapeHtml(l.result) + ' ' + escapeHtml(l.unit || '') + '</span>' +
        flagHtml +
      '</div>' +
    '</div>'
  );
}

function toggleLabOrder(idx) {
  const card = document.getElementById('labOrderCard_' + idx);
  if (!card) return;
  const body = card.querySelector('.lab-order-body');
  const chevron = card.querySelector('.lab-order-chevron');
  const isOpen = card.classList.contains('open');
  if (isOpen) {
    card.classList.remove('open');
    if (body) body.style.display = 'none';
    if (chevron) chevron.textContent = '▶';
  } else {
    card.classList.add('open');
    if (body) body.style.display = 'block';
    if (chevron) chevron.textContent = '▼';
  }
};

function toggleAllLabOrders() {
  const cards = document.querySelectorAll('.lab-order-card');
  if (cards.length === 0) return;
  const anyClosed = Array.from(cards).some(c => !c.classList.contains('open'));
  const btn = document.getElementById('btnToggleAllLabs');
  cards.forEach((c, idx) => {
    const body = c.querySelector('.lab-order-body');
    const chevron = c.querySelector('.lab-order-chevron');
    if (anyClosed) {
      c.classList.add('open');
      if (body) body.style.display = 'block';
      if (chevron) chevron.textContent = '▼';
    } else {
      if (idx === 0) {
        c.classList.add('open');
        if (body) body.style.display = 'block';
        if (chevron) chevron.textContent = '▼';
      } else {
        c.classList.remove('open');
        if (body) body.style.display = 'none';
        if (chevron) chevron.textContent = '▶';
      }
    }
  });
  if (btn) {
    btn.textContent = anyClosed ? '📂' : '📁';
  }
};

function renderLabAlerts(labGroups, flatLabs) {
  const container = document.getElementById('labAlertList');
  const badge = document.getElementById('labCountBadge');
  const btnToggleAll = document.getElementById('btnToggleAllLabs');

  const groups = Array.isArray(labGroups) && labGroups.length > 0 ? labGroups : [{
    form_name: 'ผลตรวจทางห้องปฏิบัติการ',
    items: flatLabs || []
  }];

  const orderCards = [];
  let totalItemCount = 0;
  let totalAbnormalCount = 0;
  let totalCritCount = 0;
  let totalWatchCount = 0;

  const labPriority = (l) => {
    if (l.eval.isCritical) return 0;
    if (l.eval.isAbnormal) return 1;
    if (l.eval.isWatch) return 2;
    return 3;
  };

  groups.forEach((group, groupIdx) => {
    const formName = group.form_name || 'ใบสั่งตรวจแล็บ';
    const dateText = group.order_date_thai || group.order_date || '';
    const timeText = group.order_time ? (group.order_time + ' น.') : '';
    const items = (group.items || []).filter(it => String(it.result || '').trim() !== '').map(it => ({
      item_code: it.code || it.lab_items_code,
      item_name: it.name || it.item_name || '',
      result: it.result || '',
      unit: it.unit || '',
      abnormal: !!(it.abnormal || it.abnormal_result === 'Y'),
      critical: !!(it.critical || it.critical_result === 'Y'),
      normal_value: it.normal_value || it.lab_items_normal_value || it.lab_items_normal_value_ref || '',
      range_min: it.range_min,
      range_max: it.range_max,
      form_name: formName
    })).map(l => ({ ...l, eval: evaluateLabResult(l) }));

    if (items.length > 0) {
      items.sort((a, b) => labPriority(a) - labPriority(b));
      const critCount = items.filter(l => l.eval.isCritical).length;
      const abnormalOnlyCount = items.filter(l => l.eval.isAbnormal && !l.eval.isCritical).length;
      const watchCount = items.filter(l => l.eval.isWatch).length;
      totalItemCount += items.length;
      totalCritCount += critCount;
      totalAbnormalCount += (critCount + abnormalOnlyCount);
      totalWatchCount += watchCount;

      orderCards.push({
        idx: orderCards.length,
        orderNumber: group.lab_order_number || groupIdx,
        formName: formName,
        dateText: dateText,
        timeText: timeText,
        critCount: critCount,
        abnormalOnlyCount: abnormalOnlyCount,
        watchCount: watchCount,
        allItems: items,
        isExpanded: (orderCards.length === 0 || critCount > 0 || abnormalOnlyCount > 0)
      });
    }
  });

  if (badge) {
    if (totalItemCount === 0) {
      badge.textContent = '0';
      badge.style.background = '#64748b';
    } else if (totalCritCount > 0) {
      badge.textContent = `วิกฤต ${totalCritCount} · ผิดปกติ ${totalAbnormalCount}/${totalItemCount}`;
      badge.style.background = '#dc2626';
    } else if (totalAbnormalCount > 0) {
      badge.textContent = `ผิดปกติ ${totalAbnormalCount}/${totalItemCount}`;
      badge.style.background = '#ea580c';
    } else if (totalWatchCount > 0) {
      badge.textContent = `เฝ้าระวัง ${totalWatchCount}/${totalItemCount}`;
      badge.style.background = '#ca8a04';
    } else {
      badge.textContent = `${totalItemCount} ปกติ`;
      badge.style.background = '#059669';
    }
  }

  if (totalItemCount === 0 || orderCards.length === 0) {
    if (btnToggleAll) btnToggleAll.style.display = 'none';
    container.innerHTML =
      '<div class="empty-state" style="padding: 10px 12px; text-align: center;">' +
        '<div>ยังไม่มีผลแล็บใน Visit นี้</div>' +
        '<button type="button" class="btn-open-lab-trend-empty" onclick="openGeneralLabHistory()" title="คลิกเพื่อดูกราฟแลป">📈 ดูกราฟแลป</button>' +
      '</div>';
    return 0;
  }

  if (btnToggleAll) {
    btnToggleAll.style.display = orderCards.length > 1 ? 'inline-flex' : 'none';
    const anyClosed = orderCards.some(c => !c.isExpanded);
    btnToggleAll.textContent = anyClosed ? '📁' : '📂';
  }

  container.innerHTML = orderCards.map(card => {
    return (
      '<div class="lab-order-card ' + (card.isExpanded ? 'open' : '') + (card.critCount > 0 ? ' has-critical' : '') + '" id="labOrderCard_' + card.idx + '">' +
        '<div class="lab-order-header" onclick="toggleLabOrder(' + card.idx + ')" title="คลิกเพื่อย่อ/ขยายใบสั่งตรวจนี้">' +
          '<div class="lab-order-header-left">' +
            '<span class="lab-order-chevron">' + (card.isExpanded ? '▼' : '▶') + '</span>' +
            '<span class="lab-order-icon">📋</span>' +
            '<span class="lab-order-name">' + escapeHtml(card.formName) + '</span>' +
            (card.dateText ? ('<span class="lab-order-time">' + escapeHtml(card.dateText) + (card.timeText ? (' (' + escapeHtml(card.timeText) + ')') : '') + '</span>') : '') +
          '</div>' +
          '<div class="lab-order-header-right">' +
            (card.critCount > 0 ? ('<span class="lab-pill-crit">🚨 วิกฤต ' + card.critCount + '</span>') : '') +
            (card.abnormalOnlyCount > 0 ? ('<span class="lab-pill-warn">⚠️ ผิดปกติ ' + card.abnormalOnlyCount + '</span>') : '') +
            (card.watchCount > 0 ? ('<span class="lab-pill-watch">👀 เฝ้าระวัง ' + card.watchCount + '</span>') : '') +
            '<span class="lab-pill-count">' + card.allItems.length + ' รายการ</span>' +
          '</div>' +
        '</div>' +
        '<div class="lab-order-body" style="display: ' + (card.isExpanded ? 'block' : 'none') + ';">' +
          '<div class="lab-items-list">' +
            card.allItems.map(renderSingleLabItem).join('') +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }).join('');

  return totalAbnormalCount;
}

// ─── 4.3 คำเตือนยา & เสนอยาสมุนไพรทางเลือก (โมเดล รพ.บ้านด่านลานหอย) ───
function renderDrugAndHerbs(patient, screening, labs, diag, meds, visit, recentMeds = [], renalOverride = null) {
  const drugAlertBox = document.getElementById('boxDrugAlert');
  const drugTitle = document.getElementById('drugAlertTitle');
  const drugDesc = document.getElementById('drugAlertDesc');
  const herbContainer = document.getElementById('herbSuggestionsList');
  const peBox = document.getElementById('pePreviewBox');
  const peTextarea = document.getElementById('peTextarea');
  const realtimeTag = document.getElementById('herbRealtimeTag');

  // ตรวจ eGFR / Cr / Potassium (ใช้ค่าคำนวณ CKD-EPI จาก renderRenalAndVitals เป็นหลัก ไม่ปล่อยหลุดเป็น null เมื่อ screening.egfr ว่าง!)
  let egfr = parseFloat(renalOverride?.egfr ?? state.currentEgfr ?? screening.egfr) || null;
  let cr = parseFloat(renalOverride?.cr ?? state.currentScr ?? screening.cr) || null;
  const crLab = labs.find(l => /creatinine|\bcr\b/i.test(l.item_name || ''));
  if (crLab) {
    const labCr = parseFloat(crLab.result);
    if (!Number.isNaN(labCr) && labCr > 0) cr = labCr;
  }

  const kLab = labs.find(l => (/potassium|^k\b/i.test(l.item_name || '') && !/gap/i.test(l.item_name || '')));
  const kVal = kLab ? parseFloat(kLab.result) : null;

  const astLab = labs.find(l => /sgot|ast\b/i.test(l.item_name || ''));
  const altLab = labs.find(l => /sgpt|alt\b/i.test(l.item_name || ''));
  const astVal = astLab ? parseFloat(astLab.result) : 0;
  const altVal = altLab ? parseFloat(altLab.result) : 0;

  const curMeds = Array.isArray(meds) ? meds : [];
  const past30Meds = Array.isArray(recentMeds) && recentMeds.length ? recentMeds : (state.currentPatientData?.recentMeds30d || []);

  const criticalAlerts = [];
  const warningAlerts = [];
  const infoAlerts = [];

  const isOnWarfarin = !!(
    visit?.is_on_warfarin ||
    patient.warfarin === 'Y' ||
    curMeds.some(m => /warfarin/i.test(m.name || '')) ||
    past30Meds.some(m => /warfarin/i.test(m.name || ''))
  );

  // 1. Renal Dose Adjustment & Safety Rules
  // 1.1 Metformin
  const curMetformin = curMeds.find(m => /metformin|glucophage/i.test(m.name || ''));
  if (curMetformin) {
    if (egfr !== null && egfr > 0 && egfr < 30) {
      criticalAlerts.push({
        tag: 'ห้ามใช้ (eGFR < 30)',
        drug: curMetformin.name,
        text: `ผู้ป่วยมี eGFR ${Math.round(egfr)} mL/min เสี่ยงต่อภาวะ Lactic Acidosis รุนแรงถึงแก่ชีวิต <b>ห้ามใช้ Metformin</b> (ควรหยุดยาทันที)`
      });
    } else if (egfr !== null && egfr >= 30 && egfr < 45) {
      warningAlerts.push({
        tag: 'ปรับลดขนาด (eGFR 30-44)',
        drug: curMetformin.name,
        text: `ผู้ป่วยมี eGFR ${Math.round(egfr)} mL/min แนะนำปรับลดขนาดยาสูงสุดไม่เกิน <b>1,000 mg/วัน</b> (500 mg วันละ 2 ครั้ง) และติดตามค่าไตอย่างใกล้ชิด`
      });
    }
  } else if (egfr !== null && egfr > 0 && egfr < 45) {
    if (egfr < 30) {
      warningAlerts.push({
        tag: 'ข้อห้ามใช้ Metformin',
        drug: 'Metformin',
        text: `ผู้ป่วยมี eGFR ${Math.round(egfr)} mL/min (CKD Stage 4-5) <b>ห้ามเริ่มยา Metformin</b> เสี่ยงต่อ Lactic Acidosis`
      });
    } else {
      warningAlerts.push({
        tag: 'ปรับลดขนาดหากสั่งใช้',
        drug: 'Metformin',
        text: `ผู้ป่วยมี eGFR ${Math.round(egfr)} mL/min หากจำเป็นต้องใช้ ควรจำกัดขนาดยาไม่เกิน 1,000 mg/วัน`
      });
    }
  }

  // 1.2 NSAIDs
  const curNsaids = curMeds.filter(m => /ibuprofen|naproxen|diclofenac|meloxicam|celecoxib|piroxicam|mefenamic|indomethacin/i.test(m.name || ''));
  if (curNsaids.length > 0) {
    curNsaids.forEach(m => {
      if ((egfr !== null && egfr > 0 && egfr < 30) || (cr !== null && cr >= 2.0)) {
        criticalAlerts.push({
          tag: 'ห้ามใช้ (ไตเสื่อมรุนแรง)',
          drug: m.name,
          text: `ผู้ป่วยมี eGFR ${egfr ? Math.round(egfr) : '-'} mL/min / Cr ${cr || '-'} mg/dL เสี่ยงภาวะไตวายเฉียบพลัน (AKI) รุนแรง <b>หลีกเลี่ยง NSAIDs เด็ดขาด</b> (แนะนำ Paracetamol หรือยาทาภายนอก)`
        });
      } else if (egfr !== null && egfr >= 30 && egfr < 60) {
        warningAlerts.push({
          tag: 'เฝ้าระวังไต (eGFR 30-59)',
          drug: m.name,
          text: `ผู้ป่วยมี eGFR ${Math.round(egfr)} mL/min ควรหลีกเลี่ยงการใช้ต่อเนื่อง หากจำเป็นควรใช้ขนาดยาต่ำสุดและระยะเวลาสั้นที่สุด (ไม่เกิน 3-5 วัน)`
        });
      }
    });

    if (curNsaids.length >= 2) {
      warningAlerts.push({
        tag: 'NSAIDs ซ้ำซ้อน 2 ขนาน',
        drug: curNsaids.map(m => m.name).join(' + '),
        text: `สั่งใช้ยาแก้ปวดกลุ่ม NSAIDs พร้อมกัน 2 ตัว เพิ่มความเสี่ยงต่อแผลในทางเดินอาหาร เลือดออก และไตวายเฉียบพลัน`
      });
    }
  } else if ((egfr !== null && egfr > 0 && egfr < 60) || (cr !== null && cr > 1.3)) {
    warningAlerts.push({
      tag: 'ระวังกลุ่มยา NSAIDs',
      drug: 'NSAIDs Precautions',
      text: `ผู้ป่วยมีภาวะการทำงานของไตลดลง (eGFR ${egfr ? Math.round(egfr) : '-'} / Cr ${cr || '-'}): ควรหลีกเลี่ยงการสั่งยาแก้ปวดกลุ่ม NSAIDs`
    });
  }

  // 1.3 Colchicine
  const curColchicine = curMeds.find(m => /colchicine/i.test(m.name || ''));
  if (curColchicine && egfr !== null && egfr > 0 && egfr < 30) {
    warningAlerts.push({
      tag: 'ปรับลดขนาด (eGFR < 30)',
      drug: curColchicine.name,
      text: `ผู้ป่วยมี eGFR ${Math.round(egfr)} mL/min ขนาดยาสูงสุดไม่เกิน <b>0.5 mg วันเว้นวัน</b> (หรือ 0.3 mg/วัน) เพื่อหลีกเลี่ยง Neuromyopathy และความเป็นพิษสะสม`
    });
  }

  // 1.4 Allopurinol
  const curAllopurinol = curMeds.find(m => /allopurinol/i.test(m.name || ''));
  if (curAllopurinol && egfr !== null && egfr > 0 && egfr < 30) {
    warningAlerts.push({
      tag: 'ปรับลดขนาด (eGFR < 30)',
      drug: curAllopurinol.name,
      text: `ผู้ป่วยมี eGFR ${Math.round(egfr)} mL/min แนะนำเริ่มที่ <b>50-100 mg/วัน</b> เพื่อลดความเสี่ยงการเกิด Allopurinol Hypersensitivity Syndrome (AHS)`
    });
  }

  // 1.5 Spironolactone
  const curSpironolactone = curMeds.find(m => /spironolactone|aldactone/i.test(m.name || ''));
  if (curSpironolactone) {
    if ((egfr !== null && egfr > 0 && egfr < 30) || (kVal !== null && kVal >= 5.0)) {
      criticalAlerts.push({
        tag: 'ห้ามใช้ (เสี่ยง K สูงวิกฤต)',
        drug: curSpironolactone.name,
        text: `ผู้ป่วยมี eGFR ${egfr ? Math.round(egfr) : '-'} mL/min / Potassium ${kVal || '-'} mEq/L เสี่ยงต่อภาวะ <b>Severe Hyperkalemia</b> ที่เป็นอันตรายต่อชีวิต <b>ห้ามใช้ Spironolactone</b>`
      });
    }
  }

  // 2. Severe Drug-Drug Interactions (DDI)
  // 2.1 Warfarin + NSAIDs / Tramadol
  if (isOnWarfarin) {
    const curBleedRisk = curMeds.filter(m => /ibuprofen|naproxen|diclofenac|meloxicam|celecoxib|piroxicam|mefenamic|indomethacin|tramadol/i.test(m.name || ''));
    if (curBleedRisk.length > 0) {
      curBleedRisk.forEach(m => {
        criticalAlerts.push({
          tag: 'อันตรกิริยารุนแรง (Warfarin + NSAID/Tramadol)',
          drug: `Warfarin + ${m.name}`,
          text: `สั่งใช้ <b>${escapeHtml(m.name)}</b> ร่วมกับ <b>WARFARIN</b> เสี่ยงเกิด <b>เลือดออกทางเดินอาหารรุนแรง (Major GI Bleeding)</b> และรบกวนการเกาะกลุ่มของเกล็ดเลือด`
        });
      });
    } else {
      infoAlerts.push({
        tag: 'ผู้ป่วยได้รับ WARFARIN',
        drug: 'Warfarin Precautions',
        text: `ระวังการสั่งยาที่มีอันตรกิริยา เช่น NSAIDs, Tramadol, Fluoroquinolones, Macrolides, Azoles`
      });
    }
  }

  // 2.2 Dual RAAS Blockade (ACEI + ARB)
  const aceiList = curMeds.filter(m => /enalapril|lisinopril|ramipril|captopril/i.test(m.name || ''));
  const arbList = curMeds.filter(m => /losartan|valsartan|candesartan|telmisartan|irbesartan/i.test(m.name || ''));
  if (aceiList.length > 0 && arbList.length > 0) {
    criticalAlerts.push({
      tag: 'ห้ามสั่งคู่กัน (Dual RAAS Blockade)',
      drug: `${aceiList[0].name} + ${arbList[0].name}`,
      text: `สั่งใช้ <b>ACEI (${escapeHtml(aceiList[0].name)})</b> ร่วมกับ <b>ARB (${escapeHtml(arbList[0].name)})</b> พร้อมกัน เพิ่มความเสี่ยง Hyperkalemia, ความดันโลหิตตก และไตวายเฉียบพลัน โดยไม่มีประโยชน์เสริม`
    });
  }

  // 3. Therapeutic Duplication (แจ้งเตือนเฉพาะยาที่เพิ่งรับไปไม่เกิน 20 วัน เพื่อไม่ให้เตือนรบกวนเมื่อตั้งกรอบติดตาม 60–365 วัน)
  const dupWindowDays = Math.min(Math.max(Number(state.currentPatientData?.recentMedsDays) || 30, 7), 20);
  if (curMeds.length > 0 && past30Meds.length > 0) {
    curMeds.forEach(curr => {
      const cName = (curr.name || '').trim().toLowerCase();
      const match = past30Meds.find(prev => {
        if (curr.icode && prev.icode && String(curr.icode) === String(prev.icode)) return true;
        const pName = (prev.name || '').trim().toLowerCase();
        const cBase = cName.split(/\s|\(|\*/)[0];
        const pBase = pName.split(/\s|\(|\*/)[0];
        return cBase.length >= 4 && cBase === pBase;
      });

      if (match && match.daysAgo <= dupWindowDays) {
        warningAlerts.push({
          tag: `ยาซ้ำซ้อน ${dupWindowDays} วัน`,
          drug: `${curr.name} ${curr.strength || ''}`,
          text: `เพิ่งได้รับไปเมื่อ <b>${escapeHtml(match.vstdate_thai)} (${match.daysAgo} วันที่แล้ว)</b> จำนวน <b>${match.qty} ${escapeHtml(match.units || 'เม็ด')}</b> อาจมียาเดิมเหลืออยู่ โปรดตรวจสอบก่อนสั่งซ้ำ`
        });
      }
    });
  }

  // Render alerts into Box
  const allAlerts = [...criticalAlerts, ...warningAlerts, ...infoAlerts];
  if (allAlerts.length > 0) {
    drugAlertBox.style.display = 'flex';
    const alertIconEl = drugAlertBox.querySelector('.alert-icon');
    if (criticalAlerts.length > 0) {
      drugAlertBox.className = 'alert-box alert-danger';
      if (alertIconEl) alertIconEl.textContent = '🚨';
      drugTitle.textContent = 'แจ้งเตือนความปลอดภัยด้านยาวิกฤต (Critical Drug Alerts)';
    } else if (warningAlerts.length > 0) {
      drugAlertBox.className = 'alert-box alert-warning';
      if (alertIconEl) alertIconEl.textContent = '⚠️';
      drugTitle.textContent = 'ข้อควรระวังเรื่องยา & ปรับขนาดยา (Drug Safety & Renal Dosing)';
    } else {
      drugAlertBox.className = 'alert-box alert-warning';
      if (alertIconEl) alertIconEl.textContent = 'ℹ️';
      drugTitle.textContent = 'ข้อมูลความปลอดภัยด้านยา (Medication Precautions)';
    }

    drugDesc.innerHTML = `
      <div class="drug-alert-list">
        ${allAlerts.map(a => `
          <div class="drug-alert-item ${a.tag.includes('ห้ามใช้') || a.tag.includes('วิกฤต') || a.tag.includes('รุนแรง') || a.tag.includes('ห้ามสั่ง') ? 'drug-alert-danger' : (a.tag.includes('WARFARIN') ? 'drug-alert-info' : 'drug-alert-warn')}">
            <div class="drug-alert-badge-row">
              <span class="drug-badge">${escapeHtml(a.tag)}</span>
              <b class="drug-name-head">${escapeHtml(a.drug)}</b>
            </div>
            <div class="drug-desc-text">${a.text}</div>
          </div>
        `).join('')}
      </div>
    `;
  } else {
    drugAlertBox.style.display = 'none';
  }

  const drugSectionEmpty = document.getElementById('drugSectionEmpty');
  if (drugSectionEmpty) {
    drugSectionEmpty.style.display = (allAlerts.length === 0 && past30Meds.length === 0) ? 'block' : 'none';
  }

  // ══════════════════════════════════════════════════════════════════
  // ─── กฎความปลอดภัยเข้มงวด: ตรวจสอบภาวะเสี่ยงต่อการใช้สมุนไพร ───
  // (หากผู้ป่วยมีภาวะเสี่ยง ระบบจะงดแนะนำยาสมุนไพรทุกชนิดทันที)
  // ══════════════════════════════════════════════════════════════════
  const riskReasons = [];

  // 1. ผู้ป่วยได้รับยา Warfarin หรือ ยาต้านการแข็งตัวของเลือดอื่นๆ
  if (isOnWarfarin) {
    riskReasons.push('ได้รับยาวาร์ฟาริน (WARFARIN): เสี่ยงต่อการเกิดอันตรกิริยาระหว่างยา (Drug Interaction) และภาวะเลือดออก');
  } else {
    const hasAnticoag = (meds || []).some(m => /warfarin|rivaroxaban|apixaban|dabigatran|plavix|clopidogrel/i.test(m.name || ''));
    if (hasAnticoag) {
      riskReasons.push('ได้รับยาต้านการแข็งตัวของเลือด/เกล็ดเลือด: เสี่ยงต่อภาวะเลือดออกง่าย');
    }
  }

  // 2. ผู้ป่วยมีภาวะไตวายรุนแรง Stage 4-5 (eGFR < 30 หรือ Cr >= 2.0 mg/dL)
  if (egfr && egfr > 0 && egfr < 30) {
    riskReasons.push(`ภาวะไตวายรุนแรง Stage 4-5 (eGFR ${Math.round(egfr)} mL/min): ไตไม่สามารถกำจัดสารสำคัญและเมทาบอไลต์ของสมุนไพรได้อย่างปลอดภัย`);
  } else if (cr && cr >= 2.0) {
    riskReasons.push(`Serum Creatinine สูงวิกฤต (${cr} mg/dL): เสี่ยงต่อการเกิดพิษต่อเนื้อเยื่อไต (Nephrotoxicity)`);
  }

  // 3. การทำงานของตับผิดปกติรุนแรง (AST หรือ ALT > 100 U/L)
  if (astVal > 100 || altVal > 100) {
    riskReasons.push(`เอนไซม์ตับสูงผิดปกติ (AST ${astVal || '-'} / ALT ${altVal || '-'} U/L): ตับบกพร่อง ไม่ควรรับสมุนไพรที่ต้องผ่านการขับทางตับ`);
  }

  // 4. ผู้ป่วยตั้งครรภ์
  const isPregnant = (patient.pregnancy === 'Y' || screening.pregnancy === 'Y' || /pregnant|ตั้งครรภ์/i.test(screening.cc || ''));
  if (isPregnant) {
    riskReasons.push('ผู้ป่วยตั้งครรภ์ (Pregnancy): ห้ามใช้สมุนไพรที่มีฤทธิ์บีบมดลูกหรือส่งผลต่อทารกในครรภ์');
  }

  // 5. ภาวะติดเชื้อรุนแรง / Sepsis (qSOFA Alert) — ห้ามแนะนำสมุนไพรในภาวะฉุกเฉิน/เสี่ยง AKI
  const activeSepsisAlert = state.currentPatientData?.sepsisAlert;
  if (activeSepsisAlert && activeSepsisAlert.hasAlert) {
    riskReasons.push(`เฝ้าระวังภาวะติดเชื้อในกระแสเลือด/Sepsis (qSOFA ${activeSepsisAlert.qsofaScore || 0}/3): งดแนะนำยาสมุนไพรและควรรักษาภาวะติดเชื้อตาม Sepsis Protocol โดยด่วน`);
  }

  // 6. ภาวะไข้เลือดออก (Dengue Alert) — เสี่ยงเกล็ดเลือดต่ำและเลือดออก
  const activeDengueAlert = state.currentPatientData?.dengueAlert;
  if (activeDengueAlert && activeDengueAlert.hasAlert) {
    riskReasons.push('เฝ้าระวังไข้เลือดออก (Dengue): งดแนะนำยาสมุนไพรรับประทานเนื่องจากเสี่ยงกระทบตับ เกล็ดเลือด และภาวะเลือดออก');
  }

  const hasHerbalRisk = (riskReasons.length > 0);

  if (hasHerbalRisk) {
    if (realtimeTag) {
      realtimeTag.textContent = '';
      realtimeTag.setAttribute('data-tooltip', '🛡️ งดแนะนำสมุนไพรในเคสนี้ (ตรวจพบภาวะเสี่ยง)');
      realtimeTag.style.backgroundColor = '#ef4444';
      realtimeTag.style.animation = 'none';
      realtimeTag.style.boxShadow = '0 0 0 2px #fecaca';
    }

    herbContainer.innerHTML = `
      <div style="padding: 12px 14px; background: #fff5f5; border: 1.5px solid #fca5a5; border-radius: 10px; color: #991b1b; font-size: 12.5px; line-height: 1.5;">
        <div style="display: flex; align-items: center; gap: 6px; font-weight: 700; margin-bottom: 4px;">
          <span style="font-size: 16px;">🛡️</span>
          <span>งดแนะนำยาสมุนไพรในผู้ป่วยรายนี้ (ตรวจพบภาวะเสี่ยง)</span>
        </div>
        <div style="font-size: 11.5px; color: #7f1d1d; padding-left: 22px;">
          ${riskReasons.map(r => `• ${escapeHtml(r)}`).join('<br>')}
        </div>
      </div>
    `;

    if (peBox) {
      const aiPeBtn = document.getElementById('btnAiSuggestPe');
      const aiAvailable = Boolean(aiPeBtn && !aiPeBtn.hidden);
      if (peTextarea && peTextarea.dataset.aiGenerated !== 'true') peTextarea.value = '';
      peBox.style.display = (aiAvailable || peTextarea?.dataset.aiGenerated === 'true') ? 'block' : 'none';
    }

    return {
      isOnWarfarin,
      hasHerbalRisk: true,
      riskReasons,
      herbs: [],
      instruments: []
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // ─── วิเคราะห์กลุ่มอาการตามวินิจฉัย Realtime (โมเดล รพ.บ้านด่านลานหอย) ───
  // ══════════════════════════════════════════════════════════════════
  const diagText = diag.map(d => `${d.icd10 || ''} ${d.name || ''} ${d.dx_code_note || ''}`).join(' ').toLowerCase();
  const liveText = (state.currentLiveDiag || '').toLowerCase();
  const ccText = (screening.cc || '').toLowerCase();
  const hpiText = (screening.hpi || '').toLowerCase();
  const allClinical = `${liveText} ${diagText} ${ccText} ${hpiText}`;

  if (realtimeTag) {
    realtimeTag.textContent = '';
    realtimeTag.style.backgroundColor = '#10b981';
    realtimeTag.style.animation = 'liveDotPulse 2s infinite cubic-bezier(0.4, 0, 0.6, 1)';
    realtimeTag.style.boxShadow = '0 0 0 0 rgba(16, 185, 129, 0.7)';
    if (state.currentLiveDiag) {
      realtimeTag.setAttribute('data-tooltip', `⚡ ตรวจจับขณะพิมพ์: "${state.currentLiveDiag.slice(0, 30)}"`);
    } else {
      realtimeTag.setAttribute('data-tooltip', 'ตรวจจับวินิจฉัยสด Real-time (ovstdiag)');
    }
  }

  // ฟังก์ชันตรวจสอบความปลอดภัยรายตัวยา (Suppression of Inappropriate/Contraindicated Herbs)
  const isCkdStage3b = Boolean(egfr && egfr >= 30 && egfr < 45);
  const isCkdStage3a = Boolean(egfr && egfr >= 45 && egfr < 60);
  const ORAL_HERB_KEYS = new Set([
    'fah_talai_jone', 'makham_pom', 'prasamaweang',
    'thao_wan_priang', 'sahastara', 'khamin_chan', 'chumhet_thet'
  ]);
  function isHerbSafe(herbKey) {
    const isSevereCkd = (egfr && egfr > 0 && egfr < 30) || (cr && cr >= 2.0);
    const hasHighLiver = astVal > 100 || altVal > 100;
    if (isSevereCkd || hasHighLiver) return false;
    // CKD Stage 3b (eGFR 30-44): งดแนะนำยาสมุนไพรรับประทานทุกชนิด (คงไว้เฉพาะยาทาภายนอก/อุปกรณ์กายภาพที่เหมาะสม)
    if (isCkdStage3b && ORAL_HERB_KEYS.has(herbKey)) return false;
    if (herbKey === 'fah_talai_jone') {
      return !isPregnant && !isOnWarfarin;
    }
    if (herbKey === 'thao_wan_priang') {
      return !isSevereCkd && !isPregnant;
    }
    if (herbKey === 'sahastara') {
      const isHighBpNow = (screening.bps && parseFloat(screening.bps) >= 150) || (screening.bpd && parseFloat(screening.bpd) >= 95);
      const hasHighFever = (screening.temperature && parseFloat(screening.temperature) >= 38.0);
      return !isHighBpNow && !hasHighFever && !isPregnant && !isOnWarfarin;
    }
    if (herbKey === 'khamin_chan') {
      const hasBiliaryObstruction = /\bk8[0-3]\b|cholecyst|gallstone|biliary/i.test(allClinical);
      return !hasBiliaryObstruction && !isPregnant && !isOnWarfarin;
    }
    if (herbKey === 'chumhet_thet') {
      const hasBowelObstruction = /\bk56\b|\bileus\b|bowel\s*obstruct|ลำไส้อุดตัน/i.test(allClinical);
      return !hasBowelObstruction && !isPregnant;
    }
    return true;
  }

  const herbGroups = [];
  let suggestedPe = '';

  // 1. หวัด / เจ็บคอ / ไอ / มีเสมหะ (ใช้ word boundary \b ป้องกัน uri ไปจับ urine/uric/proteinuria/albuminuria!)
  if (/\buri\b|\bcommon\s*cold\b|\bcough\b|\bpharyng\w*\b|\btonsill\w*\b|\bsore\s*throat\b|เป็นหวัด|ไข้หวัด|คัดจมูก|น้ำมูก|เจ็บคอ|เสมหะ|คอแดง|อาการไอ|ไอแห้ง|ไอมีเสมหะ|\bไอ\s|(\bj0[0-6]\b|\br05\b)/i.test(allClinical)) {
    const coldHerbs = [
      {
        key: 'fah_talai_jone',
        name: '🌿 ฟ้าทะลายโจร (Andrographis)',
        sub: 'ดูสรรพคุณ • บัญชียาหลักแห่งชาติ'
      }
    ].filter(h => isHerbSafe(h.key));

    if (coldHerbs.length > 0) {
      herbGroups.push({
        groupTitle: 'หวัด / เจ็บคอ',
        diagTag: 'common cold',
        herbs: coldHerbs
      });
    }

    const coughHerbs = [
      {
        key: 'makham_pom',
        name: '🌿 ยาแก้ไอมะขามป้อม (ยาอม/ยาน้ำ)',
        sub: 'ชุ่มคอ ละลายเสมหะ'
      },
      {
        key: 'prasamaweang',
        name: '🌿 ยาประสะมะแว้ง (ยาอม)',
        sub: 'บรรเทาอาการไอ ขับเสมหะ'
      }
    ].filter(h => isHerbSafe(h.key));

    if (coughHerbs.length > 0) {
      herbGroups.push({
        groupTitle: 'ไอ / มีเสมหะ',
        diagTag: 'common cold',
        herbs: coughHerbs
      });
    }

    suggestedPe = 'HEENT: mild pharyngeal injection, tonsils not enlarged, no tonsillar exudate, no cervical lymphadenopathy\nChest: clear, normal breath sounds, no rhonchi, no wheezing\nHeart: normal S1S2, regular rate and rhythm, no murmur\nAbdomen: soft, not tender, normal bowel sounds';
  }

  // 2. ระบบกระดูกและกล้ามเนื้อ (Musculoskeletal / Pain / LBP / Cervicalgia / Knee OA)
  const isNeckOrHead = /ปวดท้ายทอย|ท้ายทอย|ปวดคอ|ต้นคอ|\bcervical\w*\b|\bneck\b|\bm54\.?2\b|บ่า|สะบัก|\btrapezius\b|tension\s*headache|\bg44\.?2\b/i.test(allClinical);
  // ป้องกันการจับคู่ผิดพลาด เช่น "ปวดหลังเท้า", "ปวดหลังมือ", "ปวดหลังเข่า", "ปวดหลังกิน/ทาน/คลอด/ผ่าตัด"
  // และกันเคสสงสัยกรวยไตอักเสบ/ติดเชื้อทางเดินปัสสาวะ (ปวดบั้นเอว + ไข้สูง/หนาวสั่น/ปัสสาวะแสบขัด)
  const isLikelyUtiOrSystemicFever = /ปัสสาวะแสบขัด|กรวยไต|pyelonephritis|\bn10\b|\bn39\.?0\b|หนาวสั่น|ไข้สูง|\bsepsis\b|\ba41\b/i.test(allClinical);
  const rawLowBack = /ปวดหลัง(?!เท้า|มือ|นิ้ว|ฝ่า|เข่า|น่อง|แขน|ขา|ข้อ|คอ|บ่า|ไหล่|หู|ใบหู|ตา|กระบอกตา|ศีรษะ|หัว|อก|หน้าอก|ลิ้นปี่|ท้อง|กระเพาะ|กิน|ทาน|รับประทาน|อาหาร|ดื่ม|คลอด|ผ่าตัด|ฉีด|ถอนฟัน|ทำแผล|จาก|ปัสสาวะ|ถ่าย|ตื่น)|ปวดบั้นเอว|ปวดเอว|ปวดสะเอว|หลังยอก|เอวยอก|low\s*back|\blbp\b|\blumbar\b|\blumbago\b|\bsciatica\b|\bm54\.?5\b|\bm54\.?4\b|\bm51\b/i.test(allClinical);
  const isLowBack = rawLowBack && !isLikelyUtiOrSystemicFever;
  const isKnee = /เข่า|\bknee\b|osteoarthr|oa\s*knee|\bm17\b/i.test(allClinical);
  const isGeneralPain = /\bpain\b|\bmyalgia\b|ปวดเมื่อย|กล้ามเนื้อ|\bm54\b|\bm79\b/i.test(allClinical);

  if (isNeckOrHead || isLowBack || isKnee || isGeneralPain) {
    const painHerbs = [
      {
        key: 'thao_wan_priang',
        name: '🌿 ยาแคปซูลสารสกัดเถาวัลย์เปรียง',
        sub: 'ลดการใช้ NSAIDs ถนอมไต'
      },
      {
        key: 'sahastara',
        name: '🌿 สหัสธาราแคปซูล (Sahastara)',
        sub: 'ขับลมในเส้น บรรเทาปวดข้อชาปลายมือเท้า'
      }
    ].filter(h => isHerbSafe(h.key));

    let groupTitle = 'ปวดกล้ามเนื้อ / ข้ออักเสบ';
    let diagTag = 'myalgia';
    if (isLowBack) {
      groupTitle = 'ปวดหลัง / กล้ามเนื้อหลังส่วนเอว';
      diagTag = 'myalgia / LBP';
    } else if (isNeckOrHead) {
      groupTitle = 'ปวดคอ / ท้ายทอย / กล้ามเนื้อบ่า';
      diagTag = 'cervical / myalgia';
    } else if (isKnee) {
      groupTitle = 'ปวดเข่า / ข้อเข่าเสื่อม';
      diagTag = 'OA Knee';
    }

    if (painHerbs.length > 0) {
      herbGroups.push({
        groupTitle,
        diagTag,
        herbs: painHerbs
      });
    }

    const physHerbs = [];
    if (isHerbSafe('plai_cream')) {
      physHerbs.push({
        key: 'plai_cream',
        name: '🌿 ครีมไพล / น้ำมันไพล (GPO)',
        sub: 'ทาและถูนวดเบาๆ วันละ 2-3 ครั้ง'
      });
    }

    // 🦺 เสื้อพยุงหลัง (LS Support): แนะนำเฉพาะกรณีปวดหลัง / ปวดเอว / LBP เท่านั้น! ไม่แนะนำในเคสปวดคอ ท้ายทอย หรือปวดเข่า
    if (isLowBack && isHerbSafe('ls_support')) {
      physHerbs.push({
        key: 'ls_support',
        name: '🦺 เสื้อพยุงหลัง (LS Support)',
        sub: 'สปสช. เคลม 1,000 บาท (ต้นทุน 200 กว่าบาท)',
        isInstrument: true
      });
    }

    if (physHerbs.length > 0) {
      herbGroups.push({
        groupTitle: 'ยาทาภายนอก & อุปกรณ์กายภาพบำบัด',
        diagTag: 'physical care',
        herbs: physHerbs
      });
    }

    // เลือกข้อความตรวจร่างกาย (PE) ให้ตรงกับตำแหน่งทางกายวิภาคที่คนไข้มาตรวจจริง
    if (!suggestedPe) {
      if (isNeckOrHead) {
        suggestedPe = 'Neck: mild tenderness at trapezius and suboccipital muscles, no limitation of range of motion, no cervical spine tenderness\nNeurological: motor power grade V both upper extremities, sensation intact, no radiculopathy (Spurling\'s test negative)';
      } else if (isLowBack) {
        suggestedPe = 'Back: mild lumbar paraspinal tenderness, no midline spinous process tenderness, no step-off deformity\nSLRT: negative bilaterally (both legs)\nExtremities: motor power grade V all, normal sensation and deep tendon reflexes (DTR 2+ equal)';
      } else if (isKnee) {
        suggestedPe = 'Knee: mild crepitus on active motion, no joint effusion, no local heat, range of motion within normal limits, McMurray test negative';
      } else {
        suggestedPe = 'Musculoskeletal: generalized muscle tenderness, normal range of motion all extremities, no localized swelling or inflammation, motor power grade V all';
      }
    }
  }

  // 3. แน่นท้อง / ท้องอืด / กรดไหลย้อน (Dyspepsia / GERD)
  if (/\bdyspepsia\b|\bgastritis\b|แน่นท้อง|จุกเสียด|กรดไหลย้อน|\bk29\b|\bk30\b/i.test(allClinical)) {
    const giHerbs = [
      {
        key: 'khamin_chan',
        name: '🌿 แคปซูลขมิ้นชัน (Turmeric)',
        sub: 'ขับลม เคลือบกระเพาะ ทดแทนยาลดกรด'
      }
    ].filter(h => isHerbSafe(h.key));

    if (giHerbs.length > 0) {
      herbGroups.push({
        groupTitle: 'แน่นท้อง / ท้องอืด / กรดไหลย้อน',
        diagTag: 'dyspepsia',
        herbs: giHerbs
      });
    }

    if (!suggestedPe) {
      suggestedPe = 'Abdomen: soft, mild epigastric tenderness, no guarding, no rebound tenderness, liver and spleen not palpable, normal bowel sounds';
    }
  }

  // 4. ท้องผูก (Constipation)
  if (/\bconstipat\w*\b|ท้องผูก|\bk59\.?0\b/i.test(allClinical)) {
    const constipHerbs = [
      {
        key: 'chumhet_thet',
        name: '🌿 ยาชงชุมเห็ดเทศ (Senna alata)',
        sub: 'ยาระบายสมุนไพรอ่อนๆ ชงน้ำดื่มก่อนนอน'
      }
    ].filter(h => isHerbSafe(h.key));

    if (constipHerbs.length > 0) {
      herbGroups.push({
        groupTitle: 'ยาระบายสมุนไพร',
        diagTag: 'constipation',
        herbs: constipHerbs
      });
    }

    if (!suggestedPe) {
      suggestedPe = 'Abdomen: soft, mild tenderness at left lower quadrant (LLQ), no palpable mass, active bowel sounds';
    }
  }

  // กรณีไม่พบอาการเฉพาะ หรือ ยาถูกคัดออกเนื่องจากไม่เหมาะสม:
  // ไม่แสดงสมุนไพรแบบเหมาโหล (Clean Case-Specific Suppression)
  if (herbGroups.length === 0) {
    herbContainer.innerHTML = `
      <div class="empty-state" style="padding: 18px 12px; color: #64748b; font-size: 12.5px; text-align: center;">
        🌿 ไม่พบรายการยาสมุนไพรที่ตรงกับกลุ่มอาการใน Visit นี้ (หรือผู้ป่วยมีข้อห้ามใช้)
      </div>
    `;
    if (peBox) {
      const aiPeBtn = document.getElementById('btnAiSuggestPe');
      const aiAvailable = Boolean(aiPeBtn && !aiPeBtn.hidden);
      if (peTextarea && peTextarea.dataset.aiGenerated !== 'true') peTextarea.value = '';
      peBox.style.display = (aiAvailable || peTextarea?.dataset.aiGenerated === 'true') ? 'block' : 'none';
    }

    return {
      isOnWarfarin: false,
      hasHerbalRisk: false,
      herbs: [],
      instruments: []
    };
  }

  // เรนเดอร์การ์ดกลุ่มสมุนไพรตามโมเดล รพ.บ้านด่านลานหอย (ผ่านการตรวจสอบความปลอดภัย PTC และบัญชียาหลักแห่งชาติ)
  let html = `
    <div style="font-size: 11px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 7px; padding: 4px 8px; margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between;">
      <span>🛡️ ผ่านเกณฑ์ตรวจสอบความปลอดภัย PTC / บัญชียาหลักแห่งชาติ พ.ศ. 2566</span>
      <span style="font-size: 10px; color: #065f46; font-weight: 600;">CDS Guideline</span>
    </div>
  `;
  if (isCkdStage3b) {
    html += `
      <div style="font-size: 11.5px; color: #9a3412; background: #fff7ed; border: 1px solid #fdba74; border-radius: 7px; padding: 6px 9px; margin-bottom: 8px; line-height: 1.45;">
        ⚠️ <b>ไตเสื่อม Stage 3b (eGFR ${Math.round(egfr)} mL/min):</b> งดแนะนำสมุนไพรรับประทานเพื่อถนอมไต (คงเหลือเฉพาะยาทาภายนอก/อุปกรณ์กายภาพที่เหมาะสม)
      </div>
    `;
  } else if (isCkdStage3a) {
    html += `
      <div style="font-size: 11.5px; color: #92400e; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 7px; padding: 6px 9px; margin-bottom: 8px; line-height: 1.45;">
        ⚠️ <b>ไตเสื่อม Stage 3a (eGFR ${Math.round(egfr)} mL/min):</b> โปรดระมัดระวังและหลีกเลี่ยงการใช้สมุนไพรรับประทานต่อเนื่องเกินจำเป็น พร้อมติดตามค่าไต
      </div>
    `;
  }
  herbGroups.forEach(grp => {
    html += `
      <div class="bdlh-herb-group" style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 10px 12px; margin-bottom: 8px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
          <b style="font-size: 13.5px; color: #92400e;">${escapeHtml(grp.groupTitle)}</b>
          <span style="font-size: 11px; background: #fef3c7; color: #b45309; padding: 1px 6px; border-radius: 4px; border: 1px solid #fde68a;">${escapeHtml(grp.diagTag)}</span>
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          ${grp.herbs.map(h => `
            <div class="herb-card ${h.isInstrument ? 'herb-card-instrument' : ''}" onclick="openHerbModal('${h.key}')" title="คลิกเพื่อดูสรรพคุณ ข้อห้ามใช้ และข้อควรระวัง">
              <div class="herb-title" style="font-size: 13.5px; font-weight: 700; color: ${h.isInstrument ? '#6d28d9' : '#0f766e'};">${escapeHtml(h.name)}</div>
              <div class="herb-indication" style="font-size: 11.5px; color: #64748b; margin-top: 2px;">${escapeHtml(h.sub)}</div>
              <div class="herb-card-click-hint" style="font-size: 11px; margin-top: 3px; color: ${h.isInstrument ? '#7c3aed' : '#0d9488'};">👆 ดูสรรพคุณ ข้อห้ามใช้ และข้อควรระวัง</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  });

  html += `
    <div style="font-size: 10.5px; color: #64748b; margin-top: 6px; text-align: center; line-height: 1.4;">
      ระบบสนับสนุนการตัดสินใจทางคลินิก (Clinical Decision Support) เพื่อให้แพทย์และเภสัชกรพิจารณา ไม่ใช่การสั่งจ่ายยาอัตโนมัติ
    </div>
  `;

  herbContainer.innerHTML = html;

  // แสดงและอัปเดต PE Text Preview (ไม่เขียนทับหากแพทย์ให้ AI ร่าง PE เฉพาะเคสนี้แล้ว)
  if (peBox && peTextarea) {
    const aiPeBtn = document.getElementById('btnAiSuggestPe');
    const aiAvailable = Boolean(aiPeBtn && !aiPeBtn.hidden);
    if (peTextarea.dataset.aiGenerated !== 'true') {
      peTextarea.value = suggestedPe;
    }
    peBox.style.display = (suggestedPe || aiAvailable || peTextarea.dataset.aiGenerated === 'true') ? 'block' : 'none';
  }

  return {
    isOnWarfarin: false,
    hasHerbalRisk: false,
    herbs: herbGroups.flatMap(g => g.herbs),
    instruments: []
  };
}

// ─── 4.4 คำนวณวันนัด & เม็ดยา ───
function renderAppointmentAndCalc(appt) {
  const dateEl = document.getElementById('valApptDate');
  const metaEl = document.getElementById('valApptDaysText');
  const clinicEl = document.getElementById('valApptClinic');

  const daysCount = parseInt(appt.days_count) || parseInt(appt.days) || 0;

  if (appt.nextdate_thai || appt.nextdate) {
    dateEl.textContent = appt.nextdate_thai || appt.nextdate;
    metaEl.textContent = `${daysCount} วัน`;
    clinicEl.textContent = appt.clinic_name || appt.clinic || 'คลินิกเดิม';

    if (daysCount > 0) {
      updatePillCalculation(daysCount);
      highlightDayChip(daysCount);
    } else {
      updatePillCalculation(state.selectedDays);
    }
  } else {
    dateEl.textContent = 'ไม่มีนัดตรวจ';
    metaEl.textContent = '- วัน';
    clinicEl.textContent = 'คลินิกเดิม';
    updatePillCalculation(state.selectedDays);
  }
}


export {
  renderAssistant, renderRenalAndVitals, renderSingleLabItem,
  toggleLabOrder, toggleAllLabOrders, renderLabAlerts, renderDrugAndHerbs, renderAppointmentAndCalc
};
