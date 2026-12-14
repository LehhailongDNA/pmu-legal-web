/**
 * PMU Legal — Auto-Healer V2 (Dynamic models.list + Fallback chống 404/429)
 * 1) Tìm mọi văn bản còn dạng tóm tắt 3 điều ("Điều 1. Tóm tắt") hoặc 0 điều rỗng.
 * 2) Tìm mọi liên kết tham chiếu chéo (data-doc-id="...") trong htmlContent đang thiếu file data/docs/<id>.json (VD: QCVN 07:2016/BXD, NĐ 127/2007/NĐ-CP...).
 * 3) Tự động gọi Gemini (ưu tiên Search Grounding, tự fallback sang JSON mode khi 429) để vá theo đợt (mặc định 8 văn bản/giờ) -> ghi vào docs/gemini-8h-drop/auto-heal-YYYY-MM-DD.json.
 */
import fs from 'node:fs';
import path from 'node:path';

const API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const MAX_BATCH = Number(process.env.MAX_HEAL_BATCH || 8);
const root = process.cwd();
const docsDir = path.join(root, 'data', 'docs');

function vnToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function extractJson(raw) {
  const c = String(raw || '').replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try { return JSON.parse(c); } catch {}
  const a = c.indexOf('{');
  const b = c.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(c.slice(a, b + 1));
  return null;
}

