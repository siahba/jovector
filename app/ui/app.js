'use strict';
/* JoVector 1.0 — UI */
const T = window.__TAURI__;
const invoke = T ? T.core.invoke : (window.__mockInvoke || (() => Promise.reject('No engine')));
const $ = (id) => document.getElementById(id);
const VERSION = '1.0.0';
const DEFAULTS = { colors: 3, detail: 72, noise: 4, smoothing: 35 };
const ICON = {
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M10.7 5.1A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-1.7 2.4"/><path d="M6.6 6.6A16 16 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/>',
  alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"/>',
  dl: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
};
const ic = (n, st = '') => `<svg class="i" viewBox="0 0 24 24" style="${st}">${ICON[n]}</svg>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const S = { docs: [], active: null, library: false, view: 'vector', bg: 'checker', split: 0.5 };
const doc = () => S.docs.find((d) => d.id === S.active) || null;

/* ---------- window controls ---------- */
const appWin = T && T.window && T.window.getCurrentWindow ? T.window.getCurrentWindow() : null;
$('wMin').onclick = () => appWin && appWin.minimize();
$('wMax').onclick = () => appWin && appWin.toggleMaximize();
$('wClose').onclick = () => appWin && appWin.close();

/* ---------- dialogs ---------- */
async function dlgOpen(opts) {
  if (T && T.dialog && T.dialog.open) return T.dialog.open(opts);
  if (T) return invoke('plugin:dialog|open', { options: opts });
  return null;
}
async function dlgSave(opts) {
  if (T && T.dialog && T.dialog.save) return T.dialog.save(opts);
  if (T) return invoke('plugin:dialog|save', { options: opts });
  return null;
}
const IMG_FILTER = [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }];

/* ---------- toasts & notices ---------- */
function toast(msg, kind = 'ok') {
  const t = document.createElement('div');
  t.className = 'toast glass';
  t.innerHTML = (kind === 'ok' ? ic('check') : ic('alert', 'color:var(--bad)')) + `<span>${esc(msg)}</span>`;
  document.body.appendChild(t);
  setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; }, 2200);
  setTimeout(() => t.remove(), 2600);
}

/* ---------- opening files ---------- */
async function openPaths(paths) {
  for (const p of paths) {
    try { addDoc(await invoke('open_path', { path: p })); }
    catch (e) { toast(`Couldn't open ${p.split(/[\\/]/).pop()}. Use PNG, JPG or WEBP.`, 'err'); }
  }
}
async function openBlob(blob, name) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  try { addDoc(await invoke('open_bytes', { name, b64: btoa(bin) })); }
  catch (e) { toast(String(e), 'err'); }
}
async function browse() {
  const r = await dlgOpen({ multiple: true, filters: IMG_FILTER, title: 'Choose images to trace' });
  if (!r) return;
  openPaths(Array.isArray(r) ? r : [r]);
}
$('bBrowse').onclick = browse;
$('bPaste').onclick = async () => {
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find((t) => t.startsWith('image/'));
      if (type) { await openBlob(await it.getType(type), 'Pasted image.png'); return; }
    }
    toast('No image on the clipboard.', 'err');
  } catch (e) { toast('Press Ctrl+V to paste an image.', 'err'); }
};
document.addEventListener('paste', (e) => {
  if (e.target && e.target.tagName === 'INPUT') return;
  const items = [...(e.clipboardData ? e.clipboardData.items : [])];
  const it = items.find((i) => i.type.startsWith('image/'));
  if (it) { e.preventDefault(); openBlob(it.getAsFile(), 'Pasted image.png'); }
});

/* ---------- drag & drop (Tauri gives real file paths) ---------- */
function showDropOverlay(n) {
  let ov = $('dropOv');
  if (!ov) { ov = document.createElement('div'); ov.id = 'dropOv'; ov.className = 'dropov'; document.body.appendChild(ov); }
  ov.innerHTML = `<div class="drop" style="margin:0;height:auto;border:none;background:none"><div class="big">${ic('plus')}</div></div><h2>Drop to trace ${n > 1 ? n + ' images' : 'this image'}</h2><div class="sub">${n > 1 ? 'Each opens in its own tab with your current settings' : 'It opens in a new tab'}</div>`;
}
const hideDropOverlay = () => { const ov = $('dropOv'); if (ov) ov.remove(); };
(async () => {
  if (!T) return;
  const IMG = /\.(png|jpe?g|webp|bmp|gif)$/i;
  const handler = (ev) => {
    const p = ev.payload || {};
    const type = p.type || '';
    if (type === 'enter' || type === 'over') { if (type === 'enter') showDropOverlay((p.paths || []).filter((x) => IMG.test(x)).length || 1); }
    else if (type === 'drop') { hideDropOverlay(); const paths = (p.paths || []).filter((x) => IMG.test(x)); if (paths.length) openPaths(paths); else toast('Use PNG, JPG or WEBP files.', 'err'); }
    else hideDropOverlay();
  };
  try {
    const wv = T.webviewWindow && T.webviewWindow.getCurrentWebviewWindow ? T.webviewWindow.getCurrentWebviewWindow()
      : (T.webview && T.webview.getCurrentWebview ? T.webview.getCurrentWebview() : null);
    if (wv && wv.onDragDropEvent) await wv.onDragDropEvent(handler);
  } catch (e) { console.warn(e); }
})();

