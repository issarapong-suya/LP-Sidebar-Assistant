// server/public/assistant/js/demo-mode.js — PDPA-Safe Executive Demo Mode Controller
// Loaded cleanly by main.js; ZERO network requests & ZERO DOM mutation unless ?demo=1 is present.
import { state } from './state.js';
import { renderAssistant } from './renderers.js';
import { closeHistoryModal } from './history-modal.js';
import { closeHerbModal, setSyncState } from './ui-utils.js';
import { resetAiPanel, refreshLocalAiStatus, refreshAiSuggestions } from './ai-panel.js';

let demoCases = [];
let activeCaseIndex = -1;
let isCollapsed = false;
let loadRequestSeq = 0;
let keyboardBound = false;
let switcherEls = null;

export function isDemoModeRequested() {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('demo') === '1';
  } catch (_) {
    return false;
  }
}

function getRequestedCaseId() {
  try {
    const params = new URLSearchParams(window.location.search);
    return String(params.get('case') || '').trim();
  } catch (_) {
    return '';
  }
}

function normalizeSeverity(sev) {
  const s = String(sev || '').toLowerCase();
  if (s === 'critical' || s === 'danger' || s === 'high') return 'critical';
  if (s === 'warning' || s === 'warn' || s === 'medium') return 'warning';
  if (s === 'success' || s === 'normal' || s === 'ok') return 'success';
  return 'info';
}

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function showDemoDisabledNotice(message = '') {
  document.body.classList.add('demo-mode', 'session-locked');
  const existing = document.getElementById('demoDisabledOverlay');
  if (existing) existing.remove();

  const overlay = createEl('section', 'demo-disabled-overlay');
  overlay.id = 'demoDisabledOverlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'demoDisabledTitle');

  const card = createEl('div', 'demo-disabled-card');
  const icon = createEl('div', 'demo-disabled-icon', '🎭');
  icon.setAttribute('aria-hidden', 'true');

  const title = createEl('h1', 'demo-disabled-title', 'โหมดนำเสนอเคสตัวอย่างถูกปิดใช้งานอยู่');
  title.id = 'demoDisabledTitle';

  const desc = createEl('p', 'demo-disabled-desc');
  desc.append(
    message || 'เพื่อความปลอดภัยของโรงพยาบาล โหมดนำเสนอข้อมูลจำลอง (PDPA-Safe Demo Mode) ถูกปิดไว้เป็นค่าเริ่มต้น ผู้ดูแลระบบสามารถเปิดใช้งานได้ที่หน้า '
  );
  if (!message) {
    const strong = createEl('strong', '', 'Setup → โหมดนำเสนอเคสตัวอย่าง');
    desc.append(strong, ' จากเครื่องเซิร์ฟเวอร์');
  }

  const actions = createEl('div', 'demo-disabled-actions');
  const linkAssistant = createEl('a', 'demo-notice-btn demo-notice-btn--primary', '← กลับระบบจริง (/assistant/)');
  linkAssistant.href = '/assistant/';

  const linkSetup = createEl('a', 'demo-notice-btn demo-notice-btn--secondary', '⚙️ ไปหน้า Setup');
  linkSetup.href = '/setup/';

  actions.append(linkAssistant, linkSetup);
  card.append(icon, title, desc, actions);
  overlay.append(card);
  document.body.append(overlay);
}

function closeOpenOverlays() {
  try { closeHistoryModal(); } catch (_) {}
  try { closeHerbModal(); } catch (_) {}
  const visitDropdown = document.getElementById('visitDropdownList');
  if (visitDropdown) visitDropdown.style.display = 'none';
  const searchDropdown = document.getElementById('searchDropdownList');
  if (searchDropdown) searchDropdown.style.display = 'none';
}

function updateUrlCaseParam(caseId) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('demo', '1');
    if (caseId) url.searchParams.set('case', caseId);
    window.history.replaceState({}, '', url.toString());
  } catch (_) {}
}

