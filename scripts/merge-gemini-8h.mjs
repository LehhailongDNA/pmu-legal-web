/** PMU — Merge kết quả Gemini vào kho PMU (V5 FULL-TEXT + AUTO 100% + GOOGLE SEARCH)
 * Nâng cấp 14/12/2026:
 * 1) Quét TOÀN BỘ lịch sử file JSON trong docs/gemini-8h-drop/*.json (theo thứ tự thời gian, khử trùng thông minh, luôn ưu tiên bản nhiều Điều nguyên văn nhất).
 * 2) Hỗ trợ tự kéo thêm nguồn JSON công khai / Google Drive khai báo trong docs/gemini-sync-sources.json (nếu có).
 * 3) Giữ NGUYÊN VĂN 100% mảng articles[] (hỗ trợ cả body/content/rawContent/anchoredContent) -> ghi ra data/docs/<id>.json có đủ anchor Mục lục Điều/Mục; tự động nâng cấp các bản tóm tắt 3 điều cũ lên toàn văn và KHÔNG bao giờ ghi đè ngược bản toàn văn bằng bản tóm tắt.
 * 4) Giữ data/pmu-framework.json và data/updates/daily-*-gemini8h.json gọn nhẹ (chỉ lưu metadata + articleCount, không nhét hàng MB toàn văn vào trang chủ).
 * 5) Khi gọi Gemini API tự động (mỗi giờ), bật Google Search Grounding (tools: [{ google_search: {} }]) để tìm văn bản mới thật trên mạng.
 */
import fs from 'node:fs';
import path from 'node:path';

const API_KEY = (process.env.GEMINI_API_KEY || '').trim();

function vnToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function vnNowTime() {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
}
function vnMinus(todayStr, days) {
  const d = new Date(todayStr + 'T00:00:00+07:00');
  d.setDate(d.getDate() - days);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const TODAY = vnToday();
const NOW_HM = vnNowTime();
const FROM = vnMinus(TODAY, 7);
const root = process.cwd();
const dropDir = path.join(root, 'docs', 'gemini-8h-drop');
const outDir = path.join(root, 'data', 'updates');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(dropDir, { recursive: true });

function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function slugId(raw, fallback) {
  let s = String(raw || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  s = s.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_');
  if (!s) s = fallback || ('vb_' + TODAY.replace(/-/g, '_'));
  if (s.length > 80) s = s.slice(0, 80).replace(/_+$/g, '');
  return s;
}

function extractJsonObject(rawText) {
  const cleaned = String(rawText || '').replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) {
    return JSON.parse(cleaned.slice(first, last + 1));
  }
  throw new Error('Khong tach duoc JSON hop le tu phan hoi Gemini');
}

function getKnownCategories() {
  try {
    const raw = fs.readFileSync(path.join(root, 'data', 'categories.json'), 'utf8');
    const j = JSON.parse(raw);
    const secs = j.sections || j || [];
    const ids = [];
    const walk = (o) => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === 'object') {
        if (o.id && (o.documents || o.name)) ids.push(o.id);
        Object.values(o).forEach(walk);
      }
    };
    walk(secs);
    return [...new Set(ids)].slice(0, 60);
  } catch { return ['luat', 'nghi-dinh', 'thong-tu', 'quyet-dinh', 'tcvn-pccc', 'tcvn-thiet-ke', 'tcvn-thi-cong-nghiem-thu', 'tcvn-vat-lieu', 'tcvn-an-toan-bvmt', 'cap-nhat-moi']; }
}

function resolveCategory(item, catById) {
  const has = (id) => catById.has(id);
  const raw = String(item.categoryId || '').trim().toLowerCase();
  if (raw && has(raw)) return raw;
  const loai = String(item.loai || '').toLowerCase();
  const code = String(item.so_hieu || item.docCode || '').toUpperCase();
  const ten = String(item.ten || item.title || '').toLowerCase();
  const linh = String(item.linh_vuc || '').toLowerCase();
  if (loai.includes('luật') || code.startsWith('LUẬT') || /^\d+\/.*QH/.test(code)) return has('luat') ? 'luat' : 'cap-nhat-moi';
  if (loai.includes('nghị định') || code.includes('NĐ-CP') || code.includes('ND-CP') || ten.includes('nghị định')) return has('nghi-dinh') ? 'nghi-dinh' : 'cap-nhat-moi';
  if (loai.includes('thông tư') || code.includes('TT-') || ten.includes('thông tư')) return has('thong-tu') ? 'thong-tu' : 'cap-nhat-moi';
  if (loai.includes('quyết định') || code.includes('QĐ')) return has('quyet-dinh') ? 'quyet-dinh' : (has('nghi-dinh') ? 'nghi-dinh' : 'cap-nhat-moi');
  if (loai.includes('qcvn') || code.includes('QCVN') || loai.includes('tcvn') || code.includes('TCVN')) {
    if (linh.includes('pccc') || ten.includes('cháy') || ten.includes('pccc')) return has('tcvn-pccc') ? 'tcvn-pccc' : 'cap-nhat-moi';
    if (linh.includes('vat-lieu') || ten.includes('vật liệu')) return has('tcvn-vat-lieu') ? 'tcvn-vat-lieu' : 'cap-nhat-moi';
    if (linh.includes('thi-cong') || ten.includes('thi công') || ten.includes('nghiệm thu')) return has('tcvn-thi-cong-nghiem-thu') ? 'tcvn-thi-cong-nghiem-thu' : 'cap-nhat-moi';
    if (linh.includes('thiet-ke') || ten.includes('quy hoạch') || ten.includes('thiết kế')) return has('tcvn-thiet-ke') ? 'tcvn-thiet-ke' : 'cap-nhat-moi';
    return has('tcvn-an-toan-bvmt') ? 'tcvn-an-toan-bvmt' : 'cap-nhat-moi';
  }
  return has('cap-nhat-moi') ? 'cap-nhat-moi' : 'nghi-dinh';
}