/* ---------- documents ---------- */
function addDoc(info) {
  const d = {
    ...info, params: { ...DEFAULTS }, trace: null, hidden: new Set(), bgHidden: true, sel: -1,
    zoom: 1, px: 0, py: 0, fitted: false, busy: false, want: null, seq: 0, fullMs: null, recentSaved: false,
    held: info.photo,
  };
  S.docs.push(d);
  S.active = d.id; S.library = false;
  renderAll();
  requestAnimationFrame(() => fit());
  if (!d.held) { requestTrace(d, false); requestTrace(d, true); }
}
async function closeDoc(id) {
  const i = S.docs.findIndex((d) => d.id === id);
  if (i < 0) return;
  S.docs.splice(i, 1);
  invoke('close_doc', { id }).catch(() => {});
  if (S.active === id) S.active = S.docs.length ? S.docs[Math.min(i, S.docs.length - 1)].id : null;
  renderAll();
}

/* ---------- tracing (latest-wins queue: proxy while dragging, full-res on release) ---------- */
function requestTrace(d, full) {
  d.want = { full, params: { ...d.params } };
  pump(d);
}
async function pump(d) {
  if (d.busy || !d.want) return;
  const job = d.want; d.want = null; d.busy = true;
  const isActive = () => d.id === S.active;
  if (job.full) setTimeout(() => { if (d.busy && d.curFull && isActive()) showProgress(true); }, 160);
  d.curFull = job.full;
  if (isActive()) setLive(true);
  try {
    const r = await invoke('trace', { id: d.id, params: job.params, full: job.full });
    // a proxy result never replaces a newer full result for the same params
    if (!(r.full === false && d.trace && d.trace.full && sameParams(d.traceParams, job.params))) {
      d.trace = r; d.traceParams = job.params;
      if (r.full) d.fullMs = r.ms;
    }
    if (isActive()) { renderVector(); renderLayers(); renderReadout(); renderStatus(); if (S.view === 'nodes') renderNodes(); }
    if (r.full) saveRecent(d);
  } catch (e) {
    if (isActive()) toast(String(e), 'err');
  }
  d.busy = false; d.curFull = false;
  if (isActive()) { showProgress(false); setLive(!!d.want); }
  if (d.want) pump(d);
}
const sameParams = (a, b) => a && b && a.colors === b.colors && a.detail === b.detail && a.noise === b.noise && a.smoothing === b.smoothing;
function setLive(busy) { $('live').classList.toggle('busy', busy); $('liveT').textContent = busy ? 'Tracing…' : 'Live preview'; }
function showProgress(on) { $('prog').classList.toggle('fade', !on); $('scan').classList.toggle('hidden', !on); }

