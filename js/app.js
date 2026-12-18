import { store, loadSettings, saveSettings, lastCorners, rememberCorners } from './store.js';
import { newMatch, matchState, announcement, playerAtEnd, endAAt } from './match.js';
import { BallTracker, orderCorners, TABLE_L } from './tracker.js';
import { voice } from './voice.js';
import { remote } from './remote.js';
import { sessionStats, headToHead, speedText, speedNum, unitLabel, clock } from './stats.js';
import { fit, drawTable, drawTrail, drawBounces, drawReplay, inverseOf, landingSVG, C } from './draw.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = (x) => Math.round(x * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const radio = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value;
const setRadio = (name, v) => { const el = document.querySelector(`input[name="${name}"][value="${v}"]`); if (el) el.checked = true; };
const PCOL = [C.a, C.b];
const say = (m) => announcement(m, { server: S.voiceMode !== 'score' });
const STAR = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 2.5l2.9 6.2 6.8.7-5.1 4.6 1.5 6.7L12 17.3l-6.1 3.4 1.5-6.7-5.1-4.6 6.8-.7z"/></svg>';


let S = loadSettings();
function syncVoice() { voice.enabled = S.voice; voice.rate = S.voiceRate; voice.voiceURI = S.voiceURI; }
syncVoice();

/* ---------------- navigation and dialogs ---------------- */

function show(id) {
  $$('.view').forEach(v => { v.hidden = v.id !== id; });
  document.body.dataset.view = id;
  window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-go]');
  if (!g) return;
  if (g.dataset.go === 'home') goHome();
});

function goHome() {
  if (rev) { RV.pause(); }
  show('home');
  renderHome();
}

// A small built-in dialog (the phone's own alert boxes don't fit the app).
function ask(title, html, buttons) {
  return new Promise(res => {
    $('#dTitle').textContent = title;
    $('#dText').innerHTML = html;
    $('#dText').onclick = null;
    $('#dBtns').innerHTML = buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-i="${i}">${esc(b.label)}</button>`).join('');
    $('#dialog').hidden = false;
    $('#dBtns').onclick = (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const b = buttons[+btn.dataset.i];
      $('#dialog').hidden = true;
      b.fn?.();
      res(b.value);
    };
    $('#dBtns button:last-child')?.focus();
  });
}
const info = (t, h) => ask(t, h, [{ label: 'OK', value: true, cls: 'primary' }]);

let toastT = null;
function toast({ title, text = '', buttons = [], timeout = 0, onTimeout = null, kind = '' }) {
  clearTimeout(toastT);
  const el = $('#toast');
  el.dataset.kind = kind;
  el.innerHTML = `<h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}` +
    (buttons.length ? `<div class="row">${buttons.map((b, i) => `<button class="btn ${b.primary ? 'primary' : ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div>` : '') +
    (timeout ? '<div class="timer"><i></i></div>' : '');
  el.hidden = false;
  el.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    hideToast();
    buttons[+b.dataset.i].fn?.();
  };
  if (timeout) {
    const bar = el.querySelector('.timer i');
    void bar.offsetWidth;
    bar.style.transitionDuration = timeout + 's';
    bar.style.width = '0%';
    toastT = setTimeout(() => { hideToast(); onTimeout?.(); }, timeout * 1000);
  }
}
function hideToast() { clearTimeout(toastT); $('#toast').hidden = true; $('#toast').dataset.kind = ''; }
function clearSuggest() { if ($('#toast').dataset.kind === 'suggest') hideToast(); }

/* ---------------- home ---------------- */

function scoreline(s) {
  const st = matchState(s);
  if (s.type === 'match' && s.rules.bestOf > 1) return { v: st.gamesWon, st };
  const pts = [0, 0];
  for (const p of s.points) pts[p.w]++;
  return { v: pts, st };
}

function cardHTML(s) {
  const { v, st } = scoreline(s);
  const d = new Date(s.created).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const w = st.winner;
  const meta = [d, s.type === 'clip' ? 'Video analysis' : 'Match', s.duration ? clock(s.duration) : '', s.hasVideo ? 'video' : 'no video'].filter(Boolean).join(' · ');
  return `<button class="card" data-open="${esc(s.id)}">${s.title ? `<span class="ttl">${esc(s.title)}</span>` : ''}
    <div class="sc"><span class="${w === 0 ? 'win' : ''}">${esc(s.names[0])}</span><span>${v[0]}–${v[1]}</span><span class="${w === 1 ? 'win' : ''}">${esc(s.names[1])}</span></div>
    <div class="meta">${esc(meta)}</div></button>`;
}

async function renderHome() {
  let list = [];
  try { list = await store.listSessions(); } catch (e) { console.warn(e); }
  homeList = list;
  $('#mSearch').hidden = list.length < 4;
  drawMatchList();
  const favs = [];
  for (const s of list) s.points.forEach((p, i) => { if (p.fav) favs.push({ s, i }); });
  $('#hlHead').hidden = !favs.length;
  $('#hl').innerHTML = favs.slice(0, 30).map(({ s, i }) => {
    const p = s.points[i];
    const d = new Date(s.created).toLocaleDateString([], { day: 'numeric', month: 'short' });
    const bits = [d, s.title || `${s.names[0]} v ${s.names[1]}`, p.n ? `${p.n} shots` : '', p.top ? speedText(p.top, S.units) : ''].filter(Boolean).join(' · ');
    return `<button class="card hlcard" data-hl="${esc(s.id)}" data-i="${i}"><span class="st">${STAR}</span><span><b>${esc(pointTitle(s, i))}</b><span class="meta">${esc(bits)}</span></span></button>`;
  }).join('');
  $('#guide').hidden = !!S.guideSeen;
  const h = headToHead(list);
  $('#h2hHead').hidden = !h.length;
  $('#h2h').innerHTML = h.map(r => `<div><span>${esc(r.names[0])} ${r.wins[0]}</span><span class="muted">${r.played} played</span><span>${r.wins[1]} ${esc(r.names[1])}</span></div>`).join('');
  const u = await store.usage();
  $('#usage').textContent = u?.usage ? `Using ${(u.usage / 1e6).toFixed(0)} MB on this phone` : '';
}

$('#hl').addEventListener('click', (e) => {
  const c = e.target.closest('[data-hl]');
  if (c) openReview(c.dataset.hl, { tab: 'high', play: +c.dataset.i });
});
let homeList = [];
function dayLabel(t) {
  const d = new Date(t), today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
// Matches grouped under a heading for each day, newest first, filtered by the search box.
function drawMatchList() {
  const q = $('#mSearch').value.trim().toLowerCase();
  const list = q ? homeList.filter(s => [s.title || '', ...s.names, dayLabel(s.created)].join(' ').toLowerCase().includes(q)) : homeList;
  if (!homeList.length) {
    $('#recent').innerHTML = `<div class="empty">No matches yet. Start one, or analyse a video you've already filmed.</div>`;
    return;
  }
  if (!list.length) { $('#recent').innerHTML = `<div class="empty">Nothing found for "${esc(q)}".</div>`; return; }
  const groups = [];
  for (const s of list) {
    const k = dayLabel(s.created);
    if (groups.at(-1)?.k !== k) groups.push({ k, items: [] });
    groups.at(-1).items.push(s);
  }
  $('#recent').innerHTML = groups.map(g => `<h3 class="day">${esc(g.k)}</h3><div class="cards">${g.items.map(cardHTML).join('')}</div>`).join('');
}
$('#mSearch').addEventListener('input', drawMatchList);
$('#recent').addEventListener('click', (e) => {
  const c = e.target.closest('[data-open]');
  if (c) openReview(c.dataset.open);
});
$('#goMatch').onclick = openSetup;
$('#goClip').onclick = () => {
  $('#cTitle').value = '';
  $('#c1').value = S.clipNames?.[0] || 'Left player';
  $('#c2').value = S.clipNames?.[1] || 'Right player';
  setRadio('rate', S.clipRate || '0.5');
  show('clip');
};
$('#goSettings').onclick = openSettings;

/* ---------------- new match form ---------------- */

function openSetup() {
  $('#n1').value = S.names[0];
  $('#n2').value = S.names[1];
  setRadio('ptw', S.pointsToWin);
  setRadio('bo', S.bestOf);
  setRadio('auto', S.autoPoints);
  $('#optRec').checked = S.record;
  $('#optSnd').checked = S.sound;
  $('#optVoice').checked = S.voice;
  $('#optTrack').checked = S.tracking;
  $('#optRemote').checked = S.remote;
  $('#mTitle').value = '';
  syncSetup();
  show('setup');
}
function syncSetup() {
  $('#f0l').textContent = $('#lp0l').textContent = $('#n1').value.trim() || 'Player 1';
  $('#f1l').textContent = $('#lp1l').textContent = $('#n2').value.trim() || 'Player 2';
  $('#autoSeg').disabled = !$('#optTrack').checked;
  $('#autoSeg').style.opacity = $('#optTrack').checked ? 1 : 0.4;
  $('#optSnd').disabled = !$('#optRec').checked;
}
$('#setupForm').addEventListener('input', syncSetup);
$('#swapNames').onclick = () => { const a = $('#n1').value; $('#n1').value = $('#n2').value; $('#n2').value = a; syncSetup(); };
$('#setupForm').addEventListener('submit', (e) => { e.preventDefault(); startMatch(); });

/* ---------------- camera stage ---------------- */

const V = $('#camv'), CV = $('#camc'), cctx = CV.getContext('2d');
let live = null, mark = null, wake = null;

function camMsg(t) { $('#camMsg').hidden = !t; $('#camMsg').textContent = t || ''; }
function camUI(mode) {
  if (mode !== 'live') $('#cam').classList.remove('board-on');
  $('#markUI').hidden = mode !== 'mark';
  $('#liveUI').hidden = mode !== 'live';
  $('#runUI').hidden = mode !== 'run';
}
function sizeCanvas(cv) {
  const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return { w, h, d };
}
function waitFor(el, ev, ok) {
  return new Promise((res, rej) => {
    if (ok?.()) return res();
    const done = () => { el.removeEventListener(ev, done); el.removeEventListener('error', fail); res(); };
    const fail = () => { el.removeEventListener(ev, done); el.removeEventListener('error', fail); rej(new Error('video error')); };
    el.addEventListener(ev, done);
    el.addEventListener('error', fail);
  });
}
async function wakeLock() { try { wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ } }
function releaseWake() { try { wake?.release(); } catch { } wake = null; }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && live && !live.stopped) wakeLock();
});
function stopStream(st) { st?.getTracks().forEach(t => t.stop()); }

