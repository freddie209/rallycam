// Scoring rules and match state. A match is plain JSON so it can be saved as-is.

export function newMatch({ names, pointsToWin = 11, bestOf = 5, firstServer = 0 }) {
  return {
    id: 'm' + Date.now().toString(36),
    type: 'match',
    created: Date.now(),
    names,                       // [p1, p2]
    rules: { pointsToWin, bestOf, serveEvery: pointsToWin >= 21 ? 5 : 2 },
    firstServer,                 // 0 or 1
    points: [],                  // {w, t, auto, rally?}
    ends: [{ t: 0, endA: 0 }],   // which player stands at table end A (left-hand dots) from time t
    corners: null,               // table corners in video pixels, if marked
    duration: 0,
    ended: false,
  };
}

// Replays every point and returns where the match stands.
export function matchState(m) {
  const { pointsToWin: P, bestOf, serveEvery } = m.rules;
  const need = Math.floor(bestOf / 2) + 1;
  const games = [];
  let cur = [0, 0], gamesWon = [0, 0], over = false, winner = null;
  const pointInfo = [];
  for (const p of m.points) {
    const g = games.length;
    const server = serverFor(m.firstServer, g, cur, P, serveEvery);
    pointInfo.push({ game: g, server, before: cur.slice() });
    cur[p.w]++;
    if (cur[p.w] >= P && cur[p.w] - cur[1 - p.w] >= 2) {
      games.push({ s: cur, winner: p.w });
      gamesWon[p.w]++;
      cur = [0, 0];
      if (gamesWon[p.w] >= need) { over = true; winner = p.w; break; }
    }
  }
  const g = games.length;
  const server = over ? null : serverFor(m.firstServer, g, cur, P, serveEvery);
  let gamePoint = null, matchPoint = null;
  for (const i of [0, 1]) {
    if (!over && cur[i] >= P - 1 && cur[i] > cur[1 - i]) {
      gamePoint = i;
      if (gamesWon[i] === need - 1) matchPoint = i;
    }
  }
  const deciding = !over && gamesWon[0] === need - 1 && gamesWon[1] === need - 1;
  return { games, cur, gamesWon, server, over, winner, gamePoint, matchPoint, deciding, need, pointInfo };
}

function serverFor(firstServer, game, s, P, every) {
  const gameFirst = game % 2 === 0 ? firstServer : 1 - firstServer;
  const n = s[0] + s[1];
  const deuceAt = 2 * (P - 1);
  const turns = n < deuceAt ? Math.floor(n / every) : Math.floor(deuceAt / every) + (n - deuceAt);
  return turns % 2 === 0 ? gameFirst : 1 - gameFirst;
}

export function endAAt(m, t) {
  let e = m.ends[0].endA;
  for (const x of m.ends) if (x.t <= t) e = x.endA;
  return e;
}

// Player index who stands at end 'A' or 'B' at time t.
export function playerAtEnd(m, end, t) {
  const a = endAAt(m, t);
  return end === 'A' ? a : 1 - a;
}

// What the umpire would say after the latest point.
export function announcement(m, { server = true } = {}) {
  const st = matchState(m);
  const n = m.names;
  if (!m.points.length) return `${n[st.server]} to serve. Love all.`;
  if (st.over) {
    const w = st.winner;
    return `Match, ${n[w]}. ${st.gamesWon[w]} games to ${st.gamesWon[1 - w]}.`;
  }
  const prev = st.pointInfo[st.pointInfo.length - 1];
  if (st.cur[0] === 0 && st.cur[1] === 0) {
    const g = st.games[st.games.length - 1];
    const w = g.winner;
    const lead = st.gamesWon[0] === st.gamesWon[1]
      ? `${st.gamesWon[0]} games all.`
      : `${n[st.gamesWon[0] > st.gamesWon[1] ? 0 : 1]} leads ${Math.max(...st.gamesWon)} games to ${Math.min(...st.gamesWon)}.`;
    return `Game, ${n[w]}, ${g.s[w]} ${g.s[1 - w]}. ${lead}${server ? ` ${n[st.server]} to serve.` : ''}`;
  }
  const s = st.cur, sv = st.server;
  let txt = s[0] === s[1] ? (s[0] >= m.rules.pointsToWin - 1 ? 'Deuce.' : `${s[0]} all.`) : `${s[sv]}, ${s[1 - sv]}.`;
  if (st.matchPoint !== null) txt += ` Match point, ${n[st.matchPoint]}.`;
  else if (st.gamePoint !== null) txt += ` Game point, ${n[st.gamePoint]}.`;
  if (server && prev.server !== sv) txt += ` ${n[sv]} to serve.`;
  return txt;
}