function updateSwitcherUi() {
  if (!switcherEls) return;
  const total = demoCases.length;
  const current = demoCases[activeCaseIndex] || null;
  const {
    counter, select, prevBtn, nextBtn, chipStrip, metaBadge, metaText, bar, collapseBtn
  } = switcherEls;

  if (counter) {
    counter.textContent = total > 0 && activeCaseIndex >= 0
      ? `เคส ${activeCaseIndex + 1}/${total}`
      : `เคส 0/${total}`;
  }
  if (select && current && select.value !== current.id) {
    select.value = current.id;
  }
  if (prevBtn) prevBtn.disabled = total <= 1;
  if (nextBtn) nextBtn.disabled = total <= 1;

  if (metaBadge) {
    if (current) {
      const sev = normalizeSeverity(current.badgeSeverity);
      metaBadge.className = `demo-case-meta-badge demo-sev--${sev}`;
      metaBadge.textContent = current.badge || current.category || 'ตัวอย่าง';
      metaBadge.hidden = false;
    } else {
      metaBadge.hidden = true;
    }
  }
  if (metaText) {
    metaText.textContent = current ? (current.summary || current.title || '') : '';
    metaText.title = current ? (current.summary || current.title || '') : '';
  }

  if (chipStrip) {
    let activeChip = null;
    chipStrip.querySelectorAll('.demo-case-chip').forEach((chip) => {
      const isAct = current && chip.dataset.caseId === current.id;
      chip.classList.toggle('active', Boolean(isAct));
      chip.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      if (isAct) activeChip = chip;
    });
    if (activeChip && typeof activeChip.scrollIntoView === 'function') {
      try {
        activeChip.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      } catch (_) {}
    }
  }

  if (bar) bar.classList.toggle('is-collapsed', isCollapsed);
  if (collapseBtn) {
    collapseBtn.textContent = isCollapsed ? '▾ แสดงแถบเคส' : '▴ ซ่อนแถบ';
    collapseBtn.title = isCollapsed
      ? 'ขยายแถบสลับเคสตัวอย่าง'
      : 'ย่อแถบสลับเคสเพื่อให้หน้าจอดูสะอาดตาสำหรับนำเสนอ/จับภาพ';
  }
}

function stepDemoCase(delta) {
  if (demoCases.length === 0) return;
  const baseIdx = activeCaseIndex >= 0 ? activeCaseIndex : 0;
  const nextIdx = (baseIdx + delta + demoCases.length) % demoCases.length;
  const nextCase = demoCases[nextIdx];
  if (nextCase?.id) selectDemoCase(nextCase.id);
}

function buildSwitcherBar() {
  const existing = document.getElementById('demoSwitcherBar');
  if (existing) existing.remove();

  const bar = createEl('aside', 'demo-switcher-bar');
  bar.id = 'demoSwitcherBar';
  bar.setAttribute('aria-label', 'แถบสลับเคสตัวอย่าง PDPA-Safe');

  const inner = createEl('div', 'demo-switcher-inner');

  // Top row: badge + counter + collapse + exit
  const topRow = createEl('div', 'demo-bar-top');
  const badgeGroup = createEl('div', 'demo-badge-group');
  const badge = createEl('span', 'demo-mode-badge', '🎭 โหมดนำเสนอ (ข้อมูลจำลอง PDPA-Safe)');
  const counter = createEl('span', 'demo-case-counter', `เคส 0/${demoCases.length}`);
  badgeGroup.append(badge, counter);

  const actions = createEl('div', 'demo-bar-actions');
  const kbdHint = createEl('span', 'demo-kbd-hint', 'Alt+←/→');
  const collapseBtn = createEl('button', 'demo-bar-btn', '▴ ซ่อนแถบ');
  collapseBtn.type = 'button';
  collapseBtn.id = 'btnDemoCollapse';
  collapseBtn.addEventListener('click', () => {
    isCollapsed = !isCollapsed;
    updateSwitcherUi();
  });

  const exitBtn = createEl('button', 'demo-bar-btn demo-bar-btn--exit', '← กลับระบบจริง');
  exitBtn.type = 'button';
  exitBtn.id = 'btnDemoExit';
  exitBtn.title = 'ออกจากโหมดนำเสนอและกลับสู่ระบบ HOSxP ปกติ';
  exitBtn.addEventListener('click', () => {
    window.location.href = '/assistant/';
  });

  actions.append(kbdHint, collapseBtn, exitBtn);
  topRow.append(badgeGroup, actions);

  // Navigation row: Prev / Select / Next
  const navRow = createEl('div', 'demo-nav-row');
  const prevBtn = createEl('button', 'demo-nav-arrow', '‹');
  prevBtn.type = 'button';
  prevBtn.id = 'btnDemoPrev';
  prevBtn.title = 'เคสก่อนหน้า (Alt+←)';
  prevBtn.setAttribute('aria-label', 'เคสก่อนหน้า');
  prevBtn.addEventListener('click', () => stepDemoCase(-1));

  const select = createEl('select', 'demo-case-select');
  select.id = 'demoCaseSelect';
  select.setAttribute('aria-label', 'เลือกเคสตัวอย่าง');
  demoCases.forEach((c, idx) => {
    const opt = document.createElement('option');
    opt.value = c.id;
    const prefix = c.badge ? `[${c.badge}] ` : '';
    opt.textContent = `${idx + 1}. ${prefix}${c.title || c.shortLabel || c.id}`;
    select.append(opt);
  });
  select.addEventListener('change', () => {
    if (select.value) selectDemoCase(select.value);
  });

  const nextBtn = createEl('button', 'demo-nav-arrow', '›');
  nextBtn.type = 'button';
  nextBtn.id = 'btnDemoNext';
  nextBtn.title = 'เคสถัดไป (Alt+→)';
  nextBtn.setAttribute('aria-label', 'เคสถัดไป');
  nextBtn.addEventListener('click', () => stepDemoCase(1));

  navRow.append(prevBtn, select, nextBtn);

  // Active case summary ribbon
  const metaRow = createEl('div', 'demo-case-meta');
  const metaBadge = createEl('span', 'demo-case-meta-badge demo-sev--info', '');
  metaBadge.hidden = true;
  const metaText = createEl('span', 'demo-case-meta-text', '');
  metaRow.append(metaBadge, metaText);

  // Scrollable quick-chip strip
  const chipStrip = createEl('div', 'demo-chip-strip');
  chipStrip.id = 'demoChipStrip';
  chipStrip.setAttribute('role', 'group');
  chipStrip.setAttribute('aria-label', 'รายการเคสตัวอย่างทั้งหมด');
  demoCases.forEach((c, idx) => {
    const sev = normalizeSeverity(c.badgeSeverity);
    const chip = createEl('button', 'demo-case-chip');
    chip.type = 'button';
    chip.dataset.caseId = c.id;
    chip.title = `${idx + 1}. ${c.title || c.shortLabel || c.id}${c.summary ? ' — ' + c.summary : ''}`;
    const dot = createEl('span', `demo-chip-dot demo-chip-dot--${sev}`);
    dot.setAttribute('aria-hidden', 'true');
    const lbl = createEl('span', '', c.shortLabel || c.title || `เคส ${idx + 1}`);
    chip.append(dot, lbl);
    chip.addEventListener('click', () => selectDemoCase(c.id));
    chipStrip.append(chip);
  });

  inner.append(topRow, navRow, metaRow, chipStrip);
  bar.append(inner);

  const header = document.querySelector('.assistant-header');
  if (header && header.parentNode) {
    header.parentNode.insertBefore(bar, header);
  } else {
    document.body.prepend(bar);
  }

  switcherEls = { bar, counter, select, prevBtn, nextBtn, chipStrip, metaBadge, metaText, collapseBtn };
  updateSwitcherUi();
}