async function openCamera() {
  const fake = new URLSearchParams(location.search).get('fakecam');
  if (fake) { // for testing on a computer: plays a video file as if it were the camera
    const v = document.createElement('video');
    v.src = fake; v.muted = true; v.loop = false; v.playsInline = true;
    await v.play();
    return v.captureStream();
  }
  const q = S.quality === '1080' ? [1920, 1080] : [1280, 720];
  const cons = {
    video: { facingMode: { ideal: 'environment' }, width: { ideal: q[0] }, height: { ideal: q[1] }, frameRate: { ideal: 60 } },
    audio: S.record && S.sound,
  };
  try {
    return await navigator.mediaDevices.getUserMedia(cons);
  } catch (e) {
    if (!cons.audio) throw e;
    cons.audio = false;
    return await navigator.mediaDevices.getUserMedia(cons);
  }
}

function pickMime() {
  if (!window.MediaRecorder) return '';
  for (const t of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']) {
    if (MediaRecorder.isTypeSupported?.(t)) return t;
  }
  return '';
}

function quitCam() {
  remote.stop();
  if (live) {
    live.stopped = true;
    try { if (live.rec && live.rec.state !== 'inactive') live.rec.stop(); } catch { }
    stopStream(live.stream);
    clearInterval(live.timer);
    if (live.url) URL.revokeObjectURL(live.url);
  }
  live = null; mark = null;
  V.pause(); V.srcObject = null; V.removeAttribute('src');
  releaseWake(); hideToast(); camMsg('');
  goHome();
}

/* ---------------- marking the table ---------------- */

function defaultDots(w, h) {
  return { A: [[0.2 * w, 0.68 * h], [0.32 * w, 0.5 * h]], B: [[0.68 * w, 0.5 * h], [0.8 * w, 0.68 * h]] };
}

function startMarking({ names, endA = 0, corners = null, allowSkip = false, allowSwap = true, onDone, onCancel }) {
  const vw = V.videoWidth, vh = V.videoHeight;
  let dots = corners ? { A: [corners[0], corners[1]], B: [corners[2], corners[3]] } : (lastCorners(vw, vh) || defaultDots(vw, vh));
  dots = JSON.parse(JSON.stringify(dots));
  const mx = (ps) => ps[0][0] + ps[1][0];
  if (!corners && mx(dots.A) > mx(dots.B)) dots = { A: dots.B, B: dots.A };
  mark = { vw, vh, dots, endA, names, drag: null, onDone, onCancel };
  $('#mkSkip').hidden = !allowSkip;
  $('#mkSwap').hidden = !allowSwap;
  markText();
  camUI('mark');
  const loop = () => { if (!mark) return; drawMark(); requestAnimationFrame(loop); };
  loop();
}
function markText() {
  const n = mark.names;
  $('#markMsg').innerHTML = `Drag the four dots onto the corners of the table top (hold a dot to zoom in). <b style="color:${C.a}">Blue</b> marks <b style="color:${C.a}">${esc(n[0])}</b>'s end and <b style="color:${C.b}">red</b> marks <b style="color:${C.b}">${esc(n[1])}</b>'s end. If they're the wrong way round, tap Swap players.`;
}

function markFit() { return fit(CV.width, CV.height, mark.vw, mark.vh); }

function drawMark() {
  const { w, h, d } = sizeCanvas(CV);
  cctx.setTransform(1, 0, 0, 1, 0, 0);
  cctx.clearRect(0, 0, w, h);
  const m = markFit();
  const S2 = (p) => [m.ox + p[0] * m.k, m.oy + p[1] * m.k];
  const corners = orderCorners(...mark.dots.A, ...mark.dots.B);
  cctx.fillStyle = 'rgba(255,255,255,.12)';
  cctx.beginPath();
  corners.forEach((p, i) => { const [x, y] = S2(p); i ? cctx.lineTo(x, y) : cctx.moveTo(x, y); });
  cctx.closePath(); cctx.fill();
  drawTable(cctx, corners, m, 0.9);
  const colFor = (end) => PCOL[end === 'A' ? mark.endA : 1 - mark.endA];
  for (const end of ['A', 'B']) {
    const col = colFor(end);
    for (const p of mark.dots[end]) {
      const [x, y] = S2(p);
      cctx.fillStyle = col + '55'; cctx.strokeStyle = col; cctx.lineWidth = 3 * d;
      cctx.beginPath(); cctx.arc(x, y, 16 * d, 0, 7); cctx.fill(); cctx.stroke();
      cctx.fillStyle = '#fff'; cctx.beginPath(); cctx.arc(x, y, 2.5 * d, 0, 7); cctx.fill();
    }
    const [a, b] = mark.dots[end].map(S2);
    const name = mark.names[end === 'A' ? mark.endA : 1 - mark.endA];
    cctx.font = `600 ${16 * d}px Barlow, system-ui, sans-serif`;
    cctx.textAlign = 'center';
    const tx = (a[0] + b[0]) / 2, ty = Math.min(a[1], b[1]) - 26 * d;
    const tw = cctx.measureText(name).width + 16 * d;
    cctx.fillStyle = col; cctx.fillRect(tx - tw / 2, ty - 14 * d, tw, 24 * d);
    cctx.fillStyle = '#fff'; cctx.fillText(name, tx, ty + 4 * d);
  }
  if (mark.drag) {
    const p = mark.dots[mark.drag.k][mark.drag.i];
    const R = 72 * d, Z = 4;
    const [sx] = S2(p);
    const cx = sx < w / 2 ? w - R - 16 * d : R + 16 * d, cy = R + 16 * d;
    const size = (2 * R) / (Z * m.k);
    cctx.save();
    cctx.beginPath(); cctx.arc(cx, cy, R, 0, 7); cctx.clip();
    cctx.fillStyle = '#000'; cctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
    try { cctx.drawImage(V, p[0] - size / 2, p[1] - size / 2, size, size, cx - R, cy - R, 2 * R, 2 * R); } catch { }
    cctx.strokeStyle = '#fff'; cctx.lineWidth = 1.5 * d;
    cctx.beginPath(); cctx.moveTo(cx - R, cy); cctx.lineTo(cx + R, cy); cctx.moveTo(cx, cy - R); cctx.lineTo(cx, cy + R); cctx.stroke();
    cctx.restore();
    cctx.strokeStyle = C.ball; cctx.lineWidth = 4 * d;
    cctx.beginPath(); cctx.arc(cx, cy, R, 0, 7); cctx.stroke();
  }
}

function pointerVideo(e) {
  const r = CV.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  const m = markFit();
  return [((e.clientX - r.left) * d - m.ox) / m.k, ((e.clientY - r.top) * d - m.oy) / m.k];
}
CV.addEventListener('pointerdown', (e) => {
  if (!mark) return;
  const [x, y] = pointerVideo(e);
  const m = markFit(), d = window.devicePixelRatio || 1;
  let best = null, bd = (56 * d) / m.k;
  for (const k of ['A', 'B']) mark.dots[k].forEach((p, i) => {
    const dd = Math.hypot(p[0] - x, p[1] - y);
    if (dd < bd) { bd = dd; best = { k, i, ox: p[0] - x, oy: p[1] - y }; }
  });
  if (best) { mark.drag = best; CV.setPointerCapture(e.pointerId); e.preventDefault(); }
});
CV.addEventListener('pointermove', (e) => {
  if (!mark?.drag) return;
  const [x, y] = pointerVideo(e), g = mark.drag;
  mark.dots[g.k][g.i] = [Math.max(0, Math.min(mark.vw, x + g.ox)), Math.max(0, Math.min(mark.vh, y + g.oy))];
});
const endDrag = () => { if (mark) mark.drag = null; };
CV.addEventListener('pointerup', endDrag);
CV.addEventListener('pointercancel', endDrag);