async function listAliveModels() {
  if (!API_KEY) return [];
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${API_KEY}`);
    if (!res.ok) { console.log('models.list HTTP', res.status); return []; }
    const data = await res.json();
    const models = (data.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => (m.name || '').replace(/^models\//, ''));
    const score = (n) => {
      const s = n.toLowerCase();
      if (s.includes('embedding') || s.includes('vision') || s.includes('image') || s.includes('audio') || s.includes('tts')) return 999;
      if (s.includes('2.5-flash') && !s.includes('lite')) return 0;
      if (s.includes('3-flash') || s.includes('flash-latest')) return 1;
      if (s.includes('flash')) return 2;
      if (s.includes('2.5-pro')) return 3;
      if (s.includes('pro')) return 4;
      return 6;
    };
    models.sort((a, b) => score(a) - score(b));
    console.log('models.list alive:', models.slice(0, 8).join(', ') || '(rong)');
    return models;
  } catch (e) { console.log('models.list loi:', e.message); return []; }
}

async function callGemini8hAPI() {
  if (!API_KEY) { console.log('Chua co GEMINI_API_KEY — bo qua auto API.'); return null; }
  const KNOWN = getKnownCategories();
  const PROMPT = `Bạn là Tổ pháp chế PMU Việt Nam. Hôm nay ${TODAY} (giờ VN). Hãy tìm kiếm web trực tiếp trên vanban.chinhphu.vn, thuvienphapluat.vn, moc.gov.vn để quét văn bản QPPL + Tiêu chuẩn XÂY DỰNG mới ban hành hoặc mới công bố trong 7 ngày gần nhất từ ${FROM} đến ${TODAY}: Luật, Nghị quyết QH/UBTVQH, Nghị định, Quyết định TTg, Thông tư, VBHN, QCVN, TCVN liên quan đầu tư công, xây dựng, đất đai, nhà ở, đấu thầu, môi trường, PCCC, quy hoạch, chi phí đầu tư XD, hợp đồng XD, vật liệu XD, khoáng sản san lấp.
Khung PMU hiện tại (chỉ dùng id này cho categoryId): ${KNOWN.join(', ')}. Nếu không khớp dùng "cap-nhat-moi".
BẮT BUỘC chỉ trả duy nhất 1 khối JSON thuần (không giải thích ngoài JSON):
{"date":"${TODAY}","khung_co_so":{"nguyen_tac_ap_dung":"1 câu","luu_y_pmu":"2-3 gạch đầu dòng việc PMU phải làm ngay"},"items":[{"so_hieu":"VD 412/2026/NĐ-CP","ten":"...","loai":"Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN","categoryId":"...","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"...","linh_vuc":"dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khac","tom_tat":"2-3 câu","diem_moi":["..."],"anh_huong_pmu":"...","van_ban_lien_quan":[],"link_tham_khao":"","muc_do":"moi|sua_doi|thay_the|huong_dan|het_hieu_luc"}]}
Quy tắc: Không bịa số hiệu. Chỉ đưa văn bản xác thực được từ nguồn chính thống. Không có → items:[]. Tối đa 25 items.`;

  const alive = await listAliveModels();
  const tryList = alive.length ? alive.slice(0, 6) : ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3-flash-preview'];

  for (const m of tryList) {
    // 1. Ưu tiên gọi có Google Search Grounding (quét web thật)
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: PROMPT }] }],
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0.15, maxOutputTokens: 8192 }
        })
      });
      if (res.ok) {
        const data = await res.json();
        const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
        const json = extractJsonObject(text);
        if (json && Array.isArray(json.items)) {
          console.log(`✅ Gemini API (google_search) ${m}: ${json.items.length} VB`);
          return { date: TODAY, khung_co_so: json.khung_co_so || null, items: json.items, note: 'gemini-search-api:' + m };
        }
      } else {
        console.log(`${m} (google_search) HTTP ${res.status}`);
      }
    } catch (e) { console.log(`${m} (google_search) loi:`, e.message); }

    // 2. Dự phòng JSON mode chuẩn nếu model không hỗ trợ google_search
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: PROMPT }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 6000, responseMimeType: 'application/json' }
        })
      });
      if (!res.ok) { console.log(m, 'HTTP', res.status); continue; }
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      const json = extractJsonObject(text);
      if (json && Array.isArray(json.items)) {
        console.log(`✅ Gemini API ${m}: ${json.items.length} VB`);
        return { date: TODAY, khung_co_so: json.khung_co_so || null, items: json.items, note: 'gemini-8h-api:' + m };
      }
    } catch (e) { console.log(m, 'loi:', e.message); }
  }
  return null;
}

// ---------- Đọc toàn bộ drop trong docs/gemini-8h-drop/*.json ----------
let drops = [];
try {
  const files = fs.readdirSync(dropDir).filter(f => f.endsWith('.json')).sort();
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dropDir, f), 'utf8'));
      const items = Array.isArray(j.items) ? j.items : Array.isArray(j) ? j : [];
      if (items.length) drops.push({ file: f, date: j.date || TODAY, khung: j.khung_co_so || null, items });
      const artSum = items.reduce((acc, it) => acc + (Array.isArray(it.articles) ? it.articles.length : 0), 0);
      console.log(`✅ drop ${f}: ${items.length} VB (${artSum} Dieu/Muc)`);
    } catch (e) { console.log(`⚠️ drop loi ${f}: ${e.message}`); }
  }
} catch {}

// ---------- Tùy chọn: tự kéo thêm nguồn JSON công khai trong docs/gemini-sync-sources.json ----------
const syncCfgPath = path.join(root, 'docs', 'gemini-sync-sources.json');
if (fs.existsSync(syncCfgPath)) {
  try {
    const cfg = JSON.parse(fs.readFileSync(syncCfgPath, 'utf8'));
    const seenUrls = new Set();
    const urls = [];
    for (const item of (Array.isArray(cfg.urls) ? cfg.urls : [])) {
      const u = typeof item === 'string' ? item : (item && item.url);
      if (u && !seenUrls.has(u)) { seenUrls.add(u); urls.push(u); }
    }
    if (cfg.manifest_url && /^https?:\/\//i.test(cfg.manifest_url)) {
      try {
        const mRes = await fetch(cfg.manifest_url, { headers: { 'User-Agent': 'pmu-legal-bot' } });
        if (mRes.ok) {
          const mTxt = (await mRes.text()).replace(/^\uFEFF/, '');
          const found = mTxt.match(/https?:\/\/drive\.usercontent\.google\.com\/[^\s"'<>]+/gi) || [];
          for (const fu of found) {
            if (!seenUrls.has(fu)) { seenUrls.add(fu); urls.push(fu); }
          }
          console.log(`✅ manifest: doc ${found.length} link Drive tu dong`);
        }
      } catch (e) { console.log(`⚠️ manifest loi: ${e.message}`); }
    }
    for (const u of urls) {
      const url = typeof u === 'string' ? u : (u && u.url);
      if (!url || !/^https?:\/\//i.test(url)) continue;
      try {
        const res = await fetch(url, { headers: { 'User-Agent': 'pmu-legal-bot' } });
        if (!res.ok) { console.log(`⚠️ sync source HTTP ${res.status}: ${url}`); continue; }
        const j = await res.json();
        const items = Array.isArray(j.items) ? j.items : Array.isArray(j) ? j : [];
        if (items.length) {
          drops.push({ file: `remote:${url.slice(0, 60)}`, date: j.date || TODAY, khung: j.khung_co_so || null, items });
          console.log(`✅ sync source: ${items.length} VB tu ${url}`);
        }
      } catch (e) { console.log(`⚠️ sync source loi ${url}: ${e.message}`); }
    }
  } catch (e) { console.log('⚠️ doc gemini-sync-sources.json loi:', e.message); }
}

// ---------- AUTO 100%: gọi thêm Gemini API (Google Search) ----------
let apiResult = null;
if (API_KEY) {
  try {
    apiResult = await callGemini8hAPI();
    if (apiResult && apiResult.items && apiResult.items.length) {
      drops.push({ file: '(auto-api-search)', date: TODAY, khung: apiResult.khung_co_so, items: apiResult.items });
      console.log(`✅ bo sung API: ${apiResult.items.length} VB`);
    }
  } catch (e) { console.log('API 8h loi:', e.message); }
}

if (!drops.length) {
  console.log('Khong co drop Gemini moi va API khong tra VB moi — giu nguyen khung hien tai.');
  process.exit(0);
}

// ---------- Gộp & khử trùng thông minh (luôn ưu tiên bản có nhiều Điều nguyên văn nhất) ----------
function fixKnownDates(it) {
  const sh = String(it.so_hieu || it.docCode || '').toUpperCase().replace(/\s+/g, '');
  if (/^47\/2026\/QH16$/.test(sh)) it.ngay_hieu_luc = '2027-07-01';
  if (/^56\/2026\/QH16$/.test(sh)) it.ngay_hieu_luc = '2027-07-01';
  return it;
}

function normKey(it) {
  return String(it.so_hieu || it.docCode || it.id || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

const seen = new Map();
for (const d of drops) {
  const isAutoApi = String(d.file).startsWith('(auto-api');
  for (const rawIt of d.items) {
    const it = fixKnownDates({ ...rawIt });
    const k = normKey(it);
    if (!k) continue;
    const newArtsLen = Array.isArray(it.articles) ? it.articles.length : 0;
    const prev = seen.get(k);
    if (!prev) {
      seen.set(k, { ...it, ngay_cap_nhat: TODAY, nguon: isAutoApi ? 'gemini-api-auto' : `gemini-drop:${d.file}` });
    } else {
      const prevArtsLen = Array.isArray(prev.articles) ? prev.articles.length : 0;
      const keepArticles = (newArtsLen >= prevArtsLen && newArtsLen > 0) ? it.articles : prev.articles;
      // File drop thủ công/Gemini luôn ưu tiên hơn auto-api; bản sau cập nhật metadata mới hơn nhưng không bao giờ làm mất articles dài hơn
      const mergedItem = isAutoApi
        ? { ...it, ...prev, articles: keepArticles }
        : { ...prev, ...it, articles: keepArticles, ngay_cap_nhat: TODAY, nguon: `gemini-drop:${d.file}` };
      seen.set(k, mergedItem);
    }
  }
}

const merged = [...seen.values()].sort((a, b) => String(b.ngay_ban_hanh || '').localeCompare(String(a.ngay_ban_hanh || '')));

// ---------- V5.3: Tự động làm giàu AI bằng GEMINI_API_KEY sẵn trên GitHub cho PDF người dùng gửi không cần API key ----------
if (API_KEY) {
  const toEnrich = merged.filter(it => it.needs_ai_enrich || it.is_blurry_scan);
  if (toEnrich.length) {
    const aliveEnrich = await listAliveModels();
    const enrichModels = aliveEnrich.length ? aliveEnrich.slice(0, 4) : ['gemini-flash-lite-latest', 'gemini-flash-latest'];
    for (const it of toEnrich.slice(0, 5)) {
      try {
        const sampleHead = (it.articles || []).slice(0, 2).map(a => `${a.title}\n${a.body || a.content || ''}`).join('\n').slice(0, 4500);
        const promptEnrich = it.is_blurry_scan
          ? `Văn bản "${it.so_hieu || it.ten}" được nạp từ PDF scan mờ. Hãy dùng tìm kiếm web (vanban.chinhphu.vn, thuvienphapluat.vn, moc.gov.vn) trả DUY NHẤT 1 JSON chuẩn PMU (đủ articles[] + SO-SANH): {"so_hieu":"","ten":"","loai":"Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN","categoryId":"luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-pccc|tcvn-thiet-ke|tcvn-thi-cong-nghiem-thu|tcvn-vat-lieu|tcvn-an-toan-bvmt|cap-nhat-moi","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"","linh_vuc":"xay-dung","tom_tat":"","diem_moi":[],"anh_huong_pmu":"","van_ban_lien_quan":[],"muc_do":"moi","articles":[{"number":"1","title":"Điều 1. ...","body":"..."},{"number":"SO-SANH","title":"Điều SO-SANH. So sánh & Chi tiết thay đổi","body":"..."}]}`
          : `Hệ thống đã có toàn văn 100% của "${it.so_hieu || it.ten}". Đoạn mở đầu:\n${sampleHead}\nTrả DUY NHẤT 1 JSON metadata + so sánh (không chép lại các Điều): {"so_hieu":"","ten":"","loai":"Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN","categoryId":"luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-pccc|tcvn-thiet-ke|tcvn-thi-cong-nghiem-thu|tcvn-vat-lieu|tcvn-an-toan-bvmt|cap-nhat-moi","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"","linh_vuc":"xay-dung","tom_tat":"","diem_moi":[],"anh_huong_pmu":"","van_ban_lien_quan":[],"muc_do":"moi","so_sanh_chi_tiet":"Phân tích hiệu lực & so sánh chi tiết các mục thay đổi"}`;
        for (const m of enrichModels) {
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: promptEnrich }] }], generationConfig: { temperature: 0.15, maxOutputTokens: 6000, responseMimeType: 'application/json' } })
          });
          if (!res.ok) continue;
          const data = await res.json();
          const txt = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
          const ej = extractJsonObject(txt);
          if (ej && typeof ej === 'object') {
            if (ej.so_hieu) it.so_hieu = ej.so_hieu;
            if (ej.ten) it.ten = ej.ten;
            if (ej.loai) it.loai = ej.loai;
            if (ej.categoryId) it.categoryId = ej.categoryId;
            if (ej.ngay_ban_hanh) it.ngay_ban_hanh = ej.ngay_ban_hanh;
            if (ej.ngay_hieu_luc) it.ngay_hieu_luc = ej.ngay_hieu_luc;
            if (ej.co_quan) it.co_quan = ej.co_quan;
            if (ej.tom_tat) it.tom_tat = ej.tom_tat;
            if (Array.isArray(ej.diem_moi) && ej.diem_moi.length) it.diem_moi = ej.diem_moi;
            if (ej.anh_huong_pmu) it.anh_huong_pmu = ej.anh_huong_pmu;
            if (Array.isArray(ej.van_ban_lien_quan)) it.van_ban_lien_quan = ej.van_ban_lien_quan;
            if (it.is_blurry_scan && Array.isArray(ej.articles) && ej.articles.length > (it.articles || []).length) {
              it.articles = ej.articles;
            } else if (ej.so_sanh_chi_tiet && !(it.articles || []).some(a => String(a.number).toUpperCase() === 'SO-SANH')) {
              it.articles = [...(it.articles || []), { number: 'SO-SANH', title: `Điều SO-SANH. Đánh giá hiệu lực & So sánh thay đổi — ${it.so_hieu}`, body: ej.so_sanh_chi_tiet }];
            }
            delete it.needs_ai_enrich;
            delete it.is_blurry_scan;
            console.log(`✅ GitHub AI Enrich xong cho ${it.so_hieu} (${m})`);
            break;
          }
        }
      } catch (e) { console.log('⚠️ GitHub AI Enrich loi:', e.message); }
    }
  }
}