function bindDemoKeyboardShortcuts() {
  if (keyboardBound) return;
  keyboardBound = true;
  window.addEventListener('keydown', (e) => {
    if (!state.demoMode || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea') return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepDemoCase(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepDemoCase(1);
    }
  });
}

function decorateDemoDisabledSearchHint() {
  const vnControls = document.querySelector('.vn-controls');
  if (!vnControls || vnControls.querySelector('.demo-disabled-badge')) return;
  const tag = createEl('span', 'demo-disabled-badge', '🔒 ค้นหาจริงปิดอยู่');
  tag.title = 'ในโหมดนำเสนอ ระบบจะปิดการค้นหาและไม่เชื่อมต่อฐาน HOSxP จริง';
  vnControls.prepend(tag);
}

export async function selectDemoCase(id, opts = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) return false;
  const seq = ++loadRequestSeq;

  const idx = demoCases.findIndex((c) => c.id === targetId);
  if (idx >= 0) activeCaseIndex = idx;

  resetAiPanel();
  closeOpenOverlays();
  if (switcherEls?.bar) switcherEls.bar.classList.add('is-loading');
  setSyncState(true, 'กำลังโหลดเคส...');

  try {
    const res = await fetch(`/api/demo/visit/${encodeURIComponent(targetId)}`, { cache: 'no-store' });
    if (seq !== loadRequestSeq) return false;
    const data = await res.json().catch(() => ({}));
    if (res.status === 403) {
      showDemoDisabledNotice(data.error || '');
      return false;
    }
    if (!res.ok || !data.success) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }

    state.currentDemoCaseId = targetId;
    state.currentLiveDiag = '';
    state.currentVn = data?.visit?.vn || targetId;
    state.currentHn = data?.patient?.hn || null;
    state.isManualSearchActive = true;

    renderAssistant(data, true);
    updateSwitcherUi();
    if (opts.updateUrl !== false) updateUrlCaseParam(targetId);

    setSyncState(true, 'ข้อมูลจำลอง');
    await refreshLocalAiStatus();
    if (seq === loadRequestSeq && state.demoLocalAiEnabled) {
      refreshAiSuggestions(targetId);
    }
    return true;
  } catch (err) {
    if (seq !== loadRequestSeq) return false;
    console.warn('[DemoMode] Failed to load demo case:', err);
    setSyncState(false, 'โหลดเคสไม่สำเร็จ');
    return false;
  } finally {
    if (seq === loadRequestSeq && switcherEls?.bar) {
      switcherEls.bar.classList.remove('is-loading');
    }
  }
}