$('#mkSwap').onclick = () => { mark.endA = 1 - mark.endA; };
$('#mkReset').onclick = () => { mark.dots = defaultDots(mark.vw, mark.vh); };
$('#lp0').onchange = $('#lp1').onchange = syncSetup;
$('#mkCancel').onclick = () => { const f = mark.onCancel; mark = null; (f || quitCam)(); };
$('#mkSkip').onclick = () => {
  const ea = mark.endA; mark = null;
  live.m.opts.tracking = false; live.m.opts.auto = 'off';
  beginMatch(null, ea);
};
$('#mkDone').onclick = () => {
  const { A, B } = mark.dots;
  const corners = orderCorners(A[0], A[1], B[0], B[1]);
  const area = Math.abs(corners.reduce((s, p, i) => { const q = corners[(i + 1) % 4]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
  if (area < mark.vw * mark.vh * 0.01) {
    info('Table looks too small', '<p>The dots are very close together. Put one on each corner of the table top, and move the phone back if the table is tiny in the picture.</p>');
    return;
  }
  rememberCorners(mark.vw, mark.vh, mark.dots);
  const cb = mark.onDone, ea = mark.endA;
  mark = null;
  cb(corners, ea);
};

/* ---------------- live match ---------------- */

function now() {
  const L = live;
  if (!L || L.t0 == null) return 0;
  if (L.paused) return L.pauseAt;
  return (performance.now() - L.t0 - L.pausedTotal) / 1000;
}

async function startMatch() {
  S.names = [$('#n1').value.trim() || 'Player 1', $('#n2').value.trim() || 'Player 2'];
  S.pointsToWin = +radio('ptw') || 11;
  S.bestOf = +radio('bo') || 5;
  S.autoPoints = radio('auto') || 'suggest';
  S.record = $('#optRec').checked;
  S.sound = $('#optSnd').checked;
  S.voice = $('#optVoice').checked;
  S.tracking = $('#optTrack').checked;
  S.remote = $('#optRemote').checked;
  saveSettings(S); syncVoice();
  voice.unlock();
  if (S.remote) remote.prime();

  const f = radio('first');
  const first = f === 'toss' ? (Math.random() < 0.5 ? 0 : 1) : +f;
  const m = newMatch({ names: S.names.slice(), pointsToWin: S.pointsToWin, bestOf: S.bestOf, firstServer: first });
  m.opts = { record: S.record, tracking: S.tracking, auto: S.tracking ? S.autoPoints : 'off' };
  const title = $('#mTitle').value.trim();
  if (title) m.title = title;
  m.track = { path: [], shots: [], rallies: [] };

  show('cam'); camUI(null); camMsg('Starting the camera…');
  let stream;
  try {
    stream = await openCamera();
  } catch (e) {
    camMsg(''); goHome();
    info('Camera not available', `<p>Rallycam needs the camera to film and track. On iPhone open <b>Settings › Apps › Safari › Camera</b> and choose Allow, then try again.</p><p class="small">${esc(e.message || e)}</p>`);
    return;
  }
  V.srcObject = stream; V.muted = true;
  try { await V.play(); } catch { }
  await waitFor(V, 'loadedmetadata', () => V.videoWidth > 0);
  camMsg('');
  const leftP = +radio('leftp') || 0;
  live = { mode: 'match', m, stream, toss: f === 'toss', liveShots: [] };
  if (m.opts.tracking) startMarking({ names: m.names, endA: leftP, allowSkip: true, onDone: beginMatch });
  else beginMatch(null, leftP);
}

async function beginMatch(corners, endA) {
  const L = live, m = L.m;
  m.corners = corners;
  m.ends = [{ t: 0, endA }];
  m.vw = V.videoWidth; m.vh = V.videoHeight;
  L.t0 = performance.now(); L.pausedTotal = 0; L.paused = false; L.pending = [];
  L.Hi = inverseOf(corners);

  if (m.opts.record) {
    if (window.MediaRecorder) {
      try {
        const mime = pickMime();
        L.rec = new MediaRecorder(L.stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: S.quality === '1080' ? 8e6 : 3.5e6 });
        m.mime = L.rec.mimeType || mime || 'video/mp4';
        L.rec.ondataavailable = (ev) => { if (ev.data?.size) L.pending.push(store.addChunk(m.id, ev.data).catch(err => console.warn(err))); };
        L.rec.start(1000);
        m.hasVideo = true;
      } catch (e) {
        L.rec = null;
        console.warn(e);
      }
    }
    if (!L.rec) toast({ title: 'Can’t record on this phone', text: 'The scoreboard and tracking still work.', timeout: 4 });
  }

  if (corners) {
    L.tracker = new BallTracker({ corners, vw: m.vw, vh: m.vh, color: S.ballColor, sens: S.sens });
    L.tracker.on('shot', (s) => {
      L.liveShots.push(s);
      if (L.liveShots.length > 30) L.liveShots.shift();
      if (s.speed && S.showSpeed) showSpeed(s.speed);
    });
    L.tracker.on('rally', onRally);
  }
  await store.persist();
  store.saveSession(m).catch(() => { });
  wakeLock();
  camUI('live');
  setView('board');
  if (S.remote) remote.start({ prev: () => addPoint(live.left), next: () => addPoint(1 - live.left), toggle: undo });
  renderLive();
  voice.say((L.toss ? `${m.names[m.firstServer]} won the toss. ` : '') + say(m));
  L.timer = setInterval(recChip, 1000);
  frameLoop();
}

let speedT = null;
function showSpeed(ms) {
  const el = $('#speedChip');
  el.textContent = speedText(ms, S.units);
  el.hidden = false;
  clearTimeout(speedT);
  speedT = setTimeout(() => { el.hidden = true; }, 4000);
}

function recChip() {
  const L = live; if (!L || L.mode !== 'match') return;
  const el = $('#recChip');
  const b = $('#bRec');
  b.className = 'chip' + (L.rec && !L.paused ? ' rec' : '');
  b.textContent = (L.paused ? 'Paused ' : L.rec ? '' : 'Not recording ') + clock(now());
  if (L.rec) {
    el.className = 'chip' + (L.paused ? '' : ' rec');
    el.textContent = (L.paused ? 'Paused ' : '') + clock(now());
  } else {
    el.className = 'chip';
    el.textContent = (L.paused ? 'Paused ' : 'Not recording ') + clock(now());
  }
}

function frameLoop() {
  const L = live;
  const tick = (ts, meta) => {
    if (live !== L || L.stopped) return;
    try {
      if (L.mode === 'match') {
        if (!L.paused && L.tracker && V.videoWidth === L.m.vw) L.tracker.process(V, now());
        drawLive();
      } else {
        const t = meta?.mediaTime ?? V.currentTime;
        // If the phone can't keep up and frames get skipped, play the video slower.
        if (L.lastMT != null) {
          L.skips = (L.skips || 0) * 0.95 + (t - L.lastMT > 0.045 ? 1 : 0);
          if (L.skips > 12 && V.playbackRate > 0.13) { V.playbackRate /= 2; L.skips = 0; }
        }
        L.lastMT = t;
        L.tracker.process(V, t);
        drawRun(t);
      }
    } catch (e) { console.error(e); }
    next();
  };
  const next = () => V.requestVideoFrameCallback ? V.requestVideoFrameCallback(tick) : requestAnimationFrame(() => tick(0, null));
  next();
}

function drawLive() {
  const L = live, m = L.m;
  const { w, h } = sizeCanvas(CV);
  cctx.setTransform(1, 0, 0, 1, 0, 0);
  cctx.clearRect(0, 0, w, h);
  if (!S.showTrail || !m.corners) return;
  if (V.videoWidth !== m.vw) return;
  const mp = fit(w, h, m.vw, m.vh), t = now();
  drawTable(cctx, m.corners, mp, 0.3);
  if (L.tracker) {
    drawTrail(cctx, L.tracker.path, t, mp);
    drawBounces(cctx, L.liveShots, t, mp, L.Hi);
  }
}

function renderLive() {
  const L = live, m = L.m, st = matchState(m);
  const eA = endAAt(m, Infinity);
  let aLeft = true;
  if (m.corners) aLeft = (m.corners[0][0] + m.corners[1][0]) <= (m.corners[2][0] + m.corners[3][0]);
  const left = aLeft ? eA : 1 - eA;
  L.left = left;
  [['#sbL', left], ['#sbR', 1 - left]].forEach(([sel, p]) => {
    const el = $(sel);
    el.querySelector('.nm').textContent = m.names[p];
    el.querySelector('.nm').style.color = PCOL[p];
    el.querySelector('.gm').textContent = m.rules.bestOf > 1 ? st.gamesWon[p] : '';
    el.querySelector('.pt').textContent = st.over ? (st.winner === p ? 'W' : '') : st.cur[p];
    el.classList.toggle('serving', st.server === p);
    el.classList.toggle('gp', st.gamePoint === p);
  });
  $('#plusL').innerHTML = `+1<small>${esc(m.names[left])}</small>`;
  $('#plusR').innerHTML = `+1<small>${esc(m.names[1 - left])}</small>`;
  $('#plusL').style.borderColor = PCOL[left];
  $('#plusR').style.borderColor = PCOL[1 - left];
  $('#tPause').textContent = L.paused ? 'Resume' : 'Pause';
  const PDARK = ['#1559b0', '#b3263f'];
  [['#bL', left], ['#bR', 1 - left]].forEach(([sel, p]) => {
    const el = $(sel), won = st.over && st.winner === p;
    el.style.background = PDARK[p];
    el.setAttribute('aria-label', `Add a point for ${m.names[p]}`);
    el.querySelector('.bname').textContent = m.names[p];
    const pts = el.querySelector('.bpts');
    pts.textContent = st.over ? (won ? 'Winner' : '') : st.cur[p];
    pts.classList.toggle('word', st.over);
    const pills = [];
    if (m.rules.bestOf > 1) pills.push(`<span class="pill">Games ${st.gamesWon[p]}</span>`);
    if (st.server === p) pills.push('<span class="pill srv">Serving</span>');
    if (st.matchPoint === p) pills.push('<span class="pill gp">Match point</span>');
    else if (st.gamePoint === p) pills.push('<span class="pill gp">Game point</span>');
    el.querySelector('.bsub').innerHTML = pills.join('');
  });
  const deuce = !st.over && st.cur[0] === st.cur[1] && st.cur[0] >= m.rules.pointsToWin - 1;
  $('#bInfo').textContent = st.over ? 'Match over' : deuce ? 'Deuce' : m.rules.bestOf > 1 ? `Game ${st.games.length + 1} · best of ${m.rules.bestOf}` : `Game to ${m.rules.pointsToWin}`;
  // What the watch shows: the score as the "song", and which button scores for whom.
  const nm = (p) => m.names[p] + (st.server === p && !st.over ? ' •' : '');
  remote.show(
    st.over ? `${m.names[st.winner]} wins` : `${nm(left)} ${st.cur[left]}–${st.cur[1 - left]} ${nm(1 - left)}`,
    `⏮ ${m.names[left]}   ⏭ ${m.names[1 - left]}   ⏯ undo`,
    m.rules.bestOf > 1 ? `Games ${st.gamesWon[left]}–${st.gamesWon[1 - left]} · Rallycam` : 'Rallycam');
  recChip();
}

let saveT = null;
function saveLive() {
  clearTimeout(saveT);
  const m = live?.m;
  if (m) saveT = setTimeout(() => store.saveSession(m).catch(() => { }), 400);
}

function addPoint(w, auto = false) {
  const L = live;
  if (!L || L.stopped || L.mode !== 'match') return;
  const m = L.m, before = matchState(m);
  if (before.over) return;
  clearSuggest();
  const t = now();
  const p = { w, t: r2(t) };
  if (auto) p.auto = true;
  const lr = L.lastRally;
  if (lr && !lr.used && t - lr.t1 < 25) { p.n = lr.n; if (lr.top) p.top = lr.top; lr.used = true; }
  m.points.push(p);
  afterPoint(before);
}

function afterPoint(before) {
  const m = live.m, st = matchState(m);
  renderLive(); saveLive();
  voice.say(say(m));
  if (st.over) {
    const w = st.winner;
    toast({
      title: `${m.names[w]} wins!`,
      text: m.rules.bestOf > 1 ? `${st.gamesWon[w]} games to ${st.gamesWon[1 - w]}` : `${st.games[0].s[w]}–${st.games[0].s[1 - w]}`,
      buttons: [{ label: 'See stats and video', primary: true, fn: finishLive }, { label: 'Undo last point', fn: undo }],
      kind: 'over',
    });
    return;
  }
  if (st.games.length > before.games.length && !S.endsPrompt) {
    const g = st.games[st.games.length - 1];
    toast({ title: `Game to ${m.names[g.winner]}, ${g.s[g.winner]}–${g.s[1 - g.winner]}`, timeout: 4 });
  } else if (st.games.length > before.games.length) {
    const g = st.games[st.games.length - 1];
    toast({
      title: `Game to ${m.names[g.winner]}, ${g.s[g.winner]}–${g.s[1 - g.winner]}`,
      text: 'Did you switch ends? Tell the app so it keeps track of who is where.',
      buttons: [{ label: 'We switched ends', primary: true, fn: switchEnds }, { label: 'We stayed', fn: () => { } }],
      timeout: 25,
    });
  } else if (S.endsPrompt && st.deciding && Math.max(...st.cur) === 5 && Math.max(...before.cur) === 4 && st.games.length === before.games.length) {
    toast({
      title: 'Change ends',
      text: 'In the deciding game players swap ends when someone reaches 5.',
      buttons: [{ label: 'We switched ends', primary: true, fn: switchEnds }, { label: 'Not now', fn: () => { } }],
      timeout: 25,
    });
  }
}

function undo() {
  const m = live?.m;
  if (!m?.points.length) return;
  hideToast();
  m.points.pop();
  renderLive(); saveLive();
  voice.say('Point taken back. ' + say(m));
}

function switchEnds() {
  const m = live.m;
  m.ends.push({ t: r2(now()), endA: 1 - endAAt(m, Infinity) });
  renderLive(); saveLive();
  voice.say('Ends switched.');
}

const rb = (b) => b && { t: r2(b.t), X: r2(b.X), Y: r2(b.Y) };
const slimShot = (s) => ({ end: s.end, t0: r2(s.t0), t1: r2(s.t1), n: s.n, speed: s.speed ? r2(s.speed) : null, bounce: rb(s.bounce), own: rb(s.own) });
function slimRally(r) {
  const top = Math.max(0, ...r.shots.map(s => s.speed || 0));
  return { t0: r2(r.t0), t1: r2(r.t1), n: r.shots.length, winnerEnd: r.winnerEnd, top: top ? r2(top) : null };
}

function onRally(r) {
  const L = live;
  if (!L) return;
  const m = L.m;
  m.track.shots.push(...r.shots.map(slimShot));
  const R = slimRally(r);
  m.track.rallies.push(R);
  L.lastRally = R;
  if (L.stopped || L.paused || m.opts.auto === 'off' || matchState(m).over) return;
  const w = playerAtEnd(m, r.winnerEnd, r.t1);
  const autoAccept = m.opts.auto === 'auto' && r.confident;
  const detail = `${R.n} shot${R.n > 1 ? 's' : ''}${R.top ? ' · fastest ' + speedText(R.top, S.units) : ''}`;
  toast({
    title: `Point to ${m.names[w]}?`,
    text: detail + (autoAccept ? ` · adding it in ${S.autoDelay} seconds` : ''),
    buttons: [
      { label: autoAccept ? 'OK' : 'Yes', primary: true, fn: () => addPoint(w, true) },
      { label: `No, ${m.names[1 - w]}`, fn: () => addPoint(1 - w, true) },
      { label: 'Not a point', fn: () => { } },
    ],
    timeout: autoAccept ? +S.autoDelay || 3 : 15,
    onTimeout: autoAccept ? () => addPoint(w, true) : null,
    kind: 'suggest',
  });
}

function togglePause() {
  const L = live;
  if (!L.paused) {
    L.pauseAt = now(); L.paused = true; L.pauseStart = performance.now();
    try { if (L.rec?.state === 'recording') L.rec.pause(); } catch { }
  } else {
    L.pausedTotal += performance.now() - L.pauseStart; L.paused = false;
    try { if (L.rec?.state === 'paused') L.rec.resume(); } catch { }
  }
  renderLive();
}

async function finishLive() {
  const L = live;
  if (!L || L.stopped) return;
  hideToast();
  if (L.paused) togglePause();
  const m = L.m;
  m.duration = r2(now());
  L.stopped = true;
  remote.stop();
  try { L.tracker?.finish(); } catch (e) { console.warn(e); }
  if (L.tracker) m.track.path = L.tracker.path;
  camUI(null); camMsg('Saving the match…');
  if (L.rec && L.rec.state !== 'inactive') await new Promise(res => { L.rec.onstop = res; L.rec.stop(); });
  await Promise.all(L.pending || []);
  stopStream(L.stream); clearInterval(L.timer); releaseWake();
  V.srcObject = null;
  m.ended = true;
  if (L.rec) {
    try {
      const blob = await store.chunkBlob(m.id, m.mime);
      if (blob) { await store.saveVideo(m.id, blob); m.hasVideo = true; } else m.hasVideo = false;
      await store.clearChunks(m.id);
    } catch (e) {
      console.warn(e);
      m.hasVideo = false;
      await info('Video not saved', '<p>The phone ran out of room for the video. The score and stats are saved.</p>');
    }
  }
  await store.saveSession(m);
  live = null; camMsg('');
  openReview(m.id);
}

async function discardLive() {
  const id = live?.m.id;
  const L = live;
  if (L) { L.stopped = true; try { if (L.rec && L.rec.state !== 'inactive') await new Promise(r => { L.rec.onstop = r; L.rec.stop(); }); } catch { } await Promise.all(L.pending || []); }
  if (id) await store.deleteSession(id).catch(() => { });
  quitCam();
}

$('#plusL').onclick = () => addPoint(live.left);
$('#plusR').onclick = () => addPoint(1 - live.left);
$('#tUndo').onclick = undo;
$('#bL').onclick = () => addPoint(live.left);
$('#bR').onclick = () => addPoint(1 - live.left);
function setView(v) {
  live.view = v;
  $('#cam').classList.toggle('board-on', v === 'board');
  $('#tView').textContent = v === 'board' ? 'Camera' : 'Scoreboard';
}
$('#tView').onclick = () => setView(live.view === 'board' ? 'camera' : 'board');
$('#stage').addEventListener('click', () => { if (live?.view === 'board' && !mark) setView('camera'); });
$('#tFav').onclick = () => {
  const m = live?.m, p = m?.points[m.points.length - 1];
  if (!p) { toast({ title: 'No points yet', text: 'Favourite a rally after it has been scored.', timeout: 3 }); return; }
  p.fav = !p.fav;
  saveLive();
  toast({ title: p.fav ? 'Saved to highlights' : 'Removed from highlights', text: pointTitle(m, m.points.length - 1), timeout: 2.5 });
};
$('#tPause').onclick = togglePause;
// Everything that isn't needed every point lives behind More, to keep the screen clear.
$('#tMore').onclick = () => {
  const m = live.m;
  const items = [
    ['pts', 'Fix the score', 'See every point, swap or delete'],
    ['ends', 'Switch ends', `${m.names[live.left]} is on the left now`],
    ['voice', S.voice ? 'Turn voice off' : 'Turn voice on', 'Reads the score after each point'],
    ...(m.corners ? [['trail', S.showTrail ? 'Hide ball trail' : 'Show ball trail', 'Drawn over the camera']] : []),
    ['end', 'End match', 'Save the score, stats and video'],
  ];
  ask('Match options', `<div class="sheet">${items.map(([k, a, b]) => `<button class="btn ${k === 'end' ? 'danger' : ''}" data-more="${k}"><span>${esc(a)}</span><small>${esc(b)}</small></button>`).join('')}</div>`,
    [{ label: 'Back to the match', value: null, cls: 'primary' }]);
  $('#dText').onclick = (e) => {
    const b = e.target.closest('[data-more]');
    if (!b) return;
    $('#dialog').hidden = true;
    ({
      pts: () => pointsSheet(live.m, () => { renderLive(); saveLive(); }),
      ends: switchEnds,
      voice: () => { S.voice = !S.voice; saveSettings(S); syncVoice(); if (S.voice) { voice.unlock(); voice.say(say(live.m)); } toast({ title: S.voice ? 'Voice on' : 'Voice off', timeout: 2 }); },
      trail: () => { S.showTrail = !S.showTrail; saveSettings(S); },
      end: endMatch,
    })[b.dataset.more]();
  };
};

async function endMatch() {
  const m = live.m;
  const v = await ask('End the match?', m.points.length ? '<p>The score, stats and video will be saved.</p>' : '<p>No points have been scored yet.</p>', [
    { label: 'Keep playing', value: 'keep' },
    { label: 'Throw away', value: 'discard', cls: 'danger' },
    { label: 'End and save', value: 'save', cls: 'primary' },
  ]);
  if (v === 'save') finishLive();
  if (v === 'discard') discardLive();
}

/* ---------------- list of points (fixing the score) ---------------- */

function pointListHTML(s, { watch = false } = {}) {
  const st = matchState(s);
  if (!s.points.length) return '<p class="muted">No points yet.</p>';
  const out = [];
  let g = -1;
  s.points.forEach((p, i) => {
    const info = st.pointInfo[i];
    if (info && info.game !== g && s.type === 'match') { g = info.game; out.push(`<div class="prow g">Game ${g + 1}</div>`); }
    let score = '';
    if (info) { const a = info.before.slice(); a[p.w]++; score = `${a[0]}–${a[1]}`; }
    const bits = [p.n ? `${p.n} shot${p.n > 1 ? 's' : ''}` : '', p.top ? 'fastest ' + speedText(p.top, S.units) : '', p.auto ? 'counted by camera' : '', watch && p.t != null ? clock(p.t) : ''].filter(Boolean).join(' · ');
    const fav = `<button class="btn star${p.fav ? ' on' : ''}" data-act="fav" data-i="${i}" aria-pressed="${!!p.fav}" aria-label="${p.fav ? 'Remove from highlights' : 'Add to highlights'}">${STAR}</button>`;
    out.push(`<div class="prow${p.fav ? ' faved' : ''}"><span class="n">${score || '–'}</span><span class="who"><span class="dot" style="background:${PCOL[p.w]}"></span>${esc(s.names[p.w])}<small>${esc(bits)}</small></span><span class="acts">${fav}${watch ? `<button class="btn" data-act="watch" data-i="${i}">Watch</button>` : ''}<button class="btn" data-act="swap" data-i="${i}" aria-label="Give this point to the other player">Swap</button><button class="btn" data-act="del" data-i="${i}" aria-label="Delete this point">Delete</button></span></div>`);
  });
  return `<div class="plist">${out.join('')}</div>`;
}

function editPoint(s, act, i) {
  if (act === 'swap') s.points[i].w = 1 - s.points[i].w;
  if (act === 'del') s.points.splice(i, 1);
  if (act === 'fav') s.points[i].fav = !s.points[i].fav;
}

// The bit of video that shows a point: its rally if the camera saw one, otherwise the seconds before it was scored.
function pointRange(s, i) {
  const p = s.points[i];
  const R = (s.track?.rallies || []).filter(r => r.t1 <= p.t + 1 && p.t - r.t1 < 25).pop();
  const a = R ? R.t0 - 1.5 : p.t - 8, b = R ? R.t1 + 1.5 : p.t + 0.5;
  return [Math.max(0, a), Math.min(b, s.duration || b)];
}

function pointTitle(s, i) {
  const st = matchState(s), p = s.points[i], info = st.pointInfo[i];
  let score = '';
  if (info) { const a = info.before.slice(); a[p.w]++; score = ` · ${a[0]}–${a[1]}${s.type === 'match' ? ` in game ${info.game + 1}` : ''}`; }
  return `Point to ${s.names[p.w]}${score}`;
}

function pointsSheet(s, onChange) {
  const render = () => { $('#dText').innerHTML = `<p>Tap Swap to give a point to the other player.</p>${pointListHTML(s)}`; };
  ask('Points', '', [{ label: 'Done', value: true, cls: 'primary' }]);
  render();
  $('#dText').onclick = (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    editPoint(s, b.dataset.act, +b.dataset.i);
    onChange(); render();
  };
}

/* ---------------- analysing a saved video ---------------- */

$('#clipFile').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) startClip(f);
});