// Bản rút gọn metadata (không nhét hàng MB articles[] vào pmu-framework.json và updates/)
function stripHeavy(it) {
  const { articles, htmlContent, ...rest } = it;
  const count = Array.isArray(articles) ? articles.length : (it.articleCount || 0);
  return { ...rest, articleCount: count, hasFullText: count > 3 || (count > 0 && !String(articles?.[0]?.title || '').startsWith('Điều 1. Tóm tắt')) };
}
const mergedLight = merged.map(stripHeavy);

// Đếm thật sự mới so với khung trước đó
let fwPrev = { all: [] };
try { fwPrev = JSON.parse(fs.readFileSync(path.join(root, 'data', 'pmu-framework.json'), 'utf8')); } catch {}
const prevSet = new Set((fwPrev.all || []).map(x => normKey(x)));
const trulyNew = mergedLight.filter(x => !prevSet.has(normKey(x)));

// Ghi data/updates/daily-TODAY-gemini8h.json (gọn nhẹ)
const outFile = path.join(outDir, `daily-${TODAY}-gemini8h.json`);
const lastDropWithKhung = [...drops].reverse().find(d => d.khung);
const khung = lastDropWithKhung?.khung || { nguyen_tac_ap_dung: 'Tổng hợp từ Gemini tự động & toàn bộ drop lịch sử.', luu_y_pmu: 'PMU rà TMĐT/HSMT theo các văn bản nguyên văn mới cập nhật.' };
fs.writeFileSync(outFile, JSON.stringify({ date: TODAY, khung_co_so: khung, items: mergedLight, note: 'gemini-v5-fulltext-auto' }, null, 2), 'utf8');

