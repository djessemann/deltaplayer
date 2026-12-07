// Runs off the main thread. Owns every write to the browser's private storage (OPFS),
// because Safari only allows fast synchronous file writes inside a worker.
//
// Messages in:
//   {type:'import-game', file}   unzip the player's own DELTARUNE zip into OPFS /game
//   {type:'import-saves', file}  unzip a saves zip into OPFS /saves
//   {type:'export-saves'}        zip OPFS /saves and send it back
//   {type:'remove-game'}         delete OPFS /game
// Messages out: {type:'progress', ...} {type:'done', ...} {type:'error', message}

import { Inflate, zipSync } from './vendor/fflate.js';

const GAME_DIR = 'game';
const SAVE_DIR = 'saves';
const READY_FILE = '.ready.json';

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'import-game') await importGame(msg.file);
    else if (msg.type === 'import-saves') await importSaves(msg.file);
    else if (msg.type === 'export-saves') await exportSaves();
    else if (msg.type === 'remove-game') await removeDir(GAME_DIR, true);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};

// ---------- ZIP central directory reader (random access, no full load) ----------

async function readSlice(file, start, end) {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

function u16(b, o) { return b[o] | (b[o + 1] << 8); }
function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function u64(b, o) { return u32(b, o) + u32(b, o + 4) * 4294967296; }

async function listZip(file) {
  const tailLen = Math.min(file.size, 65557 + 20);
  const tail = await readSlice(file, file.size - tailLen, file.size);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('That file is not a zip.');
  let count = u16(tail, eocd + 10);
  let cdSize = u32(tail, eocd + 12);
  let cdOffset = u32(tail, eocd + 16);
  // ZIP64
  if (cdOffset === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc >= 0 && u32(tail, loc) === 0x07064b50) {
      const z64Off = u64(tail, loc + 8);
      const z = await readSlice(file, z64Off, z64Off + 56);
      count = u64(z, 32); cdSize = u64(z, 40); cdOffset = u64(z, 48);
    }
  }
  const cd = await readSlice(file, cdOffset, cdOffset + cdSize);
  const dec = new TextDecoder();
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (u32(cd, p) !== 0x02014b50) throw new Error('The zip looks damaged.');
    const method = u16(cd, p + 10);
    let csize = u32(cd, p + 20), usize = u32(cd, p + 24);
    const nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32);
    let lho = u32(cd, p + 42);
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
    // ZIP64 extra field
    let x = p + 46 + nlen; const xend = x + xlen;
    while (x + 4 <= xend) {
      const id = u16(cd, x), sz = u16(cd, x + 2);
      if (id === 0x0001) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = u64(cd, q); q += 8; }
        if (csize === 0xffffffff) { csize = u64(cd, q); q += 8; }
        if (lho === 0xffffffff) { lho = u64(cd, q); q += 8; }
      }
      x += 4 + sz;
    }
    entries.push({ name, method, csize, usize, lho });
    p += 46 + nlen + xlen + clen;
  }
  return entries;
}

async function dataStart(file, entry) {
  const h = await readSlice(file, entry.lho, entry.lho + 30);
  if (u32(h, 0) !== 0x04034b50) throw new Error('The zip looks damaged.');
  return entry.lho + 30 + u16(h, 26) + u16(h, 28);
}

// ---------- Map the player's files to the layout the engine expects ----------
// Works with the Mac app (DELTARUNE.app/Contents/Resources/...) or the Windows/Steam folder.
// Mac files are renamed to the Windows names: game.ios -> data.win, chapterN_mac -> chapterN_windows.

function isJunk(name) {
  const base = name.split('/').pop();
  return name.includes('__MACOSX/') || base.startsWith('._') || base === '.DS_Store' || base === 'Thumbs.db';
}