async function loadIntoStage(url) {
  V.srcObject = null; V.preload = 'auto'; V.muted = true; V.src = url;
  await waitFor(V, 'loadedmetadata', () => V.readyState >= 1);
  V.currentTime = Math.min(1, (V.duration || 4) / 4);
  await waitFor(V, 'seeked');
}

async function startClip(file) {
  S.clipNames = [$('#c1').value.trim() || 'Left player', $('#c2').value.trim() || 'Right player'];
  S.clipRate = radio('rate') || '0.5';
  saveSettings(S);
  show('cam'); camUI(null); camMsg('Opening the video…');
  const url = URL.createObjectURL(file);
  try {
    await loadIntoStage(url);
  } catch {
    URL.revokeObjectURL(url);
    camMsg(''); show('clip');
    info('Can’t open that video', '<p>Try an MP4 or MOV filmed on a phone.</p>');
    return;
  }
  camMsg('');
  live = { mode: 'clip', file, url, title: $('#cTitle').value.trim(), names: S.clipNames.slice(), countPts: $('#clipPts').checked, rate: +S.clipRate, liveShots: [] };
  startMarking({ names: live.names, endA: 0, allowSwap: true, onDone: runAnalysis, onCancel: quitCam });
}

async function reanalyse() {
  const s = rev.s;
  RV.pause();
  show('cam'); camUI(null); camMsg('Opening the video…');
  try { await loadIntoStage(rev.url); } catch { camMsg(''); openReview(s.id); return; }
  camMsg('');
  live = { mode: 're', s, names: s.names, rate: +(S.clipRate || 0.5), liveShots: [] };
  startMarking({
    names: s.names, endA: s.ends[0].endA, corners: s.corners, allowSwap: s.type === 'clip',
    onDone: runAnalysis, onCancel: () => { live = null; V.removeAttribute('src'); openReview(s.id); },
  });
}