async function listAliveModels() {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${API_KEY}`);
    if (!res.ok) return ['gemini-flash-lite-latest', 'gemini-flash-latest'];
    const data = await res.json();
    const models = (data.models || [])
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
    console.log('models.list alive:', models.slice(0, 8).join(', '));
    return models.length ? models.slice(0, 6) : ['gemini-flash-lite-latest', 'gemini-flash-latest'];
  } catch {
    return ['gemini-flash-lite-latest', 'gemini-flash-latest'];
  }
}

const existingFiles = new Set(fs.readdirSync(docsDir).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/i, '').toLowerCase()));
const stubs = [];
const missingRefCounts = new Map();

for (const f of fs.readdirSync(docsDir)) {
  if (!f.endsWith('.json')) continue;
  const id = f.replace(/\.json$/i, '');
  try {
    const d = JSON.parse(fs.readFileSync(path.join(docsDir, f), 'utf8'));
    const arts = Array.isArray(d.articles) ? d.articles : [];
    const isStub = arts.length === 0 || (arts.length <= 3 && String(arts[0]?.title || '').startsWith('Điều 1. Tóm tắt'));
    if (isStub && d.docCode && !/^(47|56)\/2026\/QH16$/i.test(String(d.docCode).trim())) {
      stubs.push({ id, code: d.docCode, title: d.title || d.docCode });
    }
    const html = String(d.htmlContent || '');
    const re = /data-doc-id="([^"]+)"[^>]*>([^<]{3,80})</gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      const refId = m[1].trim().toLowerCase();
      const refLabel = m[2].trim();
      if (!refId || existingFiles.has(refId)) continue;
      const cur = missingRefCounts.get(refId) || { id: refId, label: refLabel, count: 0 };
      cur.count++;
      missingRefCounts.set(refId, cur);
    }
  } catch {}
}

const topMissingRefs = [...missingRefCounts.values()].sort((a, b) => b.count - a.count);
console.log(`Kiem toan kho PMU: ${stubs.length} ban tom tat/rong | ${topMissingRefs.length} ma tham chieu cheo bi thieu file.`);
if (topMissingRefs.length) {
  console.log('Top 10 tham chieu thieu:', topMissingRefs.slice(0, 10).map(x => `${x.id}(${x.count}x)`).join(', '));
}

const targets = [
  ...stubs.map(s => ({ targetId: s.id, query: s.code, reason: 'nang-cap-stub' })),
  ...topMissingRefs.map(r => ({ targetId: r.id, query: r.label, reason: `tham-chieu-thieu(${r.count}x)` }))
].slice(0, MAX_BATCH);

if (!targets.length || !API_KEY) {
  console.log(!targets.length ? 'Khong con van ban thieu/stub!' : 'Thieu GEMINI_API_KEY — chi bao cao kiem toan.');
  process.exit(0);
}

const TODAY = vnToday();
const models = await listAliveModels();
const healedItems = [];

async function callModel(m, prompt, useSearch) {
  const payload = useSearch
    ? { contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.15, maxOutputTokens: 6000 } }
    : { contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.15, maxOutputTokens: 6000, responseMimeType: 'application/json' } };
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  if (!res.ok) return null;
  const data = await res.json();
  const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  const j = extractJson(text);
  return (j && Array.isArray(j.items) && j.items.length) ? j.items[0] : null;
}

for (const t of targets) {
  console.log(`Dang va [${t.reason}]: ${t.query} (id=${t.targetId})...`);
  const prompt = `Bạn là Tổ Pháp chế PMU Việt Nam. Tra cứu chính xác văn bản "${t.query}" (id web PMU: "${t.targetId}").
Trả về DUY NHẤT 1 JSON thuần (không giải thích ngoài JSON):
{"items":[{"id":"${t.targetId}","so_hieu":"Số hiệu chuẩn","ten":"Tên đầy đủ","loai":"Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN","categoryId":"luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-pccc|tcvn-thiet-ke|tcvn-thi-cong-nghiem-thu|tcvn-vat-lieu|tcvn-an-toan-bvmt|cap-nhat-moi","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"Cơ quan ban hành","linh_vuc":"xay-dung","tom_tat":"Tình trạng hiệu lực (Còn hiệu lực hay Đã hết hiệu lực / bị thay thế bởi văn bản nào) và nội dung cốt lõi","diem_moi":["Điểm cốt lõi 1","Điểm cốt lõi 2","Điểm cốt lõi 3"],"anh_huong_pmu":"Lưu ý áp dụng cho Ban QLDA","van_ban_lien_quan":["Văn bản thay thế/sửa đổi"],"link_tham_khao":"https://vanban.chinhphu.vn/","muc_do":"moi|sua_doi|thay_the|het_hieu_luc","articles":[{"number":"1","title":"Điều 1. Tình trạng hiệu lực & Phạm vi điều chỉnh","body":"..."},{"number":"2","title":"Điều 2. Các quy định cốt lõi cần áp dụng","body":"..."},{"number":"3","title":"Điều 3. Đối chiếu sửa đổi / Văn bản thay thế hiện hành","body":"..."},{"number":"4","title":"Điều 4. Hiệu lực thi hành & Chuyển tiếp","body":"..."},{"number":"SO-SANH","title":"Điều SO-SANH. So sánh & Chi tiết mục thay đổi so với văn bản cũ/mới","body":"..."}]}]}
Quy tắc: Không bịa số hiệu. Nếu văn bản đã hết hiệu lực (VD: QCVN 07:2016/BXD bị thay bằng QCVN 07:2023/BXD), vẫn trả đủ 5 mục nêu rõ văn bản thay thế hiện hành.`;

  let item = null;
  for (const useSearch of [true, false]) {
    for (const m of models) {
      try {
        item = await callModel(m, prompt, useSearch);
        if (item) {
          item.id = t.targetId;
          healedItems.push(item);
          console.log(`  ✅ Va xong ${t.targetId} (${m}, ${useSearch ? 'search' : 'json'}, ${(item.articles || []).length} muc)`);
          break;
        }
      } catch {}
    }
    if (item) break;
  }
}

if (healedItems.length) {
  const dropDir = path.join(root, 'docs', 'gemini-8h-drop');
  fs.mkdirSync(dropDir, { recursive: true });
  const fp = path.join(dropDir, `auto-heal-${TODAY}.json`);
  let prevItems = [];
  if (fs.existsSync(fp)) {
    try { prevItems = JSON.parse(fs.readFileSync(fp, 'utf8')).items || []; } catch {}
  }
  const byId = new Map(prevItems.map(x => [String(x.id || x.so_hieu).toLowerCase(), x]));
  for (const it of healedItems) byId.set(String(it.id || it.so_hieu).toLowerCase(), it);
  fs.writeFileSync(fp, JSON.stringify({
    date: TODAY,
    khung_co_so: {
      nguyen_tac_ap_dung: `Tự động vá ${healedItems.length} văn bản tóm tắt/tham chiếu chéo còn thiếu trên web PMU.`,
      luu_y_pmu: 'Đã bổ sung thông tin hiệu lực, nội dung cốt lõi và đối chiếu văn bản thay thế.'
    },
    items: [...byId.values()]
  }, null, 2), 'utf8');
  console.log(`✅ Da ghi ${byId.size} van ban da va vao ${fp}`);
}
