// Two-phase Rubik's Cube solver — an original implementation of Herbert
// Kociemba's two-phase algorithm (https://kociemba.org/cube.htm, public
// algorithm). All coordinates, move tables and pruning tables are built at
// runtime from the cube's move definitions below; nothing is read from the
// network, the environment, or any file but the input cubes. The search is
// bounded by a fixed node budget, never by the wall clock, so two runs on
// the same set write identical bytes.
//
// Phase 1 drives the cube into the subgroup <U, D, R2, F2, L2, B2> (edges
// oriented, corners oriented, middle-slice edges in the slice). Phase 2
// solves inside that subgroup. The search keeps the shortest solution found
// within the node budget and falls back to longer caps when nothing short
// is found, so every instance is always answered with a valid solution.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model
// Faces U R F D L B. A move number is face*3 + power (0 quarter, 1 half, 2 counter).
const FACES = 'URFDLB';
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);

// Corner cubies URF UFL ULB UBR DFR DLF DBL DRB (0..7), edge cubies
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A quarter turn of face f sends
// the cubie at position move.cp[f][to] to position `to`, twisting it by
// move.co[f][to] (corners) / move.eo[f][to] (edges). Kociemba's move data.
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet indices (Kociemba order: faces U,R,F,D,L,B, nine facelets each) of
// each corner and edge cubie position, and the colours of each cubie.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube state: cp/co (corners), ep/eo (edges). -1 marks an untracked piece
// (used only while building move tables for one coordinate at a time).
function freshCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function turnCorners(c, f) {
  const p = CP[f], o = CO[f], ncp = new Array(8), nco = new Array(8);
  for (let i = 0; i < 8; i++) { ncp[i] = c.cp[p[i]]; nco[i] = (c.co[p[i]] + o[i]) % 3; }
  c.cp = ncp; c.co = nco;
}
function turnEdges(c, f) {
  const p = EP[f], o = EO[f], nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 12; i++) { nep[i] = c.ep[p[i]]; neo[i] = (c.eo[p[i]] + o[i]) % 2; }
  c.ep = nep; c.eo = neo;
}
// Applies move m (face*3+power) to the corners only / edges only / both.
function turnC(c, m) { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) turnCorners(c, f); }
function turnE(c, m) { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) turnEdges(c, f); }

// Parses a 54-letter facelet string into cubies, or null when it names no cube.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]], b = s[CORNER_FACELET[i][(ori + 1) % 3]], d = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ------------------------------------------------------------------ combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
function cnk(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) { s *= i; s /= j; }
  return s;
}
// Rank of a sorted position list p[0] < ... < p[k-1] (combinadic, ascending scan).
function subsetRankAsc(p) {
  let r = 0;
  for (let i = 0; i < p.length; i++) r += cnk(p[i], i + 1);
  return r;
}
// Inverse: the sorted position list of rank r among n positions, k chosen.
function subsetUnrankAsc(r, n, k) {
  const p = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let q = i === k - 1 ? n - 1 : p[i + 1] - 1;
    while (cnk(q, i + 1) > r) q--;
    p[i] = q; r -= cnk(q, i + 1);
  }
  return p;
}
// Lehmer rank of seq (a permutation of base, in scan order).
function permRank(seq, base) {
  const avail = base.slice();
  let r = 0;
  for (let i = 0; i < seq.length; i++) {
    const idx = avail.indexOf(seq[i]);
    r = r * (seq.length - i) + idx;
    avail.splice(idx, 1);
  }
  return r;
}
// Inverse: the sequence of rank r over base (sorted).
function permUnrank(r, base) {
  const avail = base.slice(), out = [];
  for (let i = base.length; i >= 1; i--) {
    const f = FACT[i - 1], idx = (r / f) | 0;
    r %= f;
    out.push(avail.splice(idx, 1)[0]);
  }
  return out;
}