async function runAnalysis(corners, endA) {
  const L = live;
  L.corners = corners; L.endA = endA; L.rallies = [];
  L.vw = V.videoWidth; L.vh = V.videoHeight;
  L.Hi = inverseOf(corners);
  L.tracker = new BallTracker({ corners, vw: L.vw, vh: L.vh, color: S.ballColor, sens: S.sens });
  L.tracker.on('rally', (r) => L.rallies.push(r));
  L.tracker.on('shot', (s) => { L.liveShots.push(s); if (L.liveShots.length > 30) L.liveShots.shift(); });
  camUI('run');
  $('#runMsg').textContent = 'Tracking the ball…';
  V.currentTime = 0;
  await waitFor(V, 'seeked');
  const step = +new URLSearchParams(location.search).get('step');
  if (step) { // testing only: step through frame by frame instead of playing
    for (let t = 0; t < V.duration && !L.stopped; t += 1 / step) {
      V.currentTime = t;
      await waitFor(V, 'seeked');
      L.tracker.process(V, t);
      drawRun(t);
    }
    return finishAnalysis();
  }
  V.playbackRate = L.rate || 0.5;
  V.onended = finishAnalysis;
  frameLoop();
  try { await V.play(); } catch (e) { info('Couldn’t play the video', `<p>${esc(e.message)}</p>`); }
}

