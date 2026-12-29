// server/public/assistant/js/ai-panel.js — On-Demand Local AI Clinical Summary, Counseling & Interactive Q&A Panel
import { state } from './state.js';
import { escapeHtml, showAppNotice } from './ui-utils.js';

const MAX_CHAT_PAIRS = 4;
const MAX_CHAT_MESSAGES = MAX_CHAT_PAIRS * 2;
const MAX_QUESTION_LEN = 500;

let aiEnabled = false;
let aiModel = '';
let activeController = null;
let peController = null;
let suggestionsController = null;
let lastSuggestedVn = null;
let lastPlainText = '';
let currentTask = '';
let currentDeepMonths = 0;
let chatHistory = []; // In-memory only; strictly wiped in resetAiPanel()
let patientVnObserver = null;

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
    const hrMatch = line.match(/^(?:---+|\*\*\*+)$/);
    if (hrMatch) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push('<hr class="ai-md-hr">');
      continue;
    }
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      if (inList) { html.push('</ul>'); inList = false; }
      const level = headingMatch[1].length <= 2 ? 'h4' : 'h5';
      html.push(`<${level} class="ai-md-heading">${formatInline(headingMatch[2])}</${level}>`);
      continue;
    }
    const bulletMatch = line.match(/^(?:[-*•]|\d+\.)\s+(.*)$/);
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

function renderChatThread(historyTurns, activeQuestion = '', activeReply = '', streaming = false) {
  const parts = ['<div class="ai-chat-thread">'];
  for (const turn of historyTurns) {
    if (turn.role === 'user') {
      parts.push(`<div class="ai-msg ai-msg-user">${escapeHtml(turn.content)}</div>`);
    } else {
      parts.push(
        `<div class="ai-msg ai-msg-assistant"><div class="ai-msg-label">🤖 Local AI</div>${renderSafeMarkdown(turn.content, false)}</div>`
      );
    }
  }
  if (activeQuestion) {
    parts.push(`<div class="ai-msg ai-msg-user">${escapeHtml(activeQuestion)}</div>`);
    parts.push(
      `<div class="ai-msg ai-msg-assistant"><div class="ai-msg-label">🤖 Local AI</div>${renderSafeMarkdown(activeReply, streaming)}</div>`
    );
  }
  parts.push('</div>');
  return parts.join('');
}

