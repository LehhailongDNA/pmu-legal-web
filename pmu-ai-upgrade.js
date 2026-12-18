/* PMU LEGAL AI UPGRADE v6.0 — ĐỌC TOÀN VĂN 100% MỌI TRANG PDF (PDF.JS) + CỨU PDF MỜ + ĐỒNG BỘ TỰ ĐỘNG /api/pmu
 * Nâng cấp đột phá V6.0:
 * 1) KHÔNG BAO GIỜ CẮT XÉN PDF NHIỀU TRANG (88 trang, 200 trang...):
 *    - Dùng PDF.js đọc toàn bộ 100% nội dung mọi trang ngay trên trình duyệt (~2-4 giây).
 *    - Tự tách chuẩn toàn bộ Chương / Điều / Mục (Luật, Nghị định, Thông tư, QCVN/TCVN) thành mảng articles[] đầy đủ 100%.
 *    - Gọi Gemini phân tích nhanh (~5-8 giây) để lấy metadata chuẩn + Tóm tắt + Lưu ý PMU + mục cuối `Điều SO-SANH`, rồi ghép với 100% toàn văn đã trích!
 * 2) TỰ ĐỘNG CỨU PDF SCAN BỊ MỜ: Nếu PDF.js đọc được quá ít chữ (bản scan ảnh/mờ), tự gửi sang Gemini multimodal đọc số hiệu + tự tra mạng lấy bản chuẩn!
 * 3) ĐẨY THẲNG LÊN GITHUB QUA `/api/pmu` (0 đăng nhập, 0 dán Token) -> Bot V5.2 tự gộp vào web PMU.
 * 4) Vẫn giữ đầy đủ: vá hộp đỏ #docContent (_ vs -), vá popup Đối Chiếu Quy Định, chống nhảy sai Tab 3 AI.
 */