function drawRun(t) {
  const L = live;
  const { w, h } = sizeCanvas(CV);
  cctx.setTransform(1, 0, 0, 1, 0, 0);
  cctx.clearRect(0, 0, w, h);
  const mp = fit(w, h, L.vw, L.vh);
  drawTable(cctx, L.corners, mp, 0.3);
  drawTrail(cctx, L.tracker.path, t, mp);
  drawBounces(cctx, L.liveShots, t, mp, L.Hi);
  const dur = V.duration || 1;
  $('#runBar').style.width = Math.min(100, (100 * t) / dur).toFixed(1) + '%';
  $('#runMsg').textContent = `Tracking… ${clock(t)} of ${clock(dur)} · ${L.rallies.length} rallies found`;
}

$('#runStop').onclick = () => finishAnalysis();

function pointsFromRallies(s) {
  return s.track.rallies.map(R => ({ w: playerAtEnd(s, R.winnerEnd, R.t1), t: r2(R.t1 + 0.5), auto: true, n: R.n, ...(R.top ? { top: R.top } : {}) }));
}

function attachRallies(s) {
  for (const p of s.points) {
    const R = s.track.rallies.filter(r => r.t1 <= p.t + 1 && p.t - r.t1 < 25).pop();
    delete p.n; delete p.top;
    if (R) { p.n = R.n; if (R.top) p.top = R.top; }
  }
}

async function finishAnalysis() {
  const L = live;
  if (!L || L.done) return;
  L.done = true; L.stopped = true;
  V.pause(); V.onended = null;
  L.tracker.finish();
  const track = { path: L.tracker.path, shots: [], rallies: [] };
  for (const r of L.rallies) { track.shots.push(...r.shots.map(slimShot)); track.rallies.push(slimRally(r)); }
  camUI(null); camMsg('Saving…');
  let s;
  try {
    if (L.mode === 'clip') {
      s = {
        id: 'c' + Date.now().toString(36), type: 'clip', created: Date.now(), names: L.names,
        rules: { pointsToWin: 11, bestOf: 99, serveEvery: 2 }, firstServer: 0, ends: [{ t: 0, endA: L.endA }],
        corners: L.corners, vw: L.vw, vh: L.vh, duration: r2(V.duration || 0), track, points: [],
        ended: true, hasVideo: true, mime: L.file.type || 'video/mp4',
      };
      if (L.title) s.title = L.title;
      s.countPts = L.countPts;
      if (L.countPts) s.points = pointsFromRallies(s);
      await store.saveVideo(s.id, L.file);
    } else {
      s = L.s;
      s.track = track; s.corners = L.corners; s.vw = L.vw; s.vh = L.vh;
      if (s.type === 'clip') s.ends = [{ t: 0, endA: L.endA }];
      if (s.type === 'clip' && s.countPts !== false) s.points = pointsFromRallies(s);
      else attachRallies(s);
    }
    await store.saveSession(s);
  } catch (e) {
    camMsg('');
    await info('Couldn’t save', `<p>The phone may be out of space. ${esc(e.message || '')}</p>`);
    quitCam();
    return;
  }
  V.removeAttribute('src'); V.load();
  if (L.url) URL.revokeObjectURL(L.url);
  live = null; camMsg('');
  openReview(s.id);
}

/* ---------------- review ---------------- */

const RV = $('#rvv'), RC = $('#rvc'), rctx = RC.getContext('2d');
let rev = null;

async function openReview(id, opts = {}) {
  const s = await store.getSession(id);
  if (!s) return goHome();
  let blob = null;
  if (s.hasVideo) blob = await store.getVideo(id).catch(() => null);
  if (rev?.url) URL.revokeObjectURL(rev.url);
  rev = { s, blob, url: blob ? URL.createObjectURL(blob) : null, tab: opts.tab || 'stats', Hi: inverseOf(s.corners), reel: null };
  show('review');
  RV.hidden = !blob;
  $('#rvNoVideo').hidden = !!blob;
  if (blob) RV.src = rev.url; else RV.removeAttribute('src');
  $('#rvTitle').textContent = s.type === 'clip' ? 'Video analysis' : 'Match';
  $('#rvSave').hidden = $('#rvBurn').hidden = $('#rvAnalyse').hidden = !blob;
  $('#rvAnalyse').textContent = s.track?.path?.length ? 'Track the ball again' : 'Track the ball';
  $$('#rvTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === rev.tab));
  renderReview();
  const loop = () => { if (!rev || $('#review').hidden) return; reelTick(); drawReview(); requestAnimationFrame(loop); };
  loop();
  if (opts.play != null && blob) {
    await waitFor(RV, 'loadedmetadata', () => RV.readyState >= 1).catch(() => { });
    playRanges([pointRange(s, opts.play)]);
  }
}

function drawReview() {
  const { w, h } = sizeCanvas(RC);
  rctx.setTransform(1, 0, 0, 1, 0, 0);
  rctx.clearRect(0, 0, w, h);
  if (!rev.blob || !RV.videoWidth) return;
  const mp = fit(w, h, RV.videoWidth, RV.videoHeight);
  const k = mp.k * (RV.videoWidth / (rev.s.vw || RV.videoWidth));
  rctx.save();
  rctx.translate(mp.ox, mp.oy);
  drawReplay(rctx, rev.s, RV.currentTime, { k, ox: 0, oy: 0 }, RV.videoWidth * mp.k, {
    trail: $('#ovTrail').checked, score: $('#ovScore').checked, Hi: rev.Hi, units: S.units, speed: S.showSpeed,
  });
  rctx.restore();
}

function renderReview() {
  const s = rev.s, st = matchState(s), n = s.names;
  const { v } = scoreline(s);
  const d = new Date(s.created).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
  const w = st.winner;
  const games = s.type === 'match' && s.rules.bestOf > 1
    ? `<div class="games">${st.games.map(g => `<span>${g.s[0]}–${g.s[1]}</span>`).join('')}${!st.over && (st.cur[0] || st.cur[1]) ? `<span>${st.cur[0]}–${st.cur[1]} unfinished</span>` : ''}</div>` : '';
  $('#rvScore').innerHTML = `<div class="rvTitle">${s.title ? esc(s.title) : '<span class="none">No name</span>'}<button class="btn" id="rvRename">${s.title ? 'Rename' : 'Add a name'}</button></div><span style="color:${w === 0 ? C.ball : '#fff'}">${esc(n[0])}</span> ${v[0]}–${v[1]} <span style="color:${w === 1 ? C.ball : '#fff'}">${esc(n[1])}</span>${games}<small>${esc(d)}${s.duration ? ' · ' + clock(s.duration) : ''}${s.type === 'clip' ? ' · points worked out by the camera' : ''}</small>`;
  const tab = rev.tab;
  const pane = { stats: statsPane, points: pointsPane, high: highPane, land: landPane, speed: speedPane }[tab];
  $('#rvPane').innerHTML = pane();
}

$('#rvScore').addEventListener('click', async (e) => {
  if (!e.target.closest('#rvRename')) return;
  const s = rev.s;
  const v = await ask(s.title ? 'Rename match' : 'Name this match',
    `<input id="renameIn" class="search" maxlength="40" placeholder="e.g. Club night final" value="${esc(s.title || '')}">`,
    [{ label: 'Cancel', value: null }, { label: 'Save', value: 'save', cls: 'primary', fn: () => { rev.newTitle = $('#renameIn').value.trim(); } }]);
  if (v !== 'save') return;
  if (rev.newTitle) s.title = rev.newTitle; else delete s.title;
  await store.saveSession(s);
  renderReview();
});

$('#rvTabs').onclick = (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  rev.tab = b.dataset.tab;
  $$('#rvTabs button').forEach(x => x.classList.toggle('on', x === b));
  renderReview();
};

function cmpRow(label, a, b, fmt = (x) => x) {
  const ok = a != null && b != null && (a + b) > 0;
  const pa = ok ? (100 * a) / (a + b) : 50;
  return `<div class="cr"><div class="lbl"><b>${a == null ? '–' : fmt(a)}</b><span>${esc(label)}</span><b>${b == null ? '–' : fmt(b)}</b></div>
    <div class="bars"><i style="width:${ok ? pa.toFixed(1) : 0}%"></i><i style="width:${ok ? (100 - pa).toFixed(1) : 0}%"></i></div></div>`;
}

function momentumSVG(X, names) {
  const pts = X.momentum, N = pts.length - 1;
  if (N < 2) return '';
  const W = 600, H = 170, max = Math.max(3, ...pts.map(Math.abs)), mid = H / 2;
  const x = (i) => 30 + (i / N) * (W - 40), y = (v) => mid - (v / max) * (H / 2 - 16);
  const line = pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const gl = X.gameEnds.slice(0, -1).map(i => `<line x1="${x(i)}" y1="8" x2="${x(i)}" y2="${H - 8}" stroke="#fff" stroke-opacity=".25" stroke-dasharray="4 4"/>`).join('');
  return `<div class="chart"><b>Who was on top</b><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Point difference through the match">
    <rect x="30" y="8" width="${W - 40}" height="${mid - 8}" fill="${C.a}" opacity=".08"/><rect x="30" y="${mid}" width="${W - 40}" height="${mid - 8}" fill="${C.b}" opacity=".08"/>
    <line x1="30" y1="${mid}" x2="${W - 10}" y2="${mid}" stroke="#fff" stroke-opacity=".4"/>${gl}
    <polyline points="${line}" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>
    <text x="36" y="26" fill="${C.a}" font-size="15" font-weight="600">${esc(names[0])} ahead</text>
    <text x="36" y="${H - 14}" fill="${C.b}" font-size="15" font-weight="600">${esc(names[1])} ahead</text></svg></div>`;
}

function statsPane() {
  const s = rev.s, X = sessionStats(s), n = s.names, P = X.P, u = S.units;
  const sp = (v) => (v == null ? '–' : speedText(v, u));
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);
  const tracked = X.shots.length > 0;
  const kpis = [
    { b: X.fastest ? sp(X.fastest.speed) : '–', s: X.fastest ? `Fastest shot, ${n[X.fastest.p]}` : 'Fastest shot', hot: true },
    ...(tracked ? [0, 1].map(i => ({ b: sp(P[i].avgSpeed), s: `${n[i]}'s average speed`, col: PCOL[i] })) : []),
    { b: X.longest ? `${X.longest.n} shots` : '–', s: 'Longest rally' },
    { b: X.avgRally ? X.avgRally.toFixed(1) : '–', s: 'Shots per rally' },
    { b: s.points.length, s: 'Points played' },
    { b: s.duration ? clock(s.duration) : '–', s: 'Time' },
  ];
  return `<div class="kpis">${kpis.map(k => `<div class="kpi ${k.hot ? 'hot' : ''}"${k.col ? ` style="box-shadow:inset 4px 0 ${k.col}"` : ''}><b>${esc(k.b)}</b><span>${esc(k.s)}</span></div>`).join('')}</div>
  ${tracked ? '' : `<p class="tip">No ball tracking for this one${rev.blob ? '. Tap <b>Track the ball</b> above to get speeds, rallies and landing spots from the video.' : '.'}</p>`}
  <div class="cmp"><div class="hd"><span class="a">${esc(n[0])}</span><span class="b">${esc(n[1])}</span></div>
    ${cmpRow('Points won', P[0].points, P[1].points)}
    ${s.type === 'match' ? cmpRow('Won on own serve', pct(P[0].serveWon, P[0].servePlayed), pct(P[1].serveWon, P[1].servePlayed), x => x + '%') : ''}
    ${s.type === 'match' ? cmpRow('Won when receiving', pct(P[0].recvWon, P[0].recvPlayed), pct(P[1].recvWon, P[1].recvPlayed), x => x + '%') : ''}
    ${cmpRow('Best run of points', P[0].streak, P[1].streak)}
    ${tracked ? cmpRow('Average shot speed', P[0].avgSpeed, P[1].avgSpeed, x => speedNum(x, u)) : ''}
    ${tracked ? cmpRow('Top speed', P[0].topSpeed, P[1].topSpeed, x => speedNum(x, u)) : ''}
    ${tracked ? cmpRow('Shots tracked', P[0].shots, P[1].shots) : ''}
    ${tracked ? cmpRow('Shots seen landing on the table', pct(P[0].landings.length, P[0].shots), pct(P[1].landings.length, P[1].shots), x => x + '%') : ''}
  </div>
  ${momentumSVG(X, n)}
  ${tracked ? '<p class="muted small">Speeds are worked out from one camera, so treat them as close estimates.</p>' : ''}`;
}

