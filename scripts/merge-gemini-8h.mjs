#!/usr/bin/env node
/**
 * merge-gemini-8h.mjs — Gop intake Gemini 8h/15h AN TOAN, CHONG GHI DE ban full.
 * Nguyen tac:
 *  1. Ban full = file trong data/library/*.json co isFull==true hoac content > 20k ky tu hoac co fullText.
 *     -> KHONG BAO GIO ghi de content/fullText, chi merge metadata (title, soHieu, ngayBanHanh...).
 *  2. Intake nam o data/intake/*.json. Moi lan quet chi them moi hoac cap nhat truong thieu.
 *  3. Co backup + log ro rang.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const LIB_DIR = path.join(ROOT, 'data', 'library');
const INTAKE_DIR = path.join(ROOT, 'data', 'intake');
const LOG_DIR = path.join(ROOT, 'data', 'logs');

for (const d of [LIB_DIR, INTAKE_DIR, LOG_DIR]) fs.mkdirSync(d, { recursive: true });

const sha = (s) => crypto.createHash('sha256').update(s ?? '').digest('hex').slice(0, 12);
const isFullDoc = (doc) => {
  if (!doc) return false;
  if (doc.isFull === true || doc.full === true) return true;
  const txt = doc.fullText || doc.content || '';
  return typeof txt === 'string' && txt.length >= 20000;
};

function loadJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { console.warn(`[WARN] khong doc duoc ${p}: ${e.message}`); return null; }
}

const libFiles = fs.readdirSync(LIB_DIR).filter(f => f.endsWith('.json'));
const intakeFiles = fs.readdirSync(INTAKE_DIR).filter(f => f.endsWith('.json'));

console.log(`[INFO] Library: ${libFiles.length} file | Intake: ${intakeFiles.length} file`);
console.log(`[INFO] Quet luc: ${new Date().toISOString()} (8h/15h VN = 1h/8h UTC)`);

const lib = new Map();
for (const f of libFiles) {
  const doc = loadJson(path.join(LIB_DIR, f));
  if (doc?.id || doc?.soHieu) lib.set(doc.id || doc.soHieu, { file: f, doc });
}

let added = 0, kept = 0, metaMerged = 0, skipped = 0;
const logLines = [];

for (const f of intakeFiles) {
  const inc = loadJson(path.join(INTAKE_DIR, f));
  if (!inc) { skipped++; continue; }
  const key = inc.id || inc.soHieu || path.basename(f, '.json');
  const exist = lib.get(key);

  if (!exist) {
    // Tai lieu moi -> them thang, danh dau nguon intake
    const out = { ...inc, id: key, source: inc.source || 'gemini-8h-intake', updatedAt: new Date().toISOString() };
    fs.writeFileSync(path.join(LIB_DIR, `${key}.json`), JSON.stringify(out, null, 2), 'utf8');
    lib.set(key, { file: `${key}.json`, doc: out });
    added++;
    logLines.push(`+ ADD ${key}`);
    continue;
  }

  // Da ton tai -> kiem tra full
  if (isFullDoc(exist.doc)) {
    // CHI merge metadata thieu, giu nguyen fullText/content
    const merged = { ...exist.doc };
    let changed = false;
    for (const k of ['title', 'ten', 'soHieu', 'ngayBanHanh', 'ngayHieuLuc', 'loaiVanBan', 'linhVuc', 'tags']) {
      if ((merged[k] == null || merged[k] === '') && inc[k]) { merged[k] = inc[k]; changed = true; }
    }
    merged.lastIntakeAt = new Date().toISOString();
    merged.lastIntakeHash = sha(JSON.stringify(inc));
    if (changed) {
      fs.writeFileSync(path.join(LIB_DIR, exist.file), JSON.stringify(merged, null, 2), 'utf8');
      metaMerged++;
      logLines.push(`~ META ${key} (giu full ${sha(merged.fullText || merged.content)})`);
    } else {
      kept++;
      logLines.push(`= KEEP FULL ${key} (khong ghi de)`);
    }
  } else {
    // Chua full -> cho phep bo sung content neu intake dai hon, nhung backup truoc
    const oldLen = (exist.doc.content || exist.doc.fullText || '').length;
    const newLen = (inc.content || inc.fullText || '').length;
    if (newLen > oldLen && newLen > 0) {
      const bak = path.join(LOG_DIR, `${key}.bak.${Date.now()}.json`);
      fs.writeFileSync(bak, JSON.stringify(exist.doc, null, 2), 'utf8');
      const merged = { ...exist.doc, ...inc, id: key, updatedAt: new Date().toISOString(), restoredFromBackup: bak };
      fs.writeFileSync(path.join(LIB_DIR, exist.file), JSON.stringify(merged, null, 2), 'utf8');
      metaMerged++;
      logLines.push(`↑ UPGRADE ${key} ${oldLen} -> ${newLen} (backup truoc)`);
    } else {
      kept++;
      logLines.push(`= KEEP ${key} (intake ngan hon, bo qua)`);
    }
  }
}

// Ghi log
const summary = `INTAKE ${new Date().toISOString()} | add=${added} keepFull=${kept} meta=${metaMerged} skip=${skipped}`;
console.log('[DONE] ' + summary);
logLines.forEach(l => console.log('  ' + l));
fs.appendFileSync(path.join(LOG_DIR, 'merge-8h.log'), summary + '\n' + logLines.join('\n') + '\n---\n', 'utf8');
