// Deltarune Player — runs the player's own copy of DELTARUNE in the browser using the
// open-source Butterscotch GameMaker runner (engine/butterscotch.js + .wasm).
// Game files live only in this browser's private storage (OPFS), never on the server.

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ---------------- Settings (per-device conveniences) ----------------
const DEFAULTS = { cover: 0.44, confirm: 'right', controls: 'auto', tv: false, calibrated: false };
const settings = Object.assign({}, DEFAULTS, load('dp-settings', {}));
function load(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
function save() { try { localStorage.setItem('dp-settings', JSON.stringify(settings)); } catch (e) { /* private mode */ } }

// ---------------- Debug log (kept so it can be copied and sent for help) ----------------
const logLines = [];
function log(...a) {
  const line = a.join(' ');
  logLines.push(line); if (logLines.length > 400) logLines.shift();
  console.log(line);
}

function toast(text, ms = 2600) {
  const t = $('#toast'); t.textContent = text; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

// ---------------- Feature checks ----------------
const hasJSPI = typeof WebAssembly !== 'undefined' && 'Suspending' in WebAssembly && 'promising' in WebAssembly;
const hasOPFS = !!(navigator.storage && navigator.storage.getDirectory);

// ---------------- Worker for all storage writes ----------------
const worker = new Worker('import-worker.js', { type: 'module' });
function ask(msg, onProgress) {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') onProgress && onProgress(m);
      else if (m.type === 'done') resolve(m);
      else if (m.type === 'error') reject(new Error(m.message));
    };
    worker.postMessage(msg);
  });
}

async function gameInfo() {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('game');
    const fh = await dir.getFileHandle('.ready.json');
    return JSON.parse(await (await fh.getFile()).text());
  } catch (e) { return null; }
}

// ---------------- Start screen ----------------
function show(id) {
  ['#s-unsupported', '#s-load', '#s-importing', '#s-ready'].forEach((s) => ($(s).hidden = s !== id));
}

async function refreshStart() {
  if (!hasJSPI || !hasOPFS) { show('#s-unsupported'); return; }
  const info = await gameInfo();
  show(info ? '#s-ready' : '#s-load');
  if (info) $('#footNote').textContent = `${info.chapters.length > 1 ? 'Chapters' : 'Chapter'} ${info.chapters.join(', ')} loaded.`;
}

$('#zipInput').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  show('#s-importing');
  try { if (navigator.storage.persist) await navigator.storage.persist(); } catch (err) { /* ignore */ }
  try {
    await ask({ type: 'import-game', file }, (p) => {
      const pct = p.total ? Math.floor((p.done / p.total) * 100) : 0;
      $('#impStage').textContent = p.stage === 'Copying' ? `Copying game files… ${pct}%` : p.stage + '…';
      $('#impBar').style.width = pct + '%';
      $('#impText').textContent = p.file ? p.file.split('/').slice(-2).join('/') : ' ';
    });
    toast('Game loaded');
  } catch (err) {
    alertBox(err.message);
  }
  refreshStart();
});

function alertBox(text) { toast(text, 6000); log('ERROR', text); }

// Overlays
$$('[data-open]').forEach((b) => b.addEventListener('click', () => openOverlay(b.dataset.open)));
$$('[data-close]').forEach((b) => b.addEventListener('click', () => closeOverlays()));
function openOverlay(name) {
  closeOverlays();
  $('#ov-' + name).hidden = false;
  if (name === 'settings') updateSettingsText();
}
function closeOverlays() { $$('.overlay').forEach((o) => (o.hidden = true)); }

async function updateSettingsText() {
  $('#swapBtn').textContent = `Confirm button: ${settings.confirm}`;
  $('#ctrlBtn').textContent = `Controls: ${settings.controls === 'auto' ? 'auto' : settings.controls === 'pad' ? 'controller' : 'touch'}`;
  try {
    const est = await navigator.storage.estimate();
    $('#storageText').textContent = `Using ${(est.usage / 1e9).toFixed(2)} GB on this phone.`;
  } catch (e) { $('#storageText').textContent = ''; }
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'resume') closeOverlays();
  else if (act === 'tv') { settings.tv = !settings.tv; save(); applyLayout(); updateMenuText(); closeOverlays(); if (settings.tv) toast('TV mode on. Double-tap the screen for the menu.'); }
  else if (act === 'swap') { settings.confirm = settings.confirm === 'right' ? 'bottom' : 'right'; save(); updateSettingsText(); }
  else if (act === 'controls') { settings.controls = { auto: 'pad', pad: 'touch', touch: 'auto' }[settings.controls]; save(); updateSettingsText(); applyLayout(); }
  else if (act === 'calibrate') openCalibration();
  else if (act === 'cal-reset') { settings.cover = DEFAULTS.cover; applyCover(); }
  else if (act === 'cal-done') { settings.calibrated = true; save(); closeOverlays(); fitCanvas(); }
  else if (act === 'saves-export') exportSaves();
  else if (act === 'remove') {
    if (!confirm('Remove the game files from this phone? Your saves stay.')) return;
    await ask({ type: 'remove-game' }); closeOverlays(); refreshStart(); toast('Game files removed');
  }
  else if (act === 'quit') quitGame();
  else if (act === 'copy-log') { try { await navigator.clipboard.writeText(logLines.join('\n')); toast('Log copied'); } catch (err) { toast('Could not copy'); } }
});

