// server/public/assistant/js/ui-utils.js — Reusable UI Helpers, Audio, Toast, Tooltip, Font Scaler & Feedback
import { state } from './state.js';
import { HERB_DATABASE } from './clinical-data.js';

function showPatientAlertToast(ctx) {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const patient = ctx.patient || {};
  const visit = ctx.visit || {};
  const renal = ctx.renal || {};
  const labCount = ctx.labCount || 0;
  const herb = ctx.herb || {};

  const name = patient.name || 'ไม่ระบุชื่อ';
  const hn = patient.hn || '-';
  const vn = visit.vn || state.currentVn || '-';
  const age = patient.age_text || (patient.age ? patient.age + ' ปี' : '-');

  // ตรวจสอบระดับความเร่งด่วนของ Toast
  const isOnWarfarin = !!herb.isOnWarfarin;
  const isSevereKidney = (renal.egfr && renal.egfr < 30);
  const isModerateKidney = (renal.egfr && renal.egfr < 60);
  const isHighBp = !!renal.isHighBp;
  const hasCriticalAlerts = (isOnWarfarin || isSevereKidney || labCount >= 2);

  let toastType = 'toast-info';
  let toastIcon = '👤';
  if (hasCriticalAlerts) {
    toastType = 'toast-danger';
    toastIcon = '🚨';
  } else if (isModerateKidney || isHighBp || labCount > 0) {
    toastType = 'toast-warning';
    toastIcon = '⚠️';
  } else {
    toastType = 'toast-success';
    toastIcon = '🟢';
  }

  // สร้าง Tags แสดงสถานะทางคลินิกอย่างกระชับ
  const tagsHtml = [];
  if (isOnWarfarin) {
    tagsHtml.push(`<span class="toast-tag tag-red">🩸 ON WARFARIN (ระวัง Interaction)</span>`);
  }
  if (renal.egfr && renal.egfr > 0) {
    if (renal.egfr < 30) {
      tagsHtml.push(`<span class="toast-tag tag-red">🔴 ไตวาย Stage 4-5 (eGFR ${renal.egfr})</span>`);
    } else if (renal.egfr < 60) {
      tagsHtml.push(`<span class="toast-tag tag-amber">🟠 ไต Stage 3 (eGFR ${renal.egfr})</span>`);
    } else {
      tagsHtml.push(`<span class="toast-tag tag-green">🟢 ไตปกติ (eGFR ${renal.egfr})</span>`);
    }
  }
  if (isHighBp) {
    tagsHtml.push(`<span class="toast-tag tag-amber">⚠️ BP ${renal.bps}/${renal.bpd} mmHg</span>`);
  }
  if (labCount > 0) {
    tagsHtml.push(`<span class="toast-tag tag-red">🧪 ผลแล็บผิดปกติ ${labCount} รายการ</span>`);
  }
  if (herb.herbs && herb.herbs.length > 0) {
    const firstHerb = herb.herbs[0].name.replace('🌿 ', '').split('(')[0].trim();
    tagsHtml.push(`<span class="toast-tag tag-green">🌿 แนะนำ: ${escapeHtml(firstHerb)}</span>`);
  }
  if (herb.instruments && herb.instruments.length > 0) {
    tagsHtml.push(`<span class="toast-tag tag-purple">🦺 แนะนำ LS Support (สปสช. 1,000.-)</span>`);
  }

  // เคลียร์ Toast เดิมก่อน
  container.innerHTML = '';

  const toastEl = document.createElement('div');
  toastEl.className = `alert-toast ${toastType}`;
  toastEl.innerHTML = `
    <div class="toast-header">
      <div class="toast-title-group">
        <span class="toast-icon">${toastIcon}</span>
        <div>
          <div class="toast-title">${escapeHtml(name)}</div>
          <div class="toast-meta">HN: ${escapeHtml(hn)} · VN: ${escapeHtml(vn)} · อายุ: ${escapeHtml(age)}</div>
        </div>
      </div>
      <button class="toast-close" title="ปิดการแจ้งเตือน">✕</button>
    </div>
    <div class="toast-body">
      <div class="toast-tags">${tagsHtml.join('')}</div>
      <div class="toast-actions">
        <button class="btn-toast-link" data-target="secRenal">ไต & สัญญาณชีพ</button>
        ${labCount > 0 ? '<button class="btn-toast-link" data-target="secLabs">ผลแล็บ</button>' : ''}
        ${isOnWarfarin ? '<button class="btn-toast-link" data-target="secDrugs">ความปลอดภัยด้านยา</button>' : ''}
        ${(herb.herbs?.length > 0 || herb.instruments?.length > 0) ? '<button class="btn-toast-link" data-target="secHerbs">สมุนไพร / อุปกรณ์</button>' : ''}
      </div>
    </div>
    ${!hasCriticalAlerts ? '<div class="toast-progress-bar"></div>' : ''}
  `;

  // ปุ่มปิด Toast
  toastEl.querySelector('.toast-close').addEventListener('click', () => {
    closeToast(toastEl);
  });

  // ปุ่มกระโดดไปยัง Card ที่เกี่ยวข้อง (Smooth Scroll)
  toastEl.querySelectorAll('.btn-toast-link').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const targetId = e.currentTarget.getAttribute('data-target');
      const targetEl = document.getElementById(targetId);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        targetEl.style.transition = 'box-shadow 0.3s ease';
        targetEl.style.boxShadow = '0 0 0 3px #0f766e';
        setTimeout(() => { targetEl.style.boxShadow = ''; }, 1800);
      }
    });
  });

  container.appendChild(toastEl);

  // เล่นเสียงแจ้งเตือนเบาๆ นุ่มนวลผ่าน Web Audio API
  playAlertChime(hasCriticalAlerts);

  // ถ้าไม่ใช่เคสวิกฤต ให้ Auto-dismiss ใน 5.5 วินาที
  if (!hasCriticalAlerts) {
    if (state.activeToastTimeout) clearTimeout(state.activeToastTimeout);
    state.activeToastTimeout = setTimeout(() => {
      closeToast(toastEl);
    }, 5500);
  }
}