/* ---------- rendering ---------- */
function renderAll() {
  renderTabs();
  const d = doc();
  const showWelcome = !d || S.library;
  $('welcome').classList.toggle('hidden', !showWelcome);
  $('cv').classList.toggle('hidden', showWelcome);
  $('insp').classList.toggle('hidden', showWelcome);
  $('bd').classList.toggle('nodoc', showWelcome);
  $('rTrace').classList.toggle('on', !showWelcome);
  $('rLib').classList.toggle('on', showWelcome && !!S.docs.length && S.library);
  if (showWelcome) { renderRecents(); renderStatus(); return; }
  $('orig').src = d.preview;
  const st = $('stage'); st.style.width = d.width + 'px'; st.style.height = d.height + 'px';
  syncControls(); renderVector(); renderLayers(); renderReadout(); renderStatus(); renderNotices(); applyView();
  if (!d.fitted) requestAnimationFrame(() => fit());
  else applyTransform();
}
function renderTabs() {
  const el = $('tabs');
  el.innerHTML = S.docs.map((d) => `<div class="tab ${d.id === S.active && !S.library ? 'on' : ''}" data-id="${d.id}" title="${esc(d.name)}"><span class="th"><img src="${d.preview}"></span><span class="tn">${esc(d.name)}</span><span class="x" data-close="${d.id}">${ic('x')}</span></div>`).join('')
    + `<button class="tab add" id="addTab" title="Open image (Ctrl+O)">${ic('plus', 'width:16px;height:16px')}</button>`;
  el.querySelectorAll('.tab[data-id]').forEach((t) => t.onmousedown = (e) => {
    if (e.button === 1) { closeDoc(+t.dataset.id); return; }
    if (e.target.closest('[data-close]')) return;
    S.active = +t.dataset.id; S.library = false; renderAll();
  });
  el.querySelectorAll('[data-close]').forEach((x) => x.onclick = (e) => { e.stopPropagation(); closeDoc(+x.dataset.close); });
  $('addTab').onclick = browse;
}
function syncControls() {
  const d = doc(); if (!d) return;
  document.querySelectorAll('#colors button').forEach((b) => b.classList.toggle('on', +b.dataset.c === d.params.colors));
  setSlider('sDetail', 'vDetail', d.params.detail, (v) => v);
  setSlider('sNoise', 'vNoise', d.params.noise, (v) => v + ' px');
  setSlider('sSmooth', 'vSmooth', d.params.smoothing, (v) => v);
  document.querySelectorAll('#vseg button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.view));
  document.querySelectorAll('.ftool [data-bg]').forEach((b) => b.classList.toggle('on', b.dataset.bg === S.bg));
  const cv = $('cv'); cv.classList.toggle('checker', S.bg === 'checker'); cv.classList.toggle('bg-white', S.bg === 'white'); cv.classList.toggle('bg-black', S.bg === 'black');
}
function setSlider(id, vid, v, f) {
  const s = $(id); s.value = v; s.style.setProperty('--pct', ((v - s.min) / (s.max - s.min) * 100) + '%'); $(vid).textContent = f(v);
}
function fgLayers(d) { return d.trace ? d.trace.layers.filter((l) => !l.is_background) : []; }
function layerName(d, l) { if (l.is_background) return 'background'; return 'color-' + (fgLayers(d).indexOf(l) + 1); }
function isHidden(d, idx) { const l = d.trace.layers[idx]; return l.is_background ? d.bgHidden : d.hidden.has(idx); }
function renderVector() {
  const d = doc(); const v = $('vec');
  if (!d || !d.trace) { v.innerHTML = ''; return; }
  const t = d.trace;
  v.setAttribute('viewBox', `0 0 ${t.width} ${t.height}`);
  v.setAttribute('preserveAspectRatio', 'none');
  v.innerHTML = t.layers.map((l, i) => isHidden(d, i) ? '' : `<path fill="${l.hex}" d="${l.d}"/>`).join('');
  // dots on the color buttons preview the current palette
  const fg = fgLayers(d).map((l) => l.hex);
  document.querySelectorAll('[data-dots]').forEach((el) => {
    const n = +el.dataset.dots; const cols = fg.length ? fg.slice(0, n) : [];
    while (cols.length < n && fg.length) cols.push(fg[fg.length - 1]);
    el.innerHTML = cols.map((c) => `<i style="background:${c}"></i>`).join('');
  });
}
function renderLayers() {
  const d = doc(); const el = $('layers');
  if (!d || !d.trace) { el.innerHTML = '<div class="sub" style="padding:6px 2px">Tracing…</div>'; return; }
  const rows = d.trace.layers.map((l, i) => ({ l, i })).sort((a, b) => (a.l.is_background - b.l.is_background));
  el.innerHTML = rows.map(({ l, i }) => {
    const hid = isHidden(d, i);
    return `<div class="lrow ${d.sel === i ? 'on' : ''} ${hid ? 'off' : ''}" data-i="${i}"><div class="swt" style="background:${l.hex}"></div><div class="ln"><div>${layerName(d, l)}${l.is_background ? ' · not exported' : ''}</div><div class="mono" style="font-size:11px">${l.hex} · ${l.nodes.toLocaleString()} nodes</div></div><button class="ib" data-eye="${i}" title="${hid ? 'Show' : 'Hide'}">${ic(hid ? 'eyeoff' : 'eye', hid ? 'color:var(--t2)' : '')}</button></div>`;
  }).join('');
  el.querySelectorAll('.lrow').forEach((r) => r.onclick = (e) => {
    if (e.target.closest('[data-eye]')) return;
    const i = +r.dataset.i; d.sel = d.sel === i ? -1 : i; renderLayers(); if (S.view === 'nodes') renderNodes();
  });
  el.querySelectorAll('[data-eye]').forEach((b) => b.onclick = () => {
    const i = +b.dataset.eye; const l = d.trace.layers[i];
    if (l.is_background) d.bgHidden = !d.bgHidden; else if (d.hidden.has(i)) d.hidden.delete(i); else d.hidden.add(i);
    renderVector(); renderLayers(); renderReadout(); if (S.view === 'nodes') renderNodes();
  });
}
function renderReadout() {
  const d = doc(); if (!d || !d.trace) return;
  const vis = d.trace.layers.filter((l, i) => !isHidden(d, i));
  animateNum($('rNodes'), vis.reduce((a, l) => a + l.nodes, 0), (v) => Math.round(v).toLocaleString());
  const kb = buildSVG(d, {}).length / 1024;
  $('rKB').textContent = (kb < 10 ? kb.toFixed(1) : Math.round(kb)) + ' KB';
  $('rLayers').textContent = vis.length;
}
function animateNum(el, to, fmt) {
  const from = +el.dataset.v || 0; el.dataset.v = to;
  const t0 = performance.now(); const dur = 320;
  const step = (now) => { const k = Math.min(1, (now - t0) / dur); const e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function renderStatus() {
  const d = doc();
  if (!d || S.library) { $('stL').textContent = S.docs.length ? `${S.docs.length} open` : 'Ready'; $('stM').innerHTML = ''; return; }
  const n = d.trace ? fgLayers(d).length : 0;
  $('stL').textContent = `${d.name} · ${d.width} × ${d.height} ${d.format}${n ? ` · ${n} color${n > 1 ? 's' : ''}` : ''}`;
  $('stM').innerHTML = d.fullMs != null ? `<span class="d"></span>Full trace in ${d.fullMs} ms` : (d.held ? '' : 'Tracing…');
}
function renderNotices() {
  const d = doc(); const el = $('notices'); el.innerHTML = '';
  if (!d || !d.held) return;
  el.innerHTML = `<div class="glass notice"><div class="ic">${ic('alert', 'width:18px;height:18px')}</div><div style="min-width:0"><div class="lbl" style="font-weight:500">${esc(d.name)} looks like a photo</div><div class="sub" style="margin-top:3px">JoVector is tuned for flat logos and icons. A photo turns into thousands of shapes.</div><div class="acts"><button id="nTrace">Trace anyway</button><button class="q" id="nClose">Close tab</button></div></div></div>`;
  $('nTrace').onclick = () => { d.held = false; renderNotices(); renderStatus(); requestTrace(d, false); requestTrace(d, true); };
  $('nClose').onclick = () => closeDoc(d.id);
}

/* ---------- views, zoom & pan ---------- */
function applyView() {
  const d = doc(); if (!d) return;
  const v = S.view;
  $('orig').classList.toggle('hidden', v === 'vector' || v === 'nodes');
  $('vec').classList.toggle('hidden', v === 'original');
  $('vec').style.opacity = v === 'nodes' ? '0.22' : '1';
  $('nodes').classList.toggle('hidden', v !== 'nodes');
  ['splitLine', 'splitH', 'labO', 'labV'].forEach((id) => $(id).classList.toggle('hidden', v !== 'split'));
  $('nodeCard').classList.toggle('hidden', v !== 'nodes');
  $('live').classList.toggle('hidden', v === 'nodes');
  if (v !== 'split') { $('vec').style.clipPath = ''; $('orig').style.clipPath = ''; }
  if (v === 'nodes') renderNodes();
  applyTransform();
}
function applyTransform() {
  const d = doc(); if (!d) return;
  $('stage').style.transform = `translate(${d.px}px,${d.py}px) scale(${d.zoom})`;
  $('zv').textContent = Math.round(d.zoom * 100) + '%';
  if (S.view === 'split') applySplit();
  if (S.view === 'nodes') scheduleNodes();
}
function applySplit() {
  const d = doc(); const cv = $('cv'); const W = cv.clientWidth;
  const sx = S.split * W;
  const local = Math.max(0, Math.min(d.width, (sx - d.px) / d.zoom));
  $('vec').style.clipPath = `inset(0 0 0 ${local}px)`;
  $('orig').style.clipPath = `inset(0 ${d.width - local}px 0 0)`;
  $('splitLine').style.left = sx + 'px'; $('splitH').style.left = sx + 'px';
  $('labO').style.left = (sx - $('labO').offsetWidth - 14) + 'px'; $('labV').style.left = (sx + 14) + 'px';
}
function fit() {
  const d = doc(); if (!d) return;
  const cv = $('cv'); const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  const z = Math.min((W - 140) / d.width, (H - 170) / d.height);
  d.zoom = Math.max(0.02, Math.min(z, 64));
  d.px = (W - d.width * d.zoom) / 2; d.py = (H - d.height * d.zoom) / 2 - 10; d.fitted = true;
  applyTransform();
}
function zoomAt(f, cx, cy) {
  const d = doc(); if (!d) return;
  const nz = Math.max(0.02, Math.min(64, d.zoom * f));
  d.px = cx - (cx - d.px) * (nz / d.zoom); d.py = cy - (cy - d.py) * (nz / d.zoom); d.zoom = nz;
  applyTransform();
}
const cvEl = $('cv');
cvEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = cvEl.getBoundingClientRect();
  zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });
let drag = null;
cvEl.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.vseg,.ftool,.notice,.chip,.prog')) return;
  const d = doc(); if (!d) return;
  if (e.target.closest('#splitH') || (S.view === 'split' && Math.abs(e.clientX - cvEl.getBoundingClientRect().left - S.split * cvEl.clientWidth) < 10)) {
    drag = { split: true };
  } else drag = { x: e.clientX, y: e.clientY, px: d.px, py: d.py };
  cvEl.setPointerCapture(e.pointerId); cvEl.classList.add('panning');
});
cvEl.addEventListener('pointermove', (e) => {
  if (!drag) return; const d = doc();
  if (drag.split) { const r = cvEl.getBoundingClientRect(); S.split = Math.max(0.02, Math.min(0.98, (e.clientX - r.left) / r.width)); applySplit(); return; }
  d.px = drag.px + e.clientX - drag.x; d.py = drag.py + e.clientY - drag.y; applyTransform();
});
cvEl.addEventListener('pointerup', () => { drag = null; cvEl.classList.remove('panning'); });
cvEl.addEventListener('dblclick', (e) => { if (S.view === 'split' && e.target.closest('#splitH')) { S.split = 1 - S.split; applySplit(); } else if (!e.target.closest('.vseg,.ftool,.notice')) fit(); });
$('tFit').onclick = fit;
$('tIn').onclick = () => zoomAt(1.25, cvEl.clientWidth / 2, cvEl.clientHeight / 2);
$('tOut').onclick = () => zoomAt(0.8, cvEl.clientWidth / 2, cvEl.clientHeight / 2);
document.querySelectorAll('.ftool [data-bg]').forEach((b) => b.onclick = () => { S.bg = b.dataset.bg; syncControls(); });
document.querySelectorAll('#vseg button').forEach((b) => b.onclick = () => { S.view = b.dataset.v; syncControls(); applyView(); });
window.addEventListener('resize', () => { const d = doc(); if (d && !S.library) applyTransform(); });