// Merge vào data/pmu-framework.json (gọn nhẹ)
const fwF = path.join(root, 'data', 'pmu-framework.json');
let fw = { updated_vn: '', total: 0, by_linh_vuc: {}, all: [] };
try { fw = JSON.parse(fs.readFileSync(fwF, 'utf8')); } catch {}
const fwMap = new Map((fw.all || []).map(x => [normKey(x), stripHeavy(x)]));
for (const it of mergedLight) fwMap.set(normKey(it), it);
fw.all = [...fwMap.values()].sort((a, b) => String(b.ngay_ban_hanh || '').localeCompare(String(a.ngay_ban_hanh || '')));
fw.by_linh_vuc = {};
for (const it of fw.all) {
  const k = it.linh_vuc || 'khac';
  (fw.by_linh_vuc[k] = fw.by_linh_vuc[k] || []).push(`${it.so_hieu} — ${it.ten}`);
}
fw.updated_vn = `${TODAY} ${NOW_HM} VN (Gemini V5 Fulltext Auto)`;
fw.total = fw.all.length;
fs.writeFileSync(fwF, JSON.stringify(fw, null, 2), 'utf8');

// daily-index.json
const idxF = path.join(root, 'data', 'daily-index.json');
let idx = [];
try { idx = JSON.parse(fs.readFileSync(idxF, 'utf8')); if (!Array.isArray(idx)) idx = []; } catch {}
idx = idx.filter(x => x.date !== `${TODAY}-gemini8h`);
idx.push({
  date: `${TODAY}-gemini8h`,
  file: `data/updates/daily-${TODAY}-gemini8h.json`,
  count: mergedLight.length,
  count_moi_thuc: trulyNew.length,
  updated_at_vn: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
  nguon: 'gemini-v5-fulltext-auto'
});
idx.sort((a, b) => String(a.date).localeCompare(String(b.date)));
fs.writeFileSync(idxF, JSON.stringify(idx, null, 2), 'utf8');

