// server/public/assistant/js/main.js — Application Entrypoint, Session Lifecycle, Search & Visit Picker
import { state } from './state.js';
import {
  renderAssistant, renderDrugAndHerbs, toggleLabOrder, toggleAllLabOrders
} from './renderers.js';
import {
  openHistoryModal, closeHistoryModal, loadMoreHistory, openLabHistory, openGeneralLabHistory,
  setupModalTabsAndDoseFilter
} from './history-modal.js';
import {
  escapeHtml, showAppNotice, setSyncState, setupAudioAlerts,
  openHerbModal, closeHerbModal, setupPillCalcChips,
  setupCopyPeButton, setupFloatingTooltip, setupFontScaler, setupFeedbackModal
} from './ui-utils.js';
import { setupLocalAiPanel, refreshLocalAiStatus, resetAiPanel } from './ai-panel.js';
import { setupDisplaySettings } from './display-settings.js';
import {
  isDemoModeRequested, initDemoMode, reloadCurrentDemoCase, setupSecretDemoGesture
} from './demo-mode.js';

// Bind global handlers used by inline HTML attributes
window.toggleLabOrder = toggleLabOrder;
window.toggleAllLabOrders = toggleAllLabOrders;
window.openHerbModal = openHerbModal;
window.openHistoryModal = openHistoryModal;
window.closeHistoryModal = closeHistoryModal;
window.loadMoreHistory = loadMoreHistory;
window.openLabHistory = openLabHistory;
window.openGeneralLabHistory = openGeneralLabHistory;

function setAssistantSessionActive(active, user = '', authMode = '', lockReasonMessage = '') {
  const wasActive = state.assistantSessionActive;
  const previousAuthMode = state.assistantAuthMode;
  const locked = !active;
  state.assistantSessionActive = !!active;
  state.assistantAuthMode = active ? authMode : '';
  state.assistantSessionUser = active ? String(user || '') : '';
  document.body.classList.toggle('session-locked', locked);
  const overlay = document.getElementById('sessionLockOverlay');
  const message = document.getElementById('sessionLockMessage');
  if (message) {
    message.textContent = locked
      ? (lockReasonMessage || 'เข้าสู่ระบบด้วยบัญชี HOSxP')
      : (authMode === 'manual' ? `เข้าสู่ระบบแล้ว · ${user}` : `ตรวจพบ session HOSxP · ${user}`);
  }
  const logoutButton = document.getElementById('btnSessionLogout');
  if (logoutButton) logoutButton.hidden = !(active && authMode === 'manual');
  if (locked) {
    resetAiPanel();
    state.assistantSessionUser = '';
    state.currentVn = null; state.currentHn = null; state.currentPatientName = ''; state.currentPatientData = null; state.currentPatientMeds = [];
    state.currentLiveDiag = ''; state.lastHosxpVn = null; state.isManualSearchActive = false;
    const name = document.getElementById('patientName'); if (name) name.textContent = 'รอคนไข้จาก HOSxP...';
    const hn = document.getElementById('patientHnBadge'); if (hn) hn.textContent = 'HN -';
    const vn = document.getElementById('patientVn'); if (vn) vn.textContent = '-';
    const vnDt = document.getElementById('patientVnDatetime'); if (vnDt) { vnDt.textContent = ''; vnDt.style.display = 'none'; }
    const ccRow = document.getElementById('patientCcRow'); if (ccRow) ccRow.style.display = 'none';
    const erBanner = document.getElementById('erRevisitBanner'); if (erBanner) erBanner.style.display = 'none'; const readmBanner = document.getElementById('readmissionBanner'); if (readmBanner) readmBanner.style.display = 'none'; const gapBanner = document.getElementById('careGapBanner'); if (gapBanner) gapBanner.style.display = 'none'; const recMedsCard = document.getElementById('recentMedsCard'); if (recMedsCard) recMedsCard.style.display = 'none'; const sepBanner = document.getElementById('sepsisBanner'); if (sepBanner) sepBanner.style.display = 'none'; const denBanner = document.getElementById('dengueBanner'); if (denBanner) denBanner.style.display = 'none';
    const allergy = document.getElementById('allergyBanner'); if (allergy) allergy.hidden = true;
  }
  if (overlay) overlay.hidden = !locked;
  if (wasActive && active && previousAuthMode === 'manual' && authMode === 'companion') {
    // The server has revoked the direct-login cookie. Reload to remove any patient
    // details opened during manual mode before syncing the HOSxP-selected patient.
    window.location.reload();
    return;
  }
  // Discard the previous page DOM and any still-rendered clinical data as soon as
  // the server reports that the active HOSxP session has ended or expired.
  if (wasActive && locked) window.location.reload();
}