/* ---------- node view ---------- */
let nodesTimer = 0;
function scheduleNodes() { clearTimeout(nodesTimer); nodesTimer = setTimeout(renderNodes, 60); }
function parseD(d) {
  // returns {anchors:[[x,y]...], handles:[[ax,ay,hx,hy]...]}
  const anchors = [], handles = [];
  const re = /([MCLZ])([^MCLZ]*)/g; let m; let cur = [0, 0];
  while ((m = re.exec(d))) {
    const n = m[2].trim() ? m[2].trim().split(/[\s,]+/).map(Number) : [];
    if (m[1] === 'M' || m[1] === 'L') { cur = [n[0], n[1]]; anchors.push(cur); }
    else if (m[1] === 'C') { handles.push([cur[0], cur[1], n[0], n[1]]); cur = [n[4], n[5]]; handles.push([cur[0], cur[1], n[2], n[3]]); anchors.push(cur); }
  }
  return { anchors, handles };
}
function renderNodes() {
  const d = doc(); const el = $('nodes');
  if (!d || !d.trace || S.view !== 'nodes') { el.innerHTML = ''; return; }
  const t = d.trace; el.setAttribute('viewBox', `0 0 ${t.width} ${t.height}`); el.setAttribute('preserveAspectRatio', 'none');
  const k = 1 / d.zoom; const sz = 6 * k, hs = 3 * k;
  let out = '';
  let total = 0;
  t.layers.forEach((l, i) => {
    if (isHidden(d, i)) return;
    const focus = d.sel < 0 || d.sel === i;
    out += `<path d="${l.d}" fill="none" stroke="${focus ? '#7CC4FF' : '#4a6780'}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>`;
    const { anchors, handles } = parseD(l.d);
    total += anchors.length;
    if (!focus) return;
    if (d.sel === i) out += handles.map((h) => `<line x1="${h[0]}" y1="${h[1]}" x2="${h[2]}" y2="${h[3]}" stroke="#FFC35C" stroke-width="1" vector-effect="non-scaling-stroke"/><circle cx="${h[2]}" cy="${h[3]}" r="${hs * 0.8}" fill="#FFC35C"/>`).join('');
    if (anchors.length < 9000) out += anchors.map((a) => `<rect x="${a[0] - sz / 2}" y="${a[1] - sz / 2}" width="${sz}" height="${sz}" fill="#0B0D12" stroke="#7CC4FF" stroke-width="1.2" vector-effect="non-scaling-stroke"/>`).join('');
  });
  el.innerHTML = out;
  const sel = d.sel >= 0 ? d.trace.layers[d.sel] : null;
  $('nodeCard').innerHTML = sel
    ? `<div style="min-width:0"><div style="display:flex;gap:8px;align-items:center"><span class="swt" style="width:16px;height:16px;border-radius:5px;background:${sel.hex}"></span><span class="lbl" style="font-weight:500">${layerName(d, sel)}</span></div><div class="mono" style="margin-top:8px;line-height:1.6">${sel.nodes.toLocaleString()} nodes · ${sel.hex}<br>Curve handles shown in amber</div></div>`
    : `<div style="min-width:0"><div class="lbl" style="font-weight:500">All layers</div><div class="mono" style="margin-top:8px;line-height:1.6">${total.toLocaleString()} nodes<br>Pick a layer to see its handles</div></div>`;
}

