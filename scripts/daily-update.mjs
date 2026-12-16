/**
 * PMU Legal — Daily Deep Update V5 FULL-AUTO (Mỗi giờ + Google Search Grounding + Bảo vệ toàn văn)
 * - Bật Google Search Grounding (tools: [{ google_search: {} }]) để quét văn bản thật trên mạng
 * - Tự hỏi models.list lấy model flash còn sống
 * - BẢO VỆ TOÀN VĂN: KHÔNG BAO GIỜ ghi đè file data/docs/<id>.json toàn văn hiện có bằng bản tóm tắt 3 điều
 * - Tự cập nhật data/updates/daily-YYYY-MM-DD.json + daily-index + pmu-framework + notify-today.md
 *   + data/docs/*.json + data/categories.json + data/search-index.json
 */
import fs from 'node:fs';
import path from 'node:path';

const API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const DATE_OVERRIDE = (process.env.DATE_OVERRIDE || '').trim();

function vnToday() {
  if (DATE_OVERRIDE && /^\d{4}-\d{2}-\d{2}$/.test(DATE_OVERRIDE)) return DATE_OVERRIDE;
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

function escHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function extractJsonObject(rawText) {
  const cleaned = String(rawText || '').replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) return JSON.parse(cleaned.slice(first, last + 1));
  throw new Error('Khong tach duoc JSON hop le');
}
function slugId(soHieu, fallback) {
  let s = (soHieu || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  s = s.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_');
  if (!s) s = fallback || ('vb_' + TODAY.replace(/-/g, '_'));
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
  } catch { return ['luat', 'nghi-dinh', 'thong-tu', 'quyet-dinh', 'tcvn-thiet-ke', 'cap-nhat-moi']; }
}
const KNOWN = getKnownCategories();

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
  if (raw && has(raw)) return raw;
  if (loai.includes('luật') || code.startsWith('LUẬT') || /^\d+\/.*QH/.test(code)) return has('luat') ? 'luat' : 'cap-nhat-moi';
  if (loai.includes('nghị định') || code.includes('NĐ-CP') || code.includes('ND-CP') || ten.includes('nghị định')) return 'nghi-dinh';
  if (loai.includes('thông tư') || code.includes('TT-') || ten.includes('thông tư')) return 'thong-tu';
  if (loai.includes('quyết định') || code.includes('QĐ')) return has('quyet-dinh') ? 'quyet-dinh' : 'nghi-dinh';
  if (loai.includes('qcvn') || code.includes('QCVN') || loai.includes('tcvn') || code.includes('TCVN')) {
    if (linh.includes('pccc') || ten.includes('cháy') || ten.includes('pccc')) return has('tcvn-pccc') ? 'tcvn-pccc' : 'tcvn-an-toan-bvmt';
    if (linh.includes('vat-lieu') || ten.includes('vật liệu')) return 'tcvn-vat-lieu';
    if (linh.includes('thi-cong') || ten.includes('thi công') || ten.includes('nghiệm thu')) return 'tcvn-thi-cong-nghiem-thu';
    if (linh.includes('thiet-ke') || ten.includes('quy hoạch') || ten.includes('thiết kế')) return 'tcvn-thiet-ke';
    return has('tcvn-an-toan-bvmt') ? 'tcvn-an-toan-bvmt' : 'tcvn-thiet-ke';
  }
  return 'cap-nhat-moi';
}

