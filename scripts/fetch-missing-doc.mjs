/**
 * PMU Legal — On-Demand Missing Document Fetcher V2 (Dynamic models.list + Fallback chống 404/429)
 * Nhận: QUERY, GEMINI_API_KEY
 * 1) Tự gọi models.list lấy danh sách model đang sống (ưu tiên flash / flash-lite còn quota).
 * 2) Thử kèm Google Search Grounding trước; nếu Free Tier báo 429/400 -> tự động chuyển sang generateContent JSON mode (không mất dữ liệu, không dừng lỗi).
 * 3) Ghi file chuẩn 4 lớp (Toàn văn/Điều cốt lõi + Tóm tắt + So sánh cũ/mới + Chi tiết điều khoản thay đổi) vào docs/gemini-8h-drop/auto-<date>-<slug>.json.
 */
import fs from 'node:fs';
import path from 'node:path';

const API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const QUERY = (process.env.QUERY || '').trim();

if (!QUERY) { console.log('Thieu QUERY — dung.'); process.exit(0); }
if (!API_KEY) { console.log('Thieu GEMINI_API_KEY — khong the goi Gemini.'); process.exit(1); }

function vnToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function slug(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'doc';
}
function extractJson(raw) {
  const c = String(raw || '').replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try { return JSON.parse(c); } catch {}
  const a = c.indexOf('{');
  const b = c.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(c.slice(a, b + 1));
  throw new Error('Khong tach duoc JSON hop le tu Gemini');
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
    return models.length ? models.slice(0, 8) : ['gemini-flash-lite-latest', 'gemini-flash-latest'];
  } catch {
    return ['gemini-flash-lite-latest', 'gemini-flash-latest'];
  }
}

const TODAY = vnToday();
const PROMPT = `Bạn là Tổ Pháp chế PMU Việt Nam. Người dùng vừa tra cứu trên web PMU nhưng kho chưa có toàn văn cho: "${QUERY}".
Hãy tra cứu chính xác văn bản pháp luật / quy chuẩn / tiêu chuẩn Việt Nam tương ứng với "${QUERY}" và trả về DUY NHẤT 1 khối JSON thuần (không giải thích ngoài JSON):
{
  "date": "${TODAY}",
  "khung_co_so": {
    "nguyen_tac_ap_dung": "Tóm tắt tình trạng hiệu lực và quan hệ thay thế/sửa đổi văn bản cũ",
    "luu_y_pmu": "Các việc PMU cần áp dụng ngay"
  },
  "items": [
    {
      "so_hieu": "Số hiệu chính xác (VD: 396/2026/NĐ-CP hoặc QCVN 07:2016/BXD)",
      "ten": "Tên đầy đủ chính xác",
      "loai": "Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN",
      "categoryId": "luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-pccc|tcvn-thiet-ke|tcvn-thi-cong-nghiem-thu|tcvn-vat-lieu|tcvn-an-toan-bvmt|cap-nhat-moi",
      "ngay_ban_hanh": "YYYY-MM-DD",
      "ngay_hieu_luc": "YYYY-MM-DD",
      "co_quan": "Cơ quan ban hành",
      "linh_vuc": "dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khoang-san|khac",
      "tom_tat": "Tóm tắt chuẩn pháp lý 3-4 câu (nêu rõ CÒN HIỆU LỰC hay ĐÃ HẾT HIỆU LỰC / thay thế bởi văn bản nào)",
      "diem_moi": ["Điểm mới / nội dung cốt lõi 1 kèm Điều/Khoản", "Điểm 2", "Điểm 3"],
      "anh_huong_pmu": "PMU phải làm gì cụ thể trong BCNCKT/TMĐT/HSMT/HĐ/nghiệm thu",
      "van_ban_lien_quan": ["Số hiệu văn bản cũ bị sửa đổi/thay thế/bãi bỏ hoặc văn bản thay thế mới hơn"],
      "link_tham_khao": "https://vanban.chinhphu.vn/ hoặc https://thuvienphapluat.vn/",
      "muc_do": "moi|sua_doi|thay_the|huong_dan|het_hieu_luc",
      "articles": [
        { "number": "1", "title": "Điều 1. Phạm vi điều chỉnh & Tình trạng hiệu lực", "body": "Nội dung chi tiết..." },
        { "number": "2", "title": "Điều 2. Đối tượng áp dụng & Nguyên tắc thực hiện", "body": "Nội dung chi tiết..." },
        { "number": "3", "title": "Điều 3. Các quy định kỹ thuật / pháp lý trọng tâm cho PMU", "body": "Nội dung chi tiết từng khoản/mục..." },
        { "number": "4", "title": "Điều 4. Hiệu lực thi hành & Điều khoản chuyển tiếp", "body": "Nội dung chi tiết..." },
        { "number": "SO-SANH", "title": "Điều SO-SANH. So sánh cũ/mới & Chi tiết Điều/Khoản thay đổi", "body": "Liệt kê chi tiết từng Điều/Khoản được sửa đổi, bổ sung, thay thế hoặc bãi bỏ..." }
      ]
    }
  ]
}
Quy tắc: Không bịa số hiệu. Luôn cung cấp tối thiểu 5 mục chi tiết (gồm cả mục SO-SANH) để thay thế hoàn toàn bản tóm tắt ngắn.`;

async function callModel(m, useSearch) {
  const payload = useSearch
    ? { contents: [{ parts: [{ text: PROMPT }] }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.15, maxOutputTokens: 8192 } }
    : { contents: [{ parts: [{ text: PROMPT }] }], generationConfig: { temperature: 0.15, maxOutputTokens: 8192, responseMimeType: 'application/json' } };
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  if (!res.ok) { console.log(`${m} (${useSearch ? 'search' : 'json'}) HTTP ${res.status}`); return null; }
  const data = await res.json();
  const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  const json = extractJson(text);
  if (json && Array.isArray(json.items) && json.items.length) return json;
  return null;
}

async function run() {
  const models = await listAliveModels();
  let result = null;
  // 1) Thử có Google Search Grounding trước
  for (const m of models.slice(0, 4)) {
    try {
      result = await callModel(m, true);
      if (result) { console.log(`✅ Nghien cuu thanh cong (${m} + search): ${result.items.length} VB cho "${QUERY}"`); break; }
    } catch (e) { console.log(m, 'search loi:', e.message); }
  }
  // 2) Nếu Free Tier chặn quota Google Search (429) -> fallback sang JSON mode chuẩn ngay lập tức
  if (!result) {
    for (const m of models) {
      try {
        result = await callModel(m, false);
        if (result) { console.log(`✅ Nghien cuu thanh cong (${m} JSON mode): ${result.items.length} VB cho "${QUERY}"`); break; }
      } catch (e) { console.log(m, 'json loi:', e.message); }
    }
  }
  if (!result) {
    console.log(`Khong lay duoc du lieu tu Gemini cho "${QUERY}" (het quota hoac khong ton tai).`);
    process.exit(0);
  }
  const outDir = path.join(process.cwd(), 'docs', 'gemini-8h-drop');
  fs.mkdirSync(outDir, { recursive: true });
  const fp = path.join(outDir, `auto-${TODAY}-${slug(QUERY)}.json`);
  fs.writeFileSync(fp, JSON.stringify(result, null, 2), 'utf8');
  console.log('Da luu drop moi:', fp);
}
run();