['#savesInput', '#savesInput2'].forEach((sel) => $(sel).addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (running) { toast('Quit to start first, then import saves.'); return; }
  try { const r = await ask({ type: 'import-saves', file }); toast(`Imported ${r.count} save files`); }
  catch (err) { alertBox(err.message); }
}));

async function exportSaves() {
  try {
    const r = await ask({ type: 'export-saves' });
    if (r.empty) { toast('No saves yet'); return; }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const file = new File([r.data], `deltarune-saves-${stamp}.zip`, { type: 'application/zip' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
  } catch (err) { if (err.name !== 'AbortError') alertBox(err.message); }
}

// ---------------- Layout: game above the FlipPad, touch controls or dark area below ----------------
const canvas = $('#canvas');
let padConnected = false;

function controllerMode() {
  if (settings.controls === 'pad') return true;
  if (settings.controls === 'touch') return false;
  return padConnected;
}
function applyCover() { document.documentElement.style.setProperty('--cover', settings.cover); fitCanvas(); }
function applyLayout() {
  document.body.classList.toggle('pad', controllerMode());
  document.body.classList.toggle('tv', !!settings.tv);
  applyCover();
}
function fitCanvas() {
  const area = $('#gameArea');
  const cs = getComputedStyle(area);
  const w = area.clientWidth;
  const h = area.clientHeight - parseFloat(cs.paddingTop || 0);
  const gw = canvas.width || 640, gh = canvas.height || 480;
  const scale = Math.min(w / gw, h / gh);
  canvas.style.width = Math.floor(gw * scale) + 'px';
  canvas.style.height = Math.floor(gh * scale) + 'px';
  // Scaling down: smooth looks better. Scaling up: keep the pixels sharp.
  canvas.style.imageRendering = scale < 1 ? 'auto' : 'pixelated';
}
window.addEventListener('resize', fitCanvas);
new MutationObserver(fitCanvas).observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });

function updateMenuText() { $('#tvBtn').textContent = `TV mode: ${settings.tv ? 'on' : 'off'}`; }

// Calibration: drag the line to the FlipPad's top edge
function openCalibration() {
  closeOverlays(); $('#ov-calibrate').hidden = false;
  const ov = $('#ov-calibrate');
  const move = (e) => {
    if (e.target.closest('.cal-buttons')) return;
    const y = e.clientY;
    settings.cover = Math.min(0.7, Math.max(0, 1 - y / window.innerHeight));
    applyCover();
  };
  ov.onpointerdown = (e) => { if (e.target.closest('.cal-buttons')) return; move(e); ov.setPointerCapture(e.pointerId); ov.onpointermove = move; };
  ov.onpointerup = () => { ov.onpointermove = null; save(); };
}

// ---------------- Input → GameMaker key codes ----------------
const VK = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, Z: 90, X: 88, C: 67, ENTER: 13, SHIFT: 16, CTRL: 17 };
const held = new Map();           // key code -> number of sources holding it
let Module = null, running = false;

function press(code) {
  const n = (held.get(code) || 0) + 1; held.set(code, n);
  if (n === 1 && Module && running) Module._onKeyDown(code);
}
function release(code) {
  const n = (held.get(code) || 0) - 1;
  if (n <= 0) { held.delete(code); if (Module && running) Module._onKeyUp(code); }
  else held.set(code, n);
}
function releaseAll() { for (const code of held.keys()) Module && Module._onKeyUp(code); held.clear(); }

// Physical keyboard (useful on a Mac, or a Bluetooth keyboard)
const KB = { ArrowLeft: VK.LEFT, ArrowUp: VK.UP, ArrowRight: VK.RIGHT, ArrowDown: VK.DOWN, z: VK.Z, Z: VK.Z, x: VK.X, X: VK.X, c: VK.C, C: VK.C, Enter: VK.ENTER, Shift: VK.SHIFT, Control: VK.CTRL };
const kbDown = new Set();
window.addEventListener('keydown', (e) => {
  if (!running || !(e.key in KB)) return; e.preventDefault();
  if (kbDown.has(e.key)) return; kbDown.add(e.key); press(KB[e.key]);
});
window.addEventListener('keyup', (e) => {
  if (!kbDown.has(e.key)) return; kbDown.delete(e.key); release(KB[e.key]);
});

