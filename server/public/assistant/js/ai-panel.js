// server/public/assistant/js/ai-panel.js — On-Demand Local AI Clinical Summary & Patient Counseling Panel
import { state } from './state.js';
import { escapeHtml, showAppNotice } from './ui-utils.js';

let aiEnabled = false;
let aiModel = '';
let activeController = null;
let lastPlainText = '';
let currentTask = '';

/**
 * Safely renders lightweight Markdown (bold, italic, bullets, paragraphs) after HTML-escaping all text.
 */
function renderSafeMarkdown(rawText, streaming = false) {
  const escaped = escapeHtml(String(rawText || ''));
  const lines = escaped.split(/\r?\n/);
  const html = [];
  let inList = false;

  const formatInline = (line) => line
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])_(.+?)_(?!\*)/g, '$1<em>$2</em>');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) {
        html.push('</ul>');
        inList = false;
      }
      continue;
    }
    const bulletMatch = line.match(/^(?:[-*•])\s+(.*)$/);
    if (bulletMatch) {
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${formatInline(bulletMatch[1])}</li>`);
    } else {
      if (inList) {
        html.push('</ul>');
        inList = false;
      }
      html.push(`<p>${formatInline(line)}</p>`);
    }
  }
  if (inList) html.push('</ul>');
  if (streaming) html.push('<span class="local-ai-cursor" aria-hidden="true"></span>');
  return html.join('');
}

function setUiGenerating(generating, statusText = '', isError = false) {
  const btnSummary = document.getElementById('btnAiSummary360');
  const btnCounsel = document.getElementById('btnAiCounseling');
  const btnStop = document.getElementById('btnAiStop');
  const btnCopy = document.getElementById('btnAiCopy');
  const statusEl = document.getElementById('localAiStatus');

  if (btnSummary) {
    btnSummary.disabled = generating;
    btnSummary.classList.toggle('active', generating && currentTask === 'summary360');
  }
  if (btnCounsel) {
    btnCounsel.disabled = generating;
    btnCounsel.classList.toggle('active', generating && currentTask === 'patient_counseling');
  }
  if (btnStop) btnStop.hidden = !generating;
  if (btnCopy) btnCopy.hidden = generating || !lastPlainText;
  if (statusEl) {
    statusEl.textContent = statusText;
    statusEl.classList.toggle('error', isError);
  }
}

function setHistoryMetaLabel(historyCounts) {
  const metaEl = document.getElementById('localAiHistoryMeta');
  if (!metaEl) return;
  if (!historyCounts || typeof historyCounts !== 'object') {
    metaEl.textContent = '';
    metaEl.hidden = true;
    return;
  }
  const pastVisits = Number(historyCounts.pastVisits) || 0;
  const historicalLabs = Number(historyCounts.historicalLabs) || 0;
  const historicalVitals = Number(historyCounts.historicalVitals) || 0;
  const pastMeds = Number(historyCounts.pastMeds) || 0;
  const parts = [];
  if (pastVisits > 0) parts.push(`Visit ย้อนหลัง ${pastVisits} ครั้ง`);
  if (historicalLabs > 0) parts.push(`ผลแล็บ ${historicalLabs} รายการ`);
  if (historicalVitals > 0) parts.push(`สัญญาณชีพ ${historicalVitals} ครั้ง`);
  if (pastMeds > 0) parts.push(`ยาเดิม ${pastMeds} รายการ`);
  metaEl.textContent = parts.length > 0
    ? `วิเคราะห์จาก: ${parts.join(' · ')}`
    : 'วิเคราะห์จาก: ข้อมูล Visit ปัจจุบัน (ไม่พบประวัติย้อนหลัง)';
  metaEl.hidden = false;
}

export function resetAiPanel() {
  if (activeController) {
    try { activeController.abort(); } catch (_) {}
    activeController = null;
  }
  lastPlainText = '';
  currentTask = '';
  const outputWrap = document.getElementById('localAiOutputWrap');
  const outputEl = document.getElementById('localAiOutput');
  if (outputWrap) outputWrap.hidden = true;
  if (outputEl) outputEl.innerHTML = '';
  setHistoryMetaLabel(null);
  setUiGenerating(false, '');
}

async function runAiTask(task) {
  if (!aiEnabled) return;
  if (!state.currentVn) {
    showAppNotice('กรุณาเลือกหรือรอโหลดข้อมูลผู้ป่วยก่อนเรียกใช้ Local AI', 'warning');
    return;
  }

  if (activeController) {
    try { activeController.abort(); } catch (_) {}
  }

  const requestVn = state.currentVn;
  const controller = new AbortController();
  activeController = controller;
  currentTask = task;
  lastPlainText = '';

  const outputWrap = document.getElementById('localAiOutputWrap');
  const outputEl = document.getElementById('localAiOutput');
  if (outputWrap) outputWrap.hidden = false;
  if (outputEl) outputEl.innerHTML = renderSafeMarkdown('', true);
  setHistoryMetaLabel(null);

  const label = task === 'patient_counseling' ? 'กำลังร่างคำแนะนำผู้ป่วย...' : 'กำลังสรุปประวัติ 360°...';
  setUiGenerating(true, label);

  try {
    const res = await fetch('/api/assistant/ai/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vn: requestVn,
        task,
        liveDiag: state.currentLiveDiag || ''
      }),
      signal: controller.signal
    });

    if (!res.ok || !res.body) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let currentEvent = 'message';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      // Guard against stale responses after patient switched
      if (state.currentVn !== requestVn || activeController !== controller) {
        try { controller.abort(); } catch (_) {}
        return;
      }

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';

      for (const block of blocks) {
        let dataLine = '';
        currentEvent = 'message';
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) currentEvent = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        let payload = {};
        try { payload = JSON.parse(dataLine); } catch (_) { continue; }

        if (currentEvent === 'meta') {
          const shortModel = String(payload.model || aiModel || '').split('/').pop();
          setUiGenerating(true, `${label} (${shortModel})`);
          if (payload.historyCounts) setHistoryMetaLabel(payload.historyCounts);
        } else if (currentEvent === 'token' && typeof payload.text === 'string') {
          lastPlainText += payload.text;
          if (outputEl) {
            outputEl.innerHTML = renderSafeMarkdown(lastPlainText, true);
            outputEl.scrollTop = outputEl.scrollHeight;
          }
        } else if (currentEvent === 'done') {
          const sec = payload.latencyMs ? `${(payload.latencyMs / 1000).toFixed(1)}s` : '';
          if (outputEl) outputEl.innerHTML = renderSafeMarkdown(lastPlainText, false);
          setUiGenerating(false, `เสร็จสิ้น${sec ? ` · ${sec}` : ''}`);
        } else if (currentEvent === 'error') {
          throw new Error(payload.error || 'Local AI ประมวลผลไม่สำเร็จ');
        }
      }
    }

    if (activeController === controller && lastPlainText && outputEl) {
      outputEl.innerHTML = renderSafeMarkdown(lastPlainText, false);
      setUiGenerating(false, 'เสร็จสิ้น');
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      if (activeController === controller) {
        if (outputEl) outputEl.innerHTML = renderSafeMarkdown(lastPlainText, false);
        setUiGenerating(false, 'หยุดการสร้างคำตอบแล้ว');
      }
      return;
    }
    if (activeController === controller) {
      if (outputEl) {
        outputEl.textContent = err.message || 'ไม่สามารถเชื่อมต่อ Local AI Server ได้';
      }
      setUiGenerating(false, 'ไม่สามารถเชื่อมต่อ Local AI', true);
    }
  } finally {
    if (activeController === controller) activeController = null;
  }
}

export async function refreshLocalAiStatus() {
  const card = document.getElementById('localAiCard');
  if (!card) return;
  try {
    const res = await fetch('/api/assistant/ai/status', { cache: 'no-store' });
    if (!res.ok) {
      aiEnabled = false;
      card.hidden = true;
      return;
    }
    const data = await res.json();
    aiEnabled = Boolean(data?.enabled);
    aiModel = String(data?.model || '');
    card.hidden = !aiEnabled;
    const badge = document.getElementById('localAiModelBadge');
    if (badge && aiModel) {
      badge.textContent = aiModel.split('/').pop().slice(0, 24);
      badge.title = `Local AI Model: ${aiModel}`;
    }
  } catch (_) {
    aiEnabled = false;
    card.hidden = true;
  }
}

export function setupLocalAiPanel() {
  document.getElementById('btnAiSummary360')?.addEventListener('click', () => runAiTask('summary360'));
  document.getElementById('btnAiCounseling')?.addEventListener('click', () => runAiTask('patient_counseling'));
  document.getElementById('btnAiStop')?.addEventListener('click', () => {
    if (activeController) {
      try { activeController.abort(); } catch (_) {}
    }
  });
  document.getElementById('btnAiCopy')?.addEventListener('click', async () => {
    if (!lastPlainText) return;
    try {
      await navigator.clipboard.writeText(lastPlainText);
      showAppNotice('คัดลอกข้อความจาก Local AI เรียบร้อยแล้ว', 'success');
    } catch (_) {
      showAppNotice('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาลากคลุมข้อความแล้วกด Ctrl+C', 'warning');
    }
  });
  refreshLocalAiStatus();
}
