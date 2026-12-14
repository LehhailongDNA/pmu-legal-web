/* PMU LEGAL AI UPGRADE v4.2 — QUY TRÌNH 2 CHIỀU TOÀN DIỆN (TAB 3 AI + MỌI POPUP ĐỐI CHIẾU QUY ĐỊNH)
 * 1) VÁ TRIỆT ĐỂ POPUP "Đối Chiếu Quy Định" (#crossRefModalContent):
 *    - Hễ gặp "Không tìm thấy chi tiết điều khoản tham chiếu trong cơ sở dữ liệu" (VD: QCVN 07:2016/BXD, NĐ 127/2007/NĐ-CP...):
 *      (a) Tự tìm ngay văn bản cùng số hiệu hoặc văn bản hợp nhất/thay thế hiện hành trong kho PMU (VD: QCVN 07:2023/BXD, 55/VBHN-BNNMT) để mở 1 click.
 *      (b) Tự động đẩy ngược sang Cloudflare Worker -> Gemini Google Search + GitHub Actions (on-demand-legal-fetch.yml) để tra cứu tình trạng hiệu lực, tóm tắt, so sánh thay thế và tự nạp vào kho PMU (~15-30s)!
 * 2) VÁ TRIỆT ĐỂ TAB 3 TRỢ LÝ AI (CHỐNG NHẢY SAI + XỬ LÝ CẢ SỐ HIỆU NGẮN NHƯ "02", "TT 02", "NĐ 206"):
 *    - Tự hiển thị danh sách nút mở nhanh các văn bản nguyên văn khớp trong kho.
 *    - Nếu văn bản chưa có trong kho, mới có bản tóm tắt 3 điều ("Điều 1. Tóm tắt"), hoặc độ chuẩn hóa thấp (<75%) -> tự động gọi Gemini nghiên cứu chuẩn 4 lớp & đẩy ngược GitHub nạp kho ngay!
 */