// Touch D-pad: one finger anywhere on the pad, diagonals allowed
const dpad = $('#dpad');
let dpadDirs = new Set(), dpadPointer = null;
function setDpad(dirs) {
  for (const d of dpadDirs) if (!dirs.has(d)) release(VK[d]);
  for (const d of dirs) if (!dpadDirs.has(d)) press(VK[d]);
  dpadDirs = dirs;
  $$('#dpad .d').forEach((el) => el.classList.toggle('on', dirs.has(el.classList[1].toUpperCase())));
}
function dpadFrom(e) {
  const r = dpad.getBoundingClientRect();
  const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
  const dirs = new Set();
  if (Math.hypot(dx, dy) < r.width * 0.12) return dirs;
  const ang = Math.atan2(dy, dx) * 180 / Math.PI; // -180..180, 0 = right
  if (ang > -67.5 && ang < 67.5) dirs.add('RIGHT');
  if (ang > 112.5 || ang < -112.5) dirs.add('LEFT');
  if (ang > 22.5 && ang < 157.5) dirs.add('DOWN');
  if (ang < -22.5 && ang > -157.5) dirs.add('UP');
  return dirs;
}
dpad.addEventListener('pointerdown', (e) => { dpadPointer = e.pointerId; dpad.setPointerCapture(e.pointerId); setDpad(dpadFrom(e)); e.preventDefault(); });
dpad.addEventListener('pointermove', (e) => { if (e.pointerId === dpadPointer) setDpad(dpadFrom(e)); });
['pointerup', 'pointercancel'].forEach((t) => dpad.addEventListener(t, (e) => { if (e.pointerId === dpadPointer) { dpadPointer = null; setDpad(new Set()); } }));

// Touch face buttons
$$('.face').forEach((btn) => {
  const code = VK[btn.dataset.key];
  let ptr = null;
  btn.addEventListener('pointerdown', (e) => { ptr = e.pointerId; btn.setPointerCapture(e.pointerId); btn.classList.add('on'); press(code); e.preventDefault(); });
  const up = (e) => { if (e.pointerId !== ptr) return; ptr = null; btn.classList.remove('on'); release(code); };
  btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up);
});

// Controllers (8BitDo FlipPad or any standard gamepad)
window.addEventListener('gamepadconnected', (e) => {
  log('Controller connected:', e.gamepad.id);
  padConnected = true; applyLayout();
  if (running && !settings.calibrated) { toast('Controller found. Set where it covers the screen.'); setTimeout(openCalibration, 600); }
});
window.addEventListener('gamepaddisconnected', () => {
  padConnected = [...navigator.getGamepads()].some(Boolean); applyLayout();
});

let padPrev = new Map();   // virtual key code -> pressed
let startHeldAt = 0, startUsedForMenu = false;
function pollPads() {
  requestAnimationFrame(pollPads);
  if (!running) return;
  const now = new Map();
  const set = (code, on) => { if (on) now.set(code, true); };
  let startDown = false;
  for (const gp of navigator.getGamepads()) {
    if (!gp) continue;
    if (!padConnected) { padConnected = true; applyLayout(); }
    const b = (i) => !!(gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.5));
    const confirm = settings.confirm === 'right' ? 1 : 0;
    const cancel = settings.confirm === 'right' ? 0 : 1;
    set(VK.Z, b(confirm));
    set(VK.X, b(cancel) || b(4) || b(6));      // left back buttons also cancel (hold to run)
    set(VK.C, b(2) || b(3) || b(5) || b(7));   // X/Y and right back buttons open the game menu
    set(VK.UP, b(12) || gp.axes[1] < -0.5);
    set(VK.DOWN, b(13) || gp.axes[1] > 0.5);
    set(VK.LEFT, b(14) || gp.axes[0] < -0.5);
    set(VK.RIGHT, b(15) || gp.axes[0] > 0.5);
    if (b(9)) startDown = true;
  }
  // Start: tap = Enter, hold for 1 second = this app's menu
  const t = performance.now();
  if (startDown) {
    if (!startHeldAt) startHeldAt = t;
    if (!startUsedForMenu && t - startHeldAt > 1000) { startUsedForMenu = true; openGameMenu(); }
  } else if (startHeldAt) {
    if (!startUsedForMenu) { press(VK.ENTER); setTimeout(() => release(VK.ENTER), 80); }
    startHeldAt = 0; startUsedForMenu = false;
  }
  for (const code of [VK.Z, VK.X, VK.C, VK.UP, VK.DOWN, VK.LEFT, VK.RIGHT]) {
    const was = !!padPrev.get(code), is = !!now.get(code);
    if (is && !was) press(code); else if (!is && was) release(code);
  }
  padPrev = now;
}
requestAnimationFrame(pollPads);