// ─── 1. เริ่มต้นระบบและดักจับพารามิเตอร์ ───
document.addEventListener('DOMContentLoaded', () => {
  document.body.classList.add('session-locked');
  fetch('/api/version').then(response => response.json()).then(info => {
    const node = document.getElementById('footerBuild');
    if (node) node.textContent = `Lampang One Care AI · v${info.version} · build ${info.build}`;
  }).catch(() => {});
  document.getElementById('openPrivacyPolicy')?.addEventListener('click', () => { document.getElementById('privacyPolicyModal').hidden = false; });
  document.getElementById('closePrivacyPolicy')?.addEventListener('click', () => { document.getElementById('privacyPolicyModal').hidden = true; });
  document.getElementById('privacyPolicyModal')?.addEventListener('click', event => { if (event.target.id === 'privacyPolicyModal') event.currentTarget.hidden = true; });
  document.getElementById('hosxpLoginForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const usernameInput = document.getElementById('loginUsername');
    const passwordInput = document.getElementById('loginPassword');
    const errorNode = document.getElementById('loginError');
    const submit = document.getElementById('loginSubmit');
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    errorNode.hidden = true;
    submit.disabled = true;
    submit.textContent = 'กำลังตรวจสอบ...';
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      passwordInput.value = '';
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'เข้าสู่ระบบไม่สำเร็จ');
      await checkActiveSessionOnce();
    } catch (error) {
      passwordInput.value = '';
      errorNode.textContent = error.message || 'เข้าสู่ระบบไม่สำเร็จ';
      errorNode.hidden = false;
      passwordInput.focus();
    } finally {
      submit.disabled = false;
      submit.textContent = 'เข้าสู่ระบบ';
    }
  });
  document.getElementById('btnSessionLogout')?.addEventListener('click', async () => {
    try { await fetch('/api/auth/logout', { method: 'POST' }); } finally { setAssistantSessionActive(false); }
  });
  setupAudioAlerts();
  setupFeedbackModal();

  const demoRequested = isDemoModeRequested();
  if (demoRequested) {
    state.demoMode = true;
  }
  setupLocalAiPanel();

  if (demoRequested) {
    // Demo Mode: bypass HOSxP login, Companion polling, SSE sync & real search
    initDemoMode({ setAssistantSessionActive });
    document.getElementById('btnRefresh')?.addEventListener('click', () => {
      reloadCurrentDemoCase();
    });
  } else {
    setupSecretDemoGesture();
    const urlParams = new URLSearchParams(window.location.search);
    const qVn = urlParams.get('vn');
    const qHn = urlParams.get('hn');

    if (qVn) {
      loadPatientData(qVn, qHn);
    } else {
      // ตรวจหาคนไข้ปัจจุบันจาก HOSxP ทันทีที่เปิดหน้าต่าง
      checkActiveSessionOnce();
    }

    // เริ่ม Real-Time SSE + Backup Polling เช็คคนไข้ปัจจุบันจาก HOSxP
    startActiveSessionPolling();

    // เมื่อหน้าต่างได้รับ Focus หรือกลับมาแสดงผล ให้เช็คซิงค์ทันที
    window.addEventListener('focus', checkActiveSessionOnce);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkActiveSessionOnce();
      }
    });
    window.addEventListener('beforeunload', () => {
      if (state.syncEventSource) {
        try { state.syncEventSource.close(); } catch (_) {}
        state.syncEventSource = null;
      }
    });

    // ปุ่ม Refresh: รีเซ็ตโหมดค้นหาเอง และดึงคนไข้ปัจจุบันจาก HOSxP ทันที
    document.getElementById('btnRefresh')?.addEventListener('click', () => {
      state.isManualSearchActive = false;
      checkActiveSessionOnce();
      if (state.lastHosxpVn) {
        loadPatientData(state.lastHosxpVn);
      } else if (state.currentVn) {
        loadPatientData(state.currentVn, state.currentHn);
      }
    });

    // ตั้งค่าแถบค้นหาผู้ป่วยอัจฉริยะ (HN, ชื่อ-สกุล, VN)
    setupPatientSearch();
    setupVisitPicker();
  }

  // ตั้งค่าปุ่มปิด Modal ยาสมุนไพร
  document.getElementById('btnCloseHerbModal')?.addEventListener('click', closeHerbModal);
  document.getElementById('btnHerbModalDismiss')?.addEventListener('click', closeHerbModal);
  document.getElementById('herbModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'herbModal') closeHerbModal();
  });

  // ─── Click Handlers สำหรับดูประวัติย้อนหลัง 10 ครั้งล่าสุด (โมเดล รพ.บ้านด่านลานหอย) ───
  document.getElementById('boxBp')?.addEventListener('click', () => {
    openHistoryModal('vitals', 'ประวัติความดัน & ชีพจร', '', 'bp');
  });

  document.getElementById('vitalsStrip')?.addEventListener('click', () => {
    openHistoryModal('vitals', 'ประวัติน้ำหนัก & ส่วนสูง', '', 'bw');
  });

  document.getElementById('boxEgfr')?.addEventListener('click', () => {
    openHistoryModal('renal', 'ประวัติค่าไต', '', 'trend');
  });

  document.getElementById('boxCrcl')?.addEventListener('click', () => {
    openHistoryModal('renal', 'คำแนะนำการปรับขนาดยา', '', 'dose');
  });

  document.getElementById('boxSugar')?.addEventListener('click', () => {
    openHistoryModal('sugar', 'ประวัติตรวจน้ำตาล & HbA1c', '');
  });

  setupCopyPeButton();
  setupModalTabsAndDoseFilter();
  document.getElementById('btnToggleRecentMeds')?.addEventListener('click', () => {
    const body = document.getElementById('recentMedsBody');
    const arrow = document.getElementById('recentMedsArrow');
    if (!body) return;
    const isClosed = (body.style.display === 'none');
    body.style.display = isClosed ? 'block' : 'none';
    arrow?.classList.toggle('open', isClosed);
  });

  document.getElementById('btnCloseHistModal')?.addEventListener('click', closeHistoryModal);
  document.getElementById('btnHistClose')?.addEventListener('click', closeHistoryModal);
  document.getElementById('btnHistLoadMore')?.addEventListener('click', loadMoreHistory);
  document.getElementById('historyModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'historyModal') closeHistoryModal();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeHerbModal();
      closeHistoryModal();
    }
  });

  // ตั้งค่าชิปเลือกจำนวนวันคำนวณยา
  setupPillCalcChips();

  // ตั้งค่า Tooltip สไตล์ Modern Floating
  setupFloatingTooltip();

  // ตั้งค่าระบบปรับขนาดตัวอักษร Font Scaler และค่าการแสดงผล/ฟอนต์เริ่มต้นของโรงพยาบาล
  setupFontScaler();
  setupDisplaySettings();
});

