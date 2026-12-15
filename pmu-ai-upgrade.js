/* PMU LEGAL AI UPGRADE v4.4 — VÁ TRIỆT ĐỂ CẢ 3 VỊ TRÍ:
 * 1) MÀN HÌNH XEM VĂN BẢN (#docContent): Hễ hiện hộp đỏ "Không thể tải nội dung văn bản này (Không tìm thấy dữ liệu văn bản: 78_2018_nd-cp)"
 *    -> Tự giải mã "78_2018_nd-cp" thành "78/2018/NĐ-CP", tìm văn bản liên quan/thay thế trong kho PMU, tự gọi Gemini 4 lớp & đẩy ngược GitHub!
 * 2) POPUP ĐỐI CHIẾU QUY ĐỊNH (#crossRefModalContent): Hễ báo "Không tìm thấy chi tiết điều khoản tham chiếu"
 *    -> Hiện ngay nút mở văn bản thay thế hiện hành + tự gọi Gemini 4 lớp & đẩy ngược GitHub!
 * 3) TAB 3 TRỢ LÝ AI (#chatMessages): Hỗ trợ số hiệu dính liền ("TT02/2022", "NĐ206/2026", "02"), tự hỏi models.list + fallback chống 404/429.
 */
(function () {
  'use strict';
  const FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];
  const LS_KEY = 'pmu_ai_settings_v1';
  const LS_GMAIL = 'pmu_user_gmail';
  const LS_ALLOW = 'pmu_allowed_gmails';

  let cachedIndex = null;
  async function loadSearchIndex(force = false) {
    if (cachedIndex && !force) return cachedIndex;
    try {
      const r = await fetch('data/search-index.json?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) cachedIndex = await r.json();
    } catch (e) {}
    return Array.isArray(cachedIndex) ? cachedIndex : [];
  }

  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '');
  }

  // Giải mã slug kỹ thuật (VD: "78_2018_nd-cp" -> "78/2018/NĐ-CP", "42_2025_tt-bxd" -> "42/2025/TT-BXD", "qcvn07_2016_bxd" -> "QCVN 07:2016/BXD")
  function humanizeDocId(docId) {
    const s = String(docId || '').trim();
    const mQcvn = s.match(/^(qcvn|tcvn)[_-]?(\d+)[_-](\d{4})(?:[_-]([a-z0-9]+))?$/i);
    if (mQcvn) {
      return `${mQcvn[1].toUpperCase()} ${mQcvn[2]}:${mQcvn[3]}${mQcvn[4] ? '/' + mQcvn[4].toUpperCase() : ''}`;
    }
    const mLaw = s.match(/^(?:(?:luat|nghi_dinh|thong_tu|quyet_dinh|vbhn)[_-])?(\d+)[_-](\d{4})[_-]([a-z0-9-]+)$/i);
    if (mLaw) {
      let suffix = mLaw[3].toUpperCase().replace(/_/g, '-');
      if (suffix === 'ND-CP' || suffix === 'ND') suffix = 'NĐ-CP';
      if (suffix === 'QD-TTG') suffix = 'QĐ-TTg';
      if (suffix.startsWith('QD-')) suffix = 'QĐ-' + suffix.slice(3);
      return `${mLaw[1]}/${mLaw[2]}/${suffix}`;
    }
    return s.replace(/_/g, ' ');
  }

  function parseQueryCode(q) {
    const text = String(q || '').trim();
    const full = text.match(/\b(\d{1,5}\/\d{4}\/[A-Za-zĐđ0-9-]{2,18})\b/i);
    if (full) return { raw: full[1], core: full[1], numYear: full[1].match(/^\d+\/\d{4}/)?.[0] || '' };
    const qcvn = text.match(/\b((?:QCVN|TCVN)\s*\d+(?:[-:]\d+)?(?::\d{4})?(?:\/[A-Za-zĐđ]+)?)\b/i);
    if (qcvn) return { raw: qcvn[1], core: qcvn[1], series: norm(qcvn[1].match(/(QCVN|TCVN)\s*\d+/i)?.[0] || '') };
    const prefixed = text.match(/(?:luật|luat|nghị\s*định|nghi\s*dinh|nđ|nd|thông\s*tư|thong\s*tu|tt|quyết\s*định|quyet\s*dinh|qđ|qd|vbhn|công\s*văn|cv)\s*(?:số|so)?\s*(\d{1,5})(?:\s*\/\s*(\d{4}))?/i);
    if (prefixed) {
      const num = prefixed[1];
      const year = prefixed[2] || '';
      return { raw: prefixed[0].trim(), core: year ? `${num}/${year}` : num, numYear: year ? `${num}/${year}` : '', shortNum: year ? '' : num };
    }
    const ny = text.match(/\b(\d{1,4}\/\d{4})\b/);
    if (ny) return { raw: ny[1], core: ny[1], numYear: ny[1] };
    if (/^\d{1,4}$/.test(text)) return { raw: text, core: text, shortNum: text };
    return null;
  }

  function isStubDoc(d) {
    const arts = Array.isArray(d?.articles) ? d.articles : [];
    return arts.length === 0 || (arts.length <= 3 && String(arts[0]?.title || '').startsWith('Điều 1. Tóm tắt'));
  }

  async function findMatchingDocs(rawQuery) {
    const idx = await loadSearchIndex();
    const q = String(rawQuery || '').trim();
    if (!q) return { exact: [], related: [] };
    const parsed = parseQueryCode(q);
    const nq = norm(parsed ? parsed.core : q);
    const nNumYear = parsed && parsed.numYear ? norm(parsed.numYear) : '';
    const exact = [];
    const related = [];

    for (const d of idx) {
      const dc = String(d.docCode || '');
      const dt = String(d.title || '');
      const did = String(d.id || '');
      const ndc = norm(dc);
      const ndt = norm(dt);
      const ndid = norm(did);

      if (parsed && parsed.shortNum) {
        const re = new RegExp(`(^|[^0-9])${parsed.shortNum}\\/\\d{4}`, 'i');
        if (re.test(dc) || re.test(dt)) { exact.push(d); continue; }
      } else if (nNumYear) {
        const reNY = new RegExp(`(^|[^0-9])${parsed.numYear.replace('/', '\\/')}([^0-9]|$)`, 'i');
        if (reNY.test(dc) || reNY.test(dt) || ndid.includes(nNumYear)) { exact.push(d); continue; }
      } else if (nq.length >= 4 && (ndc.includes(nq) || ndid.includes(nq) || (nq.length >= 6 && ndt.includes(nq)))) {
        exact.push(d); continue;
      }

      if (parsed && parsed.series && (ndc.includes(parsed.series) || ndid.includes(parsed.series))) {
        related.push(d);
      }
    }
    exact.sort((a, b) => (b.articles?.length || 0) - (a.articles?.length || 0));
    related.sort((a, b) => (b.articles?.length || 0) - (a.articles?.length || 0));
    return { exact: exact.slice(0, 8), related: related.slice(0, 6) };
  }

  function openDocById(docId) {
    try {
      const modalEl = document.getElementById('crossRefModal');
      if (modalEl && window.bootstrap) {
        const inst = window.bootstrap.Modal.getInstance(modalEl);
        if (inst) inst.hide();
      }
      const btn = document.querySelector(`.doc-item[data-id="${CSS.escape(docId)}"]`);
      if (btn) { btn.click(); return; }
      window.location.hash = 'doc-' + docId;
      window.dispatchEvent(new Event('hashchange'));
    } catch (e) {
      window.location.hash = 'doc-' + docId;
    }
  }

  function getSettings() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { return {}; }
  }
  function getApiKey() {
    const s = getSettings();
    return (s.apiKey || localStorage.getItem('pmu_ai_apikey') || '').trim();
  }
  function getWorkerUrl() { return (getSettings().workerUrl || localStorage.getItem('pmu_worker_url') || '').trim(); }

  let cachedAliveModels = null;
  async function listAliveModels(apiKey) {
    if (cachedAliveModels && cachedAliveModels.length) return cachedAliveModels;
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(apiKey));
      if (!r.ok) return FALLBACK_MODELS;
      const j = await r.json();
      const models = (j.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => (m.name || '').replace(/^models\//, ''))
        .filter(n => !/embedding|vision|image|audio|tts|aqa/i.test(n));
      const score = (n) => {
        const s = n.toLowerCase();
        if (s.includes('flash-lite-latest')) return 0;
        if (s.includes('flash-lite')) return 1;
        if (s.includes('flash-latest')) return 2;
        if (s.includes('flash')) return 3;
        if (s.includes('pro')) return 4;
        return 5;
      };
      models.sort((a, b) => score(a) - score(b));
      cachedAliveModels = models.length ? models.slice(0, 8) : FALLBACK_MODELS;
      return cachedAliveModels;
    } catch (e) { return FALLBACK_MODELS; }
  }

  async function callGeminiDirect(prompt, apiKey) {
    const models = await listAliveModels(apiKey);
    const errors = [];
    for (const m of models.slice(0, 3)) {
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const r = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] })
        });
        if (!r.ok) { errors.push(`${m}(search):HTTP${r.status}`); continue; }
        const j = await r.json();
        const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m + ' + Search', pushedToGithub: false };
      } catch (e) { errors.push(`${m}(search):${e.message}`); }
    }
    for (const m of models) {
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const r = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 4096 } })
        });
        if (!r.ok) { errors.push(`${m}:HTTP${r.status}`); continue; }
        const j = await r.json();
        const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m, pushedToGithub: false };
      } catch (e) { errors.push(`${m}:${e.message}`); }
    }
    throw new Error('API Key hết hạn mức hoặc bị từ chối (' + errors.slice(0, 4).join(', ') + '). Hãy kiểm tra lại Gemini API Key trong nút Bảo mật.');
  }

  async function callViaWorker(payload, workerUrl) {
    const body = typeof payload === 'string'
      ? { prompt: payload, gmail: localStorage.getItem(LS_GMAIL) || '' }
      : { ...payload, gmail: localStorage.getItem(LS_GMAIL) || '' };
    const r = await fetch(workerUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('Worker HTTP ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j;
  }

  function pmuResearchPrompt(question) {
    return 'Bạn là Tổ Pháp chế PMU Việt Nam. Người dùng vừa mở hoặc tra cứu văn bản trên web PMU: "' + question + '".\n' +
      'Hãy trả lời CHÍNH XÁC theo đúng 4 phần (tuyệt đối không bịa số hiệu):\n' +
      '1) TÌNH TRẠNG HIỆU LỰC & TÓM TẮT: Số hiệu đầy đủ, tên văn bản, cơ quan ban hành, ngày ban hành, ngày hiệu lực, CÒN HIỆU LỰC hay ĐÃ HẾT HIỆU LỰC (nêu rõ văn bản thay thế/hợp nhất mới nhất).\n' +
      '2) NỘI DUNG CỐT LÕI THEO TỪNG ĐIỀU / MỤC liên quan trực tiếp đến Ban QLDA (PMU).\n' +
      '3) SO SÁNH CŨ / MỚI & CHI TIẾT ĐIỀU KHOẢN THAY ĐỔI: Liệt kê rõ sửa đổi, bổ sung, thay thế hoặc bãi bỏ mục nào.\n' +
      '4) HÀNH ĐỘNG PMU PHẢI LÀM NGAY (BCNCKT, TMĐT, HSMT, Hợp đồng, Nghiệm thu) + Nguồn đối chiếu chính thức.';
  }

  async function autoResearchAndSync(question) {
    const workerUrl = getWorkerUrl();
    if (workerUrl) {
      return await callViaWorker({ action: 'auto_fetch_and_push', query: question, prompt: pmuResearchPrompt(question) }, workerUrl);
    }
    const apiKey = getApiKey();
    if (apiKey) {
      return await callGeminiDirect(pmuResearchPrompt(question), apiKey);
    }
    return null;
  }

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function mdToSimpleHtml(md) {
    return esc(md)
      .replace(/^###\s+(.*)$/gm, '<h6 class="mt-2 mb-1 fw-bold text-primary">$1</h6>')
      .replace(/^##\s+(.*)$/gm, '<h5 class="mt-2 mb-1 fw-bold text-primary">$1</h5>')
      .replace(/\*\*(.*?)\*\*/g, '<b>$1</b>')
      .replace(/\n/g, '<br>');
  }

  function renderLocalMatchesBar(container, docs, label) {
    if (!docs || !docs.length) return;
    const div = document.createElement('div');
    div.className = 'mt-2 p-2 rounded border bg-white';
    div.innerHTML = `<div class="small fw-bold text-success mb-1">📄 ${esc(label)}</div>`;
    const wrap = document.createElement('div');
    wrap.className = 'd-flex flex-wrap gap-1';
    for (const d of docs) {
      const b = document.createElement('button');
      b.type = 'button';
      const stub = isStubDoc(d);
      b.className = stub ? 'btn btn-sm btn-outline-warning' : 'btn btn-sm btn-outline-primary';
      b.textContent = `${d.docCode || d.id} — ${(d.title || '').slice(0, 55)} (${(d.articles || []).length} Điều${stub ? ' • Tóm tắt' : ' • Nguyên văn'})`;
      b.title = d.title || d.docCode;
      b.onclick = () => openDocById(d.id);
      wrap.appendChild(b);
    }
    div.appendChild(wrap);
    container.appendChild(div);
  }

  function renderAutoSyncPanel(container, query, reasonText, localMatches = [], relatedMatches = []) {
    const panel = document.createElement('div');
    panel.className = 'mt-3 p-3 rounded border border-primary bg-light';

    if (localMatches.length) renderLocalMatchesBar(panel, localMatches, 'Văn bản NGUYÊN VĂN khớp sẵn trong kho PMU (bấm để mở ngay):');
    if (relatedMatches.length) renderLocalMatchesBar(panel, relatedMatches, 'Văn bản cùng nhóm / phiên bản thay thế hiện hành trong kho PMU:');

    const statusBox = document.createElement('div');
    statusBox.className = 'mt-2';
    panel.appendChild(statusBox);

    const hasBackend = Boolean(getWorkerUrl() || getApiKey());
    if (!hasBackend) {
      statusBox.innerHTML =
        '<div class="fw-bold text-primary mb-1">⚡ ' + esc(reasonText) + '</div>' +
        '<div class="small text-muted">Kho cục bộ đang chờ đồng bộ văn bản <b>' + esc(query) + '</b> (bot Auto-Heal tự động vá mỗi giờ trên GitHub). Để web <b>tự gọi Gemini trả lời ngay lập tức (~10s) và đẩy ngược lên GitHub</b>, hãy dán <b>Worker URL</b> hoặc <b>Gemini API Key</b> 1 lần vào nút <b>Bảo mật</b> ở góc trên.</div>';
      container.appendChild(panel);
      return;
    }

    statusBox.innerHTML =
      '<div class="d-flex align-items-center gap-2 text-primary fw-bold">' +
      '<span class="spinner-border spinner-border-sm"></span>' +
      '<span>' + esc(reasonText) + ' — Đang tự động gọi Gemini nghiên cứu chuẩn 4 lớp cho "' + esc(query) + '"...</span></div>';
    container.appendChild(panel);

    autoResearchAndSync(query).then((res) => {
      if (!res || !res.text) {
        statusBox.innerHTML = '<div class="text-warning small">Không nhận được phản hồi từ Gemini cho "' + esc(query) + '".</div>';
        return;
      }
      const syncBadge = res.pushedToGithub
        ? '<span class="badge bg-success ms-2">✅ Đã đẩy ngược GitHub tự nạp vào kho PMU (~30s)</span>'
        : '<span class="badge bg-info text-dark ms-2">🔎 Đã nghiên cứu trực tiếp từ Gemini (' + esc(res.model || 'flash-lite') + ')</span>';
      statusBox.innerHTML =
        '<div class="mb-2"><b>🤖 Phân tích chuẩn 4 lớp từ Gemini</b>' + syncBadge + '</div>' +
        '<div class="small">' + mdToSimpleHtml(res.text) + '</div>';
      if (res.pushedToGithub) {
        setTimeout(() => loadSearchIndex(true), 35000);
      }
    }).catch((err) => {
      statusBox.innerHTML = '<div class="text-danger small">❌ ' + esc(err.message) + '</div>';
    });
  }

  window.PMU_AI_UPGRADE = {
    version: '4.4-docviewer-crossref-chat-autoheal',
    ask: async function (question) {
      const r = await autoResearchAndSync(question);
      if (!r) throw new Error('Chưa cấu hình Worker URL hoặc Gemini API Key trong nút Bảo mật.');
      return (r.text || '') + '\n\n_(model: ' + (r.model || 'worker') + (r.pushedToGithub ? ' • ✅ Đã đẩy tự động lên GitHub PMU' : '') + ')_';
    },
    autoResearchAndSync,
    findMatchingDocs,
    humanizeDocId,
    models: FALLBACK_MODELS,
    checkGmail: function () {
      try {
        const allow = JSON.parse(localStorage.getItem(LS_ALLOW) || '[]');
        const me = (localStorage.getItem(LS_GMAIL) || '').toLowerCase();
        if (!allow.length) return { ok: true, mode: 'open' };
        return { ok: allow.map(s => String(s).toLowerCase()).includes(me), mode: 'whitelist' };
      } catch (e) { return { ok: true, mode: 'open' }; }
    }
  };

  // WATCHER 1: Vá triệt để hộp đỏ trên màn hình xem văn bản (#docContent) khi bấm "Xem Toàn Bộ Văn Bản Này" vào mã thiếu (VD: 78_2018_nd-cp)
  function attachDocViewerErrorHealer() {
    const docContent = document.getElementById('docContent');
    if (!docContent) return;
    const obs = new MutationObserver(() => {
      const txt = docContent.textContent || '';
      const m = txt.match(/Không tìm thấy dữ liệu văn bản:\s*([^\)\s]+)/i);
      if (!m || !m[1]) return;
      if (docContent.querySelector('.pmu-doc-healed')) return;
      const missingId = m[1].trim();
      const readable = humanizeDocId(missingId);

      const wrap = document.createElement('div');
      wrap.className = 'pmu-doc-healed';
      docContent.appendChild(wrap);

      findMatchingDocs(readable).then(({ exact, related }) => {
        // Nếu kho đã có sẵn bản nguyên văn (chỉ khác dấu - vs _ như 78_2018_nd-cp vs 78_2018_nd_cp) -> mở thẳng ngay, xóa hộp đỏ!
        if (exact.length && !isStubDoc(exact[0])) {
          const danger = docContent.querySelector('.alert-danger');
          if (danger) danger.style.display = 'none';
          openDocById(exact[0].id);
          return;
        }
        renderAutoSyncPanel(wrap, readable, `Văn bản "${readable}" (${missingId}) chưa có trong kho cục bộ`, exact, related);
      });
    });
    obs.observe(docContent, { childList: true, subtree: true });
  }

  // WATCHER 2: Vá triệt để popup "Đối Chiếu Quy Định" bị trống
  function attachCrossRefModalHealer() {
    const modalContent = document.getElementById('crossRefModalContent');
    if (!modalContent) return;
    const obs = new MutationObserver(() => {
      const txt = modalContent.textContent || '';
      if (!txt.includes('Không tìm thấy chi tiết điều khoản tham chiếu trong cơ sở dữ liệu')) return;
      if (modalContent.querySelector('.pmu-crossref-healed')) return;
      const titleEl = document.getElementById('crossRefModalLabel');
      const refText = (titleEl ? titleEl.textContent : '').replace(/^Đối Chiếu Quy Định:\s*/i, '').trim();
      if (!refText) return;

      const wrap = document.createElement('div');
      wrap.className = 'pmu-crossref-healed';
      modalContent.appendChild(wrap);

      findMatchingDocs(refText).then(({ exact, related }) => {
        if (exact.length && !isStubDoc(exact[0])) {
          const warn = modalContent.querySelector('.alert-warning');
          if (warn) warn.style.display = 'none';
          renderLocalMatchesBar(wrap, exact, `Đã tìm thấy toàn văn "${refText}" trong kho PMU (bấm để mở ngay):`);
          const openBtn = document.getElementById('crossRefOpenDocBtn');
          if (openBtn) {
            openBtn.onclick = () => openDocById(exact[0].id);
          }
          return;
        }
        renderAutoSyncPanel(wrap, refText, `Văn bản tham chiếu "${refText}" chưa có toàn văn trong kho cục bộ`, exact, related);
      });
    });
    obs.observe(modalContent, { childList: true, subtree: true });
  }

  // WATCHER 3: Tab 3 Trợ Lý AI
  let lastSubmittedQuery = '';
  let lastHandledTime = 0;

  function attachChatAutoSyncWatcher() {
    const form = document.getElementById('chatForm');
    const input = document.getElementById('chatInput');
    const box = document.getElementById('chatMessages');
    if (form && input) {
      form.addEventListener('submit', () => {
        const q = (input.value || '').trim();
        if (!q) return;
        lastSubmittedQuery = q;
        const parsed = parseQueryCode(q);
        if (parsed && box) {
          findMatchingDocs(q).then(({ exact, related }) => {
            const hasFullExact = exact.some(d => !isStubDoc(d));
            setTimeout(() => {
              if (Date.now() - lastHandledTime < 1500) return;
              lastHandledTime = Date.now();
              const wrap = document.createElement('div');
              wrap.className = 'pmu-auto-sync-card my-2';
              box.appendChild(wrap);
              const reason = hasFullExact
                ? `Đã tìm thấy văn bản nguyên văn khớp "${parsed.core}" trong kho PMU`
                : (!exact.length ? `Kho PMU CHƯA CÓ "${parsed.core}" (chặn nhảy nhầm sang văn bản khác)` : `Kho PMU mới có bản tóm tắt cho "${parsed.core}"`);
              renderAutoSyncPanel(wrap, q, reason, exact, related);
            }, 450);
          });
        }
      }, true);
    }

    if (!box) return;
    const processed = new WeakSet();
    const obs = new MutationObserver(() => {
      const nodes = box.querySelectorAll('.chat-bubble, .message-content, .ai-message, div');
      for (const el of nodes) {
        if (processed.has(el) || el.children.length > 18) continue;
        const txt = el.textContent || '';
        const isNotFound = txt.includes('Không tìm thấy điều khoản hoặc tiêu chuẩn kỹ thuật nào tương thích trực tiếp');
        const isStubReply = txt.includes('Điều 1. Tóm tắt —') && !el.querySelector('.pmu-auto-sync-card');
        if (!isNotFound && !isStubReply) continue;
        processed.add(el);
        const m = txt.match(/Kết Quả Tra Cứu Cho\s*[""“]([^""”]+)[""”]/i);
        const query = (m && m[1]) ? m[1].trim() : lastSubmittedQuery;
        if (!query || Date.now() - lastHandledTime < 1500) continue;
        lastHandledTime = Date.now();
        findMatchingDocs(query).then(({ exact, related }) => {
          renderAutoSyncPanel(el, query, isStubReply ? 'Kết quả hiện tại mới là bản tóm tắt 3 điều' : 'Kho cục bộ chưa khớp trực tiếp cú pháp này', exact, related);
        });
      }
    });
    obs.observe(box, { childList: true, subtree: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    loadSearchIndex();
    try { attachDocViewerErrorHealer(); } catch (e) {}
    try { attachCrossRefModalHealer(); } catch (e) {}
    try { attachChatAutoSyncWatcher(); } catch (e) {}
    try {
      const bar = document.querySelector('#quickQuestions, #chatMessages');
      if (bar && !document.getElementById('pmuPdfBtn')) {
        const b = document.createElement('button');
        b.id = 'pmuPdfBtn'; b.className = 'btn btn-sm btn-outline-primary mt-2';
        b.innerHTML = '<i class="bi bi-file-earmark-pdf me-1"></i>Tải PDF luật để AI tóm tắt + đẩy lên GitHub (tự gộp ngay)';
        b.onclick = () => alert('Khi gõ văn bản thiếu ở Tab 3 hoặc bấm vào bất kỳ link Đối chiếu quy định nào chưa có file, hệ thống tự đẩy ngược GitHub ↔ Gemini để nghiên cứu và nạp kho!');
        bar.appendChild(b);
      }
    } catch (e) {}
  });
})();