// last-auto-update.json
fs.writeFileSync(path.join(root, 'data', 'last-auto-update.json'), JSON.stringify({
  last_run_vn: `${TODAY} ${NOW_HM} VN`,
  count_ngay: mergedLight.length,
  count_moi_thuc: trulyNew.length,
  tong_khung: fw.total,
  mode: 'gemini-v5-fulltext-auto'
}, null, 2), 'utf8');

// ---------- Tạo / Nâng cấp data/docs/<id>.json NGUYÊN VĂN + cập nhật categories.json + search-index.json ----------
function renderParagraphsHtml(text) {
  const lines = String(text || '').split(/\r?\n/);
  const parts = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    parts.push(`<p>${escHtml(t)}</p>`);
  }
  return parts.join('\n');
}

function buildDocHeaderHtml(it, docCode, title) {
  const rows = [];
  if (it.co_quan) rows.push(`<span><b>Cơ quan:</b> ${escHtml(it.co_quan)}</span>`);
  if (it.ngay_ban_hanh) rows.push(`<span><b>Ban hành:</b> ${escHtml(it.ngay_ban_hanh)}</span>`);
  if (it.ngay_hieu_luc) rows.push(`<span><b>Hiệu lực:</b> ${escHtml(it.ngay_hieu_luc)}</span>`);
  if (it.nguoi_ky) rows.push(`<span><b>Người ký:</b> ${escHtml(it.nguoi_ky)}</span>`);
  const link = it.pdf_url || it.link_tham_khao || '';
  if (link) rows.push(`<span><b>Nguồn:</b> <a href="${escHtml(link)}" target="_blank" rel="noopener">${escHtml(link)}</a></span>`);
  const summary = it.tom_tat ? `<p class="mb-1"><b>Tóm tắt:</b> ${escHtml(it.tom_tat)}</p>` : '';
  const pmuNote = it.anh_huong_pmu ? `<p class="mb-0"><b>Lưu ý PMU:</b> ${escHtml(it.anh_huong_pmu)}</p>` : '';
  return `<div class="alert alert-light border mb-3 p-3"><div class="fw-bold mb-1">${escHtml(docCode)} — ${escHtml(title)}</div><div class="small text-muted d-flex flex-wrap gap-3 mb-2">${rows.join(' ')}</div>${summary}${pmuNote}</div>`;
}