// ─── 2. Real-Time SSE + Backup Polling คอยตรวจว่าแพทย์เปลี่ยนคนไข้ใน HOSxP หรือไม่ ───
function connectSyncStream() {
  if (typeof EventSource !== 'function') return;
  if (state.syncReconnectTimer) {
    clearTimeout(state.syncReconnectTimer);
    state.syncReconnectTimer = null;
  }
  if (state.syncEventSource) {
    try { state.syncEventSource.close(); } catch (_) {}
    state.syncEventSource = null;
  }
  try {
    const es = new EventSource('/api/sync-stream');
    state.syncEventSource = es;
    es.addEventListener('sync', (ev) => {
      try {
        handleSyncData(JSON.parse(ev.data));
      } catch (err) {
        console.warn('[Assistant] Invalid SSE sync payload:', err);
      }
    });
    es.onerror = () => {
      if (state.syncEventSource === es) {
        try { es.close(); } catch (_) {}
        state.syncEventSource = null;
      }
      if (!state.syncReconnectTimer) {
        state.syncReconnectTimer = setTimeout(() => {
          state.syncReconnectTimer = null;
          connectSyncStream();
        }, 3000);
      }
    };
  } catch (err) {
    console.warn('[Assistant] SSE connect error:', err);
    if (!state.syncReconnectTimer) {
      state.syncReconnectTimer = setTimeout(() => {
        state.syncReconnectTimer = null;
        connectSyncStream();
      }, 3000);
    }
  }
}