function closeToast(el) {
  if (!el || !el.parentElement) return;
  el.classList.add('toast-closing');
  setTimeout(() => {
    if (el.parentElement) el.parentElement.removeChild(el);
  }, 250);
}

// เล่นเสียง Synthesized Chime ผ่าน Web Audio API (ไม่ต้องพึ่งไฟล์เสียงจากภายนอก)
function playAlertChime(isCritical = false) {
  if (!state.audioEnabled || !state.sharedAudioContext || state.sharedAudioContext.state !== 'running') return;
  try {
    const ctx = state.sharedAudioContext;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;
    if (isCritical) {
      // 2 โทนเตือนเคสวิกฤต (Warfarin / ไตเสื่อมรุนแรง / ผลแล็บอันตราย)
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.setValueAtTime(659.25, now + 0.12);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc.start(now);
      osc.stop(now + 0.35);
    } else {
      // โทนกระดิ่งนุ่มนวล (เปลี่ยนคนไข้ปกติ)
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.setValueAtTime(880, now + 0.08); // A5
      gain.gain.setValueAtTime(0.03, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.start(now);
      osc.stop(now + 0.28);
    }
  } catch (e) {
    // ปิดเสียงไว้เมื่อ browser ไม่พร้อม โดยไม่ขัดจังหวะงานหลัก
  }
}

function setupAudioAlerts() {
  const button = document.getElementById('btnAudioToggle');
  if (!button) return;
  try {
    state.audioEnabled = localStorage.getItem('doctorAssistantAudioMuted') !== 'true';
  } catch (_) { state.audioEnabled = true; }

  const updateButton = () => {
    button.textContent = state.audioEnabled ? '🔊' : '🔇';
    button.setAttribute('aria-pressed', String(state.audioEnabled));
    button.title = state.audioEnabled ? 'เปิดเสียงแจ้งเตือนอัตโนมัติอยู่ — กดเพื่อปิด' : 'เสียงแจ้งเตือนปิดอยู่ — กดเพื่อเปิด';
    button.setAttribute('aria-label', button.title);
  };

  const unlock = async () => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !state.audioEnabled) return false;
    try {
      if (!state.sharedAudioContext) state.sharedAudioContext = new AudioCtx();
      if (state.sharedAudioContext.state === 'suspended') await state.sharedAudioContext.resume();
      return state.sharedAudioContext.state === 'running';
    } catch (_) { return false; }
  };

  // Companion launches Chromium with autoplay enabled. In a regular browser, retry after any gesture if needed.
  const unlockOnGesture = () => { unlock(); };
  document.addEventListener('pointerdown', unlockOnGesture, { capture: true });
  document.addEventListener('keydown', unlockOnGesture, { capture: true });

  button.addEventListener('click', async () => {
    state.audioEnabled = !state.audioEnabled;
    try { localStorage.setItem('doctorAssistantAudioMuted', String(!state.audioEnabled)); } catch (_) { /* Optional browser storage. */ }
    updateButton();
    if (state.audioEnabled && await unlock()) playAlertChime(false);
  });
  updateButton();
  // Start alert audio automatically; the Companion's dedicated browser profile permits autoplay.
  unlock();
}

