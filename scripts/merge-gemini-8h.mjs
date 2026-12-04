/** PMU — Merge kết quả Gemini 8h vào khung 7h (FULL-AUTO 100%, không cần copy tay)
 * Logic mới 04/12/2026:
 * 1) Đọc manual drops trong docs/gemini-8h-drop/*.json (nếu bạn vẫn paste tay từ app Gemini) — giữ tương thích cũ.
 * 2) Nếu không có drop, TỰ GỌI Gemini API trực tiếp (dùng secrets.GEMINI_API_KEY) để quét 7 ngày qua.
 *    => Không còn phụ thuộc vào việc bạn phải ra lệnh / copy file trong gemini.google.com nữa.
 * 3) Không key + không drop => giữ nguyên khung 7h, exit 0 (không fail workflow).
 */
import fs from 'node:fs';
import path from 'node:path';

const API_KEY = (process.env.GEMINI_API_KEY || '').trim();

function vnToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function vnMinus(todayStr, days) {
  const d = new Date(todayStr + 'T00:00:00+07:00');
  d.setDate(d.getDate() - days);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const TODAY = vnToday();
const FROM = vnMinus(TODAY, 7);
const root = process.cwd();
const dropDir = path.join(root, 'docs', 'gemini-8h-drop');
const outDir = path.join(root, 'data', 'updates');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(dropDir, { recursive: true });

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
  } catch { return ['luat', 'nghi-dinh', 'thong-tu', 'quyet-dinh', 'qcvn', 'tcvn', 'cap-nhat-moi']; }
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
      if (s.includes('embedding') || s.includes('vision') || s.includes('image') || s.includes('audio')) return 999;
      if (s.includes('2.5-flash')) return 0;
      if (s.includes('flash')) return 1;
      if (s.includes('2.5-pro')) return 2;
      if (s.includes('pro')) return 3;
      return 5;
    };
    models.sort((a, b) => score(a) - score(b));
    console.log('models.list alive:', models.slice(0, 8).join(', ') || '(rong)');
    return models;
  } catch (e) { console.log('models.list loi:', e.message); return []; }
}

async function callGemini8hAPI() {
  if (!API_KEY) { console.log('Chua co GEMINI_API_KEY — bo qua auto API 8h.'); return null; }
  const KNOWN = getKnownCategories();
  const PROMPT = `Bạn là Tổ pháp chế PMU. Hôm nay ${TODAY} (giờ VN). NHIỆM VỤ 8H SÁNG HẰNG NGÀY — quét văn bản QPPL + Tiêu chuẩn XÂY DỰNG mới: Luật, Nghị quyết QH/UBTVQH, Nghị định, Quyết định TTg, Thông tư, QCVN, TCVN liên quan đầu tư công, xây dựng, đất đai, nhà ở, đấu thầu, môi trường, PCCC, quy hoạch, chi phí đầu tư XD, hợp đồng XD, vật liệu XD. Khoảng thời gian: 7 ngày gần nhất từ ${FROM} đến ${TODAY}. Khung PMU hiện tại (chỉ dùng id này cho categoryId): ${KNOWN.join(', ')}. Nếu không khớp dùng "cap-nhat-moi". BẮT BUỘC chỉ trả JSON thuần (không markdown): {"date":"${TODAY}","khung_co_so":{"nguyen_tac_ap_dung":"1 câu","luu_y_pmu":"2-3 gạch đầu dòng việc PMU phải làm ngay"},"items":[{"so_hieu":"VD 412/2026/NĐ-CP","ten":"...","loai":"Luật|Nghị định|Thông tư|Quyết định|QCVN|TCVN","categoryId":"...","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"...","linh_vuc":"dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khac","tom_tat":"2-3 câu","diem_moi":["..."],"anh_huong_pmu":"...","van_ban_lien_quan":[],"link_tham_khao":"","muc_do":"moi|sua_doi|thay_the|huong_dan|het_hieu_luc"}]} Quy tắc: Không bịa số hiệu. Không chắc chắn → items:[]. Tối đa 25 items.`;
  const alive = await listAliveModels();
  const tryList = alive.length ? alive.slice(0, 6) : ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash'];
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
        console.log(`✅ Gemini 8h API ${m}: ${json.items.length} VB`);
        return { date: TODAY, khung_co_so: json.khung_co_so || null, items: json.items, note: 'gemini-8h-api:' + m };
      }
    } catch (e) { console.log(m, 'loi:', e.message); }
  }
  return null;
}

let drops = [];
try {
  const files = fs.readdirSync(dropDir).filter(f => f.endsWith('.json'));
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dropDir, f), 'utf8'));
      const items = Array.isArray(j.items) ? j.items : Array.isArray(j) ? j : [];
      if (items.length) drops.push({ file: f, date: j.date || TODAY, khung: j.khung_co_so || null, items });
      console.log(`✅ drop ${f}: ${items.length} VB`);
    } catch (e) { console.log(`⚠️ drop lỗi ${f}: ${e.message}`); }
  }
} catch {}