// ---------------- In-game menu ----------------
function openGameMenu() { updateMenuText(); closeOverlays(); $('#ov-menu').hidden = false; releaseAll(); padPrev = new Map(); }
$('#menuBtn').addEventListener('click', openGameMenu);
// TV mode hides the menu button: double-tap anywhere to get the menu
let lastTap = 0;
$('#game').addEventListener('pointerup', (e) => {
  if (!settings.tv || e.target.closest('#padArea')) return;
  const t = performance.now();
  if (t - lastTap < 350) openGameMenu();
  lastTap = t;
});

// ---------------- Audio on iPhone ----------------
// Play through the silent switch, and wake the audio up on the first touch.
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* older iOS */ }
const audioContexts = [];
const NativeAC = window.AudioContext || window.webkitAudioContext;
if (NativeAC) {
  const Patched = class extends NativeAC { constructor(...a) { super(...a); audioContexts.push(this); } };
  window.AudioContext = Patched; window.webkitAudioContext = Patched;
}
function resumeAudio() { for (const c of audioContexts) if (c.state !== 'running') c.resume().catch(() => {}); }
['pointerdown', 'pointerup', 'keydown', 'touchend'].forEach((t) => document.addEventListener(t, resumeAudio, true));

// ---------------- Running the game ----------------
let wakeLock = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* not available */ } }
document.addEventListener('visibilitychange', () => { if (running && document.visibilityState === 'visible') keepAwake(); });

$('#playBtn').addEventListener('click', startGame);

async function startGame() {
  $('#start').hidden = true; $('#game').hidden = false; $('#loading').hidden = false;
  $('#loadText').textContent = 'Starting…';
  applyLayout(); keepAwake(); resumeAudio();
  try {
    const createModule = (await import('./engine/butterscotch.mjs')).default;
    Module = await createModule({
      canvas,
      print: (t) => log(t),
      printErr: (t) => log(t),
      locateFile: (p) => 'engine/' + p,
      onAbort: (what) => fail('The game stopped: ' + what),
    });
    log('Engine loaded');
    if ((await Module._mountOpfs()) !== 0) throw new Error("Couldn't open the game files on this phone.");
    const args = ['/butterscotch/game/data.win', '--save-folder', '/butterscotch/saves', '--lazy-textures', '--lazy-audio'];
    const ptrs = args.map((a) => Module.stringToNewUTF8(a));
    const argv = Module._malloc(4 * args.length);
    ptrs.forEach((p, i) => Module.setValue(argv + 4 * i, p, 'i32'));
    running = true;
    $('#loading').hidden = true;
    fitCanvas();
    if (controllerMode() && !settings.calibrated) setTimeout(openCalibration, 800);
    const code = await Module._startRunner(args.length, argv);
    log('Runner finished with code', code);
    running = false;
    location.reload();
  } catch (err) {
    fail(err && err.message ? err.message : String(err));
  }
}

function fail(text) {
  running = false;
  log('FATAL', text);
  $('#loading').hidden = false;
  $('#loadText').innerHTML = '';
  const p = document.createElement('div');
  p.style.cssText = 'display:flex;flex-direction:column;gap:12px;max-width:340px;padding:16px;text-align:center';
  p.innerHTML = `<p style="margin:0">Something went wrong.</p><p class="small dim" style="word-break:break-word">${escapeHtml(text)}</p>`;
  const copy = document.createElement('button'); copy.className = 'btn'; copy.textContent = 'Copy log'; copy.dataset.act = 'copy-log';
  const back = document.createElement('button'); back.className = 'btn'; back.textContent = 'Back'; back.onclick = () => location.reload();
  p.append(copy, back); $('#loadText').append(p);
}
function escapeHtml(s) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function quitGame() {
  closeOverlays();
  if (!running) { location.reload(); return; }
  $('#loading').hidden = false; $('#loadText').textContent = 'Quitting…';
  try { Module._requestRunnerExit(); } catch (e) { /* ignore */ }
  setTimeout(() => location.reload(), 2500);
}

// Offline support for the app itself (game files are already on the phone)
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

refreshStart();
