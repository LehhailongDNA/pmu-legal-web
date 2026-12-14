/**
 * PMU Legal — On-Demand Missing Document Fetcher (chạy trong ~20-30s khi Trợ lý AI hoặc người dùng yêu cầu văn bản thiếu)
 * Nhận biến môi trường: QUERY (tên hoặc số hiệu văn bản thiếu), GEMINI_API_KEY
 * Kết quả: dùng Gemini + Google Search Grounding trích xuất đầy đủ 4 lớp (Toàn văn/Điều cốt lõi + Tóm tắt + Bảng so sánh cũ/mới + Chi tiết điều khoản thay đổi)
 * rồi ghi file JSON vào docs/gemini-8h-drop/auto-<date>-<slug>.json để merge-gemini-8h.mjs tự gộp vào kho ngay trong cùng job!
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

const TODAY = vnToday();
const PROMPT = `Bạn là Tổ Pháp chế PMU Việt Nam. Người dùng vừa tra cứu trên web PMU nhưng kho chưa có: "${QUERY}".
Hãy dùng tìm kiếm web trực tiếp trên vanban.chinhphu.vn, datafiles.chinhphu.vn, thuvienphapluat.vn, moc.gov.vn để nghiên cứu văn bản mới nhất tương ứng với "${QUERY}" và trả về DUY NHẤT 1 khối JSON thuần (không giải thích ngoài JSON):
{
  "date": "${TODAY}",
  "khung_co_so": {
    "nguyen_tac_ap_dung": "Tóm tắt hiệu lực và quan hệ thay thế/sửa đổi văn bản cũ",
    "luu_y_pmu": "Các việc PMU cần áp dụng ngay"
  },
  "items": [
    {
      "so_hieu": "Số hiệu chính xác (VD: 206/2026/NĐ-CP)",
      "ten": "Tên đầy đủ chính xác",
      "loai": "Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN",
      "categoryId": "luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-pccc|tcvn-thiet-ke|tcvn-thi-cong-nghiem-thu|tcvn-vat-lieu|tcvn-an-toan-bvmt|cap-nhat-moi",
      "ngay_ban_hanh": "YYYY-MM-DD",
      "ngay_hieu_luc": "YYYY-MM-DD",
      "co_quan": "Cơ quan ban hành",
      "linh_vuc": "dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khoang-san|khac",
      "tom_tat": "Tóm tắt chuẩn pháp lý 3-4 câu",
      "diem_moi": ["Điểm mới 1 kèm Điều/Khoản", "Điểm mới 2", "Điểm mới 3"],
      "anh_huong_pmu": "PMU phải làm gì cụ thể trong BCNCKT/TMĐT/HSMT/HĐ/nghiệm thu",
      "van_ban_lien_quan": ["Số hiệu văn bản cũ bị sửa đổi/thay thế/bãi bỏ"],
      "link_tham_khao": "Link nguồn chính thức",
      "muc_do": "moi|sua_doi|thay_the|huong_dan",
      "articles": [
        { "number": "1", "title": "Điều 1. ...", "body": "Nội dung đầy đủ Điều 1..." },
        { "number": "So sánh", "title": "So sánh & Chi tiết Điều/Khoản thay đổi so với văn bản cũ", "body": "Liệt kê chi tiết từng Điều/Khoản sửa đổi, bổ sung, thay thế, bãi bỏ..." }
      ]
    }
  ]
}
Quy tắc: Không bịa số hiệu. Nếu không tồn tại văn bản thật -> items: []. Luôn có mục cuối cùng trong articles so sánh chi tiết các điều khoản thay đổi so với văn bản cũ.`;

async function run() {
  const models = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3-flash-preview'];
  let result = null;
  for (const m of models) {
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
      if (!res.ok) { console.log(m, 'HTTP', res.status); continue; }
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      const json = extractJson(text);
      if (json && Array.isArray(json.items) && json.items.length) {
        result = json;
        console.log(`✅ Nghien cuu thanh cong (${m}): ${json.items.length} van ban cho "${QUERY}"`);
        break;
      }
    } catch (e) { console.log(m, 'loi:', e.message); }
  }
  if (!result) {
    console.log(`Khong xac thuc duoc van ban moi cho "${QUERY}" — khong ghi file.`);
    process.exit(0);
  }
  const outDir = path.join(process.cwd(), 'docs', 'gemini-8h-drop');
  fs.mkdirSync(outDir, { recursive: true });
  const fp = path.join(outDir, `auto-${TODAY}-${slug(QUERY)}.json`);
  fs.writeFileSync(fp, JSON.stringify(result, null, 2), 'utf8');
  console.log('Da luu drop moi:', fp);
}
run();