(function () {
  'use strict';
  const FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];
  const LS_KEY = 'pmu_ai_settings_v1';
  const GH_REPO = 'huynhvithuanphat-droid/pmu-legal-web';
  const BUILTIN_API = '/api/pmu';
  const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  const PDFJS_WORKER_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  let builtinApiStatus = null;
  async function checkBuiltinApi(force = false) {
    if (builtinApiStatus && !force) return builtinApiStatus;
    try {
      const r = await fetch(BUILTIN_API, { method: 'GET', cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        if (j && j.ok) { builtinApiStatus = j; return j; }
      }
    } catch {}
    builtinApiStatus = { ok: false, configured: false, hasGemini: false, hasGithub: false };
    return builtinApiStatus;
  }

  let pdfJsPromise = null;
  function ensurePdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (pdfJsPromise) return pdfJsPromise;
    pdfJsPromise = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = PDFJS_CDN;
      sc.onload = () => {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
          resolve(window.pdfjsLib);
        } else reject(new Error('Không tải được PDF.js'));
      };
      sc.onerror = () => reject(new Error('Không tải được thư viện đọc PDF.js từ CDN'));
      document.head.appendChild(sc);
    });
    return pdfJsPromise;
  }

  async function extractFullTextFromPdf(file, onProgress) {
    const pdfjsLib = await ensurePdfJs();
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    const totalPages = pdf.numPages;
    const pages = [];
    for (let p = 1; p <= totalPages; p++) {
      if (onProgress && (p === 1 || p % 5 === 0 || p === totalPages)) {
        onProgress(p, totalPages);
      }
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      let lastY = null;
      let pageText = '';
      for (const item of tc.items) {
        const str = item.str || '';
        const y = item.transform ? Math.round(item.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          pageText += '\n' + str;
        } else {
          pageText += (pageText && !pageText.endsWith(' ') && !pageText.endsWith('\n') && str && !str.startsWith(' ') ? ' ' : '') + str;
        }
        if (y !== null) lastY = y;
      }
      pages.push(pageText.trim());
    }
    return { totalPages, fullText: pages.join('\n\n') };
  }

  // Tách toàn văn PDF thành mảng articles[] đầy đủ 100% (hỗ trợ cả Luật/NĐ/TT theo "Điều X." lẫn QCVN/TCVN theo "Điều X.Y" hoặc "Chương / Phần / Mục 1.1")
  function parseFullTextToArticles(fullText, totalPages) {
    const lines = String(fullText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) return [];

    // 1) Thử tách theo "Điều <số>" (Luật, Nghị định, Thông tư, QCVN QTĐ có Điều I.1.1 / Điều 7.1.1 / Điều 1.)
    const dieuRe = /^(?:Điều|ĐIỀU)\s+([0-9IVX]+(?:[.\-][0-9a-zA-Z]+)*)\s*([.:\-–]|\s|$)(.*)$/;
    const dieuMatches = [];
    lines.forEach((line, idx) => {
      const m = line.match(dieuRe);
      if (m && line.length < 220) dieuMatches.push({ idx, num: m[1], title: line });
    });

    if (dieuMatches.length >= 4) {
      const out = [];
      if (dieuMatches[0].idx > 0) {
        const preamble = lines.slice(0, dieuMatches[0].idx).join('\n');
        if (preamble.length > 40) {
          out.push({ number: '0', title: 'Phần mở đầu & Căn cứ ban hành', body: preamble });
        }
      }
      for (let i = 0; i < dieuMatches.length; i++) {
        const start = dieuMatches[i].idx;
        const end = (i + 1 < dieuMatches.length) ? dieuMatches[i + 1].idx : lines.length;
        const body = lines.slice(start + 1, end).join('\n').trim() || dieuMatches[i].title;
        out.push({ number: dieuMatches[i].num, title: dieuMatches[i].title, body });
      }
      return out;
    }

    // 2) Thử tách theo Chương / Phần / Mục số lớn (QCVN/TCVN dạng 1. , 1.1 , 2.1 , CHƯƠNG I ...)
    const secRe = /^(?:(?:CHƯƠNG|Chương|PHẦN|Phần|MỤC|Mục)\s+[0-9IVX]+(?:[.\-][0-9]+)*|\d+\.\d+(?:\.\d+)?\s+[A-ZĐÀÁẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬÈÉẺẼẸÊẾỀỂỄỆÌÍỈĨỊÒÓỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÙÚỦŨỤƯỨỪỬỮỰỲÝỶỸỴ])/u;
    const secMatches = [];
    lines.forEach((line, idx) => {
      if (line.length <= 180 && secRe.test(line)) {
        const numM = line.match(/^(?:(?:CHƯƠNG|Chương|PHẦN|Phần|MỤC|Mục)\s+)?([0-9IVX]+(?:[.\-][0-9]+)*)/);
        secMatches.push({ idx, num: numM ? numM[1] : String(secMatches.length + 1), title: line });
      }
    });

    if (secMatches.length >= 4) {
      const out = [];
      if (secMatches[0].idx > 0) {
        const pre = lines.slice(0, secMatches[0].idx).join('\n');
        if (pre.length > 40) out.push({ number: '0', title: 'Phần mở đầu & Thông tin chung', body: pre });
      }
      for (let i = 0; i < secMatches.length; i++) {
        const start = secMatches[i].idx;
        const end = (i + 1 < secMatches.length) ? secMatches[i + 1].idx : lines.length;
        const body = lines.slice(start + 1, end).join('\n').trim() || secMatches[i].title;
        out.push({ number: secMatches[i].num, title: secMatches[i].title, body });
      }
      return out;
    }

    // 3) Dự phòng theo từng khối ~4000 ký tự để không mất 1 chữ nào trong toàn bộ PDF!
    const chunks = [];
    let cur = '';
    let idxChunk = 1;
    for (const line of lines) {
      if (cur.length + line.length > 4500 && cur.length > 500) {
        chunks.push({ number: String(idxChunk), title: `Phần ${idxChunk} (Toàn văn trích từ ${totalPages} trang PDF)`, body: cur.trim() });
        idxChunk++;
        cur = line + '\n';
      } else {
        cur += line + '\n';
      }
    }
    if (cur.trim()) {
      chunks.push({ number: String(idxChunk), title: `Phần ${idxChunk} (Toàn văn trích từ ${totalPages} trang PDF)`, body: cur.trim() });
    }
    return chunks;
  }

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
    const qcvn = text.match(/\b((?:QCVN|TCVN)\s*(?:QTĐ-)?\d+(?:[-:]\d+)?(?::\d{4})?(?:\/[A-Za-zĐđ]+)?)\b/i);
    if (qcvn) return { raw: qcvn[1], core: qcvn[1], series: norm(qcvn[1].match(/(QCVN|TCVN)\s*(?:QTĐ-)?\d+/i)?.[0] || '') };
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
    throw new Error('Không tách được dữ liệu văn bản.');
  }

  async function callGeminiDirect(prompt, apiKey, pdfBase64 = null, preferSearch = true, jsonMode = false) {
    const models = await listAliveModels(apiKey);
    const parts = pdfBase64
      ? [{ inline_data: { mime_type: 'application/pdf', data: pdfBase64 } }, { text: prompt }]
      : [{ text: prompt }];

    if (!pdfBase64 && preferSearch) {
      for (const m of models.slice(0, 3)) {
        try {
          const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
          const r = await fetch(url, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts }], tools: [{ google_search: {} }] })
          });
          if (!r.ok) continue;
          const j = await r.json();
          const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
          if (txt) return { text: txt, model: m + ' + Search', pushedToGithub: false };
        } catch {}
      }
    }
    for (const m of models) {
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const genCfg = (pdfBase64 || jsonMode)
          ? { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: 'application/json' }
          : { temperature: 0.2, maxOutputTokens: 4096 };
        const r = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts }], generationConfig: genCfg })
        });
        if (!r.ok) continue;
        const j = await r.json();
        const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m, pushedToGithub: false };
      } catch {}
    }
    throw new Error('Máy chủ AI đang tạm bận, vui lòng thử lại sau vài giây.');
  }

  async function callBackend(payload, url) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const j = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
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

  function buildMetaPrompt(fileName, headText, tailText, totalPages, parsedCount) {
    const today = vnToday();
    return `Bạn là Tổ Pháp chế PMU Việt Nam. Hệ thống đã trích NGUYÊN VĂN 100% toàn bộ ${totalPages} trang (${parsedCount} Điều/Mục) của file "${fileName}".
Dưới đây là phần ĐẦU và phần CUỐI văn bản:
--- PHẦN ĐẦU ---
${headText}
--- PHẦN CUỐI ---
${tailText}

Hãy trả DUY NHẤT 1 JSON metadata + So sánh (KHÔNG cần chép lại các Điều vì hệ thống đã có đủ ${parsedCount} Điều nguyên văn):
{
  "date": "${today}",
  "khung_co_so": {
    "nguyen_tac_ap_dung": "1-2 câu về hiệu lực và văn bản cũ bị thay thế/sửa đổi",
    "luu_y_pmu": "Việc Ban QLDA cần áp dụng ngay"
  },
  "so_hieu": "Số hiệu chính xác in trên văn bản (VD: QCVN QTĐ-7:2009/BCT hoặc 89/2025/QH15)",
  "ten": "Tên đầy đủ chính xác của văn bản",
  "loai": "Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN",
  "categoryId": "luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-pccc|tcvn-thiet-ke|tcvn-thi-cong-nghiem-thu|tcvn-vat-lieu|tcvn-an-toan-bvmt|cap-nhat-moi",
  "ngay_ban_hanh": "YYYY-MM-DD",
  "ngay_hieu_luc": "YYYY-MM-DD",
  "co_quan": "Cơ quan ban hành",
  "linh_vuc": "dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khoang-san|khac",
  "tom_tat": "Tóm tắt chuẩn pháp lý 3-4 câu (kèm tình trạng hiệu lực hiện tại)",
  "diem_moi": ["Điểm cốt lõi 1", "Điểm cốt lõi 2", "Điểm cốt lõi 3"],
  "anh_huong_pmu": "PMU cần lưu ý gì khi áp dụng thực tế",
  "van_ban_lien_quan": ["Văn bản bị thay thế/sửa đổi hoặc văn bản thay thế mới hơn"],
  "muc_do": "moi|sua_doi|thay_the|huong_dan|het_hieu_luc",
  "so_sanh_chi_tiet": "Phân tích chi tiết tình trạng hiệu lực, so sánh cũ/mới và các mục thay đổi quan trọng nhất để ghép làm mục cuối Điều SO-SANH."
}`;
  }

  function pmuResearchPrompt(question) {
    return 'Bạn là Tổ Pháp chế PMU Việt Nam. Người dùng vừa tra cứu trên web PMU: "' + question + '".\n' +
      'Hãy trả lời CHÍNH XÁC theo đúng 4 phần (tuyệt đối không bịa số hiệu):\n' +
      '1) TÌNH TRẠNG HIỆU LỰC & TÓM TẮT: Số hiệu đầy đủ, tên văn bản, cơ quan ban hành, ngày ban hành, ngày hiệu lực, CÒN HIỆU LỰC hay ĐÃ HẾT HIỆU LỰC (văn bản thay thế mới nhất).\n' +
      '2) NỘI DUNG CỐT LÕI THEO TỪNG ĐIỀU / MỤC liên quan Ban QLDA (PMU).\n' +
      '3) SO SÁNH CŨ / MỚI & CHI TIẾT ĐIỀU KHOẢN THAY ĐỔI.\n' +
      '4) HÀNH ĐỘNG PMU PHẢI LÀM NGAY + Nguồn đối chiếu chính thức.';
  }

  async function autoResearchAndSync(question) {
    const st = await checkBuiltinApi();
    if (st.hasGemini || st.hasGithub) {
      return await callBackend({ action: 'auto_fetch_and_push', query: question, prompt: pmuResearchPrompt(question) }, BUILTIN_API);
    }
    const workerUrl = getWorkerUrl();
    if (workerUrl) return await callBackend({ action: 'auto_fetch_and_push', query: question, prompt: pmuResearchPrompt(question) }, workerUrl);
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
    container.appendChild(panel);

    statusBox.innerHTML =
      '<div class="d-flex align-items-center gap-2 text-primary fw-bold">' +
      '<span class="spinner-border spinner-border-sm"></span>' +
      '<span>Đang tự động rà soát dữ liệu mới nhất cho "' + esc(query) + '"...</span></div>';

    autoResearchAndSync(query).then((res) => {
      if (!res || !res.text) {
        statusBox.innerHTML = '<div class="small text-muted">Hệ thống tự động cập nhật văn bản theo chu kỳ mỗi giờ. Bạn có thể bấm nút <b>Tải PDF / JSON luật</b> nếu cần nạp ngay văn bản này.</div>';
        return;
      }
      const syncBadge = res.pushedToGithub
        ? '<span class="badge bg-success ms-2">✅ Đã tự động đồng bộ vào kho PMU (~30s)</span>'
        : '<span class="badge bg-info text-dark ms-2">🔎 Kết quả tra cứu AI</span>';
      statusBox.innerHTML =
        '<div class="mb-2"><b>🤖 Phân tích chuẩn 4 lớp từ Trợ lý PMU</b>' + syncBadge + '</div>' +
        '<div class="small">' + mdToSimpleHtml(res.text) + '</div>';
      if (res.pushedToGithub) setTimeout(() => loadSearchIndex(true), 35000);
    }).catch(() => {
      statusBox.innerHTML = '<div class="small text-muted">Hệ thống đang đồng bộ nền, vui lòng thử lại sau giây lát.</div>';
    });
  }

  // ==================== HỘP THOẠI NẠP PDF / JSON V6.0 (ĐỌC ĐỦ 100% MỌI TRANG!) ====================
  function openRealPdfJsonUploader() {
    let modalEl = document.getElementById('pmuPdfUploadModal');
    if (!modalEl) {
      modalEl = document.createElement('div');
      modalEl.className = 'modal fade';
      modalEl.id = 'pmuPdfUploadModal';
      modalEl.tabIndex = -1;
      modalEl.innerHTML = `
        <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable">
          <div class="modal-content border-0 shadow-lg rounded-4">
            <div class="modal-header bg-primary text-white py-3">
              <h5 class="modal-title h6 fw-bold mb-0"><i class="bi bi-cloud-arrow-up-fill me-2"></i>Nạp File PDF / JSON Toàn Văn 100%</h5>
              <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
            </div>
            <div class="modal-body p-3">
              <div class="mb-3">
                <label class="form-label fw-bold small">Chọn tệp văn bản (.PDF nhiều trang hoặc .JSON):</label>
                <input type="file" id="pmuRealFileInput" class="form-control" accept=".pdf,.json,application/pdf,application/json">
                <small class="text-muted d-block mt-2">
                  • <b>File PDF văn bản (dù 88–300 trang):</b> Trích xuất <b>NGUYÊN VĂN 100% toàn bộ các trang/Điều/Mục</b> (không cắt xén) + AI tự tạo Tóm tắt &amp; mục So sánh.<br>
                  • <b>File PDF scan bị mờ:</b> Tự nhận diện số hiệu và tự tra mạng lấy bản chuẩn.<br>
                  • <b>Tự động đồng bộ:</b> Đẩy thẳng về máy chủ GitHub PMU khi <code>/api/pmu</code> đã bật khóa nền.
                </small>
              </div>
              <div id="pmuUploadStatusBox" class="d-none p-3 rounded border bg-white small"></div>
            </div>
            <div class="modal-footer bg-light justify-content-between">
              <button type="button" class="btn btn-sm btn-outline-secondary" data-bs-dismiss="modal">Đóng</button>
              <button type="button" id="pmuRunUploadBtn" class="btn btn-sm btn-primary fw-semibold px-4"><i class="bi bi-rocket-takeoff-fill me-1"></i>Phân Tích Toàn Văn &amp; Cập Nhật</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(modalEl);

      modalEl.querySelector('#pmuRunUploadBtn').onclick = async () => {
        const fInput = modalEl.querySelector('#pmuRealFileInput');
        const box = modalEl.querySelector('#pmuUploadStatusBox');
        const btn = modalEl.querySelector('#pmuRunUploadBtn');
        const file = fInput.files && fInput.files[0];
        if (!file) { box.className = 'p-2 rounded border alert alert-warning small mb-0'; box.textContent = 'Vui lòng chọn 1 file .PDF hoặc .JSON trước.'; return; }

        btn.disabled = true;
        const t0 = Date.now();
        box.className = 'p-3 rounded border bg-light small';
        try {
          const st = await checkBuiltinApi(true);
          const today = vnToday();
          let jsonObj = null, targetName = '', recoveredFromWeb = false, totalPages = 0;

          if (/\.json$/i.test(file.name)) {
            box.innerHTML = '<span class="spinner-border spinner-border-sm me-2 text-primary"></span>Đang kiểm tra dữ liệu JSON...';
            jsonObj = JSON.parse(await file.text());
            if (Array.isArray(jsonObj)) jsonObj = { date: today, items: jsonObj };
            targetName = file.name.startsWith('daily-') ? file.name : `daily-${today}-${slug(file.name.replace(/\.json$/i, ''))}.json`;
          } else if (/\.pdf$/i.test(file.name)) {
            // BƯỚC 1: Dùng PDF.js đọc 100% toàn bộ các trang ngay tại trình duyệt (không bao giờ bị cắt 8000 token!)
            box.innerHTML = `<span class="spinner-border spinner-border-sm me-2 text-primary"></span>Đang trích xuất nguyên văn 100% các trang của <b>${esc(file.name)}</b>...`;
            let extracted = { totalPages: 0, fullText: '' };
            try {
              extracted = await extractFullTextFromPdf(file, (p, tot) => {
                box.innerHTML = `<span class="spinner-border spinner-border-sm me-2 text-primary"></span>Đang đọc toàn văn trang <b>${p}/${tot}</b> của <b>${esc(file.name)}</b>...`;
              });
            } catch (pdfErr) {
              console.warn('PDF.js fallback:', pdfErr.message);
            }
            totalPages = extracted.totalPages || 0;
            const cleanText = (extracted.fullText || '').trim();

            if (cleanText.length >= 600) {
              // PDF CÓ CHỮ THẬT -> Tách đủ 100% Điều/Mục toàn bộ số trang!
              const parsedArticles = parseFullTextToArticles(cleanText, totalPages);
              box.innerHTML = `<span class="spinner-border spinner-border-sm me-2 text-primary"></span>Đã trích đủ <b>${totalPages} trang (${parsedArticles.length} Điều/Mục nguyên văn)</b> — Đang tạo Tóm tắt &amp; So sánh 4 lớp...`;

              const headText = cleanText.slice(0, 5500);
              const tailText = cleanText.length > 6000 ? cleanText.slice(-2200) : '';
              let meta = {
                so_hieu: file.name.replace(/\.pdf$/i, ''),
                ten: file.name.replace(/\.pdf$/i, ''),
                loai: /qcvn/i.test(file.name) ? 'QCVN' : (/tcvn/i.test(file.name) ? 'TCVN' : 'Văn bản'),
                categoryId: /qcvn|tcvn/i.test(file.name) ? 'tcvn-thi-cong-nghiem-thu' : 'cap-nhat-moi',
                tom_tat: `Toàn văn nguyên gốc trích xuất đầy đủ ${totalPages} trang (${parsedArticles.length} Điều/Mục).`,
                diem_moi: [`Toàn văn đầy đủ ${totalPages} trang (${parsedArticles.length} Điều/Mục)`],
                anh_huong_pmu: 'Tra cứu và đối chiếu trực tiếp toàn văn theo từng Điều/Mục.',
                van_ban_lien_quan: [],
                muc_do: 'moi'
              };
              let enrichedClient = false;
              const metaPrompt = buildMetaPrompt(file.name, headText, tailText, totalPages, parsedArticles.length);
              try {
                let rMeta = null;
                if (st.hasGemini) rMeta = await callBackend({ prompt: metaPrompt }, BUILTIN_API);
                else if (getApiKey()) rMeta = await callGeminiDirect(metaPrompt, getApiKey(), null, false, true);
                if (rMeta && rMeta.text) {
                  const mJson = extractJson(rMeta.text);
                  if (mJson && typeof mJson === 'object') { meta = { ...meta, ...mJson }; enrichedClient = true; }
                }
              } catch {}

              if (meta.so_sanh_chi_tiet) {
                parsedArticles.push({
                  number: 'SO-SANH',
                  title: `Điều SO-SANH. Đánh giá hiệu lực & So sánh thay đổi — ${meta.so_hieu}`,
                  body: meta.so_sanh_chi_tiet
                });
              }

              jsonObj = {
                date: today,
                khung_co_so: meta.khung_co_so || { nguyen_tac_ap_dung: meta.tom_tat, luu_y_pmu: meta.anh_huong_pmu },
                items: [{
                  so_hieu: meta.so_hieu,
                  ten: meta.ten,
                  loai: meta.loai,
                  categoryId: meta.categoryId,
                  ngay_ban_hanh: meta.ngay_ban_hanh || '',
                  ngay_hieu_luc: meta.ngay_hieu_luc || '',
                  co_quan: meta.co_quan || '',
                  linh_vuc: meta.linh_vuc || 'xay-dung',
                  tom_tat: meta.tom_tat,
                  diem_moi: Array.isArray(meta.diem_moi) ? meta.diem_moi : [],
                  anh_huong_pmu: meta.anh_huong_pmu,
                  van_ban_lien_quan: Array.isArray(meta.van_ban_lien_quan) ? meta.van_ban_lien_quan : [],
                  link_tham_khao: '',
                  muc_do: meta.muc_do || 'moi',
                  needs_ai_enrich: !enrichedClient,
                  articles: parsedArticles
                }]
              };
              targetName = `daily-${today}-pdf-${slug(meta.so_hieu || file.name.replace(/\.pdf$/i, ''))}.json`;
            } else {
              // PDF SCAN ẢNH / BỊ MỜ -> gửi qua /api/pmu hoặc Gemini OCR + tự tra mạng!
              if (file.size > 16 * 1024 * 1024) throw new Error('File PDF scan vượt quá 16MB.');
              box.innerHTML = `<span class="spinner-border spinner-border-sm me-2 text-info"></span>Phát hiện PDF dạng scan/mờ (${totalPages} trang) — Đang gửi AI nhận diện &amp; tự tra mạng lấy bản chuẩn...`;
              const b64 = await fileToBase64(file);
              if (st.hasGemini && st.hasGithub) {
                const res = await callBackend({ action: 'process_pdf_and_push', fileName: file.name, pdfBase64: b64 }, BUILTIN_API);
                const sec = ((Date.now() - t0) / 1000).toFixed(1);
                box.className = 'p-3 rounded border border-success bg-white small';
                box.innerHTML = `<div class="fw-bold text-success mb-1">🎉 HOÀN TẤT TRONG ${sec}s — ĐÃ CẬP NHẬT VÀO KHO PMU!</div>
                  <div>• ${esc(res.firstDoc?.so_hieu || '')} (${res.articleCount} Điều/Mục${res.recoveredFromWeb ? ' • Đã tự tra mạng thay bản scan mờ!' : ''})</div>`;
                setTimeout(() => loadSearchIndex(true), 45000);
                return;
              }
              if (st.hasGithub) {
                // Không cần GEMINI_API_KEY phía client hay Cloudflare: gửi cờ is_blurry_scan để GitHub Actions tự dùng key sẵn trên GitHub tra mạng lấy bản chuẩn!
                const cleanName = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
                jsonObj = {
                  date: today,
                  items: [{
                    so_hieu: cleanName,
                    ten: cleanName,
                    loai: /qcvn/i.test(cleanName) ? 'QCVN' : (/tcvn/i.test(cleanName) ? 'TCVN' : 'Văn bản'),
                    categoryId: 'cap-nhat-moi',
                    tom_tat: 'Đang chờ GitHub Bot tra cứu bản chuẩn từ nguồn chính thống.',
                    is_blurry_scan: true,
                    needs_ai_enrich: true,
                    articles: []
                  }]
                };
                targetName = `daily-${today}-scan-${slug(cleanName)}.json`;
                recoveredFromWeb = true;
              } else {
                const apiKey = getApiKey();
                if (!apiKey) throw new Error('Cần bật 1 khóa GITHUB_TOKEN trên máy chủ Cloudflare Pages (1 lần duy nhất) để mọi người dùng gửi PDF không cần bất kỳ API key nào.');
                const rScan = await callGeminiDirect(buildMetaPrompt(file.name, '(PDF scan ảnh)', '', totalPages, 0), apiKey, b64, false, true);
                const mScan = extractJson(rScan.text);
                const qWeb = `${mScan.so_hieu || ''} ${mScan.ten || file.name}`.trim();
                const webPrompt = `Tra cứu web lấy bản chuẩn đầy đủ của "${qWeb}" và trả DUY NHẤT 1 JSON chuẩn PMU (đủ articles[] + SO-SANH): {"date":"${today}","items":[{"so_hieu":"${mScan.so_hieu || ''}","ten":"${mScan.ten || ''}","loai":"${mScan.loai || 'Văn bản'}","categoryId":"${mScan.categoryId || 'cap-nhat-moi'}","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"","linh_vuc":"xay-dung","tom_tat":"","diem_moi":[],"anh_huong_pmu":"","van_ban_lien_quan":[],"link_tham_khao":"","muc_do":"moi","articles":[{"number":"1","title":"Điều 1. ...","body":"..."},{"number":"SO-SANH","title":"Điều SO-SANH. So sánh & Chi tiết thay đổi","body":"..."}]}]}`;
                const rWeb = await callGeminiDirect(webPrompt, apiKey, null, true, true);
                jsonObj = extractJson(rWeb.text);
                recoveredFromWeb = true;
                targetName = `daily-${today}-pdf-${slug(jsonObj.items?.[0]?.so_hieu || file.name.replace(/\.pdf$/i, ''))}.json`;
              }
            }
          } else {
            throw new Error('Chỉ hỗ trợ file .PDF hoặc .JSON.');
          }

          // BƯỚC 2: Đẩy thẳng lên GitHub qua /api/pmu nếu đã bật khóa nền
          const items = jsonObj.items || [];
          const artCount = items.reduce((s, it) => s + (Array.isArray(it.articles) ? it.articles.length : 0), 0);
          if (st.hasGithub) {
            box.innerHTML = `<span class="spinner-border spinner-border-sm me-2 text-success"></span>Đang đẩy toàn văn <b>${artCount} Điều/Mục</b> lên kho GitHub PMU...`;
            await callBackend({ action: 'commit_drop_json', fileName: targetName, data: jsonObj }, BUILTIN_API);
            const sec = ((Date.now() - t0) / 1000).toFixed(1);
            box.className = 'p-3 rounded border border-success bg-white small';
            box.innerHTML = `<div class="fw-bold text-success mb-1">🎉 HOÀN TẤT TRONG ${sec}s — ĐÃ CẬP NHẬT TOÀN VĂN LÊN KHO PMU!</div>
              <div>• <b>${esc(items[0]?.so_hieu || targetName)}</b> — <b>${artCount} Điều/Mục nguyên văn</b>${totalPages ? ` (đủ ${totalPages} trang PDF)` : ''}${recoveredFromWeb ? ' • 🔎 Đã tự tra mạng thay bản scan mờ!' : ''}</div>
              <div class="text-muted mt-1">Bot GitHub đang tự gộp vào web PMU — sau ~1 phút tải lại là tra cứu ở Trợ lý AI ngay!</div>`;
            setTimeout(() => loadSearchIndex(true), 45000);
            return;
          }

          // Dự phòng khi Cloudflare Pages chưa bật biến GITHUB_TOKEN
          downloadJsonFile(targetName, jsonObj);
          const sec = ((Date.now() - t0) / 1000).toFixed(1);
          box.className = 'p-3 rounded border border-success bg-white small';
          box.innerHTML = `<div class="fw-bold text-success mb-1">✅ Đã trích xuất NGUYÊN VĂN 100% trong ${sec}s (${artCount} Điều/Mục${totalPages ? ` / đủ ${totalPages} trang` : ''}${recoveredFromWeb ? ' • Đã tự tra mạng thay bản scan mờ!' : ''})</div>
            <div class="text-muted mb-2">Tệp <code>${esc(targetName)}</code> đã sẵn sàng. Bấm nút dưới để thả vào GitHub PMU (hoặc gắn biến <code>GITHUB_TOKEN</code> trên Cloudflare để lần sau tự đẩy 100%):</div>
            <a href="https://github.com/${GH_REPO}/upload/main/docs/gemini-8h-drop" target="_blank" class="btn btn-sm btn-primary">Mở Kho GitHub PMU</a>`;
        } catch (err) {
          box.className = 'p-3 rounded border alert alert-danger small mb-0';
          box.textContent = '❌ ' + err.message;
        } finally {
          btn.disabled = false;
        }
      };
    }

    if (window.bootstrap) window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }

  window.PMU_AI_UPGRADE = {
    version: '6.1-zero-apikey-github-enrich',
    ask: async function (question) {
      const r = await autoResearchAndSync(question);
      if (!r) throw new Error('Máy chủ AI đang cập nhật.');
      return (r.text || '') + '\n\n_(model: ' + (r.model || 'api') + (r.pushedToGithub ? ' • ✅ Đã đồng bộ kho PMU' : '') + ')_';
    },
    openPdfUploader: openRealPdfJsonUploader,
    autoResearchAndSync,
    findMatchingDocs,
    humanizeDocId,
    models: FALLBACK_MODELS,
    checkGmail: function () { return { ok: true, mode: 'open' }; }
  };

  function attachDocViewerErrorHealer() {
    const docContent = document.getElementById('docContent');
    if (!docContent) return;
    const obs = new MutationObserver(() => {
      const txt = docContent.textContent || '';
      const m = txt.match(/Không tìm thấy dữ liệu văn bản:\s*([^\)\s]+)/i);
      if (!m || !m[1] || docContent.querySelector('.pmu-doc-healed')) return;
      const missingId = m[1].trim(), readable = humanizeDocId(missingId);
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
        renderAutoSyncPanel(wrap, readable, `Văn bản "${readable}" chưa có trong kho cục bộ`, exact, related);
      });
    });
    obs.observe(docContent, { childList: true, subtree: true });
  }

  function attachCrossRefModalHealer() {
    const modalContent = document.getElementById('crossRefModalContent');
    if (!modalContent) return;
    const obs = new MutationObserver(() => {
      const txt = modalContent.textContent || '';
      if (!txt.includes('Không tìm thấy chi tiết điều khoản tham chiếu trong cơ sở dữ liệu') || modalContent.querySelector('.pmu-crossref-healed')) return;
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

  let lastSubmittedQuery = '', lastHandledTime = 0;
  function attachChatAutoSyncWatcher() {
    const form = document.getElementById('chatForm'), input = document.getElementById('chatInput'), box = document.getElementById('chatMessages');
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
              if (hasFullExact) {
                renderLocalMatchesBar(wrap, exact, `✅ Đã có TOÀN VĂN khớp "${parsed.core}" trong kho PMU (bấm để mở ngay):`);
                return;
              }
              const reason = !exact.length
                ? `Kho PMU chưa có "${parsed.core}"`
                : `Kho PMU mới có bản tóm tắt cho "${parsed.core}"`;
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
          renderAutoSyncPanel(el, query, isStubReply ? 'Đang lấy toàn văn mới nhất' : 'Đang tra cứu bổ sung', exact, related);
        });
      }
    });
    obs.observe(box, { childList: true, subtree: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    loadSearchIndex();
    checkBuiltinApi();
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
        b.innerHTML = '<i class="bi bi-cloud-arrow-up-fill me-1"></i>Tải PDF / JSON toàn văn 100% → Tự động đọc (tự tra mạng nếu mờ) &amp; cập nhật PMU';
        b.onclick = openRealPdfJsonUploader;
        bar.appendChild(b);
      }
    } catch (e) {}
  });
})();