function startActiveSessionPolling() {
  connectSyncStream();
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(checkActiveSessionOnce, 4000);
}

function handleSyncData(data) {
  if (!data) return;
  const lockReasonMessage = data.needsPairing
    ? 'ตรวจพบหลายเครื่องผ่าน Gateway เดียวกัน · กรุณาคลิก "ไอคอนพี่หมอ" มุมจอเพื่อเชื่อมกับเครื่องนี้ หรือเข้าสู่ระบบด้วยบัญชี HOSxP'
    : (data.uacBlocked
      ? 'พบ HOSxP เปิดอยู่แต่อ่านชื่อผู้ใช้ไม่ได้ (อาจเปิด HOSxP แบบ Administrator) · กรุณาเข้าสู่ระบบด้านล่างหรือเปิด HOSxP แบบปกติ'
      : '');
  if (data.sessionActive) {
    const wasLocked = !state.assistantSessionActive;
    state.consecutiveInactivePolls = 0;
    state.lastSessionHeartbeatAt = Date.now();
    setAssistantSessionActive(true, data.user || '', data.authMode || '');
    if (wasLocked) refreshLocalAiStatus();
  } else if (state.assistantSessionActive) {
    state.consecutiveInactivePolls += 1;
    if (state.consecutiveInactivePolls >= 2) {
      setAssistantSessionActive(false, '', '', lockReasonMessage);
      setSyncState(false, 'รอ HOSxP');
    }
    return;
  } else {
    state.consecutiveInactivePolls = 0;
    setAssistantSessionActive(false, '', '', lockReasonMessage);
    setSyncState(false, 'รอ HOSxP');
    return;
  }

  if (data.authMode === 'manual') { setSyncState(true, 'เข้าสู่ระบบแล้ว'); return; }

  // 1. ตรวจจับการกดไอคอนพี่หมอบน HOSxP โดยตรง (Event-driven Click Tracking)
  const isIconClick = (data.last_click_id && data.last_click_id > state.lastHandledClickId);
  if (isIconClick) {
    state.lastHandledClickId = data.last_click_id;
    state.isManualSearchActive = false; // ยกเลิกสถานะค้นหาเองทันทีเมื่อคลิกไอคอนพี่หมอ
    const targetVn = data.last_click_vn || data.vn;
    if (targetVn) {
      state.lastHosxpVn = targetVn;
      loadPatientData(targetVn);
    }
    return;
  }

  const currentHosxpVn = data.vn || null;
  const hosxpPatientChanged = (currentHosxpVn && currentHosxpVn !== state.lastHosxpVn);

  // 2. เมื่อแพทย์เลือกคนไข้ "คนใหม่จริง" ในโปรแกรม HOSxP (VN เปลี่ยนจากคนไข้เดิมใน HOSxP)
  if (hosxpPatientChanged) {
    console.log(`[Assistant] New patient chosen in HOSxP: ${currentHosxpVn} (was ${state.lastHosxpVn})`);
    state.lastHosxpVn = currentHosxpVn;
    state.isManualSearchActive = false; // เมื่อหมอเลือกคนไข้ใหม่ใน HOSxP ให้สลับตามทันที
    loadPatientData(currentHosxpVn, data.hn || null);
  } else if (!state.currentVn && currentHosxpVn) {
    // หน้าต่างเพิ่งเปิดขึ้นมาครั้งแรก
    state.lastHosxpVn = currentHosxpVn;
    loadPatientData(currentHosxpVn, data.hn || null);
  } else if (!state.isManualSearchActive && currentHosxpVn && currentHosxpVn !== state.currentVn) {
    loadPatientData(currentHosxpVn, data.hn || null);
  } else if (data.live_diag !== undefined && data.live_diag !== state.currentLiveDiag) {
    state.currentLiveDiag = data.live_diag || '';
    if (state.currentPatientData && (!state.isManualSearchActive || state.currentVn === currentHosxpVn)) {
      renderDrugAndHerbs(
        state.currentPatientData.patient || {},
        state.currentPatientData.screening || {},
        state.currentPatientData.labs || [],
        state.currentPatientData.diagnoses || [],
        state.currentPatientData.medications || [],
        state.currentPatientData.visit || {},
        state.currentPatientData.recentMeds30d || []
      );
    }
  }
}

