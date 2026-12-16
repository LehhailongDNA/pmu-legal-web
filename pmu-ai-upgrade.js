/* PMU LEGAL AI UPGRADE v5.0 — FULL 2-WAY AUTO-SYNC + REAL PDF/JSON UPLOADER TO GITHUB
 * 1) NÚT "Tải PDF / JSON luật → AI đọc & đẩy thẳng lên GitHub":
 *    - Chọn file .PDF (đọc trực tiếp bằng Gemini multimodal PDF) hoặc file .JSON (từ Gemini LUAT PMU).
 *    - Tự động trích xuất JSON chuẩn 4 lớp (Toàn văn/Điều khoản + Tóm tắt + So sánh cũ/mới + Chi tiết thay đổi).
 *    - Tự động đẩy thẳng lên GitHub (`docs/gemini-8h-drop/`) qua Cloudflare Worker HOẶC GitHub PAT lưu cục bộ trình duyệt (1-click) -> Workflow PMU Gemini Intake tự gộp vào kho web ngay lập tức!
 * 2) VÁ TRIỆT ĐỂ 3 VỊ TRÍ: Hộp đỏ #docContent (tự mở bản khớp _ vs -), Popup Đối Chiếu Quy Định, và Tab 3 Trợ Lý AI (hỗ trợ số dính liền TT02/2022, 89/2025, chống lỗi 404/429).
 */