(function () {
  'use strict';
  const MODEL_CHAIN = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3-flash-preview'];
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

  function extractDocCodeFromQuery(q) {
    const text = String(q || '').trim();
    const m1 = text.match(/\b(\d{1,5}\/\d{4}\/[A-Za-zĐđ0-9-]{2,18})\b/i);
    if (m1) return m1[1];
    const m2 = text.match(/\b((?:QCVN|TCVN)\s*\d+(?:[-:]\d+)?(?::\d{4})?(?:\/[A-Za-zĐđ]+)?)\b/i);
    if (m2) return m2[1];
    const m3 = text.match(/(?:luật|nghị định|nđ|nd|thông tư|tt|quyết định|qđ|qd|vbhn)\s*(?:số\s*)?(\d{1,4}(?:\/\d{4})?)/i);
    if (m3) return m3[0].trim();
    if (/^\d{1,4}$/.test(text)) return text;
    return '';
  }

  function isStubDoc(d) {
    const arts = Array.isArray(d?.articles) ? d.articles : [];
    return arts.length === 0 || (arts.length <= 3 && String(arts[0]?.title || '').startsWith('Điều 1. Tóm tắt'));
  }

  async function findMatchingDocs(rawQuery) {
    const idx = await loadSearchIndex();
    const q = String(rawQuery || '').trim();
    if (!q) return { exact: [], related: [] };
    const nq = norm(q);
    const exact = [];
    const related = [];

    // Hỗ trợ tách gốc QCVN/TCVN (VD: "QCVN 07:2016/BXD" -> series "qcvn07")
    const qcvnM = q.match(/(QCVN|TCVN)\s*(\d+)/i);
    const seriesKey = qcvnM ? norm(qcvnM[1] + qcvnM[2]) : '';

    // Hỗ trợ số ngắn (VD: "02", "TT 02", "Thông tư 02")
    const shortNumM = q.match(/^(?:(?:luật|nghị định|nđ|nd|thông tư|tt|quyết định|qđ|qd)\s*(?:số\s*)?)?(\d{1,4})$/i);
    const shortNum = shortNumM ? shortNumM[1] : '';

    for (const d of idx) {
      const dc = String(d.docCode || '');
      const dt = String(d.title || '');
      const did = String(d.id || '');
      const ndc = norm(dc);
      const ndt = norm(dt);
      const ndid = norm(did);

      if (shortNum) {
        const reStart = new RegExp(`(^|[^0-9])${shortNum}\\/\\d{4}`, 'i');
        const reTitle = new RegExp(`\\b(?:số\\s*)?${shortNum}\\/\\d{4}`, 'i');
        if (reStart.test(dc) || reTitle.test(dt)) {
          exact.push(d);
          continue;
        }
      } else if (nq.length >= 4 && (ndc.includes(nq) || ndid.includes(nq) || (nq.length >= 6 && ndt.includes(nq)))) {
        exact.push(d);
        continue;
      }

      if (seriesKey && (ndc.includes(seriesKey) || ndid.includes(seriesKey))) {
        related.push(d);
      }
    }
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
      window.dispatchEvent(new HashStateEvent ? new Event('hashchange') : new Event('hashchange'));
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
  function getModel() { return (getSettings().model || MODEL_CHAIN[0]).trim(); }

  async function callGeminiDirect(prompt, apiKey, model) {
    const chain = [model, ...MODEL_CHAIN.filter(m => m !== model)];
    for (const m of chain) {
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const r = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] })
        });
        if (!r.ok) continue;
        const j = await r.json();
        const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m, pushedToGithub: false };
      } catch (e) {}
    }
    throw new Error('Không gọi được Gemini API trực tiếp.');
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
    return 'Bạn là Tổ Pháp chế PMU Việt Nam. Người dùng vừa tra cứu trên web PMU nhưng kho chưa có toàn văn cho: "' + question + '".\n' +
      'Hãy dùng tìm kiếm web trực tiếp (vanban.chinhphu.vn, datafiles.chinhphu.vn, thuvienphapluat.vn, moc.gov.vn) và trả lời CHÍNH XÁC theo đúng 4 phần:\n' +
      '1) TÌNH TRẠNG HIỆU LỰC & TÓM TẮT: Số hiệu đầy đủ, tên văn bản, cơ quan ban hành, ngày ban hành, ngày hiệu lực, CÒN HIỆU LỰC hay ĐÃ HẾT HIỆU LỰC (ghi rõ văn bản thay thế nếu đã hết hiệu lực).\n' +
      '2) NỘI DUNG CỐT LÕI THEO TỪNG ĐIỀU / MỤC liên quan Ban QLDA (PMU).\n' +
      '3) SO SÁNH CŨ / MỚI & CHI TIẾT ĐIỀU KHOẢN THAY ĐỔI: Liệt kê rõ sửa đổi/bổ sung/thay thế/bãi bỏ mục nào.\n' +
      '4) HÀNH ĐỘNG PMU PHẢI LÀM NGAY + Nguồn đối chiếu chính thức. Tuyệt đối không bịa số hiệu.';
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
      b.textContent = `${d.docCode || d.id} (${(d.articles || []).length} Điều${stub ? ' - Tóm tắt' : ' - Nguyên văn'})`;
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

    if (localMatches.length) renderLocalMatchesBar(panel, localMatches, 'Văn bản khớp sẵn trong kho PMU (bấm để mở ngay):');
    if (relatedMatches.length) renderLocalMatchesBar(panel, relatedMatches, 'Văn bản cùng nhóm / phiên bản thay thế hiện hành trong kho PMU:');

    const statusBox = document.createElement('div');
    statusBox.className = 'mt-2';
    panel.appendChild(statusBox);

    const hasBackend = Boolean(getWorkerUrl() || getApiKey());
    if (!hasBackend) {
      statusBox.innerHTML =
        '<div class="fw-bold text-primary mb-1">⚡ ' + esc(reasonText) + '</div>' +
        '<div class="small text-muted">Để web <b>tự động đẩy ngược GitHub ↔ Gemini nghiên cứu bản mới nhất và nạp kho trong ~30 giây</b> cho <b>' + esc(query) + '</b>, hãy dán <b>Worker URL</b> (hoặc Gemini API Key) 1 lần vào nút <b>Bảo mật</b> ở góc trên.</div>';
      container.appendChild(panel);
      return;
    }

    statusBox.innerHTML =
      '<div class="d-flex align-items-center gap-2 text-primary fw-bold">' +
      '<span class="spinner-border spinner-border-sm"></span>' +
      '<span>' + esc(reasonText) + ' — Đang tự động đẩy GitHub ↔ Gemini nghiên cứu &amp; cập nhật cho "' + esc(query) + '" (~15-30s)...</span></div>';
    container.appendChild(panel);

    autoResearchAndSync(query).then((res) => {
      if (!res || !res.text) {
        statusBox.innerHTML = '<div class="text-warning small">Không nhận được phản hồi từ Gemini cho "' + esc(query) + '".</div>';
        return;
      }
      const syncBadge = res.pushedToGithub
        ? '<span class="badge bg-success ms-2">✅ Đã đẩy ngược GitHub tự nạp vào kho PMU (~30s)</span>'
        : '<span class="badge bg-info text-dark ms-2">🔎 Đã tra cứu trực tiếp từ Gemini (' + esc(res.model || 'flash') + ')</span>';
      statusBox.innerHTML =
        '<div class="mb-2"><b>🤖 Kết quả chuẩn 4 lớp từ Gemini Google Search</b>' + syncBadge + '</div>' +
        '<div class="small">' + mdToSimpleHtml(res.text) + '</div>';
      if (res.pushedToGithub) {
        setTimeout(() => loadSearchIndex(true), 35000);
      }
    }).catch((err) => {
      statusBox.innerHTML = '<div class="text-danger small">❌ Lỗi tự động tra cứu Gemini: ' + esc(err.message) + '</div>';
    });
  }

  window.PMU_AI_UPGRADE = {
    version: '4.2-2way-crossref-and-chat',
    ask: async function (question) {
      const r = await autoResearchAndSync(question);
      if (!r) throw new Error('Chưa cấu hình Worker URL hoặc Gemini API Key trong nút Bảo mật.');
      return (r.text || '') + '\n\n_(model: ' + (r.model || 'worker') + (r.pushedToGithub ? ' • ✅ Đã đẩy tự động lên GitHub PMU' : '') + ')_';
    },
    autoResearchAndSync,
    findMatchingDocs,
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

  // WATCHER 1: Vá triệt để mọi popup "Đối Chiếu Quy Định" bị thiếu trong CSDL
  function attachCrossRefModalHealer() {
    const modalContent = document.getElementById('crossRefModalContent');
    if (!modalContent) return;
    let lastHandledRef = '';
    const obs = new MutationObserver(() => {
      const txt = modalContent.textContent || '';
      if (!txt.includes('Không tìm thấy chi tiết điều khoản tham chiếu trong cơ sở dữ liệu')) return;
      if (modalContent.querySelector('.pmu-crossref-healed')) return;
      const titleEl = document.getElementById('crossRefModalLabel');
      const refText = (titleEl ? titleEl.textContent : '').replace(/^Đối Chiếu Quy Định:\s*/i, '').trim();
      if (!refText) return;
      if (refText === lastHandledRef && modalContent.querySelector('.pmu-crossref-healed')) return;
      lastHandledRef = refText;

      const wrap = document.createElement('div');
      wrap.className = 'pmu-crossref-healed';
      modalContent.appendChild(wrap);

      findMatchingDocs(refText).then(({ exact, related }) => {
        const reason = `Văn bản tham chiếu "${refText}" chưa có toàn văn trong kho cục bộ`;
        renderAutoSyncPanel(wrap, refText, reason, exact, related);
      });
    });
    obs.observe(modalContent, { childList: true, subtree: true });
  }

  // WATCHER 2: Tab 3 Trợ Lý AI — chống nhảy sai, hỗ trợ số ngắn ("02", "TT 02"), tự đẩy ngược GitHub khi thiếu/stub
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
        const code = extractDocCodeFromQuery(q);
        if (code && box) {
          findMatchingDocs(code).then(({ exact, related }) => {
            const hasFullExact = exact.some(d => !isStubDoc(d));
            const hasOnlyStub = exact.length > 0 && !hasFullExact;
            const isAmbiguousShort = /^\d{1,4}$/.test(q);
            if (!hasFullExact || isAmbiguousShort) {
              setTimeout(() => {
                if (Date.now() - lastHandledTime < 2000) return;
                lastHandledTime = Date.now();
                const wrap = document.createElement('div');
                wrap.className = 'pmu-auto-sync-card my-2';
                box.appendChild(wrap);
                const reason = !exact.length
                  ? `Kho PMU CHƯA CÓ "${code}" (chặn nhảy nhầm sang văn bản khác)`
                  : hasOnlyStub
                    ? `Kho PMU mới có bản tóm tắt 3 điều cho "${code}" — cần lấy toàn văn mới nhất`
                    : `Các văn bản toàn văn khớp số hiệu "${code}" trong kho PMU`;
                if (hasFullExact && isAmbiguousShort) {
                  // Có sẵn văn bản nguyên văn khớp (VD: 55/VBHN-BNNMT cho "02") -> hiện nút mở trực tiếp + nút tra cứu bổ sung
                  renderLocalMatchesBar(wrap, exact, `Văn bản nguyên văn khớp "${q}" trong kho PMU (bấm để mở ngay):`);
                } else {
                  renderAutoSyncPanel(wrap, q, reason, exact, related);
                }
              }, 400);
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
        if (processed.has(el) || el.children.length > 18) continue;
        const txt = el.textContent || '';
        const isNotFound = txt.includes('Không tìm thấy điều khoản hoặc tiêu chuẩn kỹ thuật nào tương thích trực tiếp');
        const isStubReply = txt.includes('Điều 1. Tóm tắt —') && !el.querySelector('.pmu-auto-sync-card');
        if (!isNotFound && !isStubReply) continue;
        processed.add(el);
        const m = txt.match(/Kết Quả Tra Cứu Cho\s*[""“]([^""”]+)[""”]/i);
        const query = (m && m[1]) ? m[1].trim() : lastSubmittedQuery;
        if (!query || Date.now() - lastHandledTime < 2000) continue;
        lastHandledTime = Date.now();
        findMatchingDocs(query).then(({ exact, related }) => {
          const reason = isStubReply
            ? 'Kết quả hiện tại mới là bản tóm tắt 3 điều — đang lấy toàn văn mới nhất'
            : 'Kho PMU chưa có dữ liệu khớp trực tiếp';
          renderAutoSyncPanel(el, query, reason, exact, related);
        });
      }
    });
    obs.observe(box, { childList: true, subtree: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    loadSearchIndex();
    try { attachCrossRefModalHealer(); } catch (e) {}
    try { attachChatAutoSyncWatcher(); } catch (e) {}
    try {
      const bar = document.querySelector('#quickQuestions, #chatMessages');
      if (bar && !document.getElementById('pmuPdfBtn')) {
        const b = document.createElement('button');
        b.id = 'pmuPdfBtn'; b.className = 'btn btn-sm btn-outline-primary mt-2';
        b.innerHTML = '<i class="bi bi-file-earmark-pdf me-1"></i>Tải PDF luật để AI tóm tắt + đẩy lên GitHub (tự gộp ngay)';
        b.onclick = () => alert('Khi gõ văn bản thiếu ở Tab 3 hoặc bấm vào link Đối chiếu quy định chưa có dữ liệu, hệ thống tự đẩy ngược GitHub ↔ Gemini để nghiên cứu và nạp kho trong ~30s!');
        bar.appendChild(b);
      }
    } catch (e) {}
  });
})();
