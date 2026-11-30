/**
 * PMU Legal — Daily Deep Update V2 (07:00 VN)
 * - Đọc categories.json hiện tại để map đúng khung PMU (luat / nghi-dinh / thong-tu / qcvn / tcvn...)
 * - Gọi Gemini: quét + phân tích sâu từng văn bản XD
 * - Ghi: data/updates/daily-YYYY-MM-DD.json (chi tiết)
 * - Cộng dồn: data/pmu-framework.json (KHUNG CƠ SỞ LUẬT VỮNG CHẮC) + data/daily-index.json
 * - Cloudflare Pages tự redeploy web
 */
import fs from 'node:fs';
import path from 'node:path';

const API_KEY = process.env.GEMINI_API_KEY;
const DATE_OVERRIDE = (process.env.DATE_OVERRIDE || '').trim();

function vnToday() {
  if (DATE_OVERRIDE && /^\d{4}-\d{2}-\d{2}$/.test(DATE_OVERRIDE)) return DATE_OVERRIDE;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function vnYesterday(todayStr) {
  const d = new Date(todayStr + 'T00:00:00+07:00');
  d.setDate(d.getDate() - 7); // quét 7 ngày gần nhất để không sót luật cuối tuần
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const TODAY = vnToday();
const FROM = vnYesterday(TODAY);

// Đọc khung PMU hiện tại để bắt Gemini map đúng lệnh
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

const PROMPT = `Bạn là Tổ pháp chế Ban QLDA (PMU) Việt Nam.
Quét văn bản QPPL + Tiêu chuẩn XÂY DỰNG ban hành từ ${FROM} đến ${TODAY}: Luật, Nghị quyết QH/UBTVQH, Nghị định, Thông tư, Quyết định TTg, QCVN, TCVN liên quan đầu tư công, xây dựng, đất đai, nhà ở, đấu thầu, môi trường, PCCC, quy hoạch, chi phí đầu tư XD, hợp đồng XD, vật liệu XD.

Khung danh mục web PMU hiện tại: ${KNOWN.join(' | ')}.
Hãy gán mỗi văn bản vào 1 categoryId KHỚP NHẤT trong khung trên (chỉ dùng id thô, vd "luat", "nghi-dinh", "thong-tu"). Nếu không khớp, dùng "cap-nhat-moi".

BẮT BUỘC chỉ trả JSON thuần (không markdown):
{"date":"${TODAY}","khung_co_so":{"nguyen_tac_ap_dung":"1 câu: văn bản mới thay thế/sửa đổi văn bản nào, hiệu lực ra sao","luu_y_pmu":"2-3 gạch đầu dòng việc PMU phải làm ngay"},"items":[{"so_hieu":"...","ten":"...","loai":"Luật|Nghị định|Thông tư|Quyết định|QCVN|TCVN","categoryId":"luat|nghi-dinh|...","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"...","linh_vuc":"dau-tu-cong|xay-dung|dat-dai|dau-thau|moi-truong|pccc|quy-hoach|chi-phi|hop-dong|vat-lieu|khac","tom_tat":"2-3 câu tiếng Việt","diem_moi":["điểm mới 1","điểm mới 2","điểm mới 3"],"anh_huong_pmu":"PMU phải làm gì: điều chỉnh TMĐT, HSMT, thiết kế, nghiệm thu...","van_ban_lien_quan":["số hiệu bị thay thế/sửa đổi nếu có"],"link_tham_khao":"","muc_do":"moi|sua_doi|thay_the|huong_dan|het_hieu_luc"}]}
Quy tắc: không bịa số hiệu. Không chắc → items:[]. Tối đa 25 items. tom_tat + anh_huong_pmu viết cho người Ban QLDA hiểu ngay.`;

async function callGemini() {
  if (!API_KEY) return { date: TODAY, khung_co_so: {}, items: [], note: 'missing_api_key' };
  for (const m of ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-2.0-flash-lite']) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${API_KEY}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: PROMPT }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 6000, responseMimeType: 'application/json' } })
      });
      if (!res.ok) { console.log(m, 'HTTP', res.status); continue; }
      const data = await res.json();
      const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      const json = JSON.parse(text.replace(/```json|```/g, '').trim());
      if (json && Array.isArray(json.items)) { json.date = TODAY; console.log(`✅ ${m}: ${json.items.length} VB`); return json; }
    } catch (e) { console.log(m, 'lỗi:', e.message); }
  }
  return { date: TODAY, khung_co_so: {}, items: [], note: 'gemini_failed' };
}

async function main() {
  const r = await callGemini();
  const seen = new Set();
  r.items = (r.items || []).filter(it => {
    const k = (it.so_hieu || '').trim().toLowerCase();
    if (!k || seen.has(k)) return false; seen.add(k); return true;
  });
  const root = process.cwd();
  fs.mkdirSync(path.join(root, 'data', 'updates'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'updates', `daily-${TODAY}.json`), JSON.stringify(r, null, 2), 'utf8');

  // daily-index
  const idxF = path.join(root, 'data', 'daily-index.json');
  let idx = []; try { idx = JSON.parse(fs.readFileSync(idxF, 'utf8')); if (!Array.isArray(idx)) idx = []; } catch {}
  idx = idx.filter(x => x.date !== TODAY);
  idx.push({ date: TODAY, file: `data/updates/daily-${TODAY}.json`, count: r.items.length, updated_at_vn: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) });
  idx.sort((a, b) => a.date.localeCompare(b.date));
  fs.writeFileSync(idxF, JSON.stringify(idx, null, 2), 'utf8');

  // KHUNG CƠ SỞ LUẬT VỮNG CHẮC — cộng dồn, khử trùng theo số hiệu, mới nhất lên đầu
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

  // last run marker
  fs.writeFileSync(path.join(root, 'data', 'last-auto-update.json'), JSON.stringify({ last_run_vn: TODAY + ' 07:00', count_ngay: r.items.length, tong_khung: fw.total }, null, 2));

  // THONG BAO MOI SANG cho GitHub Issue + email
  let md = `# 📚 PMU cập nhật pháp luật XD — ${TODAY} 07:00 VN\n\n`;
  md += `Tổng khung: **${fw.total}** văn bản. Mới hôm nay: **${r.items.length}**.\n`;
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
  console.log(`XONG ${TODAY}: ${r.items.length} mới / tổng khung ${fw.total}.`);
}
main();