/* ---------- inspector controls ---------- */
document.querySelectorAll('#colors button').forEach((b) => b.onclick = () => {
  const d = doc(); if (!d) return;
  d.params.colors = +b.dataset.c; d.hidden.clear(); d.sel = -1; syncControls();
  if (!d.held) { requestTrace(d, false); requestTrace(d, true); }
});
function bindSlider(id, key) {
  const s = $(id);
  s.addEventListener('input', () => { const d = doc(); if (!d) return; d.params[key] = +s.value; syncControls(); if (!d.held) requestTrace(d, false); });
  s.addEventListener('change', () => { const d = doc(); if (!d) return; d.params[key] = +s.value; if (!d.held) requestTrace(d, true); });
}
bindSlider('sDetail', 'detail'); bindSlider('sNoise', 'noise'); bindSlider('sSmooth', 'smoothing');
$('reset').onclick = () => { const d = doc(); if (!d) return; const c = d.params.colors; d.params = { ...DEFAULTS, colors: c }; syncControls(); if (!d.held) requestTrace(d, true); };

/* ---------- SVG building & export ---------- */
function buildSVG(d, o) {
  const t = d.trace; if (!t) return '';
  const naming = o.naming || 'index'; const custom = o.custom || [];
  const includeBg = o.includeBg != null ? o.includeBg : !d.bgHidden;
  const grouped = o.grouped !== false;
  let vb = [0, 0, t.width, t.height];
  if (o.fit && o.bbox) vb = o.bbox;
  const r = (v) => Math.round(v * 100) / 100;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.map(r).join(' ')}" width="${r(vb[2])}" height="${r(vb[3])}">\n`;
  let idx = 0; const used = new Set();
  t.layers.forEach((l, i) => {
    if (l.is_background ? !includeBg : d.hidden.has(i)) return;
    let id;
    if (l.is_background) id = 'background';
    else {
      idx++;
      id = naming === 'hex' ? 'c-' + l.hex.slice(1).toLowerCase() : naming === 'custom' && custom[idx - 1] ? custom[idx - 1] : 'color-' + idx;
    }
    id = id.replace(/[^A-Za-z0-9_-]/g, '-'); if (/^[0-9-]/.test(id)) id = 'c-' + id;
    while (used.has(id)) id += '-2'; used.add(id);
    s += grouped ? `  <g id="${id}" fill="${l.hex}">\n    <path d="${l.d}"/>\n  </g>\n` : `  <path id="${id}" fill="${l.hex}" d="${l.d}"/>\n`;
  });
  return s + '</svg>\n';
}
$('bCopy').onclick = async () => {
  const d = doc(); if (!d || !d.trace) return;
  try { await navigator.clipboard.writeText(buildSVG(d, {})); toast('SVG copied — paste it into Illustrator, Figma or Inkscape'); }
  catch (e) { toast('Couldn\'t copy to the clipboard.', 'err'); }
};
$('bExport').onclick = () => openExport();