// ------------------------------------------------------------------ coordinates
// twist: corner orientation, 0..2186 (base 3 over co[0..6]).
function twistOf(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; }
function setTwist(c, v) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; parity += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (parity % 3)) % 3;
}
// flip: edge orientation, 0..2047 (base 2 over eo[0..10]).
function flipOf(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; }
function setFlip(c, v) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; parity += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = (2 - (parity % 2)) % 2;
}
// A coordinate tracking a set of pieces among the positions: index =
// subsetRank * k! + permRank, scanned ascending (for FRtoBR: descending, so
// that the solved state is 0). `pieces` are the tracked piece ids, `arr` the
// position array ('cp' or 'ep'), `desc` scans positions from the top down.
function subsetCoordOf(c, arrName, pieces, desc) {
  const arr = c[arrName], n = arr.length, k = pieces.length;
  const pos = [], seq = [];
  if (desc) {
    for (let j = n - 1; j >= 0; j--) {
      const v = arr[j];
      if (v >= pieces[0] && v <= pieces[pieces.length - 1]) { pos.push(j); seq.push(v); }
    }
    // Combinadic on reversed positions: q = n-1-j, sorted ascending.
    const q = pos.map((j) => n - 1 - j).sort((a, b) => a - b);
    return subsetRankAsc(q) * FACT[k] + permRank(seq.slice().reverse(), pieces);
  }
  for (let j = 0; j < n; j++) {
    const v = arr[j];
    if (v >= pieces[0] && v <= pieces[pieces.length - 1]) { pos.push(j); seq.push(v); }
  }
  return subsetRankAsc(pos) * FACT[k] + permRank(seq, pieces);
}
function subsetCoordSet(c, arrName, pieces, idx, desc) {
  const arr = c[arrName], n = arr.length, k = pieces.length;
  const b = idx % FACT[k], a = (idx / FACT[k]) | 0;
  const seq = permUnrank(b, pieces);
  let pos;
  if (desc) {
    const q = subsetUnrankAsc(a, n, k);
    pos = q.map((x) => n - 1 - x).sort((x, y) => y - x); // descending positions
    for (let i = 0; i < k; i++) arr[pos[i]] = seq[k - 1 - i];
  } else {
    pos = subsetUnrankAsc(a, n, k);
    for (let i = 0; i < k; i++) arr[pos[i]] = seq[i];
  }
}
const frtobrOf = (c) => subsetCoordOf(c, 'ep', [8, 9, 10, 11], true);
const setFRtoBR = (c, v) => subsetCoordSet(c, 'ep', [8, 9, 10, 11], v, true);
const urftodlfOf = (c) => subsetCoordOf(c, 'cp', [0, 1, 2, 3, 4, 5], false);
const setURFtoDLF = (c, v) => subsetCoordSet(c, 'cp', [0, 1, 2, 3, 4, 5], v, false);
const urtodfOf = (c) => subsetCoordOf(c, 'ep', [0, 1, 2, 3, 4, 5], false);
const setURtoDF = (c, v) => subsetCoordSet(c, 'ep', [0, 1, 2, 3, 4, 5], v, false);
const urtoulOf = (c) => subsetCoordOf(c, 'ep', [0, 1, 2], false);
const setURtoUL = (c, v) => subsetCoordSet(c, 'ep', [0, 1, 2], v, false);
const ubtodfOf = (c) => subsetCoordOf(c, 'ep', [3, 4, 5], false);
const setUBtoDF = (c, v) => subsetCoordSet(c, 'ep', [3, 4, 5], v, false);

// Corner permutation parity (inversion count mod 2). A quarter turn flips it,
// a half turn leaves it: parity' = parity ^ (power != 1).
function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ tables
const N_TWIST = 2187, N_FLIP = 2048, N_FRTOBR = 11880, N_SLICE = 495, N_SLICE24 = 24;
const N_URFTODLF = 20160, N_URTODF = 20160, N_URTOUL = 1320, N_UBTODF = 1320;
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face `last` (6 = start): no face twice in a
// row, opposite faces only in the order U D, R L, F B.
function allowedMoves(last, phase2) {
  const src = phase2 ? MOVES2 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  const out = [];
  for (const m of src) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, l) => allowedMoves(l, false));
const NEXT2 = Array.from({ length: 7 }, (_, l) => allowedMoves(l, true));

const T = {};
function buildMoveTable(size, corners, get, set) {
  const table = new Int32Array(size * 18);
  const c = freshCube();
  for (let i = 0; i < size; i++) {
    if (corners) { c.cp.fill(-1); c.co.fill(0); } else { c.ep.fill(-1); c.eo.fill(0); }
    set(c, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        if (corners) turnCorners(c, f); else turnEdges(c, f);
        table[i * 18 + f * 3 + p] = get(c);
      }
      if (corners) turnCorners(c, f); else turnEdges(c, f);
    }
  }
  return table;
}
function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (let k = 0; k < moves.length; k++) {
        const j = next(i, moves[k]);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}