// ─── 4.6 เปิด/ปิด Modal ข้อมูลยาสมุนไพรและอุปกรณ์กายภาพบำบัด ───
function openHerbModal(key) {
  const item = HERB_DATABASE[key];
  if (!item) return;

  const modal = document.getElementById('herbModal');
  if (!modal) return;

  document.getElementById('herbModalBadge').textContent = item.badge || 'HERBAL MEDICINE INFORMATION';
  document.getElementById('herbModalTitle').textContent = item.title;
  document.getElementById('herbModalScientific').textContent = item.scientific;
  document.getElementById('herbModalIndication').textContent = item.indication;
  document.getElementById('herbModalContraindication').textContent = item.contraindication;
  document.getElementById('herbModalPrecaution').textContent = item.precaution;
  document.getElementById('herbModalReference').textContent = item.reference;

  modal.style.display = 'flex';
};

function closeHerbModal() {
  const modal = document.getElementById('herbModal');
  if (modal) modal.style.display = 'none';
}

// ตั้งค่าชิปเลือกจำนวนวัน
function setupPillCalcChips() {
  const chips = document.querySelectorAll('.chip-day');
  const customInput = document.getElementById('inputCustomDays');

  chips.forEach(chip => {
    chip.addEventListener('click', () => {
      const days = parseInt(chip.dataset.days) || 28;
      state.selectedDays = days;
      chips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      if (customInput) customInput.value = '';
      updatePillCalculation(days);
    });
  });

  customInput?.addEventListener('input', () => {
    const val = parseInt(customInput.value);
    if (val && val > 0 && val <= 365) {
      state.selectedDays = val;
      chips.forEach(c => c.classList.remove('active'));
      updatePillCalculation(val);
    }
  });
}

function highlightDayChip(days) {
  const chips = document.querySelectorAll('.chip-day');
  let matched = false;
  chips.forEach(c => {
    if (parseInt(c.dataset.days) === days) {
      c.classList.add('active');
      matched = true;
    } else {
      c.classList.remove('active');
    }
  });

  const customInput = document.getElementById('inputCustomDays');
  if (!matched && customInput) {
    customInput.value = days;
  }
}

function updatePillCalculation(days) {
  const displayEl = document.getElementById('calcDaysDisplay');
  if (displayEl) displayEl.textContent = days;

  document.getElementById('calcOd').textContent = `${days * 1} เม็ด`;
  document.getElementById('calcBid').textContent = `${days * 2} เม็ด`;
  document.getElementById('calcTid').textContent = `${days * 3} เม็ด`;
  document.getElementById('calcQid').textContent = `${days * 4} เม็ด`;
  document.getElementById('calc2x2').textContent = `${days * 4} เม็ด`;
  document.getElementById('calcHs').textContent = `${days * 1} เม็ด`;
}