// --- AUTO 100%: không drop thì gọi API trực tiếp, khỏi copy tay từ app Gemini ---
let apiResult = null;
if (!drops.length) {
  console.log('Không có drop thủ công — thử gọi Gemini API 8h tự động...');
  try { apiResult = await callGemini8hAPI(); } catch (e) { console.log('API 8h lỗi:', e.message); }
  if (apiResult && apiResult.items && apiResult.items.length) {
    drops.push({ file: '(auto-api)', date: TODAY, khung: apiResult.khung_co_so, items: apiResult.items });
  }
} else if (API_KEY) {
  // Có drop tay + có key: gọi thêm API để bổ sung, gộp cả 2 (khử trùng sau)
  try {
    apiResult = await callGemini8hAPI();
    if (apiResult && apiResult.items && apiResult.items.length) {
      drops.push({ file: '(auto-api-bo-sung)', date: TODAY, khung: apiResult.khung_co_so, items: apiResult.items });
      console.log(`✅ bổ sung API: ${apiResult.items.length} VB`);
    }
  } catch {}
}

if (!drops.length) {
  console.log('Không có drop Gemini 8h mới và API không trả VB mới — giữ nguyên khung 7h (vẫn tính là XONG, không fail).');
  process.exit(0);
}

// Gộp, khử trùng theo so_hieu
const seen = new Map();
for (const d of drops) for (const it of d.items) {
  const k = String(it.so_hieu || '').trim().toLowerCase();
  if (!k) continue;
  if (!seen.has(k)) seen.set(k, { ...it, ngay_cap_nhat: TODAY, nguon: 'gemini-8h' });
}
const merged = [...seen.values()].sort((a, b) => String(b.ngay_ban_hanh || '').localeCompare(String(a.ngay_ban_hanh || '')));

// Ghi data/updates/daily-TODAY-gemini8h.json
const outFile = path.join(outDir, `daily-${TODAY}-gemini8h.json`);
const khung = drops[drops.length - 1].khung || { nguyen_tac_ap_dung: 'Tổng hợp từ Gemini 8h.', luu_y_pmu: 'PMU rà TMĐT/HSMT theo văn bản mới.' };
fs.writeFileSync(outFile, JSON.stringify({ date: TODAY, khung_co_so: khung, items: merged, note: 'gemini-8h-intake-auto100' }, null, 2), 'utf8');

// Merge vào pmu-framework.json
const fwF = path.join(root, 'data', 'pmu-framework.json');
let fw = { updated_vn: '', total: 0, by_linh_vuc: {}, all: [] };
try { fw = JSON.parse(fs.readFileSync(fwF, 'utf8')); } catch {}
const map = new Map((fw.all || []).map(x => [String(x.so_hieu || '').toLowerCase(), x]));
for (const it of merged) map.set(String(it.so_hieu || '').toLowerCase(), it);
fw.all = [...map.values()].sort((a, b) => String(b.ngay_ban_hanh || '').localeCompare(String(a.ngay_ban_hanh || '')));
fw.by_linh_vuc = {};
for (const it of fw.all) { const k = it.linh_vuc || 'khac'; (fw.by_linh_vuc[k] = fw.by_linh_vuc[k] || []).push(`${it.so_hieu} — ${it.ten}`); }
fw.updated_vn = `${TODAY} 08:00 (Gemini 8h + 7h)`;
fw.total = fw.all.length;
fs.writeFileSync(fwF, JSON.stringify(fw, null, 2), 'utf8');

// daily-index
const idxF = path.join(root, 'data', 'daily-index.json');
let idx = [];
try { idx = JSON.parse(fs.readFileSync(idxF, 'utf8')); if (!Array.isArray(idx)) idx = []; } catch {}
idx = idx.filter(x => x.date !== `${TODAY}-gemini8h`);
idx.push({ date: `${TODAY}-gemini8h`, file: `data/updates/daily-${TODAY}-gemini8h.json`, count: merged.length, updated_at_vn: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }), nguon: 'gemini-8h-auto100' });
idx.sort((a, b) => String(a.date).localeCompare(String(b.date)));
fs.writeFileSync(idxF, JSON.stringify(idx, null, 2), 'utf8');

// last-auto
fs.writeFileSync(path.join(root, 'data', 'last-auto-update.json'), JSON.stringify({ last_run_vn: `${TODAY} 08:00`, count_ngay: merged.length, tong_khung: fw.total, mode: 'gemini-8h-auto100 + 7h' }, null, 2));