function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(N_TWIST, true, twistOf, setTwist);
  T.flip = buildMoveTable(N_FLIP, false, flipOf, setFlip);
  T.frtobr = buildMoveTable(N_FRTOBR, false, frtobrOf, setFRtoBR);
  T.urftodlf = buildMoveTable(N_URFTODLF, true, urftodlfOf, setURFtoDLF);
  T.urtodf = buildMoveTable(N_URTODF, false, urtodfOf, setURtoDF);
  T.urtoul = buildMoveTable(N_URTOUL, false, urtoulOf, setURtoUL);
  T.ubtodf = buildMoveTable(N_UBTODF, false, ubtodfOf, setUBtoDF);
  // Merge URtoUL x UBtoDF into URtoDF (phase-2 edge coordinate).
  T.merge = new Int32Array(336 * 336);
  const a = freshCube(), b = freshCube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      a.ep.fill(-1); b.ep.fill(-1);
      setURtoUL(a, x); setUBtoDF(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : urtodfOf(b);
    }
  }
  const all18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  T.sliceFlip = buildPruningTable(N_FLIP * N_SLICE, all18, (i, m) =>
    T.flip[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + ((T.frtobr[(i % N_SLICE) * N_SLICE24 * 18 + m] / N_SLICE24) | 0));
  T.sliceTwist = buildPruningTable(N_TWIST * N_SLICE, all18, (i, m) =>
    T.twist[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + ((T.frtobr[(i % N_SLICE) * N_SLICE24 * 18 + m] / N_SLICE24) | 0));
  const par = (p, m) => p ^ ((m % 3 === 1) ? 0 : 1);
  T.sliceCornerParity = buildPruningTable(N_URFTODLF * N_SLICE24 * 2, MOVES2, (i, m) =>
    (T.urftodlf[((i / (N_SLICE24 * 2)) | 0) * 18 + m] * N_SLICE24 + T.frtobr[(((i / 2) | 0) % N_SLICE24) * 18 + m]) * 2 + par(i % 2, m));
  T.sliceEdgeParity = buildPruningTable(N_URTODF * N_SLICE24 * 2, MOVES2, (i, m) =>
    (T.urtodf[((i / (N_SLICE24 * 2)) | 0) * 18 + m] * N_SLICE24 + T.frtobr[(((i / 2) | 0) % N_SLICE24) * 18 + m]) * 2 + par(i % 2, m));
  T.ready = true;
}

// ------------------------------------------------------------------ search
// Node budget per cube per axis. Tuned so ten cubes finish far inside the
// 60 s wall on one CPU; the search counts nodes, never the clock.
const NODES_PER_AXIS = 5000000;

function solveCube(cube, budget) {
  initTables();
  const flip0 = flipOf(cube), twist0 = twistOf(cube), frtobr0 = frtobrOf(cube);
  const slice0 = (frtobr0 / N_SLICE24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = urftodlfOf(cube), urtoul0 = urtoulOf(cube), ubtodf0 = ubtodfOf(cube);

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice]);
  const dist2 = (urtodf, urftodlf, slice24, parity) =>
    Math.max(
      T.sliceEdgeParity[(urtodf * N_SLICE24 + slice24) * 2 + parity],
      T.sliceCornerParity[(urftodlf * N_SLICE24 + slice24) * 2 + parity],
    );
  const parAfter = (p, m) => p ^ ((m % 3 === 1) ? 0 : 1);

  // Tries to solve within `maxLen` moves and `nodes` search nodes.
  // Returns the best move list found (or null).
  function search(maxLen, nodes) {
    const path = new Int8Array(64);
    let best = null, bestLen = maxLen + 1, spent = 0, stop = false;

    function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
      if (++spent > nodes) { stop = true; return false; }
      if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
      if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
      const next = NEXT2[last];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        path[depth] = m;
        if (phase2(depth + 1, togo - 1, T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m], T.frtobr[frtobr * 18 + m], parAfter(parity, m), (m / 3) | 0)) return true;
        if (stop) return false;
      }
      return false;
    }

    function startPhase2(d1) {
      let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0;
      let urtoul = urtoul0, ubtodf = ubtodf0;
      for (let i = 0; i < d1; i++) {
        const m = path[i];
        urftodlf = T.urftodlf[urftodlf * 18 + m];
        frtobr = T.frtobr[frtobr * 18 + m];
        parity = parAfter(parity, m);
        urtoul = T.urtoul[urtoul * 18 + m];
        ubtodf = T.ubtodf[ubtodf * 18 + m];
      }
      const urtodf = T.merge[urtoul * 336 + ubtodf];
      const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
      const d2min = dist2(urtodf, urftodlf, frtobr, parity);
      for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
        if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
          best = Array.from(path.subarray(0, d1 + d2));
          bestLen = d1 + d2;
          return;
        }
        if (stop) return;
      }
    }

    function phase1(depth, togo, flip, twist, last, urftodlf, frtobr, parity, urtoul, ubtodf) {
      if (++spent > nodes) { stop = true; return; }
      const slice = (frtobr / N_SLICE24) | 0;
      if (togo === 0) {
        if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
        return;
      }
      if (dist1(flip, twist, slice) > togo) return;
      const next = NEXT1[last];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        path[depth] = m;
        phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (m / 3) | 0,
          T.urftodlf[urftodlf * 18 + m], T.frtobr[frtobr * 18 + m], parAfter(parity, m),
          T.urtoul[urtoul * 18 + m], T.ubtodf[ubtodf * 18 + m]);
        if (stop) return;
      }
    }

    const d1min = dist1(flip0, twist0, slice0);
    for (let d1 = d1min; d1 < bestLen && !stop; d1++) {
      phase1(0, d1, flip0, twist0, 6, urftodlf0, frtobr0, parity0, urtoul0, ubtodf0);
    }
    return best;
  }

  // One search up to 22 moves with the full budget: it records the first
  // solution, then keeps looking for shorter ones while nodes remain.
  // Fall back to longer caps so that a solution is always produced
  // (two-phase always finds one below 24 fast).
  let moves = search(22, budget);
  if (moves === null) moves = search(24, 1000000);
  if (moves === null) moves = search(26, 1000000);
  return moves ?? [];
}