export function reloadCurrentDemoCase() {
  if (!state.demoMode) return Promise.resolve(false);
  const id = state.currentDemoCaseId || demoCases[0]?.id;
  if (!id) return Promise.resolve(false);
  return selectDemoCase(id, { updateUrl: false });
}

export async function initDemoMode({ setAssistantSessionActive } = {}) {
  state.demoMode = true;
  state.demoLocalAiEnabled = false;
  state.demoLocalAiModel = '';
  state.currentDemoCaseId = '';
  document.body.classList.add('demo-mode');

  try {
    const statusRes = await fetch('/api/demo/status', { cache: 'no-store' });
    const statusData = await statusRes.json().catch(() => ({}));
    if (!statusRes.ok || statusData.enabled !== true) {
      showDemoDisabledNotice(statusData.error || '');
      return { enabled: false };
    }

    state.demoLocalAiEnabled = Boolean(statusData.localAiEnabled);
    state.demoLocalAiModel = String(statusData.model || statusData.localAiModel || '');

    // Bypass HOSxP login overlay & mark session active in isolated demo mode
    if (typeof setAssistantSessionActive === 'function') {
      setAssistantSessionActive(true, 'โหมดนำเสนอ (PDPA-Safe)', 'demo');
    } else {
      document.body.classList.remove('session-locked');
      const overlay = document.getElementById('sessionLockOverlay');
      if (overlay) overlay.hidden = true;
    }

    const casesRes = await fetch('/api/demo/cases', { cache: 'no-store' });
    const casesData = await casesRes.json().catch(() => ({}));
    if (casesRes.status === 403) {
      showDemoDisabledNotice(casesData.error || '');
      return { enabled: false };
    }
    if (!casesRes.ok) {
      throw new Error(casesData.error || `HTTP ${casesRes.status}`);
    }

    demoCases = Array.isArray(casesData.cases) ? casesData.cases : [];
    state.demoCases = demoCases;
    buildSwitcherBar();
    decorateDemoDisabledSearchHint();
    bindDemoKeyboardShortcuts();

    if (demoCases.length === 0) {
      setSyncState(false, 'ไม่พบเคสตัวอย่าง');
      return { enabled: true, caseCount: 0 };
    }

    const requestedId = getRequestedCaseId();
    const initialCase = demoCases.find((c) => c.id === requestedId) || demoCases[0];
    await selectDemoCase(initialCase.id, { updateUrl: Boolean(requestedId && initialCase.id === requestedId) });
    return { enabled: true, caseCount: demoCases.length };
  } catch (err) {
    console.warn('[DemoMode] Init error:', err);
    showDemoDisabledNotice('ไม่สามารถโหลดข้อมูลโหมดนำเสนอได้ในขณะนี้ กรุณาตรวจสอบการเชื่อมต่อเซิร์ฟเวอร์');
    return { enabled: false, error: err?.message || 'init failed' };
  }
}

/**
 * Hidden presenter gesture: press and drag left-to-right (>= 60px) across
 * `.loca-brand.loca-brand--compact` (header) or `.loca-brand.loca-brand--login` (login screen).
 * Checks `/api/demo/status` lazily ONLY when the gesture completes — ZERO extra network calls
 * and ZERO visible UI hints on normal hospital workstations.
 */
export function setupSecretDemoGesture() {
  const targets = document.querySelectorAll('.loca-brand.loca-brand--compact, .loca-brand.loca-brand--login');
  if (!targets.length) return;

  let checking = false;
  targets.forEach((el) => {
    let startX = null;
    let startY = null;
    let startTime = 0;

    const reset = () => {
      startX = null;
      startY = null;
      startTime = 0;
    };

    const onDown = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      startX = e.clientX;
      startY = e.clientY;
      startTime = Date.now();
    };

    const onMove = (e) => {
      if (startX === null) return;
      if (Math.abs(e.clientX - startX) > 12) {
        e.preventDefault();
      }
    };

    const onUp = async (e) => {
      if (startX === null) return;
      const dx = e.clientX - startX;
      const dy = Math.abs(e.clientY - startY);
      const elapsed = Date.now() - startTime;
      reset();

      if (dx >= 60 && dy <= 45 && elapsed <= 1500 && !checking) {
        checking = true;
        try {
          const res = await fetch('/api/demo/status', { cache: 'no-store' });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.enabled === true) {
            window.location.href = '/assistant/?demo=1';
          }
        } catch (_) {
          // Stay silently on normal screen when unavailable/disabled
        } finally {
          checking = false;
        }
      }
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', reset);
    el.addEventListener('pointerleave', (e) => {
      if (startX !== null && (e.clientX - startX) >= 60 && Math.abs(e.clientY - startY) <= 45) {
        onUp(e);
      } else {
        reset();
      }
    });
    el.style.userSelect = 'none';
    el.style.webkitUserSelect = 'none';
    el.style.touchAction = 'pan-y';
  });
}