async function checkActiveSessionOnce() {
  try {
    const res = await fetch('/api/sync-patient');
    if (!res.ok) {
      if (state.assistantSessionActive) {
        state.consecutiveInactivePolls += 1;
        if (state.consecutiveInactivePolls >= 2) setAssistantSessionActive(false);
      }
      return;
    }
    const data = await res.json();
    handleSyncData(data);
  } catch (err) {
    // ออฟไลน์
    if (state.assistantSessionActive && Date.now() - state.lastSessionHeartbeatAt > 35000) setAssistantSessionActive(false);
  }
}

// ปิด Modal และ Dropdown ของคนไข้เดิมอัตโนมัติเมื่อเลือกคนไข้ใหม่
function closePatientModals() {
  if (typeof closeHistoryModal === 'function') {
    closeHistoryModal();
  } else {
    const histModal = document.getElementById('historyModal');
    if (histModal) histModal.style.display = 'none';
  }
  if (typeof closeHerbModal === 'function') {
    closeHerbModal();
  } else {
    const herbModal = document.getElementById('herbModal');
    if (herbModal) herbModal.style.display = 'none';
  }
  const visitDropdown = document.getElementById('visitDropdownList');
  if (visitDropdown) visitDropdown.style.display = 'none';
  const searchDropdown = document.getElementById('searchDropdownList');
  if (searchDropdown) searchDropdown.style.display = 'none';
}

// ─── 3. โหลดข้อมูลคลินิกและผลแล็บจาก Server ───
async function loadPatientData(vn, hn) {
  if (!vn) return;
  const allergyBanner = document.getElementById('allergyBanner');
  if (allergyBanner) allergyBanner.hidden = true;
  const isChanged = (state.currentVn !== vn);
  if (isChanged) {
    state.currentLiveDiag = '';
    resetAiPanel();
    // เคลียร์ Modal ประวัติ/สมุนไพรของคนไข้เดิมไม่ให้ค้างบังหน้าจอเมื่อเปลี่ยนคนไข้
    closePatientModals();
  }
  state.currentVn = vn;
  state.currentHn = hn || null;

  setSyncState(true, state.isManualSearchActive ? 'ค้นหาเอง' : 'กำลังโหลด...');

  try {
    const res = await fetch(`/api/assistant/visit-data/${encodeURIComponent(vn)}`);
    if (res.status === 423) { setAssistantSessionActive(false); return; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (!data.success) {
      throw new Error(data.error || 'ไม่พบข้อมูล Visit');
    }

    renderAssistant(data, isChanged);
    setSyncState(true, 'ซิงค์อัตโนมัติ');
  } catch (err) {
    console.warn('[Assistant] Load error:', err);
    setSyncState(false, 'ขัดข้อง');
  }
}

function setupPatientSearch() {
  const btnToggle = document.getElementById('btnToggleSearch');
  const searchBox = document.getElementById('patientSearchBox');
  const inputSearch = document.getElementById('inputPatientSearch');
  const btnClear = document.getElementById('btnSearchClear');
  const dropdownList = document.getElementById('searchDropdownList');

  btnToggle?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!searchBox) return;
    const isHidden = (searchBox.style.display === 'none' || !searchBox.style.display);
    searchBox.style.display = isHidden ? 'block' : 'none';
    if (isHidden) {
      inputSearch?.focus();
      inputSearch?.select();
    } else {
      if (dropdownList) dropdownList.style.display = 'none';
    }
  });

  btnClear?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (inputSearch) inputSearch.value = '';
    btnClear.style.display = 'none';
    if (dropdownList) {
      dropdownList.innerHTML = '';
      dropdownList.style.display = 'none';
    }
    inputSearch?.focus();
  });

  inputSearch?.addEventListener('input', () => {
    const query = (inputSearch.value || '').trim();
    if (btnClear) btnClear.style.display = query ? 'inline-flex' : 'none';

    if (state.searchDebounceTimer) clearTimeout(state.searchDebounceTimer);

    if (!query) {
      if (dropdownList) {
        dropdownList.innerHTML = '';
        dropdownList.style.display = 'none';
      }
      return;
    }

    state.searchDebounceTimer = setTimeout(() => {
      performPatientSearch(query);
    }, 250);
  });

  inputSearch?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (dropdownList) dropdownList.style.display = 'none';
      if (searchBox) searchBox.style.display = 'none';
    } else if (e.key === 'Enter') {
      const firstItem = dropdownList?.querySelector('.search-item');
      if (firstItem) {
        firstItem.click();
      }
    }
  });

  // ปิด Dropdown เมื่อคลิกนอกพื้นที่
  document.addEventListener('click', (e) => {
    if (searchBox && !searchBox.contains(e.target) && e.target !== btnToggle) {
      if (dropdownList) dropdownList.style.display = 'none';
    }
  });
}

