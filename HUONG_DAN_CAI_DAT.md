# HUONG DAN CAI DAT - PMU LEGAL AI UPGRADE (tu dong 100%)

Ban KHONG can lam tay moi ngay. Chi lam 1 lan duy nhat:

## 1. File da co tren GitHub (tu dong)
- `pmu-ai-upgrade.js`: tu chuyen model du phong `gemini-flash-latest`, cong Gmail, do ThuVienPhapLuat khi kho thieu, nut tai PDF.
- `worker.js`: Cloudflare Worker mien phi lam cong trung gian, giau `GEMINI_API_KEY`.
- `data/docs/89_2025_qh15.json`: Luat Ngan sach Nha nuoc 89/2025/QH15 (ban tom tat, dot Gemini 8h se tu lam day).
- `index.html`: da nap `<script src="./pmu-ai-upgrade.js">` sau `app.js`.

## 2. Cai Worker 1 lan (5 phut, mien phi)
1. Vao cloudflare.com tao Worker moi, dan noi dung `worker.js`.
2. Trong Settings > Variables them `GEMINI_API_KEY` (lay mien phi tai aistudio.google.com).
3. Them `ALLOWED_GMAILS` = danh sach Gmail Ban QLDA, cach nhau dau phay. De trong = mo cho moi Gmail.
4. Deploy, copy URL Worker, dan vao nut Bao mat > Worker URL tren web PMU.

## 3. Tu dong hang ngay (khong can dong tay)
- 07:00 VN: `PMU Daily Legal Update` tu quet van ban moi, cap nhat `categories.json`, `search-index.json`, `data/docs`.
- 08:00: `PMU Gemini 8h Intake` tu gop ket qua Gemini, tu tao docs, tu rebuild web.
- GitHub Pages + Cloudflare Pages tu deploy lai sau ~2 phut.

## 4. Nap PDF luat moi (khong can code)
1. Mo web PMU > Tab Tro ly AI > bam Tai PDF.
2. AI tu tach Chuong/Dieu, tom tat, so sanh luat cu/moi.
3. Bam Cap nhat len he thong: web tu tao JSON vao `docs/gemini-8h-drop`, workflow 8h tu gop.
