// Drawing on top of video: table outline, ball trail, bounces, speed and the scoreboard.
import { invert, project, tableHomography, TABLE_L, TABLE_W } from './tracker.js';
import { matchState } from './match.js';
import { speedText } from './stats.js';

export const C = { ball: '#ff7a1f', a: '#4fb3ff', b: '#ff4d6d', ink: '#ffffff', panel: 'rgba(6,22,48,.82)' };

// How a video of vw×vh sits inside a box of cw×ch with object-fit: contain.
export function fit(cw, ch, vw, vh) {
  const k = Math.min(cw / vw, ch / vh);
  return { k, ox: (cw - vw * k) / 2, oy: (ch - vh * k) / 2 };
}
const P = (m, x, y) => [m.ox + x * m.k, m.oy + y * m.k];

export function inverseOf(corners) {
  return corners ? invert(tableHomography(corners)) : null;
}

export function drawTable(ctx, corners, m, alpha = 0.55) {
  if (!corners) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  corners.forEach(([x, y], i) => { const [a, b] = P(m, x, y); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
  ctx.closePath();
  ctx.stroke();
  const Hi = inverseOf(corners);
  const n0 = project(Hi, TABLE_L / 2, -0.15), n1 = project(Hi, TABLE_L / 2, TABLE_W + 0.15);
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(...P(m, ...n0)); ctx.lineTo(...P(m, ...n1));
  ctx.stroke();
  ctx.restore();
}

function lowerBound(path, t) {
  let lo = 0, hi = path.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (path[mid][0] < t) lo = mid + 1; else hi = mid; }
  return lo;
}

export function drawTrail(ctx, path, t, m, span = 0.5) {
  if (!path?.length) return;
  const i0 = lowerBound(path, t - span), i1 = lowerBound(path, t + 1e-3);
  if (i1 - i0 < 1) return;
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = i0 + 1; i < i1; i++) {
    const a = path[i - 1], b = path[i];
    if (b[0] - a[0] > 0.15) continue;
    const f = 1 - (t - b[0]) / span;
    ctx.strokeStyle = `rgba(255,122,31,${(0.15 + 0.85 * f).toFixed(2)})`;
    ctx.lineWidth = 2 + 4 * f;
    ctx.beginPath(); ctx.moveTo(...P(m, a[1], a[2])); ctx.lineTo(...P(m, b[1], b[2])); ctx.stroke();
  }
  const last = path[i1 - 1];
  if (t - last[0] < 0.1) {
    const [x, y] = P(m, last[1], last[2]);
    ctx.fillStyle = C.ball; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 7, 0, 7); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

export function drawBounces(ctx, shots, t, m, Hi) {
  if (!Hi || !shots) return;
  ctx.save();
  for (const s of shots) {
    for (const b of [s.own, s.bounce]) {
      if (!b || b.t > t || t - b.t > 1.2) continue;
      const f = 1 - (t - b.t) / 1.2;
      const [x, y] = P(m, ...project(Hi, b.X, b.Y));
      ctx.strokeStyle = `rgba(255,255,255,${f.toFixed(2)})`;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(x, y, 10 + 18 * (1 - f), (10 + 18 * (1 - f)) * 0.45, 0, 0, 7); ctx.stroke();
    }
  }
  ctx.restore();
}

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// Scoreboard as it stood at time t of the video.
export function drawScoreboard(ctx, s, t, x, y, u) {
  const sub = { ...s, points: s.points.filter(p => p.t <= t) };
  const st = matchState(sub);
  const rowH = 30 * u, w = 230 * u, pad = 10 * u;
  ctx.save();
  ctx.fillStyle = C.panel;
  rr(ctx, x, y, w, rowH * 2 + pad, 10 * u); ctx.fill();
  ctx.textBaseline = 'middle';
  [0, 1].forEach(i => {
    const cy = y + pad / 2 + rowH * i + rowH / 2;
    if (st.server === i) { ctx.fillStyle = C.ball; ctx.beginPath(); ctx.arc(x + 14 * u, cy, 5 * u, 0, 7); ctx.fill(); }
    ctx.fillStyle = C.ink;
    ctx.font = `600 ${18 * u}px "Barlow Condensed", system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(fitText(ctx, s.names[i], 120 * u), x + 26 * u, cy);
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,.6)';
    ctx.fillText(String(st.gamesWon[i]), x + 168 * u, cy);
    ctx.fillStyle = st.over && st.winner === i ? C.ball : C.ink;
    ctx.font = `800 ${22 * u}px "Barlow Condensed", system-ui, sans-serif`;
    ctx.fillText(st.over ? (st.winner === i ? 'WIN' : '') : String(st.cur[i]), x + 206 * u, cy);
  });
  ctx.restore();
}

function fitText(ctx, txt, max) {
  if (ctx.measureText(txt).width <= max) return txt;
  while (txt.length > 1 && ctx.measureText(txt + '…').width > max) txt = txt.slice(0, -1);
  return txt + '…';
}

export function drawSpeed(ctx, shots, t, x, y, u, units) {
  let cur = null;
  for (const s of shots || []) if (s.speed && s.t0 <= t && t - s.t1 < 1.2) cur = s;
  if (!cur) return;
  const txt = speedText(cur.speed, units);
  ctx.save();
  ctx.font = `800 ${24 * u}px "Barlow Condensed", system-ui, sans-serif`;
  const w = ctx.measureText(txt).width + 24 * u;
  ctx.fillStyle = C.ball;
  rr(ctx, x - w, y, w, 36 * u, 8 * u); ctx.fill();
  ctx.fillStyle = '#1a0a00';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(txt, x - w / 2, y + 18 * u);
  ctx.restore();
}

// Everything for one moment of a saved session.
export function drawReplay(ctx, s, t, m, W, opts) {
  const u = Math.max(0.7, Math.min(2.2, W / 640));
  if (opts.trail && s.track) {
    drawTrail(ctx, s.track.path, t, m);
    drawBounces(ctx, s.track.shots, t, m, opts.Hi);
    if (opts.speed !== false) drawSpeed(ctx, s.track.shots, t, W - 12 * u, 12 * u, u, opts.units);
  }
  if (opts.score && s.points.length) drawScoreboard(ctx, s, t, 12 * u, 12 * u, u);
}

// Top-down table picture with landing spots, as SVG markup.
export function landingSVG(spots, opts = {}) {
  const L = TABLE_L, Wd = TABLE_W, k = 100;
  const dots = spots.map(d => {
    const x = Math.max(-0.1, Math.min(L + 0.1, d.X)) * k, y = Math.max(-0.1, Math.min(Wd + 0.1, d.Y)) * k;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5" fill="${d.c}" stroke="#fff" stroke-width="1.2" opacity=".9"/>`;
  }).join('');
  return `<svg viewBox="-14 -14 ${L * k + 28} ${Wd * k + 28}" role="img" aria-label="${opts.label || 'Landing spots on the table'}">
    <rect x="-14" y="-14" width="${L * k + 28}" height="${Wd * k + 28}" rx="10" fill="#08254d"/>
    <rect x="0" y="0" width="${L * k}" height="${Wd * k}" fill="#1559b0" stroke="#fff" stroke-width="3"/>
    <line x1="0" y1="${Wd * k / 2}" x2="${L * k}" y2="${Wd * k / 2}" stroke="#fff" stroke-width="1.2" opacity=".7"/>
    <line x1="${L * k / 2}" y1="-8" x2="${L * k / 2}" y2="${Wd * k + 8}" stroke="#e8eef8" stroke-width="5"/>
    ${dots}
  </svg>`;
}