async function performPatientSearch(q) {
  const dropdownList = document.getElementById('searchDropdownList');
  if (!dropdownList) return;

  dropdownList.style.display = 'flex';
  dropdownList.innerHTML = '<div class="search-loading">กำลังค้นหาผู้ป่วย...</div>';

  try {
    const res = await fetch(`/api/assistant/search?q=${encodeURIComponent(q)}&limit=15`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `ค้นหาไม่สำเร็จ (HTTP ${res.status})`);
    const list = data.results || [];

    if (list.length === 0) {
      dropdownList.innerHTML = '<div class="search-empty">ไม่พบผู้ป่วยที่ตรงกับคำค้นหา</div>';
      return;
    }

    dropdownList.innerHTML = list.map(item => {
      const sexText = item.sex === '1' ? 'ชาย' : (item.sex === '2' ? 'หญิง' : '');
      const ageText = item.age ? `${item.age} ปี` : '';
      const dateText = item.vstdate_thai || item.vstdate || '';

      return `
        <div class="search-item" data-vn="${escapeHtml(item.vn || '')}" data-hn="${escapeHtml(item.hn || '')}">
          <div class="search-item-line1">
            <span class="search-hn-badge">HN ${escapeHtml(item.hn || '-')}</span>
            <span class="search-item-name">${escapeHtml(item.patient_name || '')}</span>
            <span class="search-item-meta">${escapeHtml(ageText)} ${escapeHtml(sexText)}</span>
          </div>
          <div class="search-item-line2">
            <span>VN: <b>${escapeHtml(item.vn || '-')}</b></span>
            <span>${escapeHtml(dateText)}</span>
          </div>
        </div>
      `;
    }).join('');

    dropdownList.querySelectorAll('.search-item').forEach(el => {
      el.addEventListener('click', () => {
        const vn = el.getAttribute('data-vn');
        const hn = el.getAttribute('data-hn');
        if (vn) {
          state.isManualSearchActive = true; // ค้างคนไข้ที่ค้นหาเองไว้ ไม่เปลี่ยนตาม HOSxP จนกว่าจะเลือกคนไข้ใหม่บน HOSxP
          loadPatientData(vn, hn);
          dropdownList.style.display = 'none';
          const searchBox = document.getElementById('patientSearchBox');
          if (searchBox) searchBox.style.display = 'none';
        }
      });
    });

  } catch (err) {
    dropdownList.innerHTML = `<div class="search-empty" style="color: #ef4444;">เกิดข้อผิดพลาด: ${escapeHtml(err.message)}</div>`;
  }
}

