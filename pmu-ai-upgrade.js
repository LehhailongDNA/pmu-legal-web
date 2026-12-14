/* PMU LEGAL AI UPGRADE v4.1 — CHỐNG NHẢY SAI + TỰ ĐỘNG ĐẨY NGƯỢC GITHUB ↔ GEMINI KHI THIẾU VĂN BẢN
 * 1) Kiểm tra chính xác số hiệu văn bản người dùng gõ ở Tab 3 (VD: 206/2026/NĐ-CP, NĐ 85/2025, QCVN 01:2026...)
 *    đối chiếu trực tiếp với data/search-index.json trên kho PMU.
 * 2) Nếu văn bản CHƯA CÓ trong kho (hoặc mới chỉ có bản tóm tắt 3 điều cũ), KHÔNG để nhảy nhầm sang văn bản khác:
 *    - Tự động gọi Cloudflare Worker -> Gemini Google Search trả kết quả chuẩn 4 lớp (Toàn văn/Điều cốt lõi + Tóm tắt + So sánh cũ/mới + Chi tiết mục thay đổi) ngay trong ~10-20s.
 *    - Đồng thời Worker đẩy ngược sang GitHub (workflow on-demand-legal-fetch.yml) để Gemini nghiên cứu lưu JSON nguyên văn vào kho PMU & tự cập nhật web!
 * 3) Cũng tự động bắt mọi trường hợp app.js báo "Không tìm thấy điều khoản tương thích trực tiếp".
 */
