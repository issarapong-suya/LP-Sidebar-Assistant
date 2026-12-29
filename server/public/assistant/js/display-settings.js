// server/public/assistant/js/display-settings.js — Hospital Display Defaults, Offline Font Picker & Per-Device Overrides
import { state } from './state.js';
import { FONT_SCALES, applyFontScale } from './ui-utils.js';

export const AVAILABLE_FONTS = [
  'Sarabun',
  'Noto Sans Thai',
  'Prompt',
  'IBM Plex Sans Thai',
  'Kanit',
  'Google Sans'
];

export const DEFAULT_UI_CONFIG = {
  defaultFont: 'Sarabun',
  defaultFontScale: 100,
  defaultWindowWidth: 480,
  defaultWindowHeight: 900,
  fitScreenHeight: true,
  availableFonts: AVAILABLE_FONTS
};

const STORAGE_FONT_KEY = 'da_font_family';
const STORAGE_SCALE_KEY = 'da_font_scale';
const LEGACY_SCALE_KEY = 'doc_sidebar_font_scale';

let hospitalConfig = { ...DEFAULT_UI_CONFIG };
let resizeTimer = null;

/**
 * Computes proportional UI zoom for maximized / Portrait secondary monitors
 * using outer window dimensions so applying CSS zoom never causes a resize loop.
 */
export function computeAutoViewportZoom(winW, winH) {
  const w = Number(winW) || 0;
  const h = Number(winH) || 0;
  if (w < 680) return { zoom: 1, mode: 'sidebar' };
  const isPortrait = h > w * 1.1;
  if (isPortrait) {
    if (w >= 1000) {
      const z = Math.min(1.5, Math.max(1.3, Number((w / 760).toFixed(2))));
      return { zoom: z, mode: 'portrait-max' };
    }
    if (w >= 860) return { zoom: 1.24, mode: 'portrait-max' };
    return { zoom: 1.12, mode: 'portrait-max' };
  }
  if (w >= 1200) {
    return { zoom: 1.2, mode: 'landscape-max' };
  }
  if (w >= 820) {
    return { zoom: 1.1, mode: 'wide' };
  }
  return { zoom: 1, mode: 'sidebar' };
}

export function applyAutoViewportScale() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1;
  const w = window.outerWidth || window.innerWidth || 0;
  const h = window.outerHeight || window.innerHeight || 0;
  const { zoom, mode } = computeAutoViewportZoom(w, h);
  const root = document.documentElement;
  if (root?.style) {
    root.style.setProperty('--auto-viewport-zoom', String(zoom));
    root.style.zoom = zoom === 1 ? '' : String(zoom);
  }
  if (document.body?.classList) {
    document.body.classList.toggle('viewport-portrait-max', mode === 'portrait-max');
    document.body.classList.toggle('viewport-landscape-max', mode === 'landscape-max');
    document.body.classList.toggle('viewport-auto-scaled', zoom > 1);
  }
  const scaleEl = document.getElementById('fontScaleText');
  if (scaleEl) {
    scaleEl.title = zoom > 1
      ? `ปรับสัดส่วนอัตโนมัติ ${Math.round(zoom * 100)}% สำหรับ${mode === 'portrait-max' ? 'จอแนวตั้ง' : 'จอขยายใหญ่'} — กด A-/A+ เพื่อปรับเพิ่ม/ลดได้`
      : 'ขนาดตัวอักษรปัจจุบัน (กด A-/A+ เพื่อปรับ)';
  }
  return zoom;
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeUiConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fonts = Array.isArray(src.availableFonts) && src.availableFonts.length > 0
    ? src.availableFonts.map((f) => String(f || '').trim()).filter((f) => AVAILABLE_FONTS.includes(f))
    : [];
  const availableFonts = fonts.length > 0 ? fonts : [...AVAILABLE_FONTS];
  const rawFont = String(src.defaultFont || '').trim();
  const defaultFont = availableFonts.includes(rawFont) ? rawFont : 'Sarabun';
  return {
    defaultFont,
    defaultFontScale: clampInt(src.defaultFontScale, 85, 130, 100),
    defaultWindowWidth: clampInt(src.defaultWindowWidth, 360, 960, 480),
    defaultWindowHeight: clampInt(src.defaultWindowHeight, 560, 1200, 900),
    fitScreenHeight: src.fitScreenHeight !== undefined ? Boolean(src.fitScreenHeight) : true,
    availableFonts
  };
}

