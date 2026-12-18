/**
 * Cloudflare Pages Function — Tự động chạy tại https://pmu-legal-law-web.pages.dev/api/pmu
 * Không cần tạo Worker riêng, không cần dán Worker URL hay GitHub Token trên trình duyệt!
 *
 * Cấu hình 1 lần duy nhất tại Cloudflare Pages -> Project pmu-legal-law-web -> Settings -> Variables and Secrets:
 *   - GEMINI_API_KEY : API key từ aistudio.google.com
 *   - GITHUB_TOKEN   : Fine-grained PAT cho repo huynhvithuanphat-droid/pmu-legal-web (Contents: Read & Write + Actions: Read & Write)
 *   - GITHUB_REPO    : huynhvithuanphat-droid/pmu-legal-web (mặc định nếu để trống)
 *
 * Tính năng:
 * 1) GET  /api/pmu : Kiểm tra trạng thái sẵn sàng của backend tích hợp.
 * 2) POST /api/pmu (action: "process_pdf_and_push"):
 *    - Bước 1: Đọc trực tiếp file PDF bằng Gemini multimodal (hỗ trợ cả PDF chữ & PDF scan).
 *    - Bước 2: Nếu phát hiện file PDF bị mờ / scan kém / trích xuất thiếu Điều -> TỰ ĐỘNG tra mạng (Google Search Grounding) theo đúng Số hiệu + Tên văn bản để lấy bản chuẩn mới nhất + so sánh thay đổi!
 *    - Bước 3: Tự động đẩy file JSON chuẩn 4 lớp lên GitHub `docs/gemini-8h-drop/` -> kích hoạt Bot V5.1 gộp vào kho web ngay lập tức (~15-30s)!
 * 3) POST /api/pmu (action: "commit_drop_json"): Đẩy file .JSON thẳng lên GitHub (~2s).
 * 4) POST /api/pmu (action: "auto_fetch_and_push"): Nghiên cứu văn bản thiếu ở Tab 3 / Popup Đối chiếu + kích hoạt GitHub Actions đồng bộ ngược.
 */

const FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });
}

function vnToday() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}
function slug(s) {
  return String(s || 'doc').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'doc';
}
function extractJson(raw) {
  const c = String(raw || '').replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try { return JSON.parse(c); } catch {}
  const a = c.indexOf('{'), b = c.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(c.slice(a, b + 1));
  throw new Error('Không tách được JSON hợp lệ từ Gemini.');
}

async function listAliveModels(apiKey) {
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
    return models.length ? models.slice(0, 6) : FALLBACK_MODELS;
  } catch { return FALLBACK_MODELS; }
}

async function callGemini(apiKey, prompt, { pdfBase64 = null, preferSearch = false, jsonMode = false, maxTokens = 8192 } = {}) {
  const models = await listAliveModels(apiKey);
  const parts = pdfBase64
    ? [{ inline_data: { mime_type: 'application/pdf', data: pdfBase64 } }, { text: prompt }]
    : [{ text: prompt }];
  let lastErr = '';

  if (preferSearch && !pdfBase64) {
    for (const m of models.slice(0, 3)) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const r = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.15, maxOutputTokens: maxTokens } })
      });
      if (r.ok) {
        const j = await r.json();
        const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m + '+search' };
      } else { lastErr = `HTTP ${r.status} @${m}(search)`; }
    }
  }

  for (const m of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const genCfg = jsonMode
      ? { temperature: 0.1, maxOutputTokens: maxTokens, responseMimeType: 'application/json' }
      : { temperature: 0.2, maxOutputTokens: maxTokens };
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: genCfg })
    });
    if (r.ok) {
      const j = await r.json();
      const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
      if (txt) return { text: txt, model: m };
    } else { lastErr = `HTTP ${r.status} @${m}`; }
  }
  throw new Error('Gemini thất bại: ' + lastErr);
}

async function commitDropJson(env, fileName, jsonObj, commitMsg) {
  if (!env.GITHUB_TOKEN) return { pushedToGithub: false, reason: 'Thiếu biến GITHUB_TOKEN trên Cloudflare Pages' };
  const repo = env.GITHUB_REPO || 'huynhvithuanphat-droid/pmu-legal-web';
  const safeName = String(fileName || 'daily-upload.json').replace(/[^a-zA-Z0-9._-]/g, '-');
  const apiUrl = `https://api.github.com/repos/${repo}/contents/docs/gemini-8h-drop/${encodeURIComponent(safeName)}`;
  const headers = {
    Authorization: 'Bearer ' + env.GITHUB_TOKEN,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'pmu-legal-pages-fn',
    'Content-Type': 'application/json'
  };
  let sha;
  const check = await fetch(apiUrl, { headers });
  if (check.ok) { sha = (await check.json()).sha; }
  const bytes = new TextEncoder().encode(JSON.stringify(jsonObj, null, 2));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  const payload = { message: commitMsg || `upload(pmu-web): nap ${safeName}`, content: btoa(bin), branch: 'main' };
  if (sha) payload.sha = sha;
  const put = await fetch(apiUrl, { method: 'PUT', headers, body: JSON.stringify(payload) });
  if (!put.ok) throw new Error('GitHub commit lỗi HTTP ' + put.status);
  const out = await put.json();
  return { pushedToGithub: true, url: out?.content?.html_url || '', fileName: safeName };
}

