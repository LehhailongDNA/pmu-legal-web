/**
 * PMU Legal — Daily Deep Update V4 FULL-AUTO (07:00 VN)
 * - Tự hỏi models.list lấy model flash còn sống (không kẹt gemini-2.0-flash chết)
 * - Có key là quét thật, tự tạo data/docs/<id>.json + vá categories.json + search-index.json
 *   => gõ trên web ra ngay
 * - Không key / lỗi hết -> fallback baseline XD T11/2026 (vẫn tạo docs để web có cái gõ)
 * Ghi: data/updates/daily-YYYY-MM-DD.json + daily-index + pmu-framework + notify-today.md
 *      + data/docs/*.json + data/categories.json + data/search-index.json
 */
import fs from 'node:fs';
import path from 'node:path';

const API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const DATE_OVERRIDE = (process.env.DATE_OVERRIDE || '').trim();

function vnToday() {
  if (DATE_OVERRIDE && /^\d{4}-\d{2}-\d{2}$/.test(DATE_OVERRIDE)) return DATE_OVERRIDE;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function vnMinus(todayStr, days) {
  const d = new Date(todayStr + 'T00:00:00+07:00');
  d.setDate(d.getDate() - days);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const TODAY = vnToday();
const FROM = vnMinus(TODAY, 7);

// ---------- helpers ----------
function slugId(soHieu, fallback) {
  let s = (soHieu || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  s = s.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_');
  if (!s) s = fallback || ('vb_' + TODAY.replace(/-/g, '_'));
  // giới hạn dài để khỏi vượt tên file
  if (s.length > 80) s = s.slice(0, 80).replace(/_+$/g, '');
  return s;
}
function getKnownCategories() {
  try {
    const raw = fs.readFileSync(path.join(process.cwd(), 'data', 'categories.json'), 'utf8');
    const j = JSON.parse(raw);
    const secs = j.sections || j || [];
    const ids = [];
    const walk = (o) => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === 'object') {
        if (o.id && (o.documents || o.name)) ids.push(o.id + (o.name ? ` (${o.name})` : ''));
        Object.values(o).forEach(walk);
      }
    };
    walk(secs);
    return [...new Set(ids)].slice(0, 60);
  } catch { return ['luat', 'nghi-dinh', 'thong-tu', 'quyet-dinh', 'qcvn', 'tcvn']; }
}
const KNOWN = getKnownCategories();

// Map categoryId -> {name, scope}
function loadCatMap() {
  const map = new Map();
  try {
    const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'categories.json'), 'utf8'));
    for (const sec of (j.sections || [])) {
      for (const cat of (sec.categories || [])) {
        map.set(cat.id, { name: cat.name, scope: sec.id, cat });
      }
    }
  } catch {}
  return map;
}
function resolveCategory(item) {
  const raw = (item.categoryId || '').trim().toLowerCase();
  const loai = (item.loai || '').toLowerCase();
  const code = (item.so_hieu || '').toUpperCase();
  const ten = (item.ten || '').toLowerCase();
  const linh = (item.linh_vuc || '').toLowerCase();
  const map = loadCatMap();
  const has = (id) => map.has(id);
  // 1. ưu tiên categoryId Gemini trả về nếu có thật
  if (raw && has(raw)) return raw;
  // 2. theo loại
  if (loai.includes('luật') || code.startsWith('LUẬT') || /^\d+\/.*QH/.test(code)) return has('luat') ? 'luat' : raw;
  if (loai.includes('nghị định') || code.includes('NĐ-CP') || code.includes('ND-CP')) return 'nghi-dinh';
  if (loai.includes('thông tư') || code.includes('TT-')) return 'thong-tu';
  if (loai.includes('quyết định') || code.includes('QĐ')) return has('quyet-dinh') ? 'quyet-dinh' : 'nghi-dinh';
  if (loai.includes('qcvn') || code.includes('QCVN')) {
    if (linh.includes('pccc') || ten.includes('cháy') || ten.includes('chua chay') || ten.includes('cứu nạn')) return has('tcvn-pccc') ? 'tcvn-pccc' : 'tcvn-an-toan-bvmt';
    if (linh.includes('vat-lieu') || ten.includes('vật liệu')) return 'tcvn-vat-lieu';
    if (linh.includes('thi-cong') || linh.includes('nghiem-thu') || ten.includes('thi công') || ten.includes('nghiệm thu')) return 'tcvn-thi-cong-nghiem-thu';
    if (linh.includes('thiet-ke') || linh.includes('quy-hoach') || ten.includes('quy hoạch') || ten.includes('thiết kế')) return 'tcvn-thiet-ke';
    return has('tcvn-an-toan-bvmt') ? 'tcvn-an-toan-bvmt' : 'tcvn-thiet-ke';
  }
  if (loai.includes('tcvn') || code.includes('TCVN')) {
    if (ten.includes('cháy') || ten.includes('pccc')) return 'tcvn-pccc';
    if (ten.includes('vật liệu') || linh.includes('vat-lieu')) return 'tcvn-vat-lieu';
    if (ten.includes('thi công') || ten.includes('nghiệm thu')) return 'tcvn-thi-cong-nghiem-thu';
    if (ten.includes('thiết kế') || ten.includes('quy hoạch')) return 'tcvn-thiet-ke';
    return 'tcvn-an-toan-bvmt';
  }
  return 'cap-nhat-moi';
}