// ─── Utility ───
function setSyncState(isOnline, text) {
  const badge = document.getElementById('syncStatusBadge');
  const statusText = document.getElementById('syncStatusText');
  if (!badge || !statusText) return;
  statusText.textContent = text;
  if (!isOnline) {
    badge.style.background = '#fef2f2';
    badge.style.color = '#b91c1c';
    badge.style.borderColor = '#fecaca';
    badge.title = 'ระบบออฟไลน์';
  } else if (state.isManualSearchActive) {
    badge.style.background = '#eff6ff';
    badge.style.color = '#1d4ed8';
    badge.style.borderColor = '#bfdbfe';
    badge.title = 'กำลังดูคนไข้จากการค้นหาเอง (ค้างไว้ ไม่เปลี่ยนตาม HOSxP จนกว่าจะเลือกคนไข้ใหม่บน HOSxP หรือกด 🔄)';
  } else {
    badge.style.background = '#ecfdf5';
    badge.style.color = '#047857';
    badge.style.borderColor = '#a7f3d0';
    badge.title = 'ระบบเชื่อมต่อ HOSxP แบบ Real-Time อัตโนมัติ';
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}

function showAppNotice(message, type = 'warning') {
  const region = document.getElementById('appNoticeRegion');
  if (!region) return;
  const notice = document.createElement('div');
  const kind = ['warning', 'error', 'success', 'info'].includes(type) ? type : 'warning';
  const icons = { warning: '⚠️', error: '!', success: '✓', info: 'i' };
  notice.className = `app-notice app-notice-${kind}`;
  notice.innerHTML = `<span class="app-notice-icon" aria-hidden="true">${icons[kind]}</span><div class="app-notice-message"></div><button class="app-notice-close" type="button" aria-label="ปิดการแจ้งเตือน">×</button>`;
  notice.querySelector('.app-notice-message').textContent = String(message || 'เกิดข้อผิดพลาด');
  const dismiss = () => { notice.classList.add('app-notice-exit'); setTimeout(() => notice.remove(), 220); };
  notice.querySelector('.app-notice-close').addEventListener('click', dismiss);
  region.appendChild(notice);
  setTimeout(dismiss, 5000);
}


function setupCopyPeButton() {
  const btn = document.getElementById('btnCopyPe');
  const textarea = document.getElementById('peTextarea');
  if (!btn || !textarea) return;

  btn.addEventListener('click', () => {
    const text = (textarea.value || '').trim();
    if (!text) return;

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        showCopySuccess();
      }).catch(() => {
        fallbackCopy(textarea);
      });
    } else {
      fallbackCopy(textarea);
    }
  });

  function fallbackCopy(el) {
    el.select();
    try {
      document.execCommand('copy');
      showCopySuccess();
    } catch (e) {
      showAppNotice('คัดลอกอัตโนมัติไม่สำเร็จ กรุณากด Ctrl+C เพื่อคัดลอกข้อความ', 'info');
    }
  }

  function showCopySuccess() {
    btn.textContent = '✓ คัดลอกสำเร็จ!';
    btn.style.background = '#059669';
    playAlertChime(false);
    setTimeout(() => {
      btn.textContent = '📋 คัดลอกข้อความ PE';
      btn.style.background = '#0f766e';
    }, 2200);
  }
}


function setupFloatingTooltip() {
  const tooltipEl = document.getElementById('appFloatingTooltip');
  if (!tooltipEl) return;

  document.addEventListener('mouseover', (e) => {
    const target = e.target.closest('[data-tooltip]');
    if (!target) return;

    const text = target.getAttribute('data-tooltip');
    if (!text) return;

    tooltipEl.textContent = text;
    tooltipEl.classList.add('show');

    const rect = target.getBoundingClientRect();
    const tipWidth = tooltipEl.offsetWidth;
    const tipHeight = tooltipEl.offsetHeight;

    let left = rect.left + (rect.width / 2) - (tipWidth / 2);
    let top = rect.top - tipHeight - 7;

    // ตรวจสอบขอบจอไม่ให้ล้นออกนอกจอ
    if (left < 8) left = 8;
    if (left + tipWidth > window.innerWidth - 8) left = window.innerWidth - tipWidth - 8;
    if (top < 8) top = rect.bottom + 7;

    tooltipEl.style.left = `${left}px`;
    tooltipEl.style.top = `${top}px`;
  });

  document.addEventListener('mouseout', (e) => {
    const target = e.target.closest('[data-tooltip]');
    if (target) {
      tooltipEl.classList.remove('show');
    }
  });
}