// ─── 5. ระบบดูประวัติย้อนหลัง 10 ครั้งล่าสุด (ความดัน / ไต / น้ำตาล / ผลแล็บ) ───

function setupVisitPicker() {
  const btnSelect = document.getElementById('btnSelectVisit');
  const dropdown = document.getElementById('visitDropdownList');
  if (!btnSelect || !dropdown) return;

  let currentVisitLimit = 12;

  async function fetchAndRenderVisits(limit) {
    dropdown.innerHTML = '<div style="padding: 12px; text-align: center; color: #64748b; font-size: 11px;">กำลังโหลดประวัติ Visit...</div>';
    try {
      const res = await fetch(`/api/assistant/patient-visits/${encodeURIComponent(state.currentHn)}?limit=${limit}`);
      const json = await res.json();
      const visits = json.visits || [];

      if (visits.length === 0) {
        dropdown.innerHTML = '<div style="padding: 12px; text-align: center; color: #94a3b8; font-size: 11px;">ไม่พบประวัติ Visit อื่นๆ</div>';
        return;
      }

      dropdown.innerHTML = visits.map(v => {
        const isActive = (v.vn === state.currentVn);
        const timeText = v.vsttime ? v.vsttime.slice(0, 5) + ' น.' : '';
        const diagText = v.diag_text ? `วินิจฉัย: ${escapeHtml(v.diag_text)}` : (v.cc ? `CC: ${escapeHtml(v.cc.slice(0, 45))}` : '');

        return `
          <div class="visit-item ${isActive ? 'active' : ''}" data-vn="${escapeHtml(v.vn)}">
            <div class="visit-item-line1">
              <span>🗓️ ${escapeHtml(v.vstdate_thai || v.vstdate)} ${timeText ? `<span style="font-size:10px;color:#64748b;font-weight:normal;">(${timeText})</span>` : ''}</span>
              <span class="visit-item-dep">${escapeHtml(v.department_name || 'OPD')}</span>
            </div>
            <div class="visit-item-line2">
              <span>VN: <b>${escapeHtml(v.vn)}</b></span>
              <span style="color: #0f766e; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${diagText}</span>
            </div>
          </div>
        `;
      }).join('');

      dropdown.querySelectorAll('.visit-item').forEach(el => {
        el.addEventListener('click', () => {
          const chosenVn = el.getAttribute('data-vn');
          if (chosenVn) {
            state.isManualSearchActive = true;
            loadPatientData(chosenVn, state.currentHn);
            dropdown.style.display = 'none';
          }
        });
      });

      // ถ้าผลลัพธ์มีจำนวนถึง limit แสดงปุ่มดู visit เพิ่มเติมต่อท้าย
      if (visits.length >= limit && limit < 100) {
        const wrapMore = document.createElement('div');
        wrapMore.className = 'visit-load-more-wrap';
        wrapMore.innerHTML = '<button type="button" class="btn-load-more-visits">ดู visit เพิ่มเติม (+15)</button>';
        const btnMore = wrapMore.querySelector('button');
        btnMore.addEventListener('click', (e) => {
          e.stopPropagation();
          currentVisitLimit += 15;
          fetchAndRenderVisits(currentVisitLimit);
        });
        dropdown.appendChild(wrapMore);
      }

    } catch (err) {
      dropdown.innerHTML = `<div style="padding: 12px; text-align: center; color: #ef4444; font-size: 11px;">โหลดไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
    }
  }

  btnSelect.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!state.currentHn) {
      showAppNotice('กรุณาเลือกหรือรอโหลดข้อมูลคนไข้ก่อนเลือก Visit', 'warning');
      return;
    }

    const isHidden = (dropdown.style.display === 'none' || !dropdown.style.display);
    dropdown.style.display = isHidden ? 'flex' : 'none';

    if (isHidden) {
      currentVisitLimit = 12;
      fetchAndRenderVisits(currentVisitLimit);
    }
  });

  document.addEventListener('click', (e) => {
    if (dropdown && !dropdown.contains(e.target) && e.target !== btnSelect) {
      dropdown.style.display = 'none';
    }
  });
}

export { setAssistantSessionActive, loadPatientData };
