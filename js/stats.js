import { matchState, playerAtEnd } from './match.js';

export const unitLabel = (units) => ({ mph: 'mph', ms: 'm/s' }[units] || 'km/h');
// m/s gets one decimal place because the numbers are small.
export function speedNum(ms, units) {
  if (units === 'ms') return Math.round(ms * 10) / 10;
  return Math.round(ms * (units === 'mph' ? 2.237 : 3.6));
}
export function speedText(ms, units) {
  if (ms == null) return '–';
  return `${units === 'ms' ? speedNum(ms, units).toFixed(1) : speedNum(ms, units)} ${unitLabel(units)}`;
}

export function clock(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}

// Shots with who hit them filled in.
export function shotsWithPlayers(s) {
  return (s.track?.shots || []).map(sh => ({ ...sh, p: playerAtEnd(s, sh.end, sh.t0) }));
}

export function sessionStats(s) {
  const st = matchState(s);
  const P = [0, 1].map(() => ({ points: 0, serveWon: 0, servePlayed: 0, recvWon: 0, recvPlayed: 0, streak: 0, shots: 0, speeds: [], landings: [] }));
  let run = [0, 0];
  const momentum = [0];
  s.points.forEach((p, i) => {
    const info = st.pointInfo[i];
    P[p.w].points++;
    if (info) {
      const sv = info.server;
      P[sv].servePlayed++; P[1 - sv].recvPlayed++;
      if (p.w === sv) P[sv].serveWon++; else P[p.w].recvWon++;
    }
    run[p.w]++; run[1 - p.w] = 0;
    P[p.w].streak = Math.max(P[p.w].streak, run[p.w]);
    momentum.push(momentum[momentum.length - 1] + (p.w === 0 ? 1 : -1));
  });

  const shots = shotsWithPlayers(s);
  let fastest = null;
  for (const sh of shots) {
    const q = P[sh.p];
    q.shots++;
    if (sh.speed) {
      q.speeds.push(sh.speed);
      if (!fastest || sh.speed > fastest.speed) fastest = sh;
    }
    if (sh.bounce) q.landings.push(sh.bounce);
  }
  for (const q of P) {
    q.avgSpeed = q.speeds.length ? q.speeds.reduce((a, b) => a + b, 0) / q.speeds.length : null;
    q.topSpeed = q.speeds.length ? Math.max(...q.speeds) : null;
  }

  const rallies = s.track?.rallies || [];
  let longest = null;
  for (const r of rallies) if (!longest || r.n > longest.n) longest = r;
  const avgRally = rallies.length ? rallies.reduce((a, r) => a + r.n, 0) / rallies.length : null;

  // Game boundaries for the momentum chart.
  const gameEnds = [];
  let gi = 0, cnt = [0, 0];
  s.points.forEach((p, i) => {
    cnt[p.w]++;
    const g = st.games[gi];
    if (g && cnt[0] === g.s[0] && cnt[1] === g.s[1]) { gameEnds.push(i + 1); cnt = [0, 0]; gi++; }
  });

  return { st, P, momentum, gameEnds, shots, fastest, rallies, longest, avgRally };
}

// Wins and losses between people with the same names, across saved matches.
export function headToHead(sessions) {
  const map = new Map();
  for (const s of sessions) {
    if (s.type !== 'match' || !s.ended) continue;
    const st = matchState(s);
    if (st.winner == null) continue;
    const names = [...s.names].map(n => n.trim());
    const key = [...names].sort((a, b) => a.localeCompare(b)).join(' v ');
    const row = map.get(key) || { names: [...names].sort((a, b) => a.localeCompare(b)), wins: [0, 0], played: 0 };
    row.wins[row.names.indexOf(names[st.winner])]++;
    row.played++;
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => b.played - a.played);
}