// notify-today.md — nối thêm phần Gemini 8h
let md = '';
try { md = fs.readFileSync(path.join(root, 'data', 'notify-today.md'), 'utf8'); } catch { md = `# 📚 PMU cập nhật pháp luật XD — ${TODAY}\n`; }
if (!md.includes('Gemini 8h')) {
  md += `\n\n---\n## 🤖 Bổ sung Gemini 8h — ${TODAY}\nTổng: **${merged.length}** văn bản từ nhiệm vụ 8h (tự động 100%, không copy tay).\n`;
  merged.slice(0, 25).forEach((it, i) => {
    md += `\n### 8h-${i + 1}. ${it.so_hieu} — ${it.ten}\n- Loại: ${it.loai || ''} | Hiệu lực: ${it.ngay_hieu_luc || ''}\n- Tóm tắt: ${it.tom_tat || ''}\n- PMU làm gì: ${it.anh_huong_pmu || ''}\n`;
  });
  fs.writeFileSync(path.join(root, 'data', 'notify-today.md'), md, 'utf8');
}
// Tạo docs + vá categories + search-index để gõ ra ngay (fix lỗi 356/429 có file nhưng web không thấy)
function slugId(soHieu, fallback) {
  let s = (soHieu || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  s = s.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_');
  if (!s) s = fallback || ('vb_' + TODAY.replace(/-/g, '_'));
  if (s.length > 80) s = s.slice(0, 80).replace(/_+$/g, '');
  return s;
}
try {
  const docsDir = path.join(root, 'data', 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const catPath = path.join(root, 'data', 'categories.json');
  const cats = JSON.parse(fs.readFileSync(catPath, 'utf8'));
  const catById = new Map();
  for (const sec of (cats.sections || [])) for (const c of (sec.categories || [])) catById.set(c.id, { sec, cat: c });
  const siPath = path.join(root, 'data', 'search-index.json');
  let si = JSON.parse(fs.readFileSync(siPath, 'utf8'));
  if (!Array.isArray(si)) si = [];
  const siMap = new Map(si.map(x => [String(x.id || '').toLowerCase(), x]));
  let created = 0;
  for (const it of merged) {
    const id = slugId(it.so_hieu);
    const fp = path.join(docsDir, `${id}.json`);
    if (!fs.existsSync(fp)) {
      const mk = (idx2, number, atitle, body) => ({ id: `${id}-dieu-${idx2}`, number: String(number), title: atitle, type: 'article', level: 1, pIndex: idx2, charIndex: 0, fullMatch: atitle, extraAnchors: [], content: `${atitle}\n\n${body}`, rawContent: `${atitle}\n\n${body}`, htmlContent: `<h4>${atitle}</h4><p>${String(body || '').replace(/\n/g, '<br>')}</p>` });
      const doc = { id, title: it.ten || it.so_hieu, docCode: it.so_hieu, categoryId: it.categoryId || 'cap-nhat-moi', categoryName: (catById.get(it.categoryId || '') || {}).cat?.name || it.categoryId || 'cap-nhat-moi', isDocx: false, co_quan: it.co_quan || '', ngay_ban_hanh: it.ngay_ban_hanh || '', ngay_hieu_luc: it.ngay_hieu_luc || '', linh_vuc: it.linh_vuc || 'khac', articles: [mk(1, '1', `Điều 1. Tóm tắt — ${it.so_hieu}`, `${it.tom_tat || ''}\n\nNgày ban hành: ${it.ngay_ban_hanh || ''} | Hiệu lực: ${it.ngay_hieu_luc || ''}`), mk(2, '2', `Điều 2. Điểm mới — ${it.so_hieu}`, (it.diem_moi || []).join('\n') || it.tom_tat || ''), mk(3, '3', `Điều 3. PMU phải làm gì — ${it.so_hieu}`, `${it.anh_huong_pmu || ''}`)], htmlContent: '' };
      doc.htmlContent = doc.articles.map(a => a.htmlContent).join('\n');
      fs.writeFileSync(fp, JSON.stringify(doc, null, 2), 'utf8');
      created++;
    }
    const d0 = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const info = catById.get(d0.categoryId) || catById.get('cap-nhat-moi');
    if (info) {
      if (!info.cat.documents) info.cat.documents = [];
      if (!info.cat.documents.some(dd => String(dd.id || '').toLowerCase() === d0.id.toLowerCase())) info.cat.documents.push({ id: d0.id, docCode: d0.docCode, title: d0.title, categoryId: d0.categoryId, categoryName: d0.categoryName, isDocx: false, articleCount: (d0.articles || []).length });
    }
    siMap.set(d0.id.toLowerCase(), { id: d0.id, docCode: d0.docCode, title: d0.title, categoryId: d0.categoryId, categoryName: d0.categoryName, scope: info ? info.sec.id : 'phap-ly', isDocx: false, articles: (d0.articles || []).slice(0, 50).map(a => ({ number: a.number, title: a.title, snippet: (a.content || '').slice(0, 220) })) });
  }
  fs.writeFileSync(catPath, JSON.stringify(cats, null, 2), 'utf8');
  fs.writeFileSync(siPath, JSON.stringify([...siMap.values()].sort((a, b) => String(a.docCode || '').localeCompare(String(b.docCode || ''))), null, 0), 'utf8');
  console.log(`Đã tạo docs 8h: ${created} mới | search-index: ${siMap.size} entries.`);
} catch (e) { console.log('Vá docs/index 8h lỗi:', e.message); }
console.log(`XONG gemini-8h AUTO100: ${merged.length} mới / tổng khung ${fw.total}.`);