const favIdx = (s) => s.points.map((p, i) => (p.fav ? i : -1)).filter(i => i >= 0);

function highPane() {
  const s = rev.s, idx = favIdx(s);
  if (!idx.length) return `<p class="tip">No highlights yet. Tap the star next to a point in the Points tab, or Star last rally during a match, to keep it here.</p>`;
  const len = idx.reduce((a, i) => { const r = pointRange(s, i); return a + r[1] - r[0]; }, 0);
  return `${rev.blob ? `<div class="row" style="margin-bottom:12px"><button class="btn primary" data-act="playall">Play all ${idx.length} highlight${idx.length > 1 ? 's' : ''} (${clock(len)})</button></div>` : ''}
  <div class="plist">${idx.map(i => {
    const p = s.points[i], [a, b] = pointRange(s, i);
    const bits = [p.n ? `${p.n} shots` : '', p.top ? 'fastest ' + speedText(p.top, S.units) : '', `${clock(a)}–${clock(b)}`].filter(Boolean).join(' · ');
    return `<div class="prow faved"><span class="n">${i + 1}</span><span class="who"><span class="dot" style="background:${PCOL[p.w]}"></span>${esc(pointTitle(s, i))}<small>${esc(bits)}</small></span>
      <span class="acts"><button class="btn star on" data-act="fav" data-i="${i}" aria-pressed="true" aria-label="Remove from highlights">${STAR}</button>${rev.blob ? `<button class="btn" data-act="watch" data-i="${i}">Watch</button><button class="btn" data-act="clip" data-i="${i}">Save clip</button>` : ''}</span></div>`;
  }).join('')}</div>
  <p class="muted small">Save clip makes a short video of that rally with the scoreboard on it, ready for Photos.</p>`;
}

function pointsPane() {
  return `<p class="muted small">Tap the star to keep a rally in your highlights. Swap gives a point to the other player. Watch plays that rally.</p>${pointListHTML(rev.s, { watch: !!rev.blob })}`;
}

function zones(list) {
  const z = [0, 0, 0];
  for (const b of list) {
    const depth = Math.abs(b.X - TABLE_L / 2) / (TABLE_L / 2);
    z[depth < 1 / 3 ? 0 : depth < 2 / 3 ? 1 : 2]++;
  }
  return z;
}