async function triggerGithubFetchWorkflow(env, query) {
  if (!env.GITHUB_TOKEN) return false;
  const repo = env.GITHUB_REPO || 'huynhvithuanphat-droid/pmu-legal-web';
  const url = `https://api.github.com/repos/${repo}/actions/workflows/on-demand-legal-fetch.yml/dispatches`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'pmu-legal-pages-fn', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { query: String(query || '').slice(0, 200) } })
  });
  return r.status === 204 || r.ok;
}

export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}

export async function onRequestGet({ env }) {
  return jsonRes({
    ok: true,
    service: 'pmu-legal-pages-api-v2',
    hasGemini: Boolean(env.GEMINI_API_KEY),
    hasGithub: Boolean(env.GITHUB_TOKEN),
    configured: Boolean(env.GITHUB_TOKEN)
  });
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();

    // 1) Đẩy trực tiếp JSON (đã trích toàn văn PDF bằng PDF.js hoặc từ Gemini) lên GitHub — CHỈ CẦN GITHUB_TOKEN (GitHub Actions tự dùng GEMINI_API_KEY sẵn có để phân tích!)
    if (body.action === 'commit_drop_json' && body.data) {
      const pushRes = await commitDropJson(env, body.fileName, body.data, `upload(pmu-web): nap ${body.fileName}`);
      return jsonRes({ ok: true, ...pushRes });
    }

    // 2) Nếu chỉ có GITHUB_TOKEN mà người dùng hỏi văn bản thiếu -> vẫn kích hoạt GitHub Actions tìm & nạp vào kho!
    const apiKey = (env.GEMINI_API_KEY || '').trim();
    if (body.action === 'auto_fetch_and_push' && body.query && !apiKey && env.GITHUB_TOKEN) {
      const q = String(body.query).trim();
      const triggered = await triggerGithubFetchWorkflow(env, q).catch(() => false);
      return jsonRes({
        ok: true,
        text: triggered
          ? `Đã tự động gửi yêu cầu nghiên cứu văn bản **${q}** sang máy chủ GitHub ↔ Gemini. Kho PMU sẽ tự cập nhật văn bản này sau ~1–2 phút.`
          : 'Không thể kích hoạt workflow trên GitHub.',
        model: 'github-actions-auto',
        pushedToGithub: triggered
      });
    }

    if (!apiKey) return jsonRes({ error: 'Máy chủ đang chờ bật khóa nền trên Cloudflare Pages.' }, 503);

    // 3) Đọc PDF scan/mờ phía server + tự tra mạng + đẩy GitHub
    if (body.action === 'process_pdf_and_push' && body.pdfBase64) {
      const today = vnToday();
      const origName = String(body.fileName || 'van-ban.pdf');
      const pdfPrompt = `Bạn là Tổ Pháp chế PMU Việt Nam. Hãy đọc tệp PDF đính kèm ("${origName}") và trả DUY NHẤT 1 khối JSON thuần (không giải thích):
{
  "is_blurry_or_incomplete": false,
  "date": "${today}",
  "khung_co_so": {
    "nguyen_tac_ap_dung": "1-2 câu về hiệu lực và văn bản cũ bị thay thế/sửa đổi",
    "luu_y_pmu": "Việc Ban QLDA cần áp dụng ngay"
  },
  "items": [
    {
      "so_hieu": "Số hiệu chính xác (VD: 89/2025/QH15 hoặc 206/2026/NĐ-CP)",
      "ten": "Tên đầy đủ chính xác",
      "loai": "Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN",
      "categoryId": "luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-pccc|tcvn-thiet-ke|tcvn-thi-cong-nghiem-thu|tcvn-vat-lieu|tcvn-an-toan-bvmt|cap-nhat-moi",
      "ngay_ban_hanh": "YYYY-MM-DD",
      "ngay_hieu_luc": "YYYY-MM-DD",
      "co_quan": "Cơ quan ban hành",
      "nguoi_ky": "Người ký (nếu có)",
      "linh_vuc": "dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khoang-san|khac",
      "tom_tat": "Tóm tắt chuẩn pháp lý 3-4 câu",
      "diem_moi": ["Điểm mới 1", "Điểm mới 2", "Điểm mới 3"],
      "anh_huong_pmu": "PMU phải làm gì trong BCNCKT/TMĐT/HSMT/HĐ/nghiệm thu",
      "van_ban_lien_quan": ["Văn bản bị thay thế/sửa đổi"],
      "link_tham_khao": "",
      "muc_do": "moi|sua_doi|thay_the|huong_dan",
      "articles": [
        { "number": "1", "title": "Điều 1. ...", "body": "Nội dung nguyên văn..." },
        { "number": "SO-SANH", "title": "Điều SO-SANH. So sánh cũ/mới & Chi tiết Điều/Khoản thay đổi", "body": "Liệt kê chi tiết từng Điều/Khoản thay đổi..." }
      ]
    }
  ]
}
QUAN TRỌNG: Nếu PDF là bản scan bị mờ/mất chữ/không đọc rõ toàn bộ các Điều, đặt "is_blurry_or_incomplete": true nhưng vẫn đọc chính xác nhất có thể "so_hieu" và "ten" để hệ thống tự tra mạng bổ sung bản chuẩn 100%!`;

      const r1 = await callGemini(apiKey, pdfPrompt, { pdfBase64: body.pdfBase64, jsonMode: true, maxTokens: 8192 });
      let jsonObj = extractJson(r1.text);
      let recoveredFromWeb = false;
      const it0 = (jsonObj?.items || [])[0];
      const artLen = Array.isArray(it0?.articles) ? it0.articles.length : 0;

      // TỰ ĐỘNG TRA MẠNG NẾU FILE PDF BỊ MỜ HOẶC TRÍCH ĐƯỢC QUÁ ÍT ĐIỀU!
      if (it0 && (jsonObj.is_blurry_or_incomplete || artLen < 4)) {
        const searchTarget = `${it0.so_hieu || ''} ${it0.ten || origName}`.trim();
        const webPrompt = `File PDF gốc bị mờ/thiếu chữ. Hãy dùng tìm kiếm web trực tiếp (vanban.chinhphu.vn, datafiles.chinhphu.vn, thuvienphapluat.vn, moc.gov.vn) để lấy đầy đủ và chuẩn xác văn bản "${searchTarget}" và trả DUY NHẤT 1 khối JSON thuần chuẩn PMU (đủ 4 lớp: articles[] chi tiết từng Điều/Khoản + mục cuối SO-SANH chi tiết điều khoản thay đổi + tóm tắt + tác động PMU):
{"date":"${today}","khung_co_so":{"nguyen_tac_ap_dung":"...","luu_y_pmu":"..."},"items":[{"so_hieu":"${it0.so_hieu || ''}","ten":"${it0.ten || ''}","loai":"${it0.loai || 'Nghị định'}","categoryId":"${it0.categoryId || 'cap-nhat-moi'}","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"","linh_vuc":"xay-dung","tom_tat":"","diem_moi":[],"anh_huong_pmu":"","van_ban_lien_quan":[],"link_tham_khao":"","muc_do":"moi","articles":[{"number":"1","title":"Điều 1. ...","body":"..."},{"number":"SO-SANH","title":"Điều SO-SANH. So sánh & Chi tiết Điều/Khoản thay đổi","body":"..."}]}]}`;
        try {
          const r2 = await callGemini(apiKey, webPrompt, { preferSearch: true, jsonMode: true, maxTokens: 8192 });
          const j2 = extractJson(r2.text);
          if (j2 && Array.isArray(j2.items) && j2.items.length) {
            const newLen = Array.isArray(j2.items[0].articles) ? j2.items[0].articles.length : 0;
            if (newLen >= artLen) {
              jsonObj = j2;
              recoveredFromWeb = true;
            }
          }
        } catch {}
      }

      const items = Array.isArray(jsonObj?.items) ? jsonObj.items : [];
      if (!items.length) return jsonRes({ error: 'Không nhận diện được văn bản hợp lệ trong PDF này.' }, 422);
      delete jsonObj.is_blurry_or_incomplete;

      const targetName = `daily-${today}-pdf-${slug(items[0].so_hieu || origName.replace(/\.pdf$/i, ''))}.json`;
      const pushRes = await commitDropJson(env, targetName, jsonObj, `upload(pdf-auto): nap ${items[0].so_hieu || origName}`);
      const totalArts = items.reduce((s, x) => s + (Array.isArray(x.articles) ? x.articles.length : 0), 0);

      return jsonRes({
        ok: true,
        model: r1.model,
        recoveredFromWeb,
        fileName: targetName,
        itemCount: items.length,
        articleCount: totalArts,
        firstDoc: { so_hieu: items[0].so_hieu, ten: items[0].ten, tom_tat: items[0].tom_tat },
        pushedToGithub: pushRes.pushedToGithub,
        githubUrl: pushRes.url || '',
        pushNote: pushRes.reason || '',
        data: pushRes.pushedToGithub ? undefined : jsonObj
      });
    }

    // 4) Tra cứu văn bản thiếu ở Tab 3 / Popup + đẩy ngược sang GitHub Actions
    if (body.action === 'auto_fetch_and_push' && body.query) {
      const q = String(body.query).trim();
      const [out, triggered] = await Promise.all([
        callGemini(apiKey, String(body.prompt || q), { preferSearch: true, maxTokens: 6000 }),
        triggerGithubFetchWorkflow(env, q).catch(() => false)
      ]);
      return jsonRes({ ...out, pushedToGithub: triggered });
    }

    // 4) Chat Gemini thông thường
    const out = await callGemini(apiKey, String(body.prompt || ''), { preferSearch: true, maxTokens: 6000 });
    return jsonRes(out);
  } catch (e) {
    return jsonRes({ error: String(e.message || e) }, 500);
  }
}
