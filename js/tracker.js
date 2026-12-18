// Ball tracker. Runs on the phone with plain image maths (no download needed):
// 1. finds small things that just got brighter (white ball) or more orange (orange ball),
// 2. links them frame to frame into a flight path,
// 3. maps the path onto the table using the four corners you marked,
// 4. splits it into shots (direction changes) and bounces (the ball dips then rises).
// Speeds come from one camera, so treat them as close estimates.

export const TABLE_L = 2.74, TABLE_W = 1.525;

export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return [...solve(A, b), 1];
}

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}

export function project(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export function invert(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map(v => v / det);
}

// Corners come as two at end A and two at end B; this pairs them so the long sides don't cross.
export function orderCorners(a0, a1, b0, b1) {
  const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  return d(a1, b0) + d(a0, b1) <= d(a1, b1) + d(a0, b0) ? [a0, a1, b0, b1] : [a0, a1, b1, b0];
}

export function tableHomography(corners) {
  return homography(corners, [[0, 0], [0, TABLE_W], [TABLE_L, TABLE_W], [TABLE_L, 0]]);
}

export class BallTracker {
  constructor({ corners, vw, vh, color = 'auto', procW = 480, sens = 'normal' }) {
    this.vw = vw; this.vh = vh;
    this.s = Math.min(1, procW / vw);
    const s = this.s;
    this.pw = Math.round(vw * s); this.ph = Math.round(vh * s);
    this.cv = document.createElement('canvas');
    this.cv.width = this.pw; this.cv.height = this.ph;
    this.ctx = this.cv.getContext('2d', { willReadFrequently: true });
    this.color = color;
    // Sensitivity: how big a change counts, and how fast something must move to be the ball.
    [this.TL, this.TO, this.fastK] = { low: [22, 36, 0.7], high: [12, 22, 0.45] }[sens] || [16, 28, 0.55];

    const pc = corners.map(([x, y]) => [x * s, y * s]);
    this.H = tableHomography(pc);
    this.Hv = tableHomography(corners); // video-pixel version for drawing
    const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const ea = mid(pc[0], pc[1]), eb = mid(pc[2], pc[3]);
    this.lenPx = Math.hypot(ea[0] - eb[0], ea[1] - eb[1]);
    this.ballPx = Math.max(1.5, 0.04 / TABLE_L * this.lenPx);

    const xs = pc.map(p => p[0]), ys = pc.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const tw = x1 - x0, th = y1 - y0;
    this.rx = Math.max(0, Math.floor(x0 - 0.25 * tw));
    this.ry = Math.max(0, Math.floor(y0 - Math.max(1.6 * th, 0.4 * tw)));
    this.rw = Math.min(this.pw, Math.ceil(x1 + 0.25 * tw)) - this.rx;
    this.rh = Math.min(this.ph, Math.ceil(y1 + 0.3 * th)) - this.ry;

    const n = this.rw * this.rh;
    this.L = [new Int16Array(n), new Int16Array(n), new Int16Array(n)];
    this.O = [new Int16Array(n), new Int16Array(n), new Int16Array(n)];
    this.mask = new Uint8Array(n);
    this.seen = new Uint8Array(n);
    this.stack = new Int32Array(n);
    this.frames = 0;

    this.minArea = Math.max(1, 0.2 * this.ballPx ** 2);
    this.maxArea = 6 * this.ballPx ** 2 + this.ballPx * 0.25 * this.lenPx + 4;
    this.maxDim = 0.22 * this.lenPx + 3 * this.ballPx;

    this.tracks = [];
    this.active = null;
    this.rally = null;
    this.path = [];      // [t, x, y] in video pixels, for replays
    this.rallies = [];
    this.handlers = {};
    this.lastT = 0;
  }

  on(type, fn) { (this.handlers[type] ||= []).push(fn); return this; }
  emit(type, data) { for (const f of this.handlers[type] || []) f(data); }

  // Feed one frame. source is a <video> or canvas; t is seconds on the video's clock.
  process(source, t) {
    if (t <= this.lastT && this.frames) return;
    this.lastT = t;
    const { ctx, rx, ry, rw, rh } = this;
    ctx.drawImage(source, 0, 0, this.pw, this.ph);
    const d = ctx.getImageData(rx, ry, rw, rh).data;
    const k = this.frames % 3, k1 = (this.frames + 2) % 3, k2 = (this.frames + 1) % 3;
    const L = this.L[k], O = this.O[k], L1 = this.L[k1], O1 = this.O[k1], L2 = this.L[k2], O2 = this.O[k2];
    const n = rw * rh, mask = this.mask;
    const B = this.B || (this.B = new Int16Array(n)), Gc = this.Gc || (this.Gc = new Int16Array(n)), R = this.R || (this.R = new Int16Array(n));
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const r = d[j], g = d[j + 1], b = d[j + 2];
      L[i] = (r * 77 + g * 150 + b * 29) >> 8;
      O[i] = r - b;
      R[i] = r; Gc[i] = g; B[i] = b;
    }
    this.frames++;
    if (this.frames < 3) return;

    const white = this.color !== 'orange', orange = this.color !== 'white';
    const { TL, TO } = this;
    let on = 0;
    for (let i = 0; i < n; i++) {
      const l = L[i], o = O[i];
      // White ball: brighter than the last two frames and not reddish (skin is reddish).
      // Orange ball: much more orange than before, and properly orange rather than skin-toned.
      const m = (white && l > 100 && l - L1[i] > TL && l - L2[i] > TL && B[i] * 5 > R[i] * 4) ||
                (orange && o > 70 && Gc[i] * 100 < R[i] * 72 && o - O1[i] > TO && o - O2[i] > TO);
      mask[i] = m ? 1 : 0;
      on += m;
    }
    // Too much changed at once: lights flickered or the camera moved.
    const cands = on > n * 0.06 ? [] : this.blobs();
    this.step(cands, t);
  }

  blobs() {
    const { rw, rh, mask, seen, stack } = this;
    seen.fill(0);
    const out = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || seen[i]) continue;
      let sp = 0, area = 0, sx = 0, sy = 0, x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
      stack[sp++] = i; seen[i] = 1;
      while (sp) {
        const p = stack[--sp], x = p % rw, y = (p / rw) | 0;
        area++; sx += x; sy += y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= rh) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx; if (xx < 0 || xx >= rw) continue;
            const q = yy * rw + xx;
            if (mask[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
          }
        }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (area < this.minArea || area > this.maxArea || bw > this.maxDim || bh > this.maxDim) continue;
      if (area / (bw * bh) < 0.12) continue;
      out.push({ x: this.rx + sx / area, y: this.ry + sy / area, area });
      if (out.length > 40) break;
    }
    return out;
  }

  step(cands, t) {
    const pairs = [];
    for (const tr of this.tracks) {
      const dt = t - tr.t;
      const px = tr.x + tr.vx * dt, py = tr.y + tr.vy * dt;
      const sp = Math.hypot(tr.vx, tr.vy);
      const gate = tr.hits < 2 ? 0.28 * this.lenPx : 3 * this.ballPx + 0.6 * sp * dt + 0.05 * this.lenPx;
      cands.forEach((c, ci) => {
        const dd = Math.hypot(c.x - px, c.y - py);
        if (dd < gate) pairs.push([dd + (tr === this.active ? -5 : 0) - tr.hits * 0.2, tr, ci]);
      });
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const usedT = new Set(), usedC = new Set();
    for (const [, tr, ci] of pairs) {
      if (usedT.has(tr) || usedC.has(ci)) continue;
      usedT.add(tr); usedC.add(ci);
      const c = cands[ci], dt = Math.max(1e-3, t - tr.t);
      const vx = (c.x - tr.x) / dt, vy = (c.y - tr.y) / dt;
      tr.vx = tr.hits > 1 ? 0.4 * tr.vx + 0.6 * vx : vx;
      tr.vy = tr.hits > 1 ? 0.4 * tr.vy + 0.6 * vy : vy;
      tr.x = c.x; tr.y = c.y; tr.t = t; tr.hits++;
      tr.pts.push([t, c.x, c.y]);
      tr.travel += Math.hypot(vx, vy) * dt;
    }
    cands.forEach((c, ci) => {
      if (!usedC.has(ci)) this.tracks.push({ x: c.x, y: c.y, t, vx: 0, vy: 0, hits: 1, travel: 0, pts: [[t, c.x, c.y]], sent: 0 });
    });

    this.tracks = this.tracks.filter(tr => {
      if (t - tr.t <= 0.12) return true;
      if (tr === this.active) this.active = null;
      return false;
    });
    if (this.tracks.length > 14) {
      this.tracks.sort((a, b) => (b === this.active) - (a === this.active) || b.hits - a.hits);
      this.tracks.length = 14;
    }

    // A ball in play moves fast; people and shadows mostly don't.
    const fast = tr => tr.travel / Math.max(0.02, tr.t - tr.pts[0][0]) > this.fastK * this.lenPx;
    const ok = tr => !tr.dead && tr.hits >= 3 && tr.travel > 0.06 * this.lenPx && fast(tr);
    if (this.active && this.active.hits > 8) {
      const p = this.active.pts, a = p[p.length - 8], b = p[p.length - 1];
      if (Math.hypot(b[1] - a[1], b[2] - a[2]) / Math.max(0.02, b[0] - a[0]) < 0.25 * this.lenPx) { this.active.dead = true; this.active = null; }
    }
    if (!this.active || !this.tracks.includes(this.active)) {
      let best = null;
      for (const tr of this.tracks) if (ok(tr) && (!best || tr.hits > best.hits)) best = tr;
      this.active = best;
    }
    if (this.active) {
      const tr = this.active;
      for (; tr.sent < tr.pts.length; tr.sent++) this.ballPoint(...tr.pts[tr.sent]);
    }
    if (this.rally && t - this.rally.lastT > 1.2) this.endRally();
  }

  ballPoint(t, x, y) {
    const [X, Y] = project(this.H, x, y);
    const vx = x / this.s, vy = y / this.s;
    this.path.push([Math.round(t * 100) / 100, Math.round(vx), Math.round(vy)]);
    if (!this.rally) this.rally = { t0: t, lastT: t, pts: [], sentShots: 0 };
    const r = this.rally;
    r.pts.push({ t, x, y, X, Y });
    r.lastT = t;
    this.emit('ball', { t, x: vx, y: vy, X, Y });
    if (r.pts.length % 4 === 0) {
      const a = this.analyse(r.pts);
      // A shot is finished once the next one has started.
      for (; r.sentShots < a.shots.length - 1; r.sentShots++) this.emit('shot', a.shots[r.sentShots]);
    }
  }

  analyse(pts) {
    const out = { shots: [] };
    if (pts.length < 4) return out;
    const X = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)].X, b = p.X, c = pts[Math.min(pts.length - 1, i + 1)].X;
      return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
    });
    const sgn = v => (v > 0.6 ? 1 : v < -0.6 ? -1 : 0);
    const v = X.map((x, i) => (i ? (x - X[i - 1]) / Math.max(1e-3, pts[i].t - pts[i - 1].t) : 0));
    const segs = [];
    let dir = 0, start = 0;
    for (let i = 1; i < pts.length; i++) {
      const s = sgn(v[i]);
      if (!s) continue;
      if (!dir) { dir = s; continue; }
      const next = i + 1 < pts.length ? sgn(v[i + 1]) : s;
      if (s !== dir && (next === s || next === 0)) {
        segs.push({ i0: start, i1: i - 1, dir });
        start = i - 1; dir = s;
      }
    }
    if (dir) segs.push({ i0: start, i1: pts.length - 1, dir });

    const bp = this.ballPx;
    for (const sg of segs) {
      const P = pts.slice(sg.i0, sg.i1 + 1);
      const shot = { end: sg.dir > 0 ? 'A' : 'B', t0: P[0].t, t1: P[P.length - 1].t, n: P.length, speed: null, bounce: null, own: null };
      // Speed only from points over or near the table: high above the ends the flat-table maths falls apart.
      const idx = [];
      for (let k = 0; k < P.length; k++) {
        const q = P[k];
        if (q.X > -0.3 && q.X < TABLE_L + 0.3 && q.Y > -0.8 && q.Y < TABLE_W + 0.8) idx.push(k);
      }
      if (idx.length >= 3) {
        const a = idx[idx.length >= 5 ? 1 : 0], b = idx[idx.length - (idx.length >= 5 ? 2 : 1)];
        const dt = P[b].t - P[a].t;
        const sp = dt > 0.03 ? Math.abs(X[sg.i0 + b] - X[sg.i0 + a]) / dt : null;
        if (sp && sp > 1 && sp < 45) shot.speed = sp;
      }
      for (let k = 1; k < P.length - 1; k++) {
        const y = P[k].y, ya = P[Math.max(0, k - 2)].y, yb = P[Math.min(P.length - 1, k + 2)].y;
        if (y >= P[k - 1].y && y >= P[k + 1].y && (y - ya) + (y - yb) > 0.6 * bp && y - ya > 0.15 * bp && y - yb > 0.15 * bp) {
          const { X: bx, Y: by } = P[k];
          if (bx > -0.15 && bx < TABLE_L + 0.15 && by > -0.15 && by < TABLE_W + 0.15) {
            const b = { t: P[k].t, X: bx, Y: by };
            const far = sg.dir > 0 ? bx > TABLE_L / 2 : bx < TABLE_L / 2;
            if (far) shot.bounce = b; else shot.own = b;
          }
        }
      }
      out.shots.push(shot);
    }
    return out;
  }

  endRally() {
    const r = this.rally;
    this.rally = null;
    if (!r || r.pts.length < 6 || r.lastT - r.t0 < 0.35) return;
    const { shots } = this.analyse(r.pts);
    if (!shots.length) return;
    for (; r.sentShots < shots.length; r.sentShots++) this.emit('shot', shots[r.sentShots]);
    const last = shots[shots.length - 1];
    const winnerEnd = last.bounce ? last.end : (last.end === 'A' ? 'B' : 'A');
    const confident = shots.length >= 2 && last.n >= 5;
    const rally = { t0: r.t0, t1: r.lastT, shots, winnerEnd, confident };
    this.rallies.push(rally);
    this.emit('rally', rally);
  }

  finish() { this.endRally(); }
}