const FONT_SCALES = [85, 90, 100, 110, 120, 130];

function applyFontScale(scale, persist = true) {
  const numeric = Math.min(130, Math.max(85, Math.round(Number(scale) || 100)));
  FONT_SCALES.forEach(s => document.body.classList.remove(`scale-${s}`));
  if (FONT_SCALES.includes(numeric)) {
    document.body.classList.add(`scale-${numeric}`);
    document.body.style.fontSize = '';
  } else {
    // Apply nearest scale class + exact font-size for custom hospital default (e.g., 95%, 105%)
    let nearest = FONT_SCALES[0];
    let bestDiff = Infinity;
    for (const s of FONT_SCALES) {
      const diff = Math.abs(s - numeric);
      if (diff < bestDiff) { bestDiff = diff; nearest = s; }
    }
    document.body.classList.add(`scale-${nearest}`);
    document.body.style.fontSize = `${(13.5 * numeric / 100).toFixed(2)}px`;
  }

  const label = document.getElementById('fontScaleText');
  if (label) label.textContent = `${numeric}%`;

  if (persist) {
    try {
      localStorage.setItem('da_font_scale', String(numeric));
      localStorage.setItem('doc_sidebar_font_scale', String(numeric));
    } catch (e) {}
  }
}

function setupFontScaler() {
  const btnDown = document.getElementById('btnFontDown');
  const btnUp = document.getElementById('btnFontUp');

  // โหลดค่าเดิมจาก localStorage (รองรับทั้ง key ใหม่และเดิม)
  let savedScale = null;
  try {
    const raw = localStorage.getItem('da_font_scale') ?? localStorage.getItem('doc_sidebar_font_scale');
    const saved = parseInt(raw, 10);
    if (Number.isFinite(saved) && saved >= 85 && saved <= 130) {
      savedScale = saved;
      const idx = FONT_SCALES.indexOf(saved);
      if (idx !== -1) {
        state.currentFontScaleIndex = idx;
      } else {
        let bestIdx = 0;
        let bestDiff = Infinity;
        FONT_SCALES.forEach((s, i) => {
          const d = Math.abs(s - saved);
          if (d < bestDiff) { bestDiff = d; bestIdx = i; }
        });
        state.currentFontScaleIndex = bestIdx;
      }
    }
  } catch (e) {}

  if (savedScale !== null) {
    applyFontScale(savedScale, false);
  } else {
    const fallbackScale = FONT_SCALES[state.currentFontScaleIndex] ?? 100;
    applyFontScale(fallbackScale, false);
  }

  btnDown?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (state.currentFontScaleIndex > 0) {
      state.currentFontScaleIndex--;
      applyFontScale(FONT_SCALES[state.currentFontScaleIndex], true);
    }
  });

  btnUp?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (state.currentFontScaleIndex < FONT_SCALES.length - 1) {
      state.currentFontScaleIndex++;
      applyFontScale(FONT_SCALES[state.currentFontScaleIndex], true);
    }
  });
}


// ══════════════════════════════════════════════════════════════════
// ─── ระบบวาดกราฟเส้นเปรียบเทียบแนวโน้ม (History Trend Line Chart) ───
// แบบ Pure Vector SVG สวยงาม ตอบสนองทุกขนาดหน้าจอ ทำงานออฟไลน์ 100%
// ══════════════════════════════════════════════════════════════════