function buildArticlesFromItem(docId, it) {
  const hasReal = Array.isArray(it.articles) && it.articles.length > 0;
  if (hasReal) {
    const usedIds = new Set();
    const out = [];
    it.articles.forEach((a, i) => {
      const idx2 = i + 1;
      const numStr = String(a.number ?? idx2).trim() || String(idx2);
      const cleanNum = numStr.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '') || String(idx2);
      let artId = a.id ? String(a.id).trim() : `dieu-${cleanNum}`;
      if (usedIds.has(artId)) artId = `${artId}-${idx2}`;
      usedIds.add(artId);
      const atitle = String(a.title || `Điều ${numStr}`).trim();
      const bodyText = String(a.body ?? a.content ?? a.rawContent ?? '').trim();
      const existingHtml = String(a.htmlContent || a.anchoredContent || '').trim();
      const innerHtml = existingHtml || renderParagraphsHtml(bodyText);
      const secHtml = `<section id="${escHtml(artId)}" data-article="${escHtml(cleanNum)}" class="mb-3"><h4 class="mt-3 mb-2">${escHtml(atitle)}</h4>${innerHtml}</section>`;
      const fullContent = bodyText.startsWith(atitle) ? bodyText : `${atitle}\n\n${bodyText}`;
      out.push({
        id: artId,
        number: numStr,
        title: atitle,
        type: a.type || 'article',
        level: Number(a.level) || 1,
        pIndex: idx2,
        charIndex: 0,
        fullMatch: atitle,
        extraAnchors: [],
        content: fullContent,
        rawContent: fullContent,
        htmlContent: secHtml
      });
    });
    return { articles: out, hasReal: true };
  }

  // Không có toàn văn -> tạo 3 điều tóm tắt có chuẩn anchor
  const mk = (idx2, number, atitle, body) => {
    const artId = `dieu-${idx2}`;
    return {
      id: artId,
      number: String(number),
      title: atitle,
      type: 'article',
      level: 1,
      pIndex: idx2,
      charIndex: 0,
      fullMatch: atitle,
      extraAnchors: [],
      content: `${atitle}\n\n${body}`,
      rawContent: `${atitle}\n\n${body}`,
      htmlContent: `<section id="${artId}" data-article="${number}" class="mb-3"><h4 class="mt-3 mb-2">${escHtml(atitle)}</h4>${renderParagraphsHtml(body)}</section>`
    };
  };
  const diemText = Array.isArray(it.diem_moi) ? it.diem_moi.map((x, idx3) => `${idx3 + 1}. ${x}`).join('\n') : String(it.diem_moi || '');
  const sh = it.so_hieu || it.docCode || docId;
  return {
    articles: [
      mk(1, '1', `Điều 1. Tóm tắt — ${sh}`, `${it.tom_tat || ''}\n\nNgày ban hành: ${it.ngay_ban_hanh || ''} | Hiệu lực: ${it.ngay_hieu_luc || ''}`),
      mk(2, '2', `Điều 2. Điểm mới — ${sh}`, diemText || it.tom_tat || ''),
      mk(3, '3', `Điều 3. PMU phải làm gì — ${sh}`, `${it.anh_huong_pmu || ''}\n\nNguồn: ${it.link_tham_khao || ''}`)
    ],
    hasReal: false
  };
}