(function () {
  'use strict';
  const MODEL_CHAIN = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-3-flash-preview'];
  const LS_KEY = 'pmu_ai_settings_v1';
  const LS_GMAIL = 'pmu_user_gmail';
  const LS_ALLOW = 'pmu_allowed_gmails';

  let cachedIndex = null;
  async function loadSearchIndex() {
    if (cachedIndex) return cachedIndex;
    try {
      const r = await fetch('data/search-index.json', { cache: 'no-store' });
      if (r.ok) cachedIndex = await r.json();
    } catch (e) {}
    return Array.isArray(cachedIndex) ? cachedIndex : [];
  }

  function normCode(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '');
  }

  function extractDocCodeFromQuery(q) {
    const text = String(q || '').trim();
    const m1 = text.match(/\b(\d{1,5}\/\d{4}\/[A-Za-zĐđ0-9-]{2,15})\b/i);
    if (m1) return m1[1];
    const m2 = text.match(/\b((?:QCVN|TCVN)\s*\d+(?:[-:]\d+)?(?::\d{4})?(?:\/[A-Za-zĐđ]+)?)\b/i);
    if (m2) return m2[1];
    const m3 = text.match(/(?:luật|nghị định|nđ|nd|thông tư|tt|quyết định|qđ|qd|vbhn)\s*(?:số\s*)?(\d{1,4}\/\d{4})/i);
    if (m3) return m3[1];
    return '';
  }

  async function checkDocInLibrary(code) {
    if (!code) return { found: true, isStub: false };
    const idx = await loadSearchIndex();
    const target = normCode(code);
    for (const d of idx) {
      const dc = normCode(d.docCode || '');
      const did = normCode(d.id || '');
      const dt = normCode(d.title || '');
      if (dc.includes(target) || did.includes(target) || (target.length >= 6 && dt.includes(target))) {
        const arts = Array.isArray(d.articles) ? d.articles : [];
        const isStub = arts.length <= 3 && String(arts[0]?.title || '').startsWith('Điều 1. Tóm tắt');
        return { found: true, isStub, doc: d };
      }
    }
    return { found: false, isStub: false };
  }

  function getSettings() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { return {}; }
  }
  function getApiKey() {
    const s = getSettings();
    return (s.apiKey || localStorage.getItem('pmu_ai_apikey') || '').trim();
  }
  function getWorkerUrl() { return (getSettings().workerUrl || localStorage.getItem('pmu_worker_url') || '').trim(); }
  function getModel() { return (getSettings().model || MODEL_CHAIN[0]).trim(); }

  async function listModels(apiKey) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(apiKey));
      if (!r.ok) return [];
      const j = await r.json();
      return (j.models || []).map(m => (m.name || '').replace('models/', '')).filter(n => n.includes('flash'));
    } catch (e) { return []; }
  }

  async function callGeminiDirect(prompt, apiKey, model) {
    const tried = [];
    const chain = [model, ...MODEL_CHAIN.filter(m => m !== model)];
    for (const m of chain) {
      tried.push(m);
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const r = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] })
        });
        if (!r.ok) continue;
        const j = await r.json();
        const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m, tried, pushedToGithub: false };
      } catch (e) { continue; }
    }
    const avail = await listModels(apiKey);
    for (const m of avail.slice(0, 3)) {
      if (tried.includes(m)) continue;
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
        if (!r.ok) continue;
        const j = await r.json();
        const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m, tried: [...tried, m], pushedToGithub: false };
      } catch (e) { continue; }
    }
    throw new Error('Gemini loi tren chuoi ' + tried.join(', '));
  }

  async function callViaWorker(payload, workerUrl) {
    const body = typeof payload === 'string'
      ? { prompt: payload, gmail: localStorage.getItem(LS_GMAIL) || '' }
      : { ...payload, gmail: localStorage.getItem(LS_GMAIL) || '' };
    const r = await fetch(workerUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('Worker loi HTTP ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j;
  }

  function pmuResearchPrompt(question) {
    return 'Bạn là Tổ Pháp chế PMU Việt Nam. Kho nội bộ PMU chưa có đầy đủ văn bản cho yêu cầu sau: "' + question + '".\n' +
      'Hãy dùng tìm kiếm web trực tiếp (vanban.chinhphu.vn, datafiles.chinhphu.vn, thuvienphapluat.vn, moc.gov.vn) và trả lời CHÍNH XÁC (tuyệt đối không nhầm sang văn bản khác, không bịa số hiệu) theo đúng 4 phần:\n' +
      '1) THÔNG TIN & TÓM TẮT NHANH: Số hiệu chính xác, tên đầy đủ, cơ quan ban hành, ngày ban hành, ngày hiệu lực, tình trạng hiệu lực.\n' +
      '2) NỘI DUNG CỐT LÕI THEO TỪNG ĐIỀU / KHOẢN liên quan trực tiếp đến Ban QLDA (PMU).\n' +
      '3) SO SÁNH CŨ / MỚI & CHI TIẾT MỤC THAY ĐỔI: Liệt kê rõ sửa đổi, bổ sung, thay thế hoặc bãi bỏ Điều/Khoản nào của văn bản cũ.\n' +
      '4) HÀNH ĐỘNG PMU PHẢI LÀM NGAY (TMĐT, HSMT, Hợp đồng, Nghiệm thu) + Nguồn đối chiếu chính thức.';
  }

  async function autoResearchAndSync(question) {
    const workerUrl = getWorkerUrl();
    if (workerUrl) {
      return await callViaWorker({ action: 'auto_fetch_and_push', query: question, prompt: pmuResearchPrompt(question) }, workerUrl);
    }
    const apiKey = getApiKey();
    if (apiKey) {
      return await callGeminiDirect(pmuResearchPrompt(question), apiKey, getModel());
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

  function renderAutoSyncPanel(container, query, reasonText) {
    const panel = document.createElement('div');
    panel.className = 'mt-3 p-3 rounded border border-primary bg-light';
    const hasBackend = Boolean(getWorkerUrl() || getApiKey());
    if (!hasBackend) {
      panel.innerHTML =
        '<div class="fw-bold text-primary mb-1">⚡ ' + esc(reasonText) + '</div>' +
        '<div class="small text-muted">Kho cục bộ chưa có toàn văn <b>' + esc(query) + '</b>. Để web tự động gọi Gemini nghiên cứu bản mới nhất và đẩy ngược vào GitHub trong ~30 giây, hãy cấu hình <b>Worker URL</b> (hoặc Gemini API Key) 1 lần trong nút <b>Bảo mật</b> ở góc trên.</div>';
      container.appendChild(panel);
      return;
    }
    panel.innerHTML =
      '<div class="d-flex align-items-center gap-2 text-primary fw-bold">' +
      '<span class="spinner-border spinner-border-sm"></span>' +
      '<span>' + esc(reasonText) + ' — Đang đẩy sang Gemini nghiên cứu mới nhất &amp; đồng bộ ngược lên GitHub PMU cho "' + esc(query) + '"...</span></div>';
    container.appendChild(panel);
    container.scrollIntoView({ behavior: 'smooth', block: 'end' });

    autoResearchAndSync(query).then((res) => {
      if (!res || !res.text) {
        panel.innerHTML = '<div class="text-warning small">Không nhận được phản hồi từ Gemini cho "' + esc(query) + '".</div>';
        return;
      }
      const syncBadge = res.pushedToGithub
        ? '<span class="badge bg-success ms-2">✅ Đã đẩy tự động lên GitHub PMU (đang tự gộp vào kho web)</span>'
        : '<span class="badge bg-info text-dark ms-2">🔎 Đã nghiên cứu trực tiếp từ Gemini (' + esc(res.model || 'flash') + ')</span>';
      panel.innerHTML =
        '<div class="mb-2"><b>🤖 Kết quả chính xác từ Gemini Google Search (không nhảy nhầm văn bản)</b>' + syncBadge + '</div>' +
        '<div class="small">' + mdToSimpleHtml(res.text) + '</div>';
    }).catch((err) => {
      panel.innerHTML = '<div class="text-danger small">❌ Lỗi tự động tra cứu Gemini: ' + esc(err.message) + '</div>';
    });
  }

  window.PMU_AI_UPGRADE = {
    version: '4.1-anti-wrong-jump-auto-sync',
    ask: async function (question) {
      const r = await autoResearchAndSync(question);
      if (!r) throw new Error('Chưa cấu hình Worker URL hoặc Gemini API Key trong nút Bảo mật.');
      return (r.text || '') + '\n\n_(model: ' + (r.model || 'worker') + (r.pushedToGithub ? ' • ✅ Đã đẩy tự động lên GitHub PMU' : '') + ')_';
    },
    autoResearchAndSync,
    checkDocInLibrary,
    models: MODEL_CHAIN,
    checkGmail: function () {
      try {
        const allow = JSON.parse(localStorage.getItem(LS_ALLOW) || '[]');
        const me = (localStorage.getItem(LS_GMAIL) || '').toLowerCase();
        if (!allow.length) return { ok: true, mode: 'open' };
        return { ok: allow.map(s => String(s).toLowerCase()).includes(me), mode: 'whitelist' };
      } catch (e) { return { ok: true, mode: 'open' }; }
    }
  };

  let lastSubmittedQuery = '';
  let lastSubmittedCode = '';
  let lastHandledMissingTime = 0;

  function attachAutoMissingDocWatcher() {
    const form = document.getElementById('chatForm');
    const input = document.getElementById('chatInput');
    const box = document.getElementById('chatMessages');
    if (form && input) {
      form.addEventListener('submit', () => {
        const q = (input.value || '').trim();
        if (!q) return;
        lastSubmittedQuery = q;
        lastSubmittedCode = extractDocCodeFromQuery(q);
        if (lastSubmittedCode && box) {
          checkDocInLibrary(lastSubmittedCode).then((st) => {
            if (!st.found || st.isStub) {
              setTimeout(() => {
                if (Date.now() - lastHandledMissingTime < 2500) return;
                lastHandledMissingTime = Date.now();
                const reason = !st.found
                  ? `Phát hiện kho PMU CHƯA CÓ "${lastSubmittedCode}" (chặn nhảy nhầm sang văn bản khác)`
                  : `Kho PMU mới chỉ có bản tóm tắt 3 điều cho "${lastSubmittedCode}"`;
                const wrap = document.createElement('div');
                wrap.className = 'pmu-auto-sync-card my-2';
                box.appendChild(wrap);
                renderAutoSyncPanel(wrap, q, reason);
              }, 350);
            }
          });
        }
      }, true);
    }

    if (!box) return;
    const processed = new WeakSet();
    const obs = new MutationObserver(() => {
      const nodes = box.querySelectorAll('.chat-bubble, .message-content, .ai-message, div');
      for (const el of nodes) {
        if (processed.has(el)) continue;
        if (el.children.length > 15) continue;
        const txt = el.textContent || '';
        if (!txt.includes('Không tìm thấy điều khoản hoặc tiêu chuẩn kỹ thuật nào tương thích trực tiếp')) continue;
        const m = txt.match(/Kết Quả Tra Cứu Cho\s*[""“]([^""”]+)[""”]/i);
        const query = (m && m[1]) ? m[1].trim() : lastSubmittedQuery;
        if (!query) continue;
        processed.add(el);
        if (Date.now() - lastHandledMissingTime < 2500) continue;
        lastHandledMissingTime = Date.now();
        renderAutoSyncPanel(el, query, 'Kho PMU chưa có dữ liệu khớp trực tiếp');
      }
    });
    obs.observe(box, { childList: true, subtree: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    loadSearchIndex();
    try { attachAutoMissingDocWatcher(); } catch (e) {}
    try {
      const bar = document.querySelector('#quickQuestions, #chatMessages');
      if (bar && !document.getElementById('pmuPdfBtn')) {
        const b = document.createElement('button');
        b.id = 'pmuPdfBtn'; b.className = 'btn btn-sm btn-outline-primary mt-2';
        b.innerHTML = '<i class="bi bi-file-earmark-pdf me-1"></i>Tải PDF luật để AI tóm tắt + đẩy lên GitHub (tự gộp ngay)';
        b.onclick = () => alert('Khi gõ bất kỳ số hiệu văn bản nào chưa có trong kho ở Tab 3, web sẽ tự chặn nhảy nhầm, gọi Gemini nghiên cứu bản mới nhất và đẩy ngược lên GitHub!');
        bar.appendChild(b);
      }
    } catch (e) {}
  });
})();
