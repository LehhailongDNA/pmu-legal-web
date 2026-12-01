/** PMU — Merge kết quả Gemini 8h vào khung 7h (FULL-AUTO, không fail) */
import fs from 'node:fs';
import path from 'node:path';

function vnToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
const TODAY = vnToday();
const root = process.cwd();
const dropDir = path.join(root, 'docs', 'gemini-8h-drop');
const outDir = path.join(root, 'data', 'updates');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(dropDir, { recursive: true });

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

if (!drops.length) {
  console.log('Không có drop Gemini 8h mới — giữ nguyên khung 7h.');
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
fs.writeFileSync(outFile, JSON.stringify({ date: TODAY, khung_co_so: khung, items: merged, note: 'gemini-8h-intake' }, null, 2), 'utf8');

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
idx.push({ date: `${TODAY}-gemini8h`, file: `data/updates/daily-${TODAY}-gemini8h.json`, count: merged.length, updated_at_vn: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }), nguon: 'gemini-8h' });
idx.sort((a, b) => String(a.date).localeCompare(String(b.date)));
fs.writeFileSync(idxF, JSON.stringify(idx, null, 2), 'utf8');

// last-auto
fs.writeFileSync(path.join(root, 'data', 'last-auto-update.json'), JSON.stringify({ last_run_vn: `${TODAY} 08:00`, count_ngay: merged.length, tong_khung: fw.total, mode: 'gemini-8h + fallback-7h' }, null, 2));

// notify-today.md — nối thêm phần Gemini 8h
let md = '';
try { md = fs.readFileSync(path.join(root, 'data', 'notify-today.md'), 'utf8'); } catch { md = `# 📚 PMU cập nhật pháp luật XD — ${TODAY}\n`; }
if (!md.includes('Gemini 8h')) {
  md += `\n\n---\n## 🤖 Bổ sung Gemini 8h — ${TODAY}\nTổng: **${merged.length}** văn bản từ nhiệm vụ 8h.\n`;
  merged.slice(0, 25).forEach((it, i) => {
    md += `\n### 8h-${i + 1}. ${it.so_hieu} — ${it.ten}\n- Loại: ${it.loai || ''} | Hiệu lực: ${it.ngay_hieu_luc || ''}\n- Tóm tắt: ${it.tom_tat || ''}\n- PMU làm gì: ${it.anh_huong_pmu || ''}\n`;
  });
  fs.writeFileSync(path.join(root, 'data', 'notify-today.md'), md, 'utf8');
}
console.log(`XONG gemini-8h: ${merged.length} mới / tổng khung ${fw.total}.`);