let created = 0, upgraded = 0, totalArticlesWritten = 0;
try {
  const docsDir = path.join(root, 'data', 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const catPath = path.join(root, 'data', 'categories.json');
  const cats = JSON.parse(fs.readFileSync(catPath, 'utf8'));
  const catById = new Map();
  for (const sec of (cats.sections || [])) {
    for (const c of (sec.categories || [])) catById.set(c.id, { sec, cat: c });
  }
  if (!catById.has('cap-nhat-moi')) {
    const sec = (cats.sections || []).find(s => s.id === 'phap-ly') || cats.sections[0];
    if (sec) {
      const nc = { id: 'cap-nhat-moi', name: 'Cập nhật mới', icon: 'bi-stars', documents: [] };
      sec.categories.push(nc);
      catById.set('cap-nhat-moi', { sec, cat: nc });
    }
  }

  const siPath = path.join(root, 'data', 'search-index.json');
  let si = [];
  try { si = JSON.parse(fs.readFileSync(siPath, 'utf8')); if (!Array.isArray(si)) si = []; } catch { si = []; }
  const siMap = new Map(si.map(x => [String(x.id || '').toLowerCase(), x]));

  for (const it of merged) {
    const id = it.id ? slugId(it.id) : slugId(it.so_hieu || it.docCode);
    const catId = resolveCategory(it, catById);
    const info = catById.get(catId) || catById.get('cap-nhat-moi');
    const catName = info ? info.cat.name : catId;
    const fp = path.join(docsDir, `${id}.json`);
    const old = fs.existsSync(fp) ? JSON.parse(fs.readFileSync(fp, 'utf8')) : null;
    const oldArts = Array.isArray(old?.articles) ? old.articles : [];
    const oldIsStub = Boolean(old && oldArts.length <= 3 && String(oldArts[0]?.title || '').startsWith('Điều 1. Tóm tắt'));
    const built = buildArticlesFromItem(id, it);

    // QUY TẮC BẢO VỆ TOÀN VĂN:
    // - Chưa có file -> tạo mới
    // - Bản mới có toàn văn (hasReal) -> ghi đè nếu bản cũ là stub HOẶC bản mới nhiều Điều hơn HOẶC bản cũ thiếu htmlContent
    // - Bản mới chỉ là tóm tắt (!hasReal) -> CHỈ ghi khi chưa có hoặc bản cũ cũng là stub
    const shouldWrite = !old
      || (built.hasReal && (oldIsStub || built.articles.length >= oldArts.length || !old.htmlContent || old.htmlContent.length < 200))
      || (!built.hasReal && oldIsStub);

    if (shouldWrite) {
      const docCode = it.so_hieu || it.docCode || id;
      const title = it.ten || it.title || docCode;
      const headerHtml = buildDocHeaderHtml(it, docCode, title);
      const doc = {
        id,
        title,
        docCode,
        categoryId: catId,
        categoryName: catName,
        isDocx: false,
        co_quan: it.co_quan || '',
        ngay_ban_hanh: it.ngay_ban_hanh || '',
        ngay_hieu_luc: it.ngay_hieu_luc || '',
        nguoi_ky: it.nguoi_ky || '',
        linh_vuc: it.linh_vuc || 'khac',
        sourceUrl: it.link_tham_khao || '',
        pdfUrl: it.pdf_url || '',
        articles: built.articles,
        htmlContent: headerHtml + '\n' + built.articles.map(a => a.htmlContent).join('\n')
      };
      fs.writeFileSync(fp, JSON.stringify(doc, null, 2), 'utf8');
      if (!old) created++; else upgraded++;
      totalArticlesWritten += built.articles.length;
    }

    const d0 = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const finalInfo = catById.get(d0.categoryId) || info || catById.get('cap-nhat-moi');
    if (finalInfo) {
      if (!finalInfo.cat.documents) finalInfo.cat.documents = [];
      const idxDoc = finalInfo.cat.documents.findIndex(dd => String(dd.id || '').toLowerCase() === d0.id.toLowerCase());
      const entry = {
        id: d0.id,
        docCode: d0.docCode,
        title: d0.title,
        categoryId: d0.categoryId,
        categoryName: d0.categoryName || finalInfo.cat.name,
        isDocx: false,
        articleCount: (d0.articles || []).length
      };
      if (idxDoc >= 0) finalInfo.cat.documents[idxDoc] = entry;
      else finalInfo.cat.documents.push(entry);
    }
    siMap.set(d0.id.toLowerCase(), {
      id: d0.id,
      docCode: d0.docCode,
      title: d0.title,
      categoryId: d0.categoryId,
      categoryName: d0.categoryName || (finalInfo ? finalInfo.cat.name : d0.categoryId),
      scope: finalInfo ? finalInfo.sec.id : 'phap-ly',
      isDocx: false,
      articles: (d0.articles || []).slice(0, 120).map(a => ({
        number: a.number,
        title: a.title,
        snippet: (a.content || '').slice(0, 220)
      }))
    });
  }

  // QUÉT TOÀN BỘ data/docs/*.json ĐỂ ĐẢM BẢO 100% KHÔNG BỊ SÓT CHỈ MỤC (như 89_2025_qh15.json)
  // Khử trùng thông minh theo normCode (VD: 135_2025_qh vs 135_2025_qh15) để không tạo bản trùng lặp!
  const normDocCode = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/^(luat|nghi dinh|thong tu|quyet dinh|vbhn|so)\s*/gi, '').replace(/[^a-z0-9]/g, '');
  const indexedCodes = new Set();
  for (const x of siMap.values()) {
    const nc = normDocCode(x.docCode);
    if (nc.length >= 6) indexedCodes.add(nc);
  }
  let autoIndexed = 0;
  for (const fname of fs.readdirSync(docsDir).sort()) {
    if (!fname.endsWith('.json')) continue;
    const fid = fname.replace(/\.json$/i, '').toLowerCase();
    if (siMap.has(fid)) continue;
    try {
      const d0 = JSON.parse(fs.readFileSync(path.join(docsDir, fname), 'utf8'));
      const realId = String(d0.id || fid).trim();
      if (siMap.has(realId.toLowerCase())) continue;
      const nc = normDocCode(d0.docCode || d0.title);
      // Bỏ qua file alias cũ trùng hệt số hiệu với bản chính đã có trong search-index
      if (nc.length >= 6 && indexedCodes.has(nc)) continue;
      const resolvedCatId = resolveCategory({ categoryId: d0.categoryId, so_hieu: d0.docCode, ten: d0.title }, catById);
      const finalInfo = catById.get(resolvedCatId) || catById.get('cap-nhat-moi');
      if (finalInfo) {
        if (!finalInfo.cat.documents) finalInfo.cat.documents = [];
        const existsCat = finalInfo.cat.documents.some(dd => String(dd.id || '').toLowerCase() === realId.toLowerCase());
        if (!existsCat) {
          finalInfo.cat.documents.push({
            id: realId,
            docCode: d0.docCode || realId,
            title: d0.title || d0.docCode || realId,
            categoryId: resolvedCatId,
            categoryName: d0.categoryName || finalInfo.cat.name,
            isDocx: Boolean(d0.isDocx),
            articleCount: (d0.articles || []).length
          });
        }
      }
      siMap.set(realId.toLowerCase(), {
        id: realId,
        docCode: d0.docCode || realId,
        title: d0.title || d0.docCode || realId,
        categoryId: resolvedCatId,
        categoryName: d0.categoryName || (finalInfo ? finalInfo.cat.name : resolvedCatId),
        scope: finalInfo ? finalInfo.sec.id : 'phap-ly',
        isDocx: Boolean(d0.isDocx),
        articles: (d0.articles || []).slice(0, 120).map(a => ({
          number: a.number,
          title: a.title,
          snippet: (a.content || a.rawContent || '').slice(0, 220)
        }))
      });
      if (nc.length >= 6) indexedCodes.add(nc);
      autoIndexed++;
    } catch {}
  }
  if (autoIndexed > 0) console.log(`🔍 Auto-Index chống sót: đã tự động đưa thêm ${autoIndexed} file tồn kho vào categories.json & search-index.json.`);

  fs.writeFileSync(catPath, JSON.stringify(cats, null, 2), 'utf8');
  const sortedSi = [...siMap.values()].sort((a, b) => String(a.docCode || '').localeCompare(String(b.docCode || '')));
  fs.writeFileSync(siPath, JSON.stringify(sortedSi), 'utf8');
  console.log(`✅ Docs: ${created} tao moi, ${upgraded} nang cap toan van (${totalArticlesWritten} Dieu/Muc) | autoIndexed: ${autoIndexed} | search-index: ${sortedSi.length} entries.`);
} catch (e) {
  console.log('❌ Va docs/index loi:', e.message);
  process.exitCode = 1;
}