const pref = {
  get: (k, dflt) => { try { const v = localStorage.getItem('jv.' + k); return v == null ? dflt : JSON.parse(v); } catch (e) { return dflt; } },
  set: (k, v) => { try { localStorage.setItem('jv.' + k, JSON.stringify(v)); } catch (e) {} },
};
function dirOf(p) { const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')); return i > 0 ? p.slice(0, i) : ''; }
function stem(n) { return n.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*]/g, '-') || 'trace'; }

function openExport() {
  const d = doc(); if (!d || !d.trace) return;
  const o = { name: stem(d.name), folder: pref.get('folder', '') || (d.path ? dirOf(d.path) : ''), naming: pref.get('naming', 'index'), custom: [],
    includeBg: !d.bgHidden, grouped: true, fit: pref.get('fit', false), reveal: pref.get('reveal', true) };
  const fg = fgLayers(d);
  const hasBg = d.trace.layers.some((l) => l.is_background);
  const ov = $('overlay');
  // bbox of the visible art, for "Fit artboard to art"
  let bbox = null;
  try { const b = $('vec').getBBox(); if (b.width > 0) bbox = [b.x - 1, b.y - 1, b.width + 2, b.height + 2]; } catch (e) {}
  const draw = () => {
    const svg = buildSVG(d, { ...o, bbox });
    const lines = svg.split('\n').slice(0, 5).map((ln) => ln.length > 64 ? ln.slice(0, 64) + '…' : ln).join('\n');
    ov.innerHTML = `<div class="scrim" id="xScrim"></div><div class="modal" role="dialog">
      <div class="mh"><h3>Export</h3><button class="ib" id="xClose">${ic('x')}</button></div>
      <div style="padding:16px 24px 0;display:grid;grid-template-columns:150px 1fr;gap:20px">
        <div class="checker" style="border-radius:16px;border:.75px solid var(--line);aspect-ratio:1;display:grid;place-items:center;overflow:hidden"><img src="data:image/svg+xml;utf8,${encodeURIComponent(svg)}" style="max-width:82%;max-height:82%"></div>
        <div style="min-width:0"><div class="sub" style="margin-bottom:6px">File name</div><div class="field"><input id="xName" value="${esc(o.name)}" spellcheck="false"><span class="mono">.svg</span></div>
          <div class="sub" style="margin:12px 0 6px">Save to</div><div class="field">${ic('folder', 'width:16px;height:16px;color:var(--t2)')}<span class="mono" style="flex:1;color:${o.folder ? 'var(--p)' : 'var(--t2)'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(o.folder)}">${esc(o.folder || 'Choose a folder…')}</span><button id="xFolder" style="font-size:13px;color:var(--a);font-weight:600">Change</button></div></div>
      </div>
      <div style="padding:18px 24px 0;display:grid;grid-template-columns:1fr 1fr;gap:20px">
        <div><div class="sub" style="margin-bottom:6px">Format</div><div class="seg sm"><button class="on">SVG</button><button disabled>PDF</button><button disabled>EPS</button></div><div class="sub" style="font-size:11px;margin-top:5px">PDF and EPS arrive in v3</div></div>
        <div><div class="sub" style="margin-bottom:6px">Layer names</div><div class="seg sm" id="xNaming">${[['index', 'color-1'], ['hex', 'Hex'], ['custom', 'Custom']].map(([k, l]) => `<button data-n="${k}" class="${o.naming === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      </div>
      <div id="xCustom" style="padding:4px 24px 0" class="${o.naming === 'custom' ? '' : 'hidden'}">${fg.map((l, i) => `<div class="namei"><i style="background:${l.hex}"></i><div class="field"><input data-ci="${i}" value="${esc(o.custom[i] || 'color-' + (i + 1))}" spellcheck="false"></div></div>`).join('')}</div>
      <div class="code mono">${esc(lines)}</div>
      <div style="padding:6px 24px 0;display:grid;grid-template-columns:1fr 1fr;column-gap:24px">
        ${[['includeBg', 'Keep background color', !hasBg], ['grouped', 'Ungroup-ready layers', false], ['fit', 'Fit artboard to art', !bbox], ['reveal', 'Show in folder after save', false]].map(([k, l, dis]) => `<div class="tg ${dis ? 'dis' : ''}" data-t="${k}"><span style="flex:1;font-size:14px">${l}</span><div class="tog ${o[k] ? 'on' : ''}"></div></div>`).join('')}
      </div>
      <div style="padding:18px 24px 22px;display:flex;align-items:center;gap:10px"><span class="mono" style="flex:1">${(svg.length / 1024).toFixed(1)} KB · ${d.trace.layers.filter((l, i) => l.is_background ? o.includeBg : !d.hidden.has(i)).reduce((a, l) => a + l.nodes, 0).toLocaleString()} nodes</span>
        <button class="btn sec" id="xCancel" style="flex:none">Cancel</button><button class="btn sec" id="xCopy" style="flex:none">${ic('copy')}Copy SVG</button><button class="btn pri" id="xSave" style="flex:none">${ic('dl')}Save <span class="kbd">Ctrl S</span></button></div>
    </div>`;
    const close = () => { ov.innerHTML = ''; };
    $('xScrim').onclick = close; $('xClose').onclick = close; $('xCancel').onclick = close;
    $('xName').oninput = (e) => { o.name = e.target.value; };
    ov.querySelectorAll('[data-ci]').forEach((inp) => inp.oninput = () => { o.custom[+inp.dataset.ci] = inp.value; });
    ov.querySelectorAll('#xNaming button').forEach((b) => b.onclick = () => { o.naming = b.dataset.n; pref.set('naming', o.naming); draw(); });
    ov.querySelectorAll('.tg').forEach((t) => t.onclick = () => { const k = t.dataset.t; o[k] = !o[k]; if (k === 'fit' || k === 'reveal') pref.set(k, o[k]); draw(); });
    $('xFolder').onclick = async () => { const r = await dlgOpen({ directory: true, title: 'Save SVGs to…', defaultPath: o.folder || undefined }); if (r) { o.folder = Array.isArray(r) ? r[0] : r; pref.set('folder', o.folder); draw(); } };
    $('xCopy').onclick = async () => { try { await navigator.clipboard.writeText(buildSVG(d, { ...o, bbox })); toast('SVG copied'); close(); } catch (e) { toast('Couldn\'t copy.', 'err'); } };
    $('xSave').onclick = () => doSave(d, o, bbox, close);
    setTimeout(() => { const n = $('xName'); if (n && document.activeElement !== n) { /* keep focus free */ } }, 0);
  };
  draw();
}
async function doSave(d, o, bbox, close) {
  const name = stem(o.name.trim() || stem(d.name));
  let path;
  if (o.folder) {
    const sep = o.folder.includes('\\') ? '\\' : '/';
    path = o.folder.replace(/[\\/]$/, '') + sep + name + '.svg';
    let n = 2;
    while (T && await invoke('file_exists', { path }).catch(() => false)) { path = o.folder.replace(/[\\/]$/, '') + sep + `${name} (${n++}).svg`; }
  } else {
    path = await dlgSave({ defaultPath: name + '.svg', filters: [{ name: 'SVG', extensions: ['svg'] }] });
    if (!path) return;
    o.folder = dirOf(path); pref.set('folder', o.folder);
  }
  try {
    await invoke('save_text', { path, text: buildSVG(d, { ...o, bbox }) });
    close(); toast(`Saved ${path.split(/[\\/]/).pop()}`);
    d.savedPath = path; saveRecent(d, true);
    if (o.reveal) invoke('reveal', { path }).catch(() => {});
  } catch (e) { toast(String(e), 'err'); }
}

/* ---------- recents (Library) ---------- */
function saveRecent(d, force) {
  if (!d.path || (d.recentSaved && !force) || !d.trace) return;
  d.recentSaved = true;
  const svg = buildSVG(d, {});
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); const k = 220 / Math.max(d.trace.width, d.trace.height);
    c.width = Math.max(1, Math.round(d.trace.width * k)); c.height = Math.max(1, Math.round(d.trace.height * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const rec = pref.get('recents', []).filter((r) => r.path !== d.path);
    rec.unshift({ path: d.path, name: d.name, colors: fgLayers(d).map((l) => l.hex), kb: Math.round(svg.length / 102.4) / 10, when: Date.now(), thumb: c.toDataURL('image/png') });
    pref.set('recents', rec.slice(0, 8));
  };
  img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}
function ago(t) {
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return 'today'; if (days === 1) return 'yesterday';
  return new Date(t).toLocaleDateString(undefined, { weekday: 'short' });
}
function renderRecents() {
  const rec = pref.get('recents', []);
  $('recCount').textContent = rec.length ? `${rec.length} trace${rec.length > 1 ? 's' : ''}` : '';
  const el = $('recents');
  if (!rec.length) { el.innerHTML = `<div class="empty-r">Your recent traces will show up here.<br>Open one again with a single click.</div>`; return; }
  el.innerHTML = rec.slice(0, 4).map((r, i) => `<button class="rcard" data-r="${i}" title="${esc(r.path)}"><div class="im checker"><img src="${r.thumb}"></div><div class="nm"><span>${esc(r.name)}</span><span class="dots">${r.colors.map((c) => `<i style="background:${c}"></i>`).join('')}</span></div><div class="sub" style="font-size:12px;margin-top:2px">${r.colors.length} color${r.colors.length > 1 ? 's' : ''} · ${r.kb} KB · ${ago(r.when)}</div></button>`).join('');
  el.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => {
    const r = rec[+b.dataset.r];
    const open = S.docs.find((d) => d.path === r.path);
    if (open) { S.active = open.id; S.library = false; renderAll(); } else openPaths([r.path]);
  });
}

/* ---------- rail, settings ---------- */
$('rTrace').onclick = () => { if (S.docs.length) { S.library = false; renderAll(); } };
$('rLib').onclick = () => { S.library = true; renderAll(); };
$('rSet').onclick = () => {
  const ov = $('overlay');
  ov.innerHTML = `<div class="scrim" id="sScrim"></div><div class="modal" style="width:520px"><div class="mh"><h3>JoVector</h3><button class="ib" id="sClose">${ic('x')}</button></div>
    <div style="padding:8px 24px 24px">
      <div class="sub">Version ${VERSION} · runs fully offline on this PC · tracing engine: visioncortex VTracer (MIT)</div>
      <div class="lbl" style="margin:20px 0 10px">Shortcuts</div>
      ${[['Ctrl O', 'Open images'], ['Ctrl V', 'Paste an image'], ['Ctrl S', 'Export SVG'], ['Ctrl Shift C', 'Copy SVG'], ['Ctrl W', 'Close tab'], ['Ctrl Tab', 'Next tab'], ['1 · 2 · 3', 'Number of colors'], ['V · S · O · N', 'Vector, Split, Original, Nodes'], ['0', 'Fit to window'], ['Scroll', 'Zoom at the cursor · drag to pan']]
        .map(([k, l]) => `<div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:.75px solid var(--line2)"><span style="font-size:14px">${l}</span><span class="kbd">${k}</span></div>`).join('')}
      <div class="sub" style="margin-top:16px">Coming next: brand-color palettes and eyedropper, presets, auto background knockout controls (v2) · PDF/EPS and batch (v3).</div>
    </div></div>`;
  const close = () => { ov.innerHTML = ''; };
  $('sScrim').onclick = close; $('sClose').onclick = close;
};

/* ---------- keyboard ---------- */
document.addEventListener('keydown', (e) => {
  const typing = e.target && (e.target.tagName === 'INPUT' && e.target.type !== 'range');
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') { $('overlay').innerHTML = ''; hideDropOverlay(); return; }
  if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); browse(); return; }
  if (ctrl && e.key.toLowerCase() === 's') { e.preventDefault(); const save = $('xSave'); if (save) save.click(); else openExport(); return; }
  if (ctrl && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); $('bCopy').click(); return; }
  if (ctrl && e.key.toLowerCase() === 'w') { e.preventDefault(); const d = doc(); if (d) closeDoc(d.id); return; }
  if (ctrl && e.key === 'Tab') { e.preventDefault(); if (S.docs.length) { const i = S.docs.findIndex((d) => d.id === S.active); S.active = S.docs[(i + (e.shiftKey ? -1 : 1) + S.docs.length) % S.docs.length].id; S.library = false; renderAll(); } return; }
  if (typing || ctrl || $('overlay').innerHTML) return;
  const d = doc(); if (!d || S.library) return;
  if (['1', '2', '3'].includes(e.key)) { document.querySelector(`#colors button[data-c="${e.key}"]`).click(); }
  const views = { v: 'vector', s: 'split', o: 'original', n: 'nodes' };
  if (views[e.key.toLowerCase()]) { S.view = views[e.key.toLowerCase()]; syncControls(); applyView(); }
  if (e.key === '0') fit();
  if (e.key === '+' || e.key === '=') $('tIn').click();
  if (e.key === '-') $('tOut').click();
});
document.addEventListener('contextmenu', (e) => { if (!(e.target && e.target.tagName === 'INPUT')) e.preventDefault(); });

renderAll();