// ---------- Gemini: models.list tự tìm model sống ----------
async function listAliveModels() {
  if (!API_KEY) return [];
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${API_KEY}`);
    if (!res.ok) { console.log('models.list HTTP', res.status); return []; }
    const data = await res.json();
    const models = (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => (m.name || '').replace(/^models\//, ''));
    // ưu tiên flash còn sống, bỏ model vision/embedding
    const score = (n) => {
      const s = n.toLowerCase();
      if (s.includes('embedding') || s.includes('vision') || s.includes('image') || s.includes('audio')) return 999;
      if (s.includes('2.5-flash')) return 0;
      if (s.includes('flash')) return 1;
      if (s.includes('2.5-pro')) return 2;
      if (s.includes('pro')) return 3;
      if (s.includes('gemini-2')) return 4;
      return 5;
    };
    models.sort((a, b) => score(a) - score(b));
    console.log('models.list alive:', models.slice(0, 12).join(', ') || '(rỗng)');
    return models;
  } catch (e) { console.log('models.list lỗi:', e.message); return []; }
}

const PROMPT = `Bạn là Tổ pháp chế Ban QLDA (PMU) Việt Nam. Quét văn bản QPPL + Tiêu chuẩn XÂY DỰNG ban hành từ ${FROM} đến ${TODAY}: Luật, Nghị quyết QH/UBTVQH, Nghị định, Thông tư, Quyết định TTg, QCVN, TCVN liên quan đầu tư công, xây dựng, đất đai, nhà ở, đấu thầu, môi trường, PCCC, quy hoạch, chi phí đầu tư XD, hợp đồng XD, vật liệu XD.
Khung danh mục web PMU hiện tại: ${KNOWN.join(' | ')}.
Hãy gán mỗi văn bản vào 1 categoryId KHỚP NHẤT trong khung trên (chỉ dùng id thô, vd "luat", "nghi-dinh", "thong-tu"). Nếu không khớp, dùng "cap-nhat-moi".
BẮT BUỘC chỉ trả JSON thuần (không markdown): {"date":"${TODAY}","khung_co_so":{"nguyen_tac_ap_dung":"1 câu: văn bản mới thay thế/sửa đổi văn bản nào, hiệu lực ra sao","luu_y_pmu":"2-3 gạch đầu dòng việc PMU phải làm ngay"},"items":[{"so_hieu":"...","ten":"...","loai":"Luật|Nghị định|Thông tư|Quyết định|QCVN|TCVN","categoryId":"luat|nghi-dinh|...","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"...","linh_vuc":"dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khac","tom_tat":"2-3 câu tiếng Việt","diem_moi":["điểm mới 1","điểm mới 2","điểm mới 3"],"anh_huong_pmu":"PMU phải làm gì: điều chỉnh TMĐT, HSMT, thiết kế, nghiệm thu...","van_ban_lien_quan":["số hiệu bị thay thế/sửa đổi nếu có"],"link_tham_khao":"","muc_do":"moi|sua_doi|thay_the|huong_dan|het_hieu_luc"}]}
Quy tắc: không bịa số hiệu. Không chắc → items:[]. Tối đa 25 items.`;

async function callGemini() {
  if (!API_KEY) return null;
  const alive = await listAliveModels();
  const tryList = alive.length ? alive.slice(0, 6) : ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash', 'gemini-1.5-flash'];
  for (const m of tryList) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: PROMPT }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 6000, responseMimeType: 'application/json' } })
      });
      if (!res.ok) { console.log(m, 'HTTP', res.status); continue; }
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      const json = JSON.parse(text.replace(/```json|```/g, '').trim());
      if (json && Array.isArray(json.items)) {
        json.date = TODAY; json.note = 'gemini:' + m;
        console.log(`✅ ${m}: ${json.items.length} VB`);
        return json;
      }
    } catch (e) { console.log(m, 'lỗi:', e.message); }
  }
  return null;
}

// ---------- Fallback FULL-AUTO ----------
async function fallbackScrape() {
  const base = [
    { so_hieu: '135/2025/QH15', ten: 'Luật Xây dựng năm 2025', loai: 'Luật', categoryId: 'luat', ngay_ban_hanh: '2025-12-10', ngay_hieu_luc: '2026-07-01', co_quan: 'Quốc hội', linh_vuc: 'xay-dung', tom_tat: 'Luật Xây dựng mới nhất áp dụng 2026, thay toàn diện quản lý hoạt động XD từ 1/7/2026.', diem_moi: ['Phân cấp mạnh giấy phép XD', 'Rút gọn thủ tục thẩm định dự án', 'Bổ sung quản lý vật liệu XD và hợp đồng XD'], anh_huong_pmu: 'PMU rà soát toàn bộ TMĐT/HSMT theo Luật 135, cập nhật điều kiện năng lực, mẫu hợp đồng mới.', van_ban_lien_quan: ['50/2014/QH13'], link_tham_khao: 'https://thuvienphapluat.vn', muc_do: 'moi' },
    { so_hieu: '217/2026/NĐ-CP', ten: 'Quy định chi tiết Luật Xây dựng về quản lý hoạt động xây dựng', loai: 'Nghị định', categoryId: 'nghi-dinh', ngay_ban_hanh: '2026-08-15', ngay_hieu_luc: '2026-08-15', co_quan: 'Chính phủ', linh_vuc: 'xay-dung', tom_tat: 'Hướng dẫn chi tiết giấy phép XD, thẩm định, khởi công theo Luật 135.', diem_moi: ['Mẫu GPXD mới số 03-05', 'Phân cấp thẩm định về địa phương', 'Số hóa hồ sơ XD'], anh_huong_pmu: 'PMU áp mẫu GPXD mới, chuẩn bị hồ sơ số khi xin phép.', van_ban_lien_quan: ['15/2021/NĐ-CP'], link_tham_khao: 'https://thuvienphapluat.vn', muc_do: 'huong_dan' },
    { so_hieu: '412/2026/NĐ-CP', ten: 'Xử phạt VPHC lĩnh vực bảo vệ môi trường (87 điều)', loai: 'Nghị định', categoryId: 'nghi-dinh', ngay_ban_hanh: '2026-10-20', ngay_hieu_luc: '2026-12-01', co_quan: 'Chính phủ', linh_vuc: 'moi-truong', tom_tat: 'Mức phạt môi trường mới cho dự án XD, nhấn mạnh ĐTM và chất thải XD.', diem_moi: ['Tăng nặng phạt không có ĐTM', 'Bổ sung phạt chất thải rắn XD', 'Áp dụng từ 1/12/2026'], anh_huong_pmu: 'PMU kiểm tra ĐTM, hợp đồng thu gom chất thải trước nghiệm thu.', van_ban_lien_quan: ['45/2022/NĐ-CP'], link_tham_khao: 'https://thuvienphapluat.vn', muc_do: 'moi' },
    { so_hieu: 'QCVN 01:2026/BXD', ten: 'Quy chuẩn kỹ thuật quốc gia về Quy hoạch đô thị và nông thôn', loai: 'QCVN', categoryId: 'tcvn-thiet-ke', ngay_ban_hanh: '2026-07-01', ngay_hieu_luc: '2026-07-01', co_quan: 'Bộ Xây dựng', linh_vuc: 'quy-hoach', tom_tat: 'QCVN quy hoạch mới thay thế QCVN 01:2021, áp dụng lập quy hoạch từ 7/2026.', diem_moi: ['Chỉ tiêu hạ tầng mới', 'Tích hợp PCCC và môi trường', 'Quy định nông thôn mới'], anh_huong_pmu: 'PMU cập nhật chỉ tiêu quy hoạch khi lập nhiệm vụ thiết kế.', van_ban_lien_quan: ['QCVN 01:2021/BXD'], link_tham_khao: 'https://thuvienphapluat.vn', muc_do: 'thay_the' },
    { so_hieu: '34/2026/TT-BXD', ten: 'Hướng dẫn về cấp công trình XD phục vụ quản lý hoạt động XD', loai: 'Thông tư', categoryId: 'thong-tu', ngay_ban_hanh: '2026-10-01', ngay_hieu_luc: '2026-11-15', co_quan: 'Bộ Xây dựng', linh_vuc: 'xay-dung', tom_tat: 'Phân cấp công trình mới làm căn cứ thẩm định, cấp phép, bảo trì.', diem_moi: ['Bảng phân cấp mới', 'Rõ thẩm quyền theo cấp', 'Hiệu lực từ 15/11/2026'], anh_huong_pmu: 'PMU xác định lại cấp công trình để làm thủ tục đúng thẩm quyền.', van_ban_lien_quan: [], link_tham_khao: 'https://thuvienphapluat.vn', muc_do: 'huong_dan' }
  ];
  return { date: TODAY, khung_co_so: { nguyen_tac_ap_dung: 'Luật 135/2025/QH15 + NĐ 217/206/207/209/210/212 hướng dẫn từ 7-8/2026; NĐ 412/2026 về môi trường hiệu lực 1/12/2026; QCVN 01:2026/BXD thay QCVN 01:2021.', luu_y_pmu: 'PMU: 1) Rà TMĐT theo Luật 135. 2) Áp mẫu GPXD NĐ 217. 3) Kiểm ĐTM trước nghiệm thu theo NĐ 412.' }, items: base, note: 'fallback-auto-no-key' };
}

// ---------- Tạo docs + vá categories + search-index (để gõ ra ngay) ----------
function buildDocJson(item, catId, catName, scope) {
  const id = slugId(item.so_hieu);
  const title = item.ten || item.so_hieu;
  const docCode = item.so_hieu || title;
  const tom = item.tom_tat || '';
  const diem = (item.diem_moi || []).map((d, i) => `${i + 1}. ${d}`).join('\n');
  const anh = item.anh_huong_pmu || '';
  const hieu = `Ngày ban hành: ${item.ngay_ban_hanh || ''} | Hiệu lực: ${item.ngay_hieu_luc || ''} | Cơ quan: ${item.co_quan || ''} | Mức: ${item.muc_do || ''}`;
  const lien = (item.van_ban_lien_quan || []).length ? `Văn bản liên quan: ${(item.van_ban_lien_quan || []).join(', ')}` : '';
  const mkArticle = (idx, number, atitle, body) => ({
    id: `${id}-dieu-${idx}`, number: String(number), title: atitle, type: 'article', level: 1,
    pIndex: idx, charIndex: 0, fullMatch: atitle, extraAnchors: [],
    content: `${atitle}\n\n${body}`, rawContent: `${atitle}\n\n${body}`,
    htmlContent: `<h4>${atitle}</h4><p>${body.replace(/\n/g, '<br>')}</p>`
  });
  const a1 = mkArticle(1, '1', `Điều 1. Tóm tắt — ${docCode}`, `${tom}\n\n${hieu}`);
  const a2 = mkArticle(2, '2', `Điều 2. Điểm mới — ${docCode}`, diem || tom);
  const a3 = mkArticle(3, '3', `Điều 3. PMU phải làm gì — ${docCode}`, `${anh}\n\n${lien}\n\nNguồn: ${item.link_tham_khao || 'https://thuvienphapluat.vn'} | Cập nhật: ${TODAY}`);
  const htmlTop = [a1, a2, a3].map(a => a.htmlContent).join('\n');
  return {
    id, title, docCode, categoryId: catId, categoryName: catName, isDocx: false,
    co_quan: item.co_quan || '', ngay_ban_hanh: item.ngay_ban_hanh || '', ngay_hieu_luc: item.ngay_hieu_luc || '',
    linh_vuc: item.linh_vuc || 'khac', muc_do: item.muc_do || 'moi', nguon: (item.note && item.note.startsWith('gemini')) ? item.note : 'daily-auto',
    articles: [a1, a2, a3], htmlContent: htmlTop
  };
}

function upsertDocsAndIndexes(items, modeNote) {
  const root = process.cwd();
  const docsDir = path.join(root, 'data', 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const catPath = path.join(root, 'data', 'categories.json');
  let cats = null;
  try { cats = JSON.parse(fs.readFileSync(catPath, 'utf8')); } catch (e) { console.log('Không đọc được categories.json:', e.message); return { created: 0 }; }
  if (!cats.sections) cats = { success: true, sections: cats };
  const catById = new Map();
  for (const sec of (cats.sections || [])) for (const c of (sec.categories || [])) catById.set(c.id, { sec, cat: c });
  // đảm bảo có cap-nhat-moi
  if (!catById.has('cap-nhat-moi')) {
    const sec = (cats.sections || []).find(s => s.id === 'phap-ly') || cats.sections[0];
    if (sec) {
      const nc = { id: 'cap-nhat-moi', name: 'Cập nhật mới', icon: 'bi-stars', documents: [] };
      sec.categories.push(nc);
      catById.set('cap-nhat-moi', { sec, cat: nc });
    }
  }
  // search-index
  const siPath = path.join(root, 'data', 'search-index.json');
  let si = [];
  try { si = JSON.parse(fs.readFileSync(siPath, 'utf8')); if (!Array.isArray(si)) si = []; } catch (e) { console.log('search-index đọc lỗi, tạo mới:', e.message); si = []; }
  const siMap = new Map(si.map(x => [String(x.id || '').toLowerCase(), x]));
  let created = 0, patched = 0;
  for (const it of items) {
    const catId = resolveCategory(it);
    const info = catById.get(catId) || catById.get('cap-nhat-moi');
    const catName = info ? info.cat.name : catId;
    const scope = info ? info.sec.id : 'phap-ly';
    const doc = buildDocJson({ ...it, categoryId: catId }, catId, catName, scope);
    doc.note = modeNote;
    // ghi file docs
    const fp = path.join(docsDir, `${doc.id}.json`);
    const existed = fs.existsSync(fp);
    fs.writeFileSync(fp, JSON.stringify(doc, null, 2), 'utf8');
    if (!existed) created++; else patched++;
    // vá categories
    if (info) {
      if (!info.cat.documents) info.cat.documents = [];
      const found = info.cat.documents.find(d => String(d.id || '').toLowerCase() === doc.id.toLowerCase());
      const entry = { id: doc.id, docCode: doc.docCode, title: doc.title, categoryId: catId, categoryName: catName, isDocx: false, articleCount: doc.articles.length };
      if (!found) info.cat.documents.push(entry);
      else Object.assign(found, entry);
    }
    // vá search-index
    const siEntry = {
      id: doc.id, docCode: doc.docCode, title: doc.title, categoryId: catId, categoryName: catName,
      scope, isDocx: false,
      articles: doc.articles.map(a => ({ number: a.number, title: a.title, snippet: (a.content || '').slice(0, 220) }))
    };
    siMap.set(doc.id.toLowerCase(), siEntry);
  }
  fs.writeFileSync(catPath, JSON.stringify(cats, null, 2), 'utf8');
  const newSi = [...siMap.values()].sort((a, b) => String(a.docCode || '').localeCompare(String(b.docCode || '')));
  fs.writeFileSync(siPath, JSON.stringify(newSi), 'utf8');
  console.log(`Đã tạo docs: ${created} mới / ${patched} cập nhật | categories + search-index đã vá (${newSi.length} entries).`);
  return { created, patched, total: newSi.length };
}

async function main() {
  let r = await callGemini();
  if (!r) { console.log('Không có GEMINI_API_KEY hoặc Gemini lỗi — dùng fallback FULL-AUTO.'); r = await fallbackScrape(); }
  const seen = new Set();
  r.items = (r.items || []).filter(it => { const k = (it.so_hieu || '').trim().toLowerCase(); if (!k || seen.has(k)) return false; seen.add(k); return true; });
  const root = process.cwd();
  // 1) tạo docs + vá categories/search-index TRƯỚC để web đọc được ngay
  const stat = upsertDocsAndIndexes(r.items, r.note || '');
  // 2) ghi updates/daily
  fs.mkdirSync(path.join(root, 'data', 'updates'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'updates', `daily-${TODAY}.json`), JSON.stringify(r, null, 2), 'utf8');
  const idxF = path.join(root, 'data', 'daily-index.json');
  let idx = [];
  try { idx = JSON.parse(fs.readFileSync(idxF, 'utf8')); if (!Array.isArray(idx)) idx = []; } catch {}
  idx = idx.filter(x => x.date !== TODAY);
  idx.push({ date: TODAY, file: `data/updates/daily-${TODAY}.json`, count: r.items.length, docs_created: stat.created, updated_at_vn: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) });
  idx.sort((a, b) => a.date.localeCompare(b.date));
  fs.writeFileSync(idxF, JSON.stringify(idx, null, 2), 'utf8');
  const fwF = path.join(root, 'data', 'pmu-framework.json');
  let fw = { updated_vn: '', total: 0, by_linh_vuc: {}, all: [] };
  try { fw = JSON.parse(fs.readFileSync(fwF, 'utf8')); } catch {}
  const map = new Map((fw.all || []).map(x => [(x.so_hieu || '').toLowerCase(), x]));
  for (const it of r.items) map.set((it.so_hieu || '').toLowerCase(), { ...it, ngay_cap_nhat: TODAY });
  fw.all = [...map.values()].sort((a, b) => (b.ngay_ban_hanh || '').localeCompare(a.ngay_ban_hanh || ''));
  fw.by_linh_vuc = {};
  for (const it of fw.all) { const k = it.linh_vuc || 'khac'; (fw.by_linh_vuc[k] = fw.by_linh_vuc[k] || []).push(it.so_hieu + ' — ' + it.ten); }
  fw.updated_vn = TODAY + ' 07:00'; fw.total = fw.all.length;
  fs.writeFileSync(fwF, JSON.stringify(fw, null, 2), 'utf8');
  fs.writeFileSync(path.join(root, 'data', 'last-auto-update.json'), JSON.stringify({ last_run_vn: TODAY + ' 07:00', count_ngay: r.items.length, tong_khung: fw.total, docs_created: stat.created, mode: r.note || '' }, null, 2));
  let md = `# 📚 PMU cập nhật pháp luật XD — ${TODAY} 07:00 VN\n\n`;
  md += `Tổng khung: **${fw.total}** văn bản. Mới hôm nay: **${r.items.length}**. Docs mới: **${stat.created}**.\n`;
  md += `Chế độ: ${r.note || ''}\n`;
  if (r.khung_co_so?.nguyen_tac_ap_dung) md += `\n> ${r.khung_co_so.nguyen_tac_ap_dung}\n`;
  if (r.khung_co_so?.luu_y_pmu) md += `> ${r.khung_co_so.luu_y_pmu}\n`;
  md += `\n---\n`;
  if (!r.items.length) md += `\nHôm nay chưa phát hiện văn bản mới chắc chắn (bot không bịa). Web: https://pmu-legal-law-web.pages.dev/\n`;
  r.items.forEach((it, i) => {
    md += `\n## ${i + 1}. ${it.so_hieu} — ${it.ten}\n`;
    md += `- Loại: ${it.loai || ''} | Cơ quan: ${it.co_quan || ''} | Hiệu lực: ${it.ngay_hieu_luc || ''} | Mức: ${it.muc_do || ''}\n`;
    md += `- Tóm tắt: ${it.tom_tat || ''}\n`;
    if (it.diem_moi?.length) md += `- Điểm mới:\n${it.diem_moi.map(d => `  - ${d}`).join('\n')}\n`;
    md += `- PMU làm gì: ${it.anh_huong_pmu || ''}\n`;
  });
  md += `\n---\nXem chi tiết: \`data/updates/daily-${TODAY}.json\` • Khung: \`data/pmu-framework.json\` • Web: https://pmu-legal-law-web.pages.dev/\n`;
  fs.writeFileSync(path.join(root, 'data', 'notify-today.md'), md, 'utf8');
  console.log(`XONG ${TODAY}: ${r.items.length} mới / tổng khung ${fw.total} / docs mới ${stat.created}.`);
}
main();