function getSavedFontOverride() {
  try {
    const saved = String(localStorage.getItem(STORAGE_FONT_KEY) || '').trim();
    return AVAILABLE_FONTS.includes(saved) ? saved : '';
  } catch (_) {
    return '';
  }
}

function getSavedScaleOverride() {
  try {
    const raw = localStorage.getItem(STORAGE_SCALE_KEY) ?? localStorage.getItem(LEGACY_SCALE_KEY);
    if (raw === null || raw === '') return null;
    const num = parseInt(raw, 10);
    return Number.isFinite(num) && num >= 85 && num <= 130 ? num : null;
  } catch (_) {
    return null;
  }
}

export function applyFontFamily(fontName, persist = false) {
  const safeFont = AVAILABLE_FONTS.includes(fontName) ? fontName : hospitalConfig.defaultFont;
  if (typeof document !== 'undefined' && document.documentElement?.style) {
    document.documentElement.style.setProperty(
      '--app-font-family',
      `'${safeFont}', system-ui, -apple-system, 'Segoe UI', Tahoma, sans-serif`
    );
  }
  if (persist) {
    try { localStorage.setItem(STORAGE_FONT_KEY, safeFont); } catch (_) {}
  }
  updateFontPickerActiveState(safeFont, Boolean(getSavedFontOverride()));
  return safeFont;
}

export function applyDefaultWindowSize(force = false) {
  if (typeof window === 'undefined' || typeof window.resizeTo !== 'function') return false;
  // Do not surprise users on regular full-screen browser tabs unless explicitly requested or in a popup window.
  const isPopup = Boolean(window.opener) || (window.outerWidth > 0 && window.outerWidth < 1000 && window.menubar?.visible === false);
  if (!force && !isPopup) return false;
  try {
    const w = clampInt(hospitalConfig.defaultWindowWidth, 360, 960, 480);
    const maxAvailH = Number(window.screen?.availHeight) || 1200;
    const h = hospitalConfig.fitScreenHeight
      ? Math.max(560, Math.min(1200, maxAvailH))
      : clampInt(hospitalConfig.defaultWindowHeight, 560, 1200, 900);
    window.resizeTo(w, h);
    return true;
  } catch (_) {
    return false;
  }
}

function syncScaleIndex(scale) {
  let closestIdx = 0;
  let bestDiff = Infinity;
  FONT_SCALES.forEach((s, idx) => {
    const diff = Math.abs(s - scale);
    if (diff < bestDiff) {
      bestDiff = diff;
      closestIdx = idx;
    }
  });
  state.currentFontScaleIndex = closestIdx;
}

function updateFontPickerActiveState(activeFont, hasOverride) {
  const popover = document.getElementById('fontPickerPopover');
  const btn = document.getElementById('btnFontPicker');
  if (btn) {
    btn.title = hasOverride
      ? `ฟอนต์ปัจจุบัน: ${activeFont} (กำหนดเองในเครื่องนี้)`
      : `ฟอนต์ปัจจุบัน: ${activeFont} (ค่าเริ่มต้น รพ.)`;
  }
  if (!popover) return;
  popover.querySelectorAll('.font-picker-option').forEach((el) => {
    const key = el.dataset.font || '';
    if (key === '__default__') {
      el.classList.toggle('active', !hasOverride);
    } else {
      el.classList.toggle('active', hasOverride && key === activeFont);
    }
  });
}