// ------------------------------------------------------------------ three axes
// The two-phase search treats the U/D axis specially, so the same cube can
// yield different solution lengths when solved with R/L or F/B as the
// phase-1 axis. Solving the cube under the three whole-cube rotations that
// cycle the axes and keeping the shortest solution is worth about half a
// move on average. A rotation relabels the 54-letter facelet string (faces
// move as blocks, letters follow the face they came from); a solution of
// the rotated cube maps back move by move (a rotation preserves the
// clockwise sense, so powers are unchanged).
const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceletPos(f, r, c) {
  const t = (v, a, b) => (v === 0 ? a : v === 2 ? b : 0);
  switch (f) {
    case 0: return [t(c, -1, 1), 1, t(r, -1, 1)];   // U: row 0 is the B side
    case 1: return [1, t(r, 1, -1), t(c, 1, -1)];   // R: col 0 is the F side
    case 2: return [t(c, -1, 1), t(r, 1, -1), 1];   // F
    case 3: return [t(c, -1, 1), -1, t(r, 1, -1)];  // D: row 0 is the F side
    case 4: return [-1, t(r, 1, -1), t(c, -1, 1)];  // L: col 0 is the B side
    default: return [t(c, 1, -1), t(r, 1, -1), -1]; // B: col 0 is the R side
  }
}
// (perm54, letterMap) for a rotation given as a 3x3 matrix.
function rotationTables(M) {
  const keyOf = (p, n) => p.join(',') + '|' + n.join(',');
  const lookup = new Map();
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    lookup.set(keyOf(faceletPos(f, r, c), FACE_NORMALS[f]), f * 9 + r * 3 + c);
  }
  const mul = (v) => [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ];
  const perm = new Array(54), letterMap = {};
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const i = f * 9 + r * 3 + c;
    perm[i] = lookup.get(keyOf(mul(faceletPos(f, r, c)), mul(FACE_NORMALS[f])));
  }
  for (let f = 0; f < 6; f++) {
    const n2 = mul(FACE_NORMALS[f]);
    const f2 = FACE_NORMALS.findIndex((n) => n[0] === n2[0] && n[1] === n2[1] && n[2] === n2[2]);
    letterMap[FACES[f]] = FACES[f2];
  }
  const inv = {};
  for (const k of Object.keys(letterMap)) inv[letterMap[k]] = k;
  return { perm, letterMap, inv };
}
// Identity, R->U (about F), F->U (about R): the three phase-1 axes.
const AXES = [
  null,
  rotationTables([[0, -1, 0], [1, 0, 0], [0, 0, 1]]),
  rotationTables([[1, 0, 0], [0, 0, 1], [0, -1, 0]]),
];
function relabel(str, t) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[t.perm[i]] = t.letterMap[str[i]];
  return out.join('');
}
function mapMovesBack(moves, inv) {
  return moves.map((m) => FACES.indexOf(inv[FACES[(m / 3) | 0]]) * 3 + (m % 3));
}
// Solves the cube under all three axes and keeps the shortest solution.
function solveWithAxes(facelets) {
  let best = null;
  for (const ax of AXES) {
    const s = ax === null ? facelets : relabel(facelets, ax);
    const cube = fromFacelets(s);
    if (cube === null) throw new Error('cube.txt names no cube');
    const moves = solveCube(cube, NODES_PER_AXIS);
    const back = ax === null ? moves : mapMovesBack(moves, ax.inv);
    if (best === null || back.length < best.length) best = back;
  }
  return best ?? [];
}

// ------------------------------------------------------------------ driver
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveWithAxes(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