// ---------- Cập nhật notify-today.md luôn phản ánh đợt gộp mới nhất ----------
let md = `# 📚 PMU cập nhật pháp luật XD — ${TODAY} ${NOW_HM} VN\n\n`;
md += `- Tổng văn bản trong đợt gộp Gemini: **${mergedLight.length}** (mới so với khung trước: **${trulyNew.length}**)\n`;
md += `- Tổng văn bản khung cập nhật: **${fw.total}** | Tạo mới: **${created}** | Nâng cấp toàn văn: **${upgraded}** (${totalArticlesWritten} Điều/Mục)\n`;
if (khung?.nguyen_tac_ap_dung) md += `\n> **Nguyên tắc áp dụng:** ${khung.nguyen_tac_ap_dung}\n`;
if (khung?.luu_y_pmu) md += `> **Lưu ý PMU:** ${khung.luu_y_pmu}\n`;
md += `\n---\n## 🤖 Danh sách văn bản đã đồng bộ lên Web PMU\n`;
mergedLight.slice(0, 40).forEach((it, i) => {
  const badge = it.hasFullText ? `✅ Nguyên văn (${it.articleCount} Điều/Mục)` : '📝 Tóm tắt';
  md += `\n### ${i + 1}. ${it.so_hieu} — ${it.ten}\n`;
  md += `- Loại: ${it.loai || ''} | Trạng thái: ${badge} | Hiệu lực: ${it.ngay_hieu_luc || ''}\n`;
  if (it.tom_tat) md += `- Tóm tắt: ${it.tom_tat}\n`;
  if (it.anh_huong_pmu) md += `- PMU làm gì: ${it.anh_huong_pmu}\n`;
});
md += `\n---\nWeb tra cứu: https://pmu-legal-law-web.pages.dev/\n`;
fs.writeFileSync(path.join(root, 'data', 'notify-today.md'), md, 'utf8');

console.log(`XONG gemini-v5 AUTO100: tong ${mergedLight.length} / moi that su ${trulyNew.length} / tong khung ${fw.total}.`);