(function () {
  'use strict';
  const FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];
  const LS_KEY = 'pmu_ai_settings_v1';
  const LS_GMAIL = 'pmu_user_gmail';
  const LS_ALLOW = 'pmu_allowed_gmails';
  const LS_GH_PAT = 'pmu_github_pat_v1';
  const GH_REPO = 'huynhvithuanphat-droid/pmu-legal-web';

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
  function slug(s) {
    return String(s || 'doc').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'doc';
  }
  function vnToday() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  function humanizeDocId(docId) {
    const s = String(docId || '').trim();
    const mQcvn = s.match(/^(qcvn|tcvn)[_-]?(\d+)[_-](\d{4})(?:[_-]([a-z0-9]+))?$/i);
    if (mQcvn) return `${mQcvn[1].toUpperCase()} ${mQcvn[2]}:${mQcvn[3]}${mQcvn[4] ? '/' + mQcvn[4].toUpperCase() : ''}`;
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
      const num = prefixed[1], year = prefixed[2] || '';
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
    const exact = [], related = [];
    for (const d of idx) {
      const dc = String(d.docCode || ''), dt = String(d.title || ''), did = String(d.id || '');
      const ndc = norm(dc), ndt = norm(dt), ndid = norm(did);
      if (parsed && parsed.shortNum) {
        const re = new RegExp(`(^|[^0-9])${parsed.shortNum}\\/\\d{4}`, 'i');
        if (re.test(dc) || re.test(dt)) { exact.push(d); continue; }
      } else if (nNumYear) {
        const reNY = new RegExp(`(^|[^0-9])${parsed.numYear.replace('/', '\\/')}([^0-9]|$)`, 'i');
        if (reNY.test(dc) || reNY.test(dt) || ndid.includes(nNumYear)) { exact.push(d); continue; }
      } else if (nq.length >= 4 && (ndc.includes(nq) || ndid.includes(nq) || (nq.length >= 6 && ndt.includes(nq)))) {
        exact.push(d); continue;
      }
      if (parsed && parsed.series && (ndc.includes(parsed.series) || ndid.includes(parsed.series))) related.push(d);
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
    } catch (e) { window.location.hash = 'doc-' + docId; }
  }

  function getSettings() { try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { return {}; } }
  function getApiKey() { const s = getSettings(); return (s.apiKey || localStorage.getItem('pmu_ai_apikey') || '').trim(); }
  function getWorkerUrl() { return (getSettings().workerUrl || localStorage.getItem('pmu_worker_url') || '').trim(); }
  function getGithubPat() { return (localStorage.getItem(LS_GH_PAT) || '').trim(); }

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

  function extractJson(raw) {
    const c = String(raw || '').replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
    try { return JSON.parse(c); } catch {}
    const a = c.indexOf('{'), b = c.lastIndexOf('}');
    if (a >= 0 && b > a) return JSON.parse(c.slice(a, b + 1));
    throw new Error('Không tách được JSON hợp lệ từ phản hồi AI.');
  }

  async function callGeminiDirect(prompt, apiKey, pdfBase64 = null) {
    const models = await listAliveModels(apiKey);
    const errors = [];
    const parts = pdfBase64
      ? [{ inline_data: { mime_type: 'application/pdf', data: pdfBase64 } }, { text: prompt }]
      : [{ text: prompt }];

    if (!pdfBase64) {
      for (const m of models.slice(0, 3)) {
        try {
          const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
          const r = await fetch(url, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts }], tools: [{ google_search: {} }] })
          });
          if (!r.ok) { errors.push(`${m}(search):HTTP${r.status}`); continue; }
          const j = await r.json();
          const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
          if (txt) return { text: txt, model: m + ' + Search', pushedToGithub: false };
        } catch (e) { errors.push(`${m}(search):${e.message}`); }
      }
    }
    for (const m of models) {
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const genCfg = pdfBase64
          ? { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: 'application/json' }
          : { temperature: 0.2, maxOutputTokens: 4096 };
        const r = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts }], generationConfig: genCfg })
        });
        if (!r.ok) { errors.push(`${m}:HTTP${r.status}`); continue; }
        const j = await r.json();
        const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m, pushedToGithub: false };
      } catch (e) { errors.push(`${m}:${e.message}`); }
    }
    throw new Error('Gemini API bị từ chối (' + errors.slice(0, 4).join(', ') + '). Hãy kiểm tra Gemini API Key trong nút Bảo mật.');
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

  // Đẩy file JSON thẳng lên GitHub docs/gemini-8h-drop/ (qua Worker hoặc PAT cục bộ)
  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function pushDropJsonToGithub(fileName, jsonObj) {
    const workerUrl = getWorkerUrl();
    if (workerUrl) {
      const res = await callViaWorker({ action: 'commit_drop_json', fileName, data: jsonObj }, workerUrl);
      if (res && res.pushedToGithub) return { ok: true, via: 'Cloudflare Worker', url: res.url || '' };
    }
    const pat = getGithubPat();
    if (pat) {
      const apiUrl = `https://api.github.com/repos/${GH_REPO}/contents/docs/gemini-8h-drop/${encodeURIComponent(fileName)}`;
      const headers = {
        Authorization: 'Bearer ' + pat,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json'
      };
      let sha;
      const getR = await fetch(apiUrl, { headers });
      if (getR.ok) { const info = await getR.json(); sha = info.sha; }
      const payload = {
        message: `upload(web-pmu): nap van ban tu PDF/JSON (${fileName})`,
        content: utf8ToBase64(JSON.stringify(jsonObj, null, 2)),
        branch: 'main'
      };
      if (sha) payload.sha = sha;
      const putR = await fetch(apiUrl, { method: 'PUT', headers, body: JSON.stringify(payload) });
      if (!putR.ok) {
        const errTxt = await putR.text();
        throw new Error(`GitHub HTTP ${putR.status}: ${errTxt.slice(0, 160)}`);
      }
      const out = await putR.json();
      return { ok: true, via: 'GitHub API trực tiếp', url: out?.content?.html_url || '' };
    }
    return { ok: false, reason: 'no_creds' };
  }

  function downloadJsonFile(fileName, jsonObj) {
    const blob = new Blob([JSON.stringify(jsonObj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error('Không đọc được tệp tin.'));
      reader.readAsDataURL(file);
    });
  }

  function buildPdfExtractPrompt(fileName) {
    const today = vnToday();
    return `Bạn là Tổ Pháp chế PMU Việt Nam. Hãy đọc TOÀN BỘ tệp PDF đính kèm ("${fileName}") và trích xuất thành DUY NHẤT 1 khối JSON thuần chuẩn PMU (không giải thích ngoài JSON):
{
  "date": "${today}",
  "khung_co_so": {
    "nguyen_tac_ap_dung": "Tóm tắt hiệu lực và văn bản cũ bị thay thế/sửa đổi",
    "luu_y_pmu": "Việc Ban QLDA cần áp dụng ngay"
  },
  "items": [
    {
      "so_hieu": "Số hiệu chính xác in trên văn bản (VD: 89/2025/QH15 hoặc 206/2026/NĐ-CP)",
      "ten": "Tên đầy đủ chính xác của văn bản",
      "loai": "Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN",
      "categoryId": "luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-pccc|tcvn-thiet-ke|tcvn-thi-cong-nghiem-thu|tcvn-vat-lieu|tcvn-an-toan-bvmt|cap-nhat-moi",
      "ngay_ban_hanh": "YYYY-MM-DD",
      "ngay_hieu_luc": "YYYY-MM-DD",
      "co_quan": "Cơ quan ban hành",
      "nguoi_ky": "Người ký (nếu có trong PDF)",
      "linh_vuc": "dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khoang-san|khac",
      "tom_tat": "Tóm tắt chuẩn pháp lý 3-4 câu",
      "diem_moi": ["Điểm mới / nội dung cốt lõi 1", "Điểm 2", "Điểm 3"],
      "anh_huong_pmu": "PMU phải làm gì cụ thể trong BCNCKT/TMĐT/HSMT/nghiệm thu",
      "van_ban_lien_quan": ["Số hiệu văn bản bị sửa đổi/thay thế/bãi bỏ"],
      "link_tham_khao": "",
      "muc_do": "moi|sua_doi|thay_the|huong_dan",
      "articles": [
        { "number": "1", "title": "Điều 1. ...", "body": "Nội dung nguyên văn Điều 1 trích từ PDF..." },
        { "number": "SO-SANH", "title": "Điều SO-SANH. So sánh & Chi tiết Điều/Khoản thay đổi so với văn bản cũ", "body": "Liệt kê chi tiết các mục sửa đổi/thay thế/bãi bỏ..." }
      ]
    }
  ]
}
Quy tắc: Trích xuất tối đa đầy đủ các Điều/Khoản có trong PDF (không bịa đặt), luôn kèm 1 mục SO-SANH ở cuối mảng articles.`;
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
    if (workerUrl) return await callViaWorker({ action: 'auto_fetch_and_push', query: question, prompt: pmuResearchPrompt(question) }, workerUrl);
    const apiKey = getApiKey();
    if (apiKey) return await callGeminiDirect(pmuResearchPrompt(question), apiKey);
    return null;
  }

  function esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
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
        '<div class="small text-muted">Kho cục bộ chưa có toàn văn <b>' + esc(query) + '</b>. Để web tự gọi Gemini nghiên cứu &amp; đồng bộ GitHub, hãy dán <b>Worker URL</b> hoặc <b>Gemini API Key</b> trong nút <b>Bảo mật</b>.</div>';
      container.appendChild(panel);
      return;
    }

    statusBox.innerHTML =
      '<div class="d-flex align-items-center gap-2 text-primary fw-bold">' +
      '<span class="spinner-border spinner-border-sm"></span>' +
      '<span>' + esc(reasonText) + ' — Đang tự động gọi Gemini nghiên cứu chuẩn 4 lớp cho "' + esc(query) + '"...</span></div>';
    container.appendChild(panel);

    autoResearchAndSync(query).then((res) => {
      if (!res || !res.text) { statusBox.innerHTML = '<div class="text-warning small">Không nhận được phản hồi từ Gemini.</div>'; return; }
      const syncBadge = res.pushedToGithub
        ? '<span class="badge bg-success ms-2">✅ Đã đẩy ngược GitHub tự nạp vào kho PMU (~30s)</span>'
        : '<span class="badge bg-info text-dark ms-2">🔎 Đã nghiên cứu trực tiếp từ Gemini (' + esc(res.model || 'flash-lite') + ')</span>';
      statusBox.innerHTML =
        '<div class="mb-2"><b>🤖 Phân tích chuẩn 4 lớp từ Gemini</b>' + syncBadge + '</div>' +
        '<div class="small">' + mdToSimpleHtml(res.text) + '</div>';
      if (res.pushedToGithub) setTimeout(() => loadSearchIndex(true), 35000);
    }).catch((err) => {
      statusBox.innerHTML = '<div class="text-danger small">❌ ' + esc(err.message) + '</div>';
    });
  }

  // ==================== REAL PDF & JSON AUTO-UPLOADER ====================
  function openRealPdfJsonUploader() {
    let modalEl = document.getElementById('pmuPdfUploadModal');
    if (!modalEl) {
      modalEl = document.createElement('div');
      modalEl.className = 'modal fade';
      modalEl.id = 'pmuPdfUploadModal';
      modalEl.tabIndex = -1;
      modalEl.innerHTML = `
        <div class="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
          <div class="modal-content border-0 shadow-lg rounded-4">
            <div class="modal-header bg-primary text-white py-3">
              <h5 class="modal-title h6 fw-bold mb-0"><i class="bi bi-cloud-arrow-up-fill me-2"></i>Nạp File PDF / JSON Luật → Tự Động Đẩy Lên GitHub PMU</h5>
              <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
            </div>
            <div class="modal-body p-3">
              <div class="mb-3">
                <label class="form-label fw-bold small">1. Chọn tệp văn bản (.PDF gốc hoặc .JSON từ Gemini):</label>
                <input type="file" id="pmuRealFileInput" class="form-control" accept=".pdf,.json,application/pdf,application/json">
                <small class="text-muted">• Chọn <b>.PDF</b> (≤ 15MB): Gemini tự đọc PDF, tách Điều/Khoản + bảng So sánh thành JSON chuẩn.<br>• Chọn <b>.JSON</b>: Kiểm tra hợp lệ và đẩy thẳng lên GitHub <code>docs/gemini-8h-drop/</code> ngay lập tức.</small>
              </div>
              <div class="mb-3 p-2 rounded border bg-light">
                <div class="d-flex justify-content-between align-items-center">
                  <span class="small fw-bold text-secondary"><i class="bi bi-key-fill me-1 text-warning"></i>2. Kết nối đẩy tự động lên GitHub (chỉ cần nhập 1 lần):</span>
                  <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" class="small">Tạo Token (Contents: Read & Write)</a>
                </div>
                <div class="input-group input-group-sm mt-1">
                  <input type="password" id="pmuGhPatInput" class="form-control font-monospace" placeholder="Dán GitHub Token (hoặc bỏ trống nếu đã cài Cloudflare Worker URL)...">
                  <button type="button" id="pmuSaveGhPatBtn" class="btn btn-outline-primary">Lưu</button>
                </div>
                <small id="pmuGhPatStatus" class="text-muted d-block mt-1"></small>
              </div>
              <div id="pmuUploadStatusBox" class="d-none p-3 rounded border bg-white small"></div>
            </div>
            <div class="modal-footer bg-light justify-content-between">
              <button type="button" class="btn btn-sm btn-outline-secondary" data-bs-dismiss="modal">Đóng</button>
              <button type="button" id="pmuRunUploadBtn" class="btn btn-sm btn-primary fw-semibold px-3"><i class="bi bi-rocket-takeoff-fill me-1"></i>Xử lý &amp; Đẩy Lên GitHub Ngay</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(modalEl);

      const patInput = modalEl.querySelector('#pmuGhPatInput');
      const patStatus = modalEl.querySelector('#pmuGhPatStatus');
      const refreshPatStatus = () => {
        if (getWorkerUrl()) patStatus.innerHTML = '<span class="text-success">✅ Đang kết nối qua Cloudflare Worker (tự động đẩy không cần token).</span>';
        else if (getGithubPat()) patStatus.innerHTML = '<span class="text-success">✅ Đã lưu GitHub Token cục bộ trên trình duyệt — bấm 1 nút là tự đẩy thẳng lên repo PMU!</span>';
        else patStatus.innerHTML = '<span class="text-warning">⚠️ Chưa có Worker/Token: hệ thống vẫn trích xuất JSON chuẩn và tải về để bạn thả lên GitHub.</span>';
      };
      patInput.value = getGithubPat();
      refreshPatStatus();

      modalEl.querySelector('#pmuSaveGhPatBtn').onclick = () => {
        localStorage.setItem(LS_GH_PAT, patInput.value.trim());
        refreshPatStatus();
      };

      modalEl.querySelector('#pmuRunUploadBtn').onclick = async () => {
        const fInput = modalEl.querySelector('#pmuRealFileInput');
        const box = modalEl.querySelector('#pmuUploadStatusBox');
        const btn = modalEl.querySelector('#pmuRunUploadBtn');
        const file = fInput.files && fInput.files[0];
        if (!file) { box.className = 'p-2 rounded border alert alert-warning small'; box.textContent = 'Vui lòng chọn 1 file .PDF hoặc .JSON trước.'; return; }

        btn.disabled = true;
        box.className = 'p-3 rounded border bg-light small';
        try {
          let jsonObj = null;
          let targetName = '';
          const today = vnToday();

          if (/\.json$/i.test(file.name)) {
            box.innerHTML = '<span class="spinner-border spinner-border-sm me-2 text-primary"></span>Đang kiểm tra tệp JSON...';
            const txt = await file.text();
            jsonObj = JSON.parse(txt);
            const items = Array.isArray(jsonObj.items) ? jsonObj.items : (Array.isArray(jsonObj) ? jsonObj : []);
            if (!items.length) throw new Error('File JSON không có mảng items hợp lệ.');
            if (Array.isArray(jsonObj)) jsonObj = { date: today, items };
            targetName = file.name.startsWith('daily-') ? file.name : `daily-${today}-${slug(file.name.replace(/\.json$/i, ''))}.json`;
          } else if (/\.pdf$/i.test(file.name)) {
            if (file.size > 16 * 1024 * 1024) throw new Error('File PDF vượt quá 16MB. Hãy nén nhẹ hoặc gửi qua Gemini LUAT PMU.');
            const apiKey = getApiKey();
            const workerUrl = getWorkerUrl();
            if (!apiKey && !workerUrl) throw new Error('Chưa có Gemini API Key. Hãy dán Gemini API Key 1 lần vào nút Bảo mật ở góc trên.');
            box.innerHTML = `<span class="spinner-border spinner-border-sm me-2 text-primary"></span>Đang đọc file PDF <b>${esc(file.name)}</b> (${Math.round(file.size / 1024)} KB) và cho Gemini trích xuất chuẩn 4 lớp... (15–35 giây)`;
            const b64 = await fileToBase64(file);
            const prompt = buildPdfExtractPrompt(file.name);
            const res = apiKey
              ? await callGeminiDirect(prompt, apiKey, b64)
              : await callViaWorker({ action: 'extract_pdf', fileName: file.name, pdfBase64: b64, prompt }, workerUrl);
            jsonObj = extractJson(res.text);
            const items = Array.isArray(jsonObj?.items) ? jsonObj.items : [];
            if (!items.length) throw new Error('Gemini không trích xuất được văn bản hợp lệ từ PDF này.');
            targetName = `daily-${today}-pdf-${slug(items[0].so_hieu || file.name.replace(/\.pdf$/i, ''))}.json`;
          } else {
            throw new Error('Chỉ hỗ trợ file .PDF hoặc .JSON.');
          }

          const items = jsonObj.items || [];
          const artCount = items.reduce((s, it) => s + (Array.isArray(it.articles) ? it.articles.length : 0), 0);
          box.innerHTML = `<div class="text-primary fw-bold mb-2">✅ Đã chuẩn hóa xong: ${items.length} văn bản (${artCount} Điều/Mục) → <code>${esc(targetName)}</code></div>
            <div><span class="spinner-border spinner-border-sm me-2 text-success"></span>Đang đẩy tự động lên GitHub <code>docs/gemini-8h-drop/</code>...</div>`;

          const pushRes = await pushDropJsonToGithub(targetName, jsonObj);
          if (pushRes.ok) {
            box.className = 'p-3 rounded border border-success bg-white small';
            box.innerHTML = `
              <div class="fw-bold text-success mb-2">🎉 ĐÃ ĐẨY THÀNH CÔNG LÊN GITHUB (${esc(pushRes.via)})!</div>
              <div>• File: <code>docs/gemini-8h-drop/${esc(targetName)}</code> (${items.length} văn bản, ${artCount} Điều/Mục)</div>
              <div class="mt-1">• Bot <b>PMU Gemini Intake V5.1</b> đang tự động gộp vào kho web — sau <b>~1–2 phút</b> tải lại trang là tra cứu được ngay!</div>
              <div class="mt-2 d-flex gap-2 flex-wrap">
                ${pushRes.url ? `<a href="${esc(pushRes.url)}" target="_blank" class="btn btn-sm btn-outline-success">Xem file trên GitHub</a>` : ''}
                <a href="https://github.com/${GH_REPO}/actions" target="_blank" class="btn btn-sm btn-outline-primary">Xem Bot đang gộp (Actions)</a>
              </div>`;
            setTimeout(() => loadSearchIndex(true), 60000);
          } else {
            downloadJsonFile(targetName, jsonObj);
            box.className = 'p-3 rounded border border-warning bg-white small';
            box.innerHTML = `
              <div class="fw-bold text-success mb-1">✅ Đã trích xuất xong ${items.length} văn bản (${artCount} Điều/Mục) và tải file <code>${esc(targetName)}</code> về máy!</div>
              <div class="text-muted mb-2">Để lần sau tự động đẩy thẳng 1-click không cần tải tay, hãy dán GitHub Token ở mục 2 bên trên. Hiện bạn có thể thả ngay file vừa tải vào GitHub:</div>
              <a href="https://github.com/${GH_REPO}/upload/main/docs/gemini-8h-drop" target="_blank" class="btn btn-sm btn-primary">Mở trang Upload GitHub PMU</a>`;
          }
        } catch (err) {
          box.className = 'p-3 rounded border alert alert-danger small mb-0';
          box.textContent = '❌ Lỗi: ' + err.message;
        } finally {
          btn.disabled = false;
        }
      };
    }

    if (window.bootstrap) {
      const inst = window.bootstrap.Modal.getOrCreateInstance(modalEl);
      inst.show();
    }
  }

  window.PMU_AI_UPGRADE = {
    version: '5.0-real-pdf-uploader-and-2way-sync',
    ask: async function (question) {
      const r = await autoResearchAndSync(question);
      if (!r) throw new Error('Chưa cấu hình Worker URL hoặc Gemini API Key trong nút Bảo mật.');
      return (r.text || '') + '\n\n_(model: ' + (r.model || 'worker') + (r.pushedToGithub ? ' • ✅ Đã đẩy tự động lên GitHub PMU' : '') + ')_';
    },
    openPdfUploader: openRealPdfJsonUploader,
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

  // WATCHER 1: Vá triệt để hộp đỏ trên màn hình xem văn bản (#docContent)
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

  // WATCHER 2: Vá triệt để popup "Đối Chiếu Quy Định"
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
          if (openBtn) openBtn.onclick = () => openDocById(exact[0].id);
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
      const bar = document.querySelector('#chatMessages, #quickQuestions');
      if (bar && !document.getElementById('pmuPdfBtn')) {
        const b = document.createElement('button');
        b.id = 'pmuPdfBtn';
        b.type = 'button';
        b.className = 'btn btn-sm btn-outline-primary my-2 w-100 fw-semibold';
        b.innerHTML = '<i class="bi bi-cloud-arrow-up-fill me-1"></i>Tải PDF / JSON luật → AI trích xuất &amp; đẩy thẳng lên GitHub (tự gộp ngay)';
        b.onclick = openRealPdfJsonUploader;
        bar.appendChild(b);
      }
    } catch (e) {}
  });
})();