async function listAliveModels() {
  if (!API_KEY) return [];
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${API_KEY}`);
    if (!res.ok) { console.log('models.list HTTP', res.status); return []; }
    const data = await res.json();
    const models = (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => (m.name || '').replace(/^models\//, ''));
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
    console.log('models.list alive:', models.slice(0, 10).join(', ') || '(rỗng)');
    return models;
  } catch (e) { console.log('models.list lỗi:', e.message); return []; }
}

const PROMPT = `Bạn là Tổ pháp chế Ban QLDA (PMU) Việt Nam. Hãy dùng tìm kiếm web trực tiếp trên vanban.chinhphu.vn, thuvienphapluat.vn, moc.gov.vn để quét văn bản QPPL + Tiêu chuẩn XÂY DỰNG mới ban hành hoặc công bố từ ${FROM} đến ${TODAY}: Luật, Nghị quyết QH/UBTVQH, Nghị định, Thông tư, Quyết định TTg, VBHN, QCVN, TCVN liên quan đầu tư công, xây dựng, đất đai, nhà ở, đấu thầu, môi trường, PCCC, quy hoạch, chi phí đầu tư XD, hợp đồng XD, vật liệu XD, khoáng sản san lấp.
Khung danh mục web PMU hiện tại: ${KNOWN.join(' | ')}.
Hãy gán mỗi văn bản vào 1 categoryId KHỚP NHẤT trong khung trên (chỉ dùng id thô, vd "luat", "nghi-dinh", "thong-tu"). Nếu không khớp, dùng "cap-nhat-moi".
BẮT BUỘC chỉ trả duy nhất 1 khối JSON thuần (không giải thích thừa):
{"date":"${TODAY}","khung_co_so":{"nguyen_tac_ap_dung":"1 câu: văn bản mới thay thế/sửa đổi văn bản nào, hiệu lực ra sao","luu_y_pmu":"2-3 gạch đầu dòng việc PMU phải làm ngay"},"items":[{"so_hieu":"...","ten":"...","loai":"Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN","categoryId":"luat|nghi-dinh|...","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"...","linh_vuc":"dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khac","tom_tat":"2-3 câu tiếng Việt","diem_moi":["điểm mới 1","điểm mới 2","điểm mới 3"],"anh_huong_pmu":"PMU phải làm gì: điều chỉnh TMĐT, HSMT, thiết kế, nghiệm thu...","van_ban_lien_quan":["số hiệu bị thay thế/sửa đổi nếu có"],"link_tham_khao":"","muc_do":"moi|sua_doi|thay_the|huong_dan|het_hieu_luc"}]}
Quy tắc: không bịa số hiệu. Không chắc → items:[]. Tối đa 25 items.`;

async function callGemini() {
  if (!API_KEY) return null;
  const alive = await listAliveModels();
  const tryList = alive.length ? alive.slice(0, 6) : ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3-flash-preview'];
  for (const m of tryList) {
    // 1) Ưu tiên gọi kèm Google Search Grounding
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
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
          json.date = TODAY; json.note = 'gemini-search:' + m;
          console.log(`✅ ${m} (google_search): ${json.items.length} VB`);
          return json;
        }
      } else {
        console.log(`${m} (google_search) HTTP ${res.status}`);
      }
    } catch (e) { console.log(`${m} (google_search) lỗi:`, e.message); }

    // 2) Dự phòng JSON mode
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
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
        json.date = TODAY; json.note = 'gemini:' + m;
        console.log(`✅ ${m}: ${json.items.length} VB`);
        return json;
      }
    } catch (e) { console.log(m, 'lỗi:', e.message); }
  }
  return null;
}

async function fallbackScrape() {
  return {
    date: TODAY,
    khung_co_so: {
      nguyen_tac_ap_dung: 'Chưa có GEMINI_API_KEY hoặc API tạm bận — giữ nguyên dữ liệu toàn văn hiện có trên hệ thống.',
      luu_y_pmu: 'Kiểm tra GEMINI_API_KEY trong GitHub Settings → Secrets nếu muốn bot tự quét web mỗi giờ.'
    },
    items: [],
    note: 'fallback-safe-no-overwrite'
  };
}

function buildDocJson(item, catId, catName) {
  const id = slugId(item.so_hieu);
  const title = item.ten || item.so_hieu;
  const docCode = item.so_hieu || title;
  const tom = item.tom_tat || '';
  const diem = (item.diem_moi || []).map((d, i) => `${i + 1}. ${d}`).join('\n');
  const anh = item.anh_huong_pmu || '';
  const hieu = `Ngày ban hành: ${item.ngay_ban_hanh || ''} | Hiệu lực: ${item.ngay_hieu_luc || ''} | Cơ quan: ${item.co_quan || ''} | Mức: ${item.muc_do || ''}`;
  const lien = (item.van_ban_lien_quan || []).length ? `Văn bản liên quan: ${(item.van_ban_lien_quan || []).join(', ')}` : '';
  const mkArticle = (idx, number, atitle, body) => ({
    id: `dieu-${idx}`, number: String(number), title: atitle, type: 'article', level: 1,
    pIndex: idx, charIndex: 0, fullMatch: atitle, extraAnchors: [],
    content: `${atitle}\n\n${body}`, rawContent: `${atitle}\n\n${body}`,
    htmlContent: `<section id="dieu-${idx}" data-article="${number}"><h4>${escHtml(atitle)}</h4><p>${escHtml(body).replace(/\n/g, '<br>')}</p></section>`
  });
  const a1 = mkArticle(1, '1', `Điều 1. Tóm tắt — ${docCode}`, `${tom}\n\n${hieu}`);
  const a2 = mkArticle(2, '2', `Điều 2. Điểm mới — ${docCode}`, diem || tom);
  const a3 = mkArticle(3, '3', `Điều 3. PMU phải làm gì — ${docCode}`, `${anh}\n\n${lien}\n\nNguồn: ${item.link_tham_khao || 'https://vanban.chinhphu.vn'} | Cập nhật: ${TODAY}`);
  const htmlTop = [a1, a2, a3].map(a => a.htmlContent).join('\n');
  return {
    id, title, docCode, categoryId: catId, categoryName: catName, isDocx: false,
    co_quan: item.co_quan || '', ngay_ban_hanh: item.ngay_ban_hanh || '', ngay_hieu_luc: item.ngay_hieu_luc || '',
    linh_vuc: item.linh_vuc || 'khac', muc_do: item.muc_do || 'moi', nguon: 'daily-auto',
    articles: [a1, a2, a3], htmlContent: htmlTop
  };
}

function upsertDocsAndIndexes(items, modeNote) {
  if (!items || !items.length) return { created: 0, patched: 0, skippedFull: 0, total: 0 };
  const root = process.cwd();
  const docsDir = path.join(root, 'data', 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const catPath = path.join(root, 'data', 'categories.json');
  let cats = null;
  try { cats = JSON.parse(fs.readFileSync(catPath, 'utf8')); } catch (e) { console.log('Không đọc được categories.json:', e.message); return { created: 0, patched: 0, skippedFull: 0 }; }
  if (!cats.sections) cats = { success: true, sections: cats };
  const catById = new Map();
  for (const sec of (cats.sections || [])) for (const c of (sec.categories || [])) catById.set(c.id, { sec, cat: c });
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
  let created = 0, patched = 0, skippedFull = 0;

  for (const it of items) {
    const catId = resolveCategory(it);
    const info = catById.get(catId) || catById.get('cap-nhat-moi');
    const catName = info ? info.cat.name : catId;
    const scope = info ? info.sec.id : 'phap-ly';
    const doc = buildDocJson({ ...it, categoryId: catId }, catId, catName);
    doc.note = modeNote;
    const fp = path.join(docsDir, `${doc.id}.json`);
    const existed = fs.existsSync(fp);
    if (existed) {
      try {
        const old = JSON.parse(fs.readFileSync(fp, 'utf8'));
        const oldArts = Array.isArray(old.articles) ? old.articles : [];
        const oldIsStub = oldArts.length <= 3 && String(oldArts[0]?.title || '').startsWith('Điều 1. Tóm tắt');
        if (!oldIsStub && oldArts.length > 0) {
          // BẢO VỆ TOÀN VĂN: tuyệt đối không ghi đè bản toàn văn bằng bản tóm tắt 3 điều!
          skippedFull++;
          continue;
        }
      } catch {}
    }
    fs.writeFileSync(fp, JSON.stringify(doc, null, 2), 'utf8');
    if (!existed) created++; else patched++;
    if (info) {
      if (!info.cat.documents) info.cat.documents = [];
      const found = info.cat.documents.find(d => String(d.id || '').toLowerCase() === doc.id.toLowerCase());
      const entry = { id: doc.id, docCode: doc.docCode, title: doc.title, categoryId: catId, categoryName: catName, isDocx: false, articleCount: doc.articles.length };
      if (!found) info.cat.documents.push(entry);
      else Object.assign(found, entry);
    }
    siMap.set(doc.id.toLowerCase(), {
      id: doc.id, docCode: doc.docCode, title: doc.title, categoryId: catId, categoryName: catName,
      scope, isDocx: false,
      articles: doc.articles.map(a => ({ number: a.number, title: a.title, snippet: (a.content || '').slice(0, 220) }))
    });
  }
  fs.writeFileSync(catPath, JSON.stringify(cats, null, 2), 'utf8');
  const newSi = [...siMap.values()].sort((a, b) => String(a.docCode || '').localeCompare(String(b.docCode || '')));
  fs.writeFileSync(siPath, JSON.stringify(newSi), 'utf8');
  console.log(`Đã tạo docs: ${created} mới / ${patched} cập nhật / ${skippedFull} giữ nguyên toàn văn | search-index: ${newSi.length} entries.`);
  return { created, patched, skippedFull, total: newSi.length };
}

async function main() {
  let r = await callGemini();
  if (!r) { console.log('Không có GEMINI_API_KEY hoặc Gemini lỗi — dùng fallback an toàn (không ghi đè).'); r = await fallbackScrape(); }
  const seen = new Set();
  r.items = (r.items || []).filter(it => { const k = (it.so_hieu || '').trim().toLowerCase(); if (!k || seen.has(k)) return false; seen.add(k); return true; });
  const root = process.cwd();
  const stat = upsertDocsAndIndexes(r.items, r.note || '');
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
  for (const it of r.items) {
    const k = (it.so_hieu || '').toLowerCase();
    const prev = map.get(k);
    map.set(k, prev ? { ...it, ...prev, ngay_cap_nhat: TODAY } : { ...it, ngay_cap_nhat: TODAY });
  }
  fw.all = [...map.values()].sort((a, b) => (b.ngay_ban_hanh || '').localeCompare(a.ngay_ban_hanh || ''));
  fw.by_linh_vuc = {};
  for (const it of fw.all) { const k = it.linh_vuc || 'khac'; (fw.by_linh_vuc[k] = fw.by_linh_vuc[k] || []).push(it.so_hieu + ' — ' + it.ten); }
  fw.updated_vn = `${TODAY} ${NOW_HM} VN`; fw.total = fw.all.length;
  fs.writeFileSync(fwF, JSON.stringify(fw, null, 2), 'utf8');
  fs.writeFileSync(path.join(root, 'data', 'last-auto-update.json'), JSON.stringify({ last_run_vn: `${TODAY} ${NOW_HM} VN`, count_ngay: r.items.length, tong_khung: fw.total, docs_created: stat.created, mode: r.note || '' }, null, 2), 'utf8');
  console.log(`XONG daily-update V5 ${TODAY} ${NOW_HM}: ${r.items.length} mới / tổng khung ${fw.total} / docs mới ${stat.created}.`);
}
main();