function planLayout(entries) {
  const files = entries.filter(en => !en.name.endsWith('/') && !isJunk(en.name));
  const mac = files.find(en => /(^|\/)Contents\/Resources\/game\.ios$/.test(en.name));
  let prefix, kind;
  if (mac) {
    kind = 'mac';
    prefix = mac.name.slice(0, mac.name.length - 'game.ios'.length);
  } else {
    // Windows / Steam: the shallowest data.win that sits next to chapter folders
    const wins = files.filter(en => en.name.split('/').pop() === 'data.win')
      .sort((a, b) => a.name.split('/').length - b.name.split('/').length);
    if (!wins.length) throw new Error("Couldn't find Deltarune in that zip. Zip the whole DELTARUNE folder or app and try again.");
    kind = 'windows';
    prefix = wins[0].name.slice(0, wins[0].name.length - 'data.win'.length);
  }
  const plan = [];
  for (const en of files) {
    if (!en.name.startsWith(prefix)) continue;
    let rel = en.name.slice(prefix.length);
    if (kind === 'mac') {
      if (/^(English\.lproj|[A-Za-z]+\.lproj)\//.test(rel) || rel === 'icon.icns' || rel === '.clang-format') continue;
      rel = rel.replace(/^chapter(\d+)_mac\//, 'chapter$1_windows/');
      rel = rel.replace(/(^|\/)game\.ios$/, '$1data.win');
    } else {
      if (/\.(exe|dll)$/i.test(rel)) continue;
    }
    plan.push({ entry: en, rel });
  }
  if (!plan.some(p => p.rel === 'data.win')) throw new Error("Couldn't find the chapter select file (data.win / game.ios).");
  if (!plan.some(p => /^chapter1_windows\/data\.win$/.test(p.rel))) throw new Error("Couldn't find Chapter 1 in that zip.");
  return { kind, plan };
}

// ---------- OPFS helpers ----------

async function getDir(path, create) {
  let dir = await navigator.storage.getDirectory();
  for (const part of path.split('/').filter(Boolean)) {
    dir = await dir.getDirectoryHandle(part, { create });
  }
  return dir;
}

async function removeDir(name, notify) {
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry(name, { recursive: true }); } catch (e) { /* not there */ }
  if (notify) self.postMessage({ type: 'done', what: 'remove-game' });
}

async function openWrite(baseDir, rel) {
  const parts = rel.split('/');
  const fname = parts.pop();
  let dir = baseDir;
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
  const fh = await dir.getFileHandle(fname, { create: true });
  const ah = await fh.createSyncAccessHandle();
  ah.truncate(0);
  return ah;
}

// ---------- Import the game ----------

async function importGame(file) {
  self.postMessage({ type: 'progress', stage: 'Reading zip', done: 0, total: 1 });
  const entries = await listZip(file);
  const { kind, plan } = planLayout(entries);
  const totalBytes = plan.reduce((s, p) => s + p.entry.usize, 0);

  // Check there is room before starting
  if (navigator.storage.estimate) {
    const est = await navigator.storage.estimate();
    if (est.quota && est.quota - (est.usage || 0) < totalBytes * 1.05) {
      throw new Error(`Not enough space on your phone. Deltarune needs ${(totalBytes / 1e9).toFixed(1)} GB free.`);
    }
  }

  await removeDir(GAME_DIR, false);
  const gameDir = await getDir(GAME_DIR, true);
  let written = 0;
  const CHUNK = 4 * 1024 * 1024;

  for (let i = 0; i < plan.length; i++) {
    const { entry, rel } = plan[i];
    const start = await dataStart(file, entry);
    const ah = await openWrite(gameDir, rel);
    let pos = 0;
    try {
      if (entry.method === 0) {
        for (let off = 0; off < entry.csize; off += CHUNK) {
          const buf = await readSlice(file, start + off, start + Math.min(entry.csize, off + CHUNK));
          ah.write(buf, { at: pos }); pos += buf.length;
          written += buf.length;
          report(written, totalBytes, rel);
        }
      } else if (entry.method === 8) {
        const inf = new Inflate((chunk) => { ah.write(chunk, { at: pos }); pos += chunk.length; written += chunk.length; });
        for (let off = 0; off < entry.csize; off += CHUNK) {
          const end = Math.min(entry.csize, off + CHUNK);
          const buf = await readSlice(file, start + off, start + end);
          inf.push(buf, end === entry.csize);
          report(written, totalBytes, rel);
        }
      } else {
        throw new Error(`Unsupported zip compression in ${rel}. Re-zip with Finder's Compress.`);
      }
      ah.flush();
    } finally {
      ah.close();
    }
    if (pos !== entry.usize) throw new Error(`${rel} came out the wrong size. The zip may be damaged.`);
  }

  // Marker that says the import finished completely
  const chapters = [...new Set(plan.map(p => (p.rel.match(/^chapter(\d+)_windows\//) || [])[1]).filter(Boolean))].sort();
  const info = { kind, files: plan.length, bytes: totalBytes, chapters, importedAt: Date.now() };
  const ah = await openWrite(gameDir, READY_FILE);
  ah.write(new TextEncoder().encode(JSON.stringify(info)), { at: 0 }); ah.flush(); ah.close();
  self.postMessage({ type: 'done', what: 'import-game', info });
}

let lastReport = 0;
function report(done, total, rel) {
  const now = Date.now();
  if (now - lastReport < 150 && done < total) return;
  lastReport = now;
  self.postMessage({ type: 'progress', stage: 'Copying', done, total, file: rel });
}

// ---------- Saves ----------

async function walk(dir, prefix, out) {
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind === 'directory') await walk(handle, prefix + name + '/', out);
    else out.push({ path: prefix + name, handle });
  }
}

async function exportSaves() {
  const out = [];
  try { await walk(await getDir(SAVE_DIR, false), '', out); } catch (e) { /* no saves yet */ }
  if (!out.length) { self.postMessage({ type: 'done', what: 'export-saves', empty: true }); return; }
  const files = {};
  for (const f of out) files[f.path] = new Uint8Array(await (await f.handle.getFile()).arrayBuffer());
  const zipped = zipSync(files, { level: 6 });
  self.postMessage({ type: 'done', what: 'export-saves', data: zipped, count: out.length }, [zipped.buffer]);
}

async function importSaves(file) {
  const entries = await listZip(file);
  const files = entries.filter(en => !en.name.endsWith('/') && !isJunk(en.name));
  if (!files.length) throw new Error('That zip has no save files in it.');
  const saveDir = await getDir(SAVE_DIR, true);
  // If every file sits inside the same top folder (a re-zipped folder), drop that folder
  const firsts = new Set(files.map(en => en.name.split('/').length > 1 ? en.name.split('/')[0] : ''));
  const strip = firsts.size === 1 && !firsts.has('') ? [...firsts][0] + '/' : '';
  for (const en of files) {
    const start = await dataStart(file, en);
    const raw = await readSlice(file, start, start + en.csize);
    let data;
    if (en.method === 0) data = raw;
    else if (en.method === 8) {
      const parts = []; let n = 0;
      const inf = new Inflate((c) => { parts.push(c); n += c.length; });
      inf.push(raw, true);
      data = new Uint8Array(n); let o = 0; for (const c of parts) { data.set(c, o); o += c.length; }
    } else throw new Error('Unsupported zip compression.');
    const name = en.name.slice(strip.length);
    const ah = await openWrite(saveDir, name);
    ah.write(data, { at: 0 }); ah.flush(); ah.close();
  }
  self.postMessage({ type: 'done', what: 'import-saves', count: files.length });
}