function renderFontPickerOptions() {
  const popover = document.getElementById('fontPickerPopover');
  if (!popover) return;
  popover.replaceChildren();

  const heading = document.createElement('div');
  heading.className = 'font-picker-heading';
  heading.textContent = 'เลือกแบบอักษร (Font)';
  popover.append(heading);

  for (const fontName of hospitalConfig.availableFonts) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'font-picker-option';
    btn.dataset.font = fontName;
    btn.style.fontFamily = `'${fontName}', system-ui, sans-serif`;
    const nameSpan = document.createElement('span');
    nameSpan.textContent = fontName;
    const tagSpan = document.createElement('span');
    tagSpan.className = 'font-picker-tag';
    tagSpan.textContent = fontName === hospitalConfig.defaultFont ? 'ค่า รพ.' : 'กขค';
    btn.append(nameSpan, tagSpan);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyFontFamily(fontName, true);
      popover.hidden = true;
    });
    popover.append(btn);
  }

  const sep = document.createElement('div');
  sep.className = 'font-picker-sep';
  popover.append(sep);

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'font-picker-option font-picker-reset';
  resetBtn.dataset.font = '__default__';
  resetBtn.textContent = `↩ ค่าเริ่มต้น รพ. (${hospitalConfig.defaultFont} · ${hospitalConfig.defaultFontScale}%)`;
  resetBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    try {
      localStorage.removeItem(STORAGE_FONT_KEY);
      localStorage.removeItem(STORAGE_SCALE_KEY);
      localStorage.removeItem(LEGACY_SCALE_KEY);
    } catch (_) {}
    applyFontFamily(hospitalConfig.defaultFont, false);
    syncScaleIndex(hospitalConfig.defaultFontScale);
    applyFontScale(hospitalConfig.defaultFontScale, false);
    popover.hidden = true;
  });
  popover.append(resetBtn);

  const activeFont = getSavedFontOverride() || hospitalConfig.defaultFont;
  updateFontPickerActiveState(activeFont, Boolean(getSavedFontOverride()));
}

export async function loadHospitalUiConfig() {
  try {
    const res = await fetch('/api/assistant/ui-config', { cache: 'no-store' });
    if (!res.ok) return hospitalConfig;
    const data = await res.json();
    hospitalConfig = normalizeUiConfig(data);
    return hospitalConfig;
  } catch (_) {
    return hospitalConfig;
  }
}

export function setupDisplaySettings() {
  if (typeof window !== 'undefined') {
    window.daApplyDefaultWindowSize = applyDefaultWindowSize;
    window.daApplyAutoViewportScale = applyAutoViewportScale;
  }

  // Apply proportional auto-scaling for Portrait / Maximized monitors immediately & on resize
  applyAutoViewportScale();
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        applyAutoViewportScale();
      }, 120);
    });
  }

  // Apply saved per-device font or fallback default immediately
  const initialFont = getSavedFontOverride() || hospitalConfig.defaultFont;
  applyFontFamily(initialFont, false);

  const initialScale = getSavedScaleOverride();
  if (initialScale !== null) {
    syncScaleIndex(initialScale);
    applyFontScale(initialScale, false);
  }

  renderFontPickerOptions();

  const btnPicker = document.getElementById('btnFontPicker');
  const popover = document.getElementById('fontPickerPopover');
  if (btnPicker && popover) {
    btnPicker.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      popover.hidden = !popover.hidden;
    });
    document.addEventListener('click', (e) => {
      if (!popover.hidden && !popover.contains(e.target) && e.target !== btnPicker) {
        popover.hidden = true;
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !popover.hidden) {
        popover.hidden = true;
      }
    });
  }

  // Fetch hospital defaults asynchronously and apply where no per-device override exists
  loadHospitalUiConfig().then((cfg) => {
    renderFontPickerOptions();
    if (!getSavedFontOverride()) {
      applyFontFamily(cfg.defaultFont, false);
    }
    if (getSavedScaleOverride() === null) {
      syncScaleIndex(cfg.defaultFontScale);
      applyFontScale(cfg.defaultFontScale, false);
    }
    applyDefaultWindowSize(false);
  });
}

export { hospitalConfig };