function landPane() {
  const s = rev.s, X = sessionStats(s);
  if (!X.shots.length) return '<p class="tip">Landing spots need ball tracking.</p>';
  return [0, 1].map(p => {
    const list = X.shots.filter(sh => sh.p === p && sh.bounce).map(sh => sh.bounce);
    const z = zones(list), tot = list.length || 1;
    return `<h2 style="color:${PCOL[p]}">Where ${esc(s.names[p])}'s shots landed</h2>
      <div class="land">${landingSVG(list.map(b => ({ ...b, c: PCOL[p] })), { label: `${s.names[p]}'s landing spots` })}</div>
      <div class="hbars" style="margin-top:10px">${['Short (near the net)', 'Middle', 'Deep (near the end)'].map((l, i) => `<div class="hb"><span>${l.split(' ')[0]}</span><span class="tr"><i style="width:${((100 * z[i]) / tot).toFixed(0)}%;background:${PCOL[p]}"></i></span><span class="c">${Math.round((100 * z[i]) / tot)}%</span></div>`).join('')}</div>
      <p class="muted small">${list.length} landing${list.length === 1 ? '' : 's'} seen.</p>`;
  }).join('');
}

function speedPane() {
  const s = rev.s, X = sessionStats(s), u = S.units;
  const sh = X.shots.filter(x => x.speed);
  if (!sh.length) return '<p class="tip">Speeds need ball tracking.</p>';
  const step = u === 'mph' ? 5 : u === 'ms' ? 2 : 10;
  const bins = new Map();
  for (const x of sh) {
    const b = Math.floor(speedNum(x.speed, u) / step) * step;
    const e = bins.get(b) || [0, 0]; e[x.p]++; bins.set(b, e);
  }
  const keys = [...bins.keys()].sort((a, b) => a - b);
  const max = Math.max(...[...bins.values()].flat());
  const rows = keys.map(k => { const e = bins.get(k); return `<div class="hb"><span>${k}–${k + step}</span><span class="tr"><i style="width:${(100 * e[0]) / max}%;background:${C.a}"></i><i style="width:${(100 * e[1]) / max}%;background:${C.b}"></i></span><span class="c">${e[0] + e[1]}</span></div>`; }).join('');
  const top = [...sh].sort((a, b) => b.speed - a.speed).slice(0, 5);
  return `<h2>How hard each of you hit</h2>
    <div class="legend"><span><i class="dot" style="background:${C.a}"></i>${esc(s.names[0])}</span><span><i class="dot" style="background:${C.b}"></i>${esc(s.names[1])}</span><span class="muted">${unitLabel(u)}</span></div>
    <div class="hbars">${rows}</div>
    <h2>Fastest shots</h2>
    <div class="plist">${top.map((x, i) => `<div class="prow"><span class="n">${i + 1}</span><span class="who"><span class="dot" style="background:${PCOL[x.p]}"></span>${esc(s.names[x.p])}<small>${speedText(x.speed, u)} · ${clock(x.t0)}</small></span><span class="acts">${rev.blob ? `<button class="btn" data-seek="${x.t0}">Watch</button>` : ''}</span></div>`).join('')}</div>`;
}

$('#rvPane').addEventListener('click', async (e) => {
  const sk = e.target.closest('[data-seek]');
  if (sk) { seekPlay(+sk.dataset.seek - 1.5); return; }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const s = rev.s, i = +b.dataset.i;
  if (b.dataset.act === 'watch') { playRanges([pointRange(s, i)]); return; }
  if (b.dataset.act === 'playall') { playRanges(favIdx(s).map(j => pointRange(s, j))); return; }
  if (b.dataset.act === 'clip') { exportVideo(pointRange(s, i), `-point-${i + 1}`); return; }
  editPoint(s, b.dataset.act, i);
  await store.saveSession(s);
  renderReview();
});

// Plays one or more stretches of the video back to back, then stops.
function playRanges(ranges) {
  if (!ranges.length || !rev?.blob) return;
  rev.reel = { ranges, i: 0 };
  seekPlay(ranges[0][0]);
}
function reelTick() {
  const r = rev.reel;
  if (!r || RV.paused || RV.seeking) return;
  const cur = r.ranges[r.i];
  if (RV.currentTime < cur[0] - 1 || RV.currentTime > cur[1] + 3) { rev.reel = null; return; } // user scrubbed away
  if (RV.currentTime >= cur[1]) {
    r.i++;
    if (r.i >= r.ranges.length) { RV.pause(); rev.reel = null; return; }
    RV.currentTime = r.ranges[r.i][0];
  }
}

function seekPlay(t) {
  RV.currentTime = Math.max(0, t);
  RV.play().catch(() => { });
  $('#rvStage').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function fileName(s, extra, type) {
  const d = new Date(s.created);
  const ext = (type || '').includes('webm') ? 'webm' : (type || '').includes('quicktime') ? 'mov' : 'mp4';
  const t = s.title ? '-' + s.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) : '';
  return `rallycam${t}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${extra}.${ext}`;
}

// Opens the iPhone share sheet, where "Save Video" puts it in Photos.
async function shareBlob(blob, name) {
  const type = (blob.type || 'video/mp4').split(';')[0];
  const file = new File([blob], name, { type });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }); return; }
  } catch (e) {
    if (e.name === 'AbortError') return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

$('#rvSave').onclick = () => shareBlob(rev.blob, fileName(rev.s, '', rev.blob.type));
$('#rvAnalyse').onclick = reanalyse;
$('#rvDelete').onclick = async () => {
  const v = await ask('Delete this?', '<p>The video, score and stats will be gone from the app. Anything you saved to Photos stays there.</p>', [
    { label: 'Cancel', value: false }, { label: 'Delete', value: true, cls: 'danger' }]);
  if (!v) return;
  RV.pause();
  await store.deleteSession(rev.s.id);
  goHome();
};

$('#rvBurn').onclick = () => exportVideo(null, '-scoreboard');

async function exportVideo(range, suffix) {
  const s = rev.s;
  RV.pause();
  let cancel = false;
  ask('Making your video', '<p>This plays the video through once with the scoreboard and ball trail drawn on. Keep this screen open.</p><div class="prog"><i id="bProg"></i></div>', [
    { label: 'Cancel', value: 'x', fn: () => { cancel = true; } }]);
  let out;
  try {
    out = await burnIn(s, () => cancel, range);
  } catch (e) {
    $('#dialog').hidden = true;
    info('Couldn’t make the video', `<p>This phone may not support it. You can still save the plain video.</p><p class="small">${esc(e.message || e)}</p>`);
    return;
  }
  if (cancel || !out) return;
  $('#dialog').hidden = true;
  ask('Your video is ready', '<p>Tap Save, then choose <b>Save Video</b> to put it in Photos.</p>', [
    { label: 'Close', value: false },
    { label: 'Save', value: true, cls: 'primary', fn: () => shareBlob(out, fileName(s, suffix, out.type)) }]);
}

async function burnIn(s, cancelled, range = null) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) throw new Error('Video export isn’t supported here.');
  const v = document.createElement('video');
  v.playsInline = true; v.preload = 'auto'; v.src = rev.url;
  v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  document.body.append(v);
  try {
    await waitFor(v, 'loadedmetadata', () => v.readyState >= 1);
    const W = Math.min(1280, v.videoWidth) & ~1, H = Math.round((v.videoHeight * W) / v.videoWidth) & ~1;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d');
    const stream = cv.captureStream(30);
    let ac = null;
    try {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      const src = ac.createMediaElementSource(v), dst = ac.createMediaStreamDestination();
      src.connect(dst);
      dst.stream.getAudioTracks().forEach(t => stream.addTrack(t));
    } catch { ac = null; v.muted = true; }
    const mime = pickMime();
    const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 6e6 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const k = (W / v.videoWidth) * (v.videoWidth / (s.vw || v.videoWidth));
    const opts = { trail: $('#ovTrail').checked, score: true, Hi: rev.Hi, units: S.units, speed: S.showSpeed };
    const [from, to] = range || [0, Infinity];
    if (from > 0) { v.currentTime = from; await waitFor(v, 'seeked'); }
    x.drawImage(v, 0, 0, W, H);
    rec.start(1000);
    await v.play();
    await new Promise(res => {
      const draw = () => {
        if (cancelled() || v.ended || v.currentTime >= to) return res();
        x.drawImage(v, 0, 0, W, H);
        drawReplay(x, s, v.currentTime, { k, ox: 0, oy: 0 }, W, opts);
        const pb = document.getElementById('bProg');
        if (pb) pb.style.width = ((100 * (v.currentTime - from)) / ((Math.min(to, v.duration) - from) || 1)).toFixed(1) + '%';
        requestAnimationFrame(draw);
      };
      v.onended = res;
      draw();
    });
    v.pause();
    await new Promise(r => { rec.onstop = r; rec.stop(); });
    ac?.close();
    if (cancelled()) return null;
    return new Blob(chunks, { type: rec.mimeType || mime || 'video/mp4' });
  } finally {
    v.remove();
  }
}

/* ---------------- settings ---------------- */

function fillVoices() {
  const vs = voice.voices();
  $('#sVoice').innerHTML = `<option value="">Phone default</option>` + vs.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)} (${esc(v.lang)})</option>`).join('');
  $('#sVoice').value = S.voiceURI || '';
}
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = () => { if (!$('#settings').hidden) fillVoices(); };

async function openSettings() {
  fillVoices();
  $('#sRate').value = S.voiceRate;
  $('#sVoiceOn').checked = S.voice;
  $('#sRemote').checked = S.remote;
  $('#sEnds').checked = S.endsPrompt;
  $('#sTrail').checked = S.showTrail;
  $('#sSpeedTag').checked = S.showSpeed;
  setRadio('bc', S.ballColor); setRadio('un', S.units); setRadio('q', S.quality);
  setRadio('vm', S.voiceMode); setRadio('sap', S.autoPoints); setRadio('ad', S.autoDelay); setRadio('sens', S.sens);
  const u = await store.usage();
  $('#sUsage').textContent = u?.usage ? `Rallycam is using ${(u.usage / 1e6).toFixed(0)} MB${u.quota ? ` of about ${(u.quota / 1e9).toFixed(1)} GB it's allowed` : ''}.` : '';
  show('settings');
}
$('#settings').addEventListener('change', () => {
  S.voiceURI = $('#sVoice').value;
  S.voiceRate = +$('#sRate').value;
  S.ballColor = radio('bc') || 'auto';
  S.units = radio('un') || 'kmh';
  S.quality = radio('q') || '720';
  S.voice = $('#sVoiceOn').checked;
  S.remote = $('#sRemote').checked;
  S.voiceMode = radio('vm') || 'full';
  S.autoPoints = radio('sap') || 'suggest';
  S.autoDelay = +radio('ad') || 3;
  S.endsPrompt = $('#sEnds').checked;
  S.sens = radio('sens') || 'normal';
  S.showTrail = $('#sTrail').checked;
  S.showSpeed = $('#sSpeedTag').checked;
  saveSettings(S); syncVoice();
});
$('#sGuide').onclick = () => { S.guideSeen = false; saveSettings(S); goHome(); };
$('#guideOk').onclick = () => { S.guideSeen = true; saveSettings(S); $('#guide').hidden = true; };
$('#sTest').onclick = () => { syncVoice(); voice.unlock(); voice.say(S.voiceMode === 'score' ? '10, 9. Game point, Freddie.' : '10, 9. Game point, Freddie. Sam to serve.', true); };
$('#sWipe').onclick = async () => {
  const v = await ask('Delete everything?', '<p>Every match, video and stat in Rallycam will be deleted. Videos you saved to Photos stay there. This can’t be undone.</p>', [
    { label: 'Cancel', value: false }, { label: 'Delete everything', value: true, cls: 'danger' }]);
  if (!v) return;
  for (const s of await store.listSessions()) await store.deleteSession(s.id);
  for (const id of await store.orphanChunkIds()) await store.clearChunks(id);
  openSettings();
};

/* ---------------- start up ---------------- */

async function recover() {
  let n = 0;
  try {
    for (const id of await store.orphanChunkIds()) {
      const s = await store.getSession(id);
      if (!s) { await store.clearChunks(id); continue; }
      const blob = await store.chunkBlob(id, s.mime);
      if (blob) { await store.saveVideo(id, blob); s.hasVideo = true; }
      s.ended = true;
      await store.saveSession(s);
      await store.clearChunks(id);
      n++;
    }
    for (const s of await store.listSessions()) {
      if (!s.ended) { s.ended = true; await store.saveSession(s); }
    }
  } catch (e) { console.warn(e); }
  if (n) {
    $('#recoverNote').hidden = false;
    $('#recoverNote').textContent = `Rallycam closed during a match, so it rescued what it had recorded (${n} match${n > 1 ? 'es' : ''}). It's in your list below.`;
  }
}

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
await recover();
renderHome();

// For debugging from the browser console.
window.rallycam = { get live() { return live; }, get rev() { return rev; }, remote };