function setupFeedbackModal() {
  const modal = document.getElementById('feedbackModal');
  const btnHeader = document.getElementById('btnOpenFeedbackHeader');
  const btnFooter = document.getElementById('openFeedbackFooter');
  const btnClose = document.getElementById('closeFeedbackModal');
  const btnCancel = document.getElementById('btnCancelFeedback');
  const form = document.getElementById('feedbackForm');
  const alertBox = document.getElementById('feedbackAlert');
  const contextBadge = document.getElementById('feedbackContextBadge');
  const contactInput = document.getElementById('feedbackContact');
  const messageInput = document.getElementById('feedbackMessage');
  const categorySelect = document.getElementById('feedbackCategory');
  const submitBtn = document.getElementById('btnSubmitFeedback');
  const btnText = document.getElementById('btnFeedbackText');

  if (!modal) return;

  function getActiveTabName() {
    const activeChip = document.querySelector('.timeline-nav-btn.active, .sub-tab-btn.active, .nav-btn.active');
    if (activeChip) return activeChip.textContent.trim();
    return 'หน้าหลัก';
  }

  function openModal() {
    try {
      modal.hidden = false;
      alertBox.hidden = true;
      alertBox.className = 'feedback-alert';
      alertBox.textContent = '';
      messageInput.value = '';

      // ดึงชื่อแพทย์หรือผู้ใช้หากมี session
      if (!contactInput.value && assistantSessionUser) {
        contactInput.value = assistantSessionUser;
      }

      // สร้างข้อมูล Context อัตโนมัติ
      const activeTab = getActiveTabName();
      const buildInfo = document.getElementById('footerBuild')?.textContent || 'Sidebar Doctor Assistant';
      const patientInfo = currentHn ? `เคส HN: ${currentHn}` : 'ไม่มีเคสเปิดค้าง';
      if (contextBadge) {
        contextBadge.textContent = `${buildInfo} · หน้า: ${activeTab} · ${patientInfo}`;
      }

      messageInput.focus();
    } catch (e) {
      console.error('[Feedback] openModal error:', e);
      if (contextBadge) contextBadge.textContent = 'Sidebar Doctor Assistant';
    }
  }

  function closeModal() {
    modal.hidden = true;
  }

  btnHeader?.addEventListener('click', openModal);
  btnFooter?.addEventListener('click', openModal);
  btnClose?.addEventListener('click', closeModal);
  btnCancel?.addEventListener('click', closeModal);

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const message = messageInput.value.trim();
    if (!message) return;

    alertBox.hidden = true;
    submitBtn.disabled = true;
    btnText.textContent = 'กำลังส่ง...';

    try {
      const payload = {
        category: categorySelect.value,
        message: message,
        contact: contactInput.value.trim(),
        user: assistantSessionUser || '',
        currentTab: getActiveTabName(),
        hn: currentHn || ''
      };

      const resp = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'ส่งข้อเสนอแนะไม่สำเร็จ');
      }

      alertBox.hidden = false;
      alertBox.className = 'feedback-alert success';
      alertBox.textContent = '✅ ' + (data.message || 'ส่งข้อเสนอแนะเรียบร้อยแล้ว ขอบคุณสำหรับคำแนะนำครับ!');

      setTimeout(() => {
        closeModal();
      }, 1800);
    } catch (err) {
      alertBox.hidden = false;
      alertBox.className = 'feedback-alert error';
      alertBox.textContent = '❌ ' + (err.message || 'เกิดข้อผิดพลาดในการส่งข้อมูล');
    } finally {
      submitBtn.disabled = false;
      btnText.textContent = 'ส่งข้อเสนอแนะ';
    }
  });
}

export {
  showPatientAlertToast, closeToast, playAlertChime, setupAudioAlerts,
  openHerbModal, closeHerbModal, setupPillCalcChips, highlightDayChip, updatePillCalculation,
  setSyncState, escapeHtml, showAppNotice,
  setupCopyPeButton, setupFloatingTooltip, FONT_SCALES, applyFontScale, setupFontScaler,
  setupFeedbackModal
};
