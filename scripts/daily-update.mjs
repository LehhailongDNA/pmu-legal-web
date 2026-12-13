#!/usr/bin/env node
/**
 * daily-update.mjs — Quet cap nhat luat hang ngay (8h30 & 15h30 VN), KHONG pha ban full Dot 1.
 * Dot 1 bao ve: 02/2022/QH15, 07/2025/QH15, 09/2026/QH15 (placeholder), 44/2025/QH15
 *  -> cac ID nay luon isFull=true, script tu dong bo qua ghi de.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const LIB_DIR = path.join(ROOT, 'data', 'library');
const LOG_DIR = path.join(ROOT, 'data', 'logs');
fs.mkdirSync(LIB_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

// Danh sach bao ve Dot 1 — them bien the soHieu de nhan dien
const PROTECTED = [
  '02/2022', '07/2025', '09/2026', '44/2025',
  '02-2022', '07-2025', '09-2026', '44-2025',
];
const isProtected = (doc) => {
  const s = `${doc?.id ?? ''} ${doc?.soHieu ?? ''} ${doc?.soHieuFull ?? ''}`;
  return PROTECTED.some(p => s.includes(p));
};

console.log(`[INFO] Daily update ${new Date().toISOString()}`);

// Dam bao 4 ho so Dot 1 ton tai dang placeholder full (neu chua co thi tao khung, khong ghi de neu co)
const DOT1 = [
  { id: '02-2022-QH15', soHieu: '02/2022/QH15', title: 'Luat Xay dung (sua doi bo sung) — Dot 1' },
  { id: '07-2025-QH15', soHieu: '07/2025/QH15', title: 'Luat — Dot 1' },
  { id: '09-2026-QH15', soHieu: '09/2026/QH15', title: 'Luat — Dot 1' },
  { id: '44-2025-QH15', soHieu: '44/2025/QH15', title: 'Luat — Dot 1' },
];
for (const seed of DOT1) {
  const p = path.join(LIB_DIR, `${seed.id}.json`);
  if (!fs.existsSync(p)) {
    fs.writeFileSync(p, JSON.stringify({
      ...seed, isFull: true, protected: true, dot: 1,
      note: 'Khung bao ve Dot 1 — paste fullText tu file goc, script se khong bao gio ghi de',
      content: '', fullText: '', updatedAt: new Date().toISOString(),
    }, null, 2), 'utf8');
    console.log(`  + tao khung bao ve ${seed.id}`);
  } else {
    const cur = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!cur.isFull) {
      cur.isFull = true; cur.protected = true;
      fs.writeFileSync(p, JSON.stringify(cur, null, 2), 'utf8');
      console.log(`  ~ danh dau protected ${seed.id}`);
    } else {
      console.log(`  = giu nguyen ban full ${seed.id} (${(cur.fullText || cur.content || '').length} ky tu)`);
    }
  }
}

// Quet thu muc library: bao cao trang thai, khong sua content
const files = fs.readdirSync(LIB_DIR).filter(f => f.endsWith('.json'));
let full = 0, partial = 0;
for (const f of files) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(LIB_DIR, f), 'utf8'));
    const len = (d.fullText || d.content || '').length;
    if (d.isFull || len >= 20000 || isProtected(d)) full++; else partial++;
  } catch { /* bo qua */ }
}
const summary = `DAILY ${new Date().toISOString()} | total=${files.length} full/protected=${full} partial=${partial}`;
console.log('[DONE] ' + summary);
fs.appendFileSync(path.join(LOG_DIR, 'daily.log'), summary + '\n', 'utf8');