function setUiGenerating(generating, statusText = '', isError = false) {
  const btnSummary = document.getElementById('btnAiSummary360');
  const btnCounsel = document.getElementById('btnAiCounseling');
  const btnDeep24 = document.getElementById('btnAiDeep24');
  const btnDeep36 = document.getElementById('btnAiDeep36');
  const btnAsk = document.getElementById('btnAiAsk');
  const questionInput = document.getElementById('localAiQuestionInput');
  const btnStop = document.getElementById('btnAiStop');
  const btnCopy = document.getElementById('btnAiCopy');
  const statusEl = document.getElementById('localAiStatus');
  const chipsWrap = document.getElementById('localAiQuickChips');

  if (btnSummary) {
    btnSummary.disabled = generating;
    btnSummary.classList.toggle('active', generating && currentTask === 'summary360' && !currentDeepMonths);
  }
  if (btnCounsel) {
    btnCounsel.disabled = generating;
    btnCounsel.classList.toggle('active', generating && currentTask === 'patient_counseling');
  }
  if (btnDeep24) {
    btnDeep24.disabled = generating;
    btnDeep24.classList.toggle('active', generating && currentTask === 'summary360' && currentDeepMonths === 24);
  }
  if (btnDeep36) {
    btnDeep36.disabled = generating;
    btnDeep36.classList.toggle('active', generating && currentTask === 'summary360' && currentDeepMonths === 36);
  }
  if (btnAsk) btnAsk.disabled = generating;
  if (questionInput) questionInput.disabled = generating;
  if (chipsWrap) {
    chipsWrap.querySelectorAll('.btn-ai-chip').forEach((btn) => {
      btn.disabled = generating;
    });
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
  const relevantVisits = Number(historyCounts.relevantVisits) || 0;
  const historicalLabs = Number(historyCounts.historicalLabs) || 0;
  const labItemsTracked = Number(historyCounts.labItemsTracked) || 0;
  const historicalVitals = Number(historyCounts.historicalVitals) || 0;
  const pastMeds = Number(historyCounts.pastMeds) || 0;
  const focusLabel = String(historyCounts.focusLabel || '').trim();

  const parts = [];
  if (historyCounts.deep && historyCounts.historyMonths) {
    parts.push(`🔎 เจาะลึก ${historyCounts.historyMonths} เดือน`);
  }
  if (focusLabel) parts.push(`บริบท: ${focusLabel}`);
  if (pastVisits > 0) {
    parts.push(relevantVisits > 0 ? `Visit ${pastVisits} (ตรงโรค ${relevantVisits})` : `Visit ย้อนหลัง ${pastVisits} ครั้ง`);
  }
  if (labItemsTracked > 0) {
    parts.push(`แล็บ ${labItemsTracked} รายการ`);
  } else if (historicalLabs > 0) {
    parts.push(`ผลแล็บ ${historicalLabs} รายการ`);
  }
  if (historicalVitals > 0) parts.push(`สัญญาณชีพ ${historicalVitals}`);
  if (pastMeds > 0) parts.push(`ยาเดิม ${pastMeds}`);
  const highAlert24 = Number(historyCounts.highAlertMeds24m) || 0;
  const majorDx24 = Number(historyCounts.majorDiagnoses24m) || 0;
  const recentIpd24 = Number(historyCounts.recentIpd24m) || 0;
  if (highAlert24 > 0) parts.push(`ยาเฝ้าระวัง24ด. ${highAlert24}`);
  if (majorDx24 > 0) parts.push(`โรคสำคัญ24ด. ${majorDx24}`);
  if (recentIpd24 > 0) parts.push(`IPD24ด. ${recentIpd24}`);

  metaEl.textContent = parts.length > 0
    ? parts.join(' · ')
    : 'วิเคราะห์จาก: ข้อมูล Visit ปัจจุบัน (ไม่พบประวัติย้อนหลัง)';
  metaEl.hidden = false;
}

function clearQuickChips() {
  const wrap = document.getElementById('localAiQuickChips');
  if (!wrap) return;
  wrap.replaceChildren();
  wrap.hidden = true;
}

function renderQuickChips(questions, focusLabel = '') {
  const wrap = document.getElementById('localAiQuickChips');
  if (!wrap) return;
  wrap.replaceChildren();
  const list = Array.isArray(questions)
    ? questions.map((q) => String(q || '').trim()).filter(Boolean).slice(0, 3)
    : [];
  if (list.length === 0) {
    wrap.hidden = true;
    return;
  }
  for (const q of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-ai-chip';
    btn.textContent = q;
    btn.title = focusLabel ? `คำถามแนะนำ (${focusLabel}): ${q}` : q;
    btn.disabled = Boolean(activeController);
    btn.addEventListener('click', () => {
      const input = document.getElementById('localAiQuestionInput');
      if (input) input.value = q;
      runAiTask('chat', q);
    });
    wrap.append(btn);
  }
  wrap.hidden = false;
}

export async function refreshAiSuggestions(vn = '') {
  const targetVn = String(vn || state.currentVn || '').trim();
  if (!aiEnabled || !targetVn || targetVn === '-') {
    clearQuickChips();
    return;
  }
  if (lastSuggestedVn === targetVn) return;
  if (suggestionsController) {
    try { suggestionsController.abort(); } catch (_) {}
  }
  const controller = new AbortController();
  suggestionsController = controller;
  lastSuggestedVn = targetVn;

  try {
    const res = await fetch(`/api/assistant/ai/suggestions/${encodeURIComponent(targetVn)}`, {
      cache: 'no-store',
      signal: controller.signal
    });
    if (suggestionsController !== controller || state.currentVn !== targetVn) return;
    if (!res.ok) {
      clearQuickChips();
      return;
    }
    const data = await res.json();
    if (suggestionsController !== controller || state.currentVn !== targetVn) return;
    const focusLabel = String(data?.focus?.summaryLabel || '').trim();
    renderQuickChips(data?.quickQuestions || [], focusLabel);
  } catch (err) {
    if (err.name !== 'AbortError' && suggestionsController === controller) {
      clearQuickChips();
    }
  } finally {
    if (suggestionsController === controller) suggestionsController = null;
  }
}

export function resetAiPanel() {
  if (activeController) {
    try { activeController.abort(); } catch (_) {}
    activeController = null;
  }
  if (peController) {
    try { peController.abort(); } catch (_) {}
    peController = null;
  }
  if (suggestionsController) {
    try { suggestionsController.abort(); } catch (_) {}
    suggestionsController = null;
  }
  lastSuggestedVn = null;
  lastPlainText = '';
  currentTask = '';
  currentDeepMonths = 0;
  chatHistory = [];
  const outputWrap = document.getElementById('localAiOutputWrap');
  const outputEl = document.getElementById('localAiOutput');
  const questionInput = document.getElementById('localAiQuestionInput');
  const peTextarea = document.getElementById('peTextarea');
  const peAiStatus = document.getElementById('peAiStatus');
  const btnAiPe = document.getElementById('btnAiSuggestPe');
  if (outputWrap) outputWrap.hidden = true;
  if (outputEl) outputEl.innerHTML = '';
  if (questionInput) questionInput.value = '';
  if (peTextarea) {
    peTextarea.dataset.aiGenerated = 'false';
    peTextarea.value = '';
  }
  if (peAiStatus) { peAiStatus.textContent = ''; peAiStatus.hidden = true; peAiStatus.classList.remove('error'); }
  if (btnAiPe) btnAiPe.disabled = false;
  clearQuickChips();
  setHistoryMetaLabel(null);
  setUiGenerating(false, '');
}

async function runPeSuggestion() {
  if (!aiEnabled) return;
  if (!state.currentVn) {
    showAppNotice('กรุณาเลือกหรือรอโหลดข้อมูลผู้ป่วยก่อนร่าง PE', 'warning');
    return;
  }
  if (peController) {
    try { peController.abort(); } catch (_) {}
  }
  const requestVn = state.currentVn;
  const controller = new AbortController();
  peController = controller;

  const peBox = document.getElementById('pePreviewBox');
  const peTextarea = document.getElementById('peTextarea');
  const peStatus = document.getElementById('peAiStatus');
  const btnAiPe = document.getElementById('btnAiSuggestPe');
  const setPeStatus = (msg, isError = false) => {
    if (!peStatus) return;
    peStatus.textContent = msg;
    peStatus.hidden = !msg;
    peStatus.classList.toggle('error', isError);
  };

  if (peBox) peBox.style.display = 'block';
  if (btnAiPe) btnAiPe.disabled = true;
  if (peTextarea) {
    peTextarea.dataset.aiGenerated = 'true';
    peTextarea.value = '';
  }
  setPeStatus('กำลังร่างโครงตรวจร่างกายเฉพาะเคสนี้...');

  let text = '';
  try {
    const res = await fetch('/api/assistant/ai/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vn: requestVn,
        task: 'pe_suggestion',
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
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (state.currentVn !== requestVn || peController !== controller) {
        try { controller.abort(); } catch (_) {}
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        let ev = 'message';
        let dataLine = '';
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        let payload = {};
        try { payload = JSON.parse(dataLine); } catch (_) { continue; }
        if (ev === 'meta' && payload.model) {
          aiModel = String(payload.model);
          const badge = document.getElementById('localAiModelBadge');
          if (badge) { badge.textContent = aiModel.split('/').pop().slice(0, 24); badge.title = `Local AI Model: ${aiModel}`; }
        } else if (ev === 'token' && typeof payload.text === 'string') {
          text += payload.text;
          if (peTextarea) peTextarea.value = text.trimStart();
        } else if (ev === 'done') {
          const sec = payload.latencyMs ? `${(payload.latencyMs / 1000).toFixed(1)}s` : '';
          if (!text.trim()) {
            setPeStatus(`AI ไม่ส่งข้อความตอบกลับ${sec ? ` (${sec})` : ''} — ลองกดอีกครั้งหรือเปลี่ยนโมเดล`, true);
          } else {
            setPeStatus(`ร่างเสร็จสิ้น${sec ? ` · ${sec}` : ''} — โปรดตรวจและแก้ไขช่อง [ ] ตามจริงก่อนคัดลอก`);
          }
        } else if (ev === 'error') {
          throw new Error(payload.error || 'ไม่สามารถร่าง PE ได้');
        }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (peController === controller) {
      setPeStatus(err.message || 'ไม่สามารถเชื่อมต่อ Local AI', true);
    }
  } finally {
    if (peController === controller) {
      peController = null;
      if (btnAiPe) btnAiPe.disabled = false;
    }
  }
}

async function runAiTask(task, questionText = '', opts = {}) {
  if (!aiEnabled) return;
  if (!state.currentVn) {
    showAppNotice('กรุณาเลือกหรือรอโหลดข้อมูลผู้ป่วยก่อนเรียกใช้ Local AI', 'warning');
    return;
  }

  const isChat = task === 'chat';
  const isDeep = Boolean(opts?.deep) && task === 'summary360';
  const deepMonths = isDeep ? (Number(opts.deepMonths) || 24) : 0;
  const cleanQuestion = isChat ? String(questionText || '').trim().slice(0, MAX_QUESTION_LEN) : '';
  if (isChat && !cleanQuestion) {
    document.getElementById('localAiQuestionInput')?.focus();
    return;
  }

  if (activeController) {
    try { activeController.abort(); } catch (_) {}
  }

  const requestVn = state.currentVn;
  const controller = new AbortController();
  activeController = controller;
  currentTask = task;
  currentDeepMonths = deepMonths;
  lastPlainText = '';

  const historySnapshot = isChat ? chatHistory.slice(-MAX_CHAT_MESSAGES) : [];
  if (!isChat) {
    chatHistory = [];
  }

  const outputWrap = document.getElementById('localAiOutputWrap');
  const outputEl = document.getElementById('localAiOutput');
  const questionInput = document.getElementById('localAiQuestionInput');
  if (outputWrap) outputWrap.hidden = false;
  if (isChat && questionInput) questionInput.value = '';

  if (outputEl) {
    outputEl.innerHTML = isChat
      ? renderChatThread(historySnapshot, cleanQuestion, '', true)
      : renderSafeMarkdown('', true);
    outputEl.scrollTop = outputEl.scrollHeight;
  }
  setHistoryMetaLabel(null);

  const label = isChat
    ? 'กำลังตอบคำถาม...'
    : (task === 'patient_counseling'
        ? 'กำลังร่างคำแนะนำผู้ป่วย...'
        : (isDeep ? `กำลังวิเคราะห์เจาะลึก ${deepMonths} เดือน...` : 'กำลังสรุปประวัติ 360°...'));
  setUiGenerating(true, label);

  try {
    const bodyPayload = {
      vn: requestVn,
      task,
      liveDiag: state.currentLiveDiag || ''
    };
    if (isDeep) {
      bodyPayload.deep = true;
      bodyPayload.deepMonths = deepMonths;
    }
    if (isChat) {
      bodyPayload.question = cleanQuestion;
      bodyPayload.history = historySnapshot;
    }

    const res = await fetch('/api/assistant/ai/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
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
    let receivedDone = false;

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
          if (payload.model) {
            aiModel = String(payload.model);
            const badge = document.getElementById('localAiModelBadge');
            if (badge) {
              badge.textContent = aiModel.split('/').pop().slice(0, 24);
              badge.title = `Local AI Model: ${aiModel}`;
            }
          }
          const shortModel = String(payload.model || aiModel || '').split('/').pop();
          setUiGenerating(true, `${label} (${shortModel})`);
          if (payload.historyCounts) setHistoryMetaLabel(payload.historyCounts);
        } else if (currentEvent === 'token' && typeof payload.text === 'string') {
          lastPlainText += payload.text;
          if (outputEl) {
            outputEl.innerHTML = isChat
              ? renderChatThread(historySnapshot, cleanQuestion, lastPlainText, true)
              : renderSafeMarkdown(lastPlainText, true);
            outputEl.scrollTop = outputEl.scrollHeight;
          }
        } else if (currentEvent === 'done') {
          receivedDone = true;
          const sec = payload.latencyMs ? `${(payload.latencyMs / 1000).toFixed(1)}s` : '';
          if (outputEl) {
            outputEl.innerHTML = isChat
              ? renderChatThread(historySnapshot, cleanQuestion, lastPlainText, false)
              : renderSafeMarkdown(lastPlainText, false);
          }
          if (lastPlainText) {
            if (isChat) {
              chatHistory = [
                ...historySnapshot,
                { role: 'user', content: cleanQuestion },
                { role: 'assistant', content: lastPlainText }
              ].slice(-MAX_CHAT_MESSAGES);
            } else if (task === 'summary360') {
              // Seed summary into in-memory history for immediate follow-up Q&A
              chatHistory = [
                { role: 'user', content: 'สรุปประวัติผู้ป่วย 360°' },
                { role: 'assistant', content: lastPlainText }
              ];
            }
          }
          if (!lastPlainText.trim()) {
            if (outputEl) outputEl.textContent = 'Local AI ไม่ส่งข้อความตอบกลับ ลองกดอีกครั้งหรือลด History Window';
            setUiGenerating(false, `ไม่ได้รับข้อความ${sec ? ` (${sec})` : ''}`, true);
          } else {
            setUiGenerating(false, `เสร็จสิ้น${sec ? ` · ${sec}` : ''}`);
          }
        } else if (currentEvent === 'error') {
          throw new Error(payload.error || 'Local AI ประมวลผลไม่สำเร็จ');
        }
      }
    }

    if (!receivedDone && activeController === controller && lastPlainText && outputEl) {
      outputEl.innerHTML = isChat
        ? renderChatThread(historySnapshot, cleanQuestion, lastPlainText, false)
        : renderSafeMarkdown(lastPlainText, false);
      if (isChat) {
        chatHistory = [
          ...historySnapshot,
          { role: 'user', content: cleanQuestion },
          { role: 'assistant', content: lastPlainText }
        ].slice(-MAX_CHAT_MESSAGES);
      } else if (task === 'summary360') {
        chatHistory = [
          { role: 'user', content: 'สรุปประวัติผู้ป่วย 360°' },
          { role: 'assistant', content: lastPlainText }
        ];
      }
      setUiGenerating(false, 'เสร็จสิ้น');
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      if (activeController === controller) {
        if (outputEl) {
          outputEl.innerHTML = isChat
            ? renderChatThread(historySnapshot, cleanQuestion, lastPlainText, false)
            : renderSafeMarkdown(lastPlainText, false);
        }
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
      clearQuickChips();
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
    const btnAiPe = document.getElementById('btnAiSuggestPe');
    if (btnAiPe) btnAiPe.hidden = !aiEnabled;
    const peBox = document.getElementById('pePreviewBox');
    const peTextarea = document.getElementById('peTextarea');
    if (peBox && peTextarea) {
      const hasContent = Boolean((peTextarea.value || '').trim());
      if (aiEnabled && state.currentVn) peBox.style.display = 'block';
      else if (!aiEnabled && !hasContent) peBox.style.display = 'none';
    }
    if (aiEnabled && state.currentVn) {
      refreshAiSuggestions(state.currentVn);
    } else if (!aiEnabled) {
      clearQuickChips();
    }
  } catch (_) {
    aiEnabled = false;
    card.hidden = true;
    const btnAiPe = document.getElementById('btnAiSuggestPe');
    if (btnAiPe) btnAiPe.hidden = true;
    clearQuickChips();
  }
}

function observePatientVnChanges() {
  if (typeof MutationObserver !== 'function') return;
  const vnEl = document.getElementById('patientVn');
  if (!vnEl) return;
  if (patientVnObserver) {
    try { patientVnObserver.disconnect(); } catch (_) {}
  }
  patientVnObserver = new MutationObserver(() => {
    const txt = String(vnEl.textContent || '').trim();
    if (!txt || txt === '-') return;
    if (txt === state.currentVn) {
      refreshLocalAiStatus().then(() => {
        if (aiEnabled) refreshAiSuggestions(txt);
      });
    }
  });
  patientVnObserver.observe(vnEl, { childList: true, characterData: true, subtree: true });
}

export function setupLocalAiPanel() {
  document.getElementById('btnAiSummary360')?.addEventListener('click', () => runAiTask('summary360'));
  document.getElementById('btnAiCounseling')?.addEventListener('click', () => runAiTask('patient_counseling'));
  document.getElementById('btnAiDeep24')?.addEventListener('click', () => runAiTask('summary360', '', { deep: true, deepMonths: 24 }));
  document.getElementById('btnAiDeep36')?.addEventListener('click', () => runAiTask('summary360', '', { deep: true, deepMonths: 36 }));
  document.getElementById('btnAiSuggestPe')?.addEventListener('click', runPeSuggestion);
  document.getElementById('localAiChatForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('localAiQuestionInput');
    runAiTask('chat', input ? input.value : '');
  });
  document.getElementById('btnAiStop')?.addEventListener('click', () => {
    if (activeController) {
      try { activeController.abort(); } catch (_) {}
    }
  });
  document.getElementById('btnAiCopy')?.addEventListener('click', async () => {
    if (!lastPlainText) return;
    const copyViaTextarea = (txt) => {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
      ta.remove();
      return ok;
    };
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(lastPlainText);
        showAppNotice('คัดลอกข้อความจาก Local AI เรียบร้อยแล้ว', 'success');
        return;
      }
      if (copyViaTextarea(lastPlainText)) {
        showAppNotice('คัดลอกข้อความจาก Local AI เรียบร้อยแล้ว', 'success');
        return;
      }
      throw new Error('fallback copy failed');
    } catch (_) {
      if (copyViaTextarea(lastPlainText)) {
        showAppNotice('คัดลอกข้อความจาก Local AI เรียบร้อยแล้ว', 'success');
      } else {
        showAppNotice('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาลากคลุมข้อความแล้วกด Ctrl+C', 'warning');
      }
    }
  });
  observePatientVnChanges();
  refreshLocalAiStatus();
}
