/* 五目並べ・連珠 思考エンジン（完全ローカル・依存なし）
 * - 盤面の形（五・四・三・二）を方向ごとに差分更新し、表引きで判定
 * - 連珠の禁じ手（三三・四四・長連）を正確に判定（三の成立は再帰で確認）
 * - 四追い（VCF）・三四追い（VCT）探索、αβ探索（反復深化・置換表）
 */
(function (G) {
  'use strict';
  const N = 15, PAD = 5, W = N + 2 * PAD, SIZE = W * W;
  const EMPTY = 0, BLACK = 1, WHITE = 2, WALL = 3;
  const DIRS = [1, W, W + 1, W - 1];
  const FREE = 0, RENJU = 1;
  const S_NONE = 0, S_B2 = 1, S_F2 = 2, S_B3 = 3, S_F3 = 4, S_B4 = 5, S_F4 = 6, S_44 = 7, S_FIVE = 8, S_OVER = 9;
  const F_NONE = 0, F_33 = 1, F_44 = 2, F_OVER = 3;
  const WIN = 1000000, WIN_TH = WIN - 1000;
  const now = (typeof performance !== 'undefined' && performance.now) ? () => performance.now() : () => Date.now();

  const toIdx = (x, y) => (y + PAD) * W + (x + PAD);
  const toX = i => (i % W) - PAD;
  const toY = i => ((i / W) | 0) - PAD;
  const REAL = new Int16Array(N * N);
  for (let y = 0, k = 0; y < N; y++) for (let x = 0; x < N; x++) REAL[k++] = toIdx(x, y);
  const CENTER = toIdx(7, 7);
  const COLS = 'abcdefghijklmno';
  const name = i => (i == null || i < 0) ? '—' : COLS[toX(i)] + (N - toY(i));
  function parseMove(s) {
    const m = /^([a-o])(1[0-5]|[1-9])$/i.exec(String(s).trim());
    if (!m) return -1;
    return toIdx(COLS.indexOf(m[1].toLowerCase()), N - (+m[2]));
  }
  const dist = (a, b) => Math.max(Math.abs(toX(a) - toX(b)), Math.abs(toY(a) - toY(b)));

  /* ---------- 一直線の形の表（中心に自石を置いたとき何ができるか） ----------
   * 中心の前後5マスずつ（計10マス）を 0:空 1:自石 2:相手石/盤外 で3進数化した値で引く。
   * exact=true は連珠の黒用（ちょうど五のみ。六以上は長連）。 */
  const POW3 = [1, 3, 9, 27, 81, 243, 729, 2187, 6561, 19683, 59049];
  function buildTable(exact) {
    const T = new Int8Array(59049).fill(-1);
    function classify(code) {
      let r = T[code];
      if (r >= 0) return r;
      const cells = new Int8Array(11);
      let c = code;
      for (let p = 0; p < 10; p++) { const d = c % 3; c = (c - d) / 3; cells[p < 5 ? p : p + 1] = d; }
      cells[5] = 1;
      let l = 5; while (l > 0 && cells[l - 1] === 1) l--;
      let rr = 5; while (rr < 10 && cells[rr + 1] === 1) rr++;
      const len = rr - l + 1;
      if (exact ? len === 5 : len >= 5) { T[code] = S_FIVE; return S_FIVE; }
      if (exact && len > 5) { T[code] = S_OVER; return S_OVER; }
      let n5 = 0, p0 = -1, p1 = -1;
      for (let e = 1; e <= 9; e++) {
        if (e === 5 || cells[e] !== 0) continue;
        cells[e] = 1;
        let a = 5; while (a > 0 && cells[a - 1] === 1) a--;
        let b = 5; while (b < 10 && cells[b + 1] === 1) b++;
        cells[e] = 0;
        if (e >= a && e <= b) {
          const L = b - a + 1;
          if (exact ? L === 5 : L >= 5) { if (n5 === 0) p0 = e; else p1 = e; n5++; }
        }
      }
      if (n5 >= 2) r = (n5 === 2 && p1 - p0 === 5) ? S_F4 : S_44;
      else if (n5 === 1) r = S_B4;
      else {
        r = S_NONE;
        for (let e = 1; e <= 9; e++) {
          if (e === 5 || cells[e] !== 0) continue;
          const s = classify(code + POW3[e < 5 ? e : e - 1]);
          let v = S_NONE;
          if (s === S_F4) v = S_F3;
          else if (s === S_44) v = exact ? S_B3 : S_F3;
          else if (s === S_B4) v = S_B3;
          else if (s === S_F3) v = S_F2;
          else if (s === S_B3) v = S_B2;
          if (v > r) { r = v; if (r === S_F3) break; }
        }
      }
      T[code] = r;
      return r;
    }
    for (let code = 0; code < 59049; code++) classify(code);
    return T;
  }
  const TFREE = buildTable(false), TEXACT = buildTable(true);
  const DIG = [null, new Int8Array([0, 1, 2, 2]), new Int8Array([0, 2, 1, 2])];

  /* ---------- Zobrist ---------- */
  let seed = 0x9E3779B9 | 0;
  const rnd32 = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed | 0; };
  const ZLO = [null, new Int32Array(SIZE), new Int32Array(SIZE)], ZHI = [null, new Int32Array(SIZE), new Int32Array(SIZE)];
  for (let c = 1; c <= 2; c++) for (let i = 0; i < SIZE; i++) { ZLO[c][i] = rnd32(); ZHI[c][i] = rnd32(); }
  const ZS_LO = rnd32(), ZS_HI = rnd32();

  // 着手順序づけ用の一方向の価値
  const ATT = new Int32Array([0, 2, 14, 10, 60, 70, 600, 600, 0, 0]);
  // 静的評価：各（空点×方向）の形の重み
  const EV_ME = new Int32Array([0, 1, 4, 4, 14, 20, 90, 90, 0, 0]);
  const EV_OP = new Int32Array([0, 1, 4, 4, 12, 16, 50, 50, 0, 0]);

  class Board {
    constructor(rule) {
      this.rule = rule === RENJU ? RENJU : FREE;
      this.b = new Int8Array(SIZE).fill(WALL);
      for (let k = 0; k < REAL.length; k++) this.b[REAL[k]] = EMPTY;
      this.sh = [null, new Uint8Array(SIZE * 4), new Uint8Array(SIZE * 4)];
      this.cnt = [null, new Int32Array(10), new Int32Array(10)];
      this.nb = new Uint8Array(SIZE);
      this.lo = 0; this.hi = 0;
      this.moves = [];
      this.T = [null, this.rule === RENJU ? TEXACT : TFREE, TFREE];
      this.cnt[1][0] = this.cnt[2][0] = REAL.length * 4;
      for (let k = 0; k < REAL.length; k++) for (let d = 0; d < 4; d++) this._upd(REAL[k], d);
      this._tmp = [];
    }
    static from(rule, moves) {
      const bd = new Board(rule);
      for (let i = 0; i < moves.length; i++) bd.place(moves[i], (i & 1) ? WHITE : BLACK);
      return bd;
    }
    get count() { return this.moves.length; }
    turn() { return (this.moves.length & 1) ? WHITE : BLACK; }
    _code(q, D, c) {
      const b = this.b, g = DIG[c];
      return g[b[q - 5 * D]] + 3 * g[b[q - 4 * D]] + 9 * g[b[q - 3 * D]] + 27 * g[b[q - 2 * D]] + 81 * g[b[q - D]]
        + 243 * g[b[q + D]] + 729 * g[b[q + 2 * D]] + 2187 * g[b[q + 3 * D]] + 6561 * g[b[q + 4 * D]] + 19683 * g[b[q + 5 * D]];
    }
    _upd(q, d) {
      const D = DIRS[d], k = q * 4 + d;
      for (let c = 1; c <= 2; c++) {
        const s = this.T[c][this._code(q, D, c)], sh = this.sh[c], old = sh[k];
        if (s !== old) { const ct = this.cnt[c]; ct[old]--; ct[s]++; sh[k] = s; }
      }
    }
    _lines(q) {
      const b = this.b;
      for (let d = 0; d < 4; d++) {
        const D = DIRS[d];
        for (let k = 1, p = q + D; k <= 5; k++, p += D) { const v = b[p]; if (v === WALL) break; if (v === EMPTY) this._upd(p, d); }
        for (let k = 1, p = q - D; k <= 5; k++, p -= D) { const v = b[p]; if (v === WALL) break; if (v === EMPTY) this._upd(p, d); }
      }
    }
    place(q, c) {
      this.b[q] = c;
      const k0 = q * 4;
      for (let c2 = 1; c2 <= 2; c2++) {
        const sh = this.sh[c2], ct = this.cnt[c2];
        for (let d = 0; d < 4; d++) { const o = sh[k0 + d]; if (o) { ct[o]--; ct[0]++; sh[k0 + d] = 0; } }
      }
      this._lines(q);
      const nb = this.nb;
      for (let dy = -2 * W; dy <= 2 * W; dy += W) for (let dx = -2; dx <= 2; dx++) nb[q + dy + dx]++;
      this.lo ^= ZLO[c][q]; this.hi ^= ZHI[c][q];
      this.moves.push(q);
    }
    remove(q) {
      const c = this.b[q];
      this.b[q] = EMPTY;
      for (let d = 0; d < 4; d++) this._upd(q, d);
      this._lines(q);
      const nb = this.nb;
      for (let dy = -2 * W; dy <= 2 * W; dy += W) for (let dx = -2; dx <= 2; dx++) nb[q + dy + dx]--;
      this.lo ^= ZLO[c][q]; this.hi ^= ZHI[c][q];
      const m = this.moves;
      if (m[m.length - 1] === q) m.pop(); else { const i = m.lastIndexOf(q); if (i >= 0) m.splice(i, 1); }
    }
    key(c) {
      const lo = this.lo ^ (c === WHITE ? ZS_LO : 0), hi = this.hi ^ (c === WHITE ? ZS_HI : 0);
      return (hi & 0x1FFFFF) * 4294967296 + (lo >>> 0);
    }
    /* 連珠の禁じ手判定（黒が q に打つとき） */
    forbidden(q, depth = 0) {
      if (this.rule !== RENJU || this.b[q] !== EMPTY) return F_NONE;
      const sh = this.sh[BLACK], k = q * 4;
      let fours = 0, threes = 0, over = false;
      for (let d = 0; d < 4; d++) {
        const s = sh[k + d];
        if (s === S_FIVE) return F_NONE;
        if (s === S_OVER) over = true;
        else if (s === S_B4 || s === S_F4) fours++;
        else if (s === S_44) fours += 2;
        else if (s === S_F3) threes++;
      }
      if (over) return F_OVER;
      if (fours >= 2) return F_44;
      if (threes < 2) return F_NONE;
      const dirs3 = [];
      for (let d = 0; d < 4; d++) if (sh[k + d] === S_F3) dirs3.push(d);
      this.place(q, BLACK);
      let real = 0;
      for (let i = 0; i < dirs3.length && real < 2; i++) if (this._realThree(q, dirs3[i], depth)) real++;
      this.remove(q);
      return real >= 2 ? F_33 : F_NONE;
    }
    _realThree(q, d, depth) {
      const D = DIRS[d], b = this.b;
      for (let s = -1; s <= 1; s += 2) {
        for (let k = 1, p = q + s * D; k <= 4; k++, p += s * D) {
          const v = b[p];
          if (v === WALL || v === WHITE) break;
          if (v !== EMPTY) continue;
          b[p] = BLACK;
          const st = TEXACT[this._code(q, D, BLACK)];
          b[p] = EMPTY;
          if (st === S_F4 && (depth >= 3 || this.forbidden(p, depth + 1) === F_NONE)) return true;
        }
      }
      return false;
    }
    legal(q, c) {
      if (this.b[q] !== EMPTY) return false;
      return !(this.rule === RENJU && c === BLACK && this.forbidden(q) !== F_NONE);
    }
    hasShape(c, q, t) { const sh = this.sh[c], k = q * 4; return sh[k] === t || sh[k + 1] === t || sh[k + 2] === t || sh[k + 3] === t; }
    isFourCell(c, q) {
      const sh = this.sh[c], k = q * 4;
      for (let d = 0; d < 4; d++) { const s = sh[k + d]; if (s === S_B4 || s === S_F4 || s === S_44) return true; }
      return false;
    }
    findAll(c, t) {
      const res = [], b = this.b;
      for (let i = 0; i < REAL.length; i++) { const q = REAL[i]; if (b[q] === EMPTY && this.hasShape(c, q, t)) res.push(q); }
      return res;
    }
    firstCell(c, t) {
      const b = this.b;
      for (let i = 0; i < REAL.length; i++) { const q = REAL[i]; if (b[q] === EMPTY && this.hasShape(c, q, t)) return q; }
      return -1;
    }
    /* q を通る線上の、c が五を作れる空点 */
    fiveNear(c, q) {
      const out = [], b = this.b, sh = this.sh[c], o = 3 - c;
      for (let d = 0; d < 4; d++) {
        const D = DIRS[d];
        for (let s = -1; s <= 1; s += 2) {
          for (let k = 1, p = q + s * D; k <= 4; k++, p += s * D) {
            const v = b[p];
            if (v === WALL || v === o) break;
            if (v === EMPTY && sh[p * 4 + d] === S_FIVE && out.indexOf(p) < 0) out.push(p);
          }
        }
      }
      return out;
    }
    /* 次に活四（連珠黒以外は四四も）を作れる合法な点 */
    winningFourCell(c) {
      const ct = this.cnt[c], b = this.b;
      const renjuBlack = this.rule === RENJU && c === BLACK;
      if (ct[S_F4] === 0 && (renjuBlack || ct[S_44] === 0)) return -1;
      for (let i = 0; i < REAL.length; i++) {
        const q = REAL[i];
        if (b[q] !== EMPTY) continue;
        if (this.hasShape(c, q, S_F4) || (!renjuBlack && this.hasShape(c, q, S_44))) {
          if (!renjuBlack || this.forbidden(q) === F_NONE) return q;
        }
      }
      return -1;
    }
    hasWinningFour(c) { return this.winningFourCell(c) >= 0; }
    /* c が q に打ったときの攻めの価値 */
    score(q, c) {
      const sh = this.sh[c], k = q * 4;
      let n4 = 0, nF4 = 0, n3 = 0, sum = 0;
      for (let d = 0; d < 4; d++) {
        const s = sh[k + d];
        if (s === S_FIVE) return 100000;
        if (s === S_F4 || s === S_44) nF4++;
        else if (s === S_B4) n4++;
        else if (s === S_F3) n3++;
        sum += ATT[s];
      }
      if (nF4 || n4 >= 2) sum += 8000;
      else if (n4 && n3) sum += 4000;
      else if (n3 >= 2) sum += 1500;
      return sum;
    }
    fourMoves(c) {
      const res = [], b = this.b, renjuBlack = this.rule === RENJU && c === BLACK;
      for (let i = 0; i < REAL.length; i++) {
        const q = REAL[i];
        if (b[q] !== EMPTY || !this.isFourCell(c, q)) continue;
        if (renjuBlack && this.forbidden(q) !== F_NONE) continue;
        res.push(q);
      }
      if (res.length > 1) {
        const sc = res.map(q => this.score(q, c) * 4 + this.score(q, 3 - c));
        const idx = res.map((_, i) => i).sort((a, b2) => sc[b2] - sc[a]);
        return idx.map(i => res[i]);
      }
      return res;
    }
    threeMoves(c, limit) {
      const res = [], sc = [], b = this.b, renjuBlack = this.rule === RENJU && c === BLACK;
      for (let i = 0; i < REAL.length; i++) {
        const q = REAL[i];
        if (b[q] !== EMPTY || this.isFourCell(c, q) || !this.hasShape(c, q, S_F3)) continue;
        if (renjuBlack && this.forbidden(q) !== F_NONE) continue;
        res.push(q); sc.push(this.score(q, c) * 2 + this.score(q, 3 - c));
      }
      const idx = res.map((_, i) => i).sort((a, b2) => sc[b2] - sc[a]);
      const out = idx.map(i => res[i]);
      return limit && out.length > limit ? out.slice(0, limit) : out;
    }
    evaluate(c) {
      const o = 3 - c, cc = this.cnt[c], co = this.cnt[o];
      let s = 0;
      for (let t = 1; t <= 7; t++) s += cc[t] * EV_ME[t] - co[t] * EV_OP[t];
      return s;
    }
    /* c が q に打つ手の性質（解説用） */
    describe(q, c) {
      const o = 3 - c, tags = [];
      if (q < 0) return { tags: ['（受けられない）'], kind: 'none' };
      const sh = this.sh[c], so = this.sh[o], k = q * 4;
      let five = false, f4 = 0, b4 = 0, f3 = 0, d44 = 0;
      for (let d = 0; d < 4; d++) {
        const s = sh[k + d];
        if (s === S_FIVE) five = true; else if (s === S_F4) f4++; else if (s === S_44) d44++; else if (s === S_B4) b4++; else if (s === S_F3) f3++;
      }
      const blockFour = this.hasShape(o, q, S_FIVE);
      const blockThree = !blockFour && (this.hasShape(o, q, S_F4) || this.hasShape(o, q, S_44));
      let kind = 'quiet';
      if (five) { tags.push('五（勝ち）'); kind = 'five'; }
      else {
        if (blockFour) { tags.push('四を止める'); kind = 'block'; }
        else if (blockThree) { tags.push('三を止める'); kind = 'block'; }
        const fours = f4 + b4 + d44 * 2;
        if (f4 && !b4 && !d44 && !f3) { tags.push('活四'); kind = 'attack'; }
        else if (fours >= 2) { tags.push('四四'); kind = 'attack'; }
        else if (fours === 1 && f3 >= 1) { tags.push(f3 >= 2 ? '四三三' : '四三'); kind = 'attack'; }
        else if (fours === 1) { tags.push(f4 ? '活四' : '四'); kind = 'attack'; }
        else if (f3 >= 2) { tags.push('三三'); kind = 'attack'; }
        else if (f3 === 1) { tags.push('三'); kind = kind === 'block' ? 'block' : 'attack'; }
        else if (kind !== 'block') {
          let b3 = false, f2 = false;
          for (let d = 0; d < 4; d++) { const s = sh[k + d]; if (s === S_B3) b3 = true; else if (s === S_F2) f2 = true; }
          if (b3 && f2) tags.push('二と眠り三');
          else if (b3) tags.push('眠り三');
          else if (f2) tags.push('二');
          const dF3 = this.hasShape(o, q, S_F3), dB4 = this.isFourCell(o, q);
          if (dB4 || dF3) tags.push(dB4 ? '相手の四の点を押さえる' : '相手の三の点を押さえる');
        }
      }
      if (this.rule === RENJU && c === BLACK && !five) {
        const f = this.forbidden(q);
        if (f) tags.push('禁じ手（' + FNAME[f] + '）');
      }
      if (!tags.length) tags.push('布石');
      return { tags, kind };
    }
    /* 五ができていればその5石（以上）を返す */
    fiveLine(q) {
      const c = this.b[q];
      if (c !== BLACK && c !== WHITE) return null;
      for (let d = 0; d < 4; d++) {
        const D = DIRS[d], cells = [q];
        for (let p = q + D; this.b[p] === c; p += D) cells.push(p);
        for (let p = q - D; this.b[p] === c; p -= D) cells.unshift(p);
        const exact = this.rule === RENJU && c === BLACK;
        if (exact ? cells.length === 5 : cells.length >= 5) return cells;
      }
      return null;
    }
  }
  const FNAME = ['', '三三', '四四', '長連'];

  /* ---------- 探索 ---------- */
  const TT_BITS = 19, TT_SIZE = 1 << TT_BITS, TT_MASK = TT_SIZE - 1;
  const TT_EXACT = 1, TT_LOWER = 2, TT_UPPER = 3;
  const NOLINE = [];

  class Searcher {
    constructor() {
      this.ttLo = new Int32Array(TT_SIZE); this.ttHi = new Int32Array(TT_SIZE);
      this.ttD = new Int8Array(TT_SIZE); this.ttF = new Int8Array(TT_SIZE);
      this.ttS = new Int32Array(TT_SIZE); this.ttM = new Int16Array(TT_SIZE);
      this.memo = new Map();
      this.rule = -1;
      this.pvTab = [];
      this.nodes = 0;
    }
    use(bd) {
      if (bd.rule !== this.rule) { this.ttF.fill(0); this.rule = bd.rule; }
      this.bd = bd;
      return this;
    }
    /* ===== 四追い（VCF） ===== */
    vcf(c, maxDepth, nodeLimit = 150000) {
      this.vfNodes = 0; this.vfLimit = nodeLimit;
      const fail = new Map(); this.vfFail = fail;
      for (let d = 1; d <= maxDepth; d++) {
        this.vfHit = false;
        const r = this._vcf(c, d);
        if (r) return r;
        if (!this.vfHit || this.vfNodes > this.vfLimit) break;
      }
      return null;
    }
    _vcf(c, depth) {
      const bd = this.bd, o = 3 - c;
      if (bd.cnt[c][S_FIVE] > 0) return [bd.firstCell(c, S_FIVE)];
      if (++this.vfNodes > this.vfLimit) return null;
      let moves;
      if (bd.cnt[o][S_FIVE] > 0) {
        const cells = bd.findAll(o, S_FIVE);
        if (cells.length >= 2) return null;
        const q = cells[0];
        if (!bd.isFourCell(c, q) || !bd.legal(q, c)) return null;
        moves = [q];
      } else {
        const w = bd.winningFourCell(c);
        if (w >= 0) {
          bd.place(w, c); const f = bd.fiveNear(c, w); bd.remove(w);
          if (f.length >= 2) return [w, f[0], f[1]];
          if (f.length === 1) return [w, -1, f[0]];
        }
        if (depth <= 0) { this.vfHit = true; return null; }
        moves = bd.fourMoves(c);
      }
      if (depth <= 0) { this.vfHit = true; return null; }
      const key = bd.key(c);
      const fd = this.vfFail.get(key);
      if (fd !== undefined && fd >= depth) return null;
      for (let i = 0; i < moves.length; i++) {
        const q = moves[i];
        bd.place(q, c);
        const f = bd.fiveNear(c, q);
        let res = null;
        if (f.length >= 2) res = [q, f[0], f[1]];
        else if (f.length === 1) {
          const blk = f[0];
          if (!bd.legal(blk, o)) res = [q, -1, blk];
          else {
            bd.place(blk, o);
            const sub = this._vcf(c, depth - 1);
            bd.remove(blk);
            if (sub) res = [q, blk].concat(sub);
          }
        }
        bd.remove(q);
        if (res) return res;
        if (this.vfNodes > this.vfLimit) return null;
      }
      this.vfFail.set(key, depth);
      return null;
    }
    /* ===== 三四追い（VCT） ===== */
    vct(c, maxDepth, timeMs, nodeLimit = 2e6) {
      this.vtNodes = 0; this.vtLimit = nodeLimit; this.vtDeadline = now() + timeMs; this.vtAbort = false;
      this.memo.clear();
      this.vfFail = new Map();
      for (let d = 1; d <= maxDepth; d++) {
        this.vtHit = false;
        const r = this._vctA(c, d, 0);
        if (r) return { line: r, depth: d };
        if (this.vtAbort || !this.vtHit) break;
      }
      return null;
    }
    _tick() {
      if ((++this.vtNodes & 127) === 0 && (now() > this.vtDeadline || this.vtNodes > this.vtLimit)) this.vtAbort = true;
      return this.vtAbort;
    }
    _vctA(c, depth, ply) {
      const bd = this.bd, o = 3 - c;
      if (bd.cnt[c][S_FIVE] > 0) return [bd.firstCell(c, S_FIVE)];
      if (this._tick()) return null;
      if (bd.cnt[o][S_FIVE] > 0) {
        const cells = bd.findAll(o, S_FIVE);
        if (cells.length >= 2) return null;
        const q = cells[0];
        if (!bd.legal(q, c)) return null;
        bd.place(q, c);
        let r = null;
        if (ply < 48 && (bd.cnt[c][S_FIVE] > 0 || bd.hasWinningFour(c))) {
          const s = this._vctD(c, depth, ply + 1);
          if (s) r = [q].concat(s);
        }
        bd.remove(q);
        return r;
      }
      const w = bd.winningFourCell(c);
      if (w >= 0) {
        bd.place(w, c); const f = bd.fiveNear(c, w); bd.remove(w);
        if (f.length >= 2) return [w, f[0], f[1]];
        if (f.length === 1) return [w, -1, f[0]];
      }
      if (depth <= 0) { this.vtHit = true; return null; }
      const key = bd.key(c);
      const m = this.memo.get(key);
      if (m !== undefined) {
        if (m.pv) return m.pv;
        if (m.fail >= depth) return null;
      }
      const oppThreat = bd.hasWinningFour(o);
      let moves = bd.fourMoves(c);
      if (!oppThreat) moves = moves.concat(bd.threeMoves(c, ply < 2 ? 24 : 14));
      for (let i = 0; i < moves.length; i++) {
        const q = moves[i];
        bd.place(q, c);
        const r = this._vctD(c, depth - 1, ply + 1);
        bd.remove(q);
        if (r) { const pv = [q].concat(r); this.memo.set(key, { pv }); return pv; }
        if (this.vtAbort) return null;
      }
      if (!this.vtAbort) this.memo.set(key, { fail: depth });
      return null;
    }
    _threatDefs(c) {
      const bd = this.bd, o = 3 - c, b = bd.b, blocks = [], counters = [], sb = [], sc = [];
      for (let i = 0; i < REAL.length; i++) {
        const q = REAL[i];
        if (b[q] !== EMPTY) continue;
        const threatCell = bd.isFourCell(c, q);
        const counter = bd.isFourCell(o, q);
        if (!threatCell && !counter) continue;
        if (!bd.legal(q, o)) continue;
        if (counter) { counters.push(q); sc.push(bd.score(q, o)); continue; }
        bd.place(q, o);
        const still = bd.hasWinningFour(c);
        bd.remove(q);
        if (!still) { blocks.push(q); sb.push(bd.score(q, o) + bd.score(q, c)); }
      }
      const ord = (arr, s) => arr.map((_, i) => i).sort((a, b2) => s[b2] - s[a]).map(i => arr[i]);
      return { blocks: ord(blocks, sb), counters: ord(counters, sc) };
    }
    _vctD(c, depth, ply) {
      const bd = this.bd, o = 3 - c;
      if (bd.cnt[o][S_FIVE] > 0) return null;
      if (this._tick()) return null;
      let defs;
      if (bd.cnt[c][S_FIVE] > 0) {
        const cells = bd.findAll(c, S_FIVE);
        if (cells.length >= 2) return [cells[0], cells[1]];
        const q = cells[0];
        if (!bd.legal(q, o)) return [-1, q];
        defs = [q];
      } else {
        const w = bd.winningFourCell(c);
        if (w < 0) return null;
        const t = this._threatDefs(c);
        defs = t.blocks.concat(t.counters);
        if (!t.blocks.length) {
          // 有効な受けがない：自然な受け（活四点）を一つ加えて手順を示す
          if (bd.legal(w, o) && defs.indexOf(w) < 0) defs.push(w);
          if (!defs.length) {
            const f = (bd.place(w, c), bd.fiveNear(c, w)); bd.remove(w);
            return [-1, w, -1, f[0]];
          }
        }
      }
      let best = null;
      for (let i = 0; i < defs.length; i++) {
        const d = defs[i];
        bd.place(d, o);
        const r = this._vctA(c, depth, ply + 1);
        bd.remove(d);
        if (!r) return null;
        if (!best || r.length + 1 > best.length) best = [d].concat(r);
      }
      return best;
    }
    /* 必勝手順を探す（五→四追い→三四追い） */
    findWin(c, opt = {}) {
      const bd = this.bd;
      if (bd.cnt[c][S_FIVE] > 0) return { type: 'five', line: [bd.firstCell(c, S_FIVE)] };
      const vf = this.vcf(c, opt.vcfDepth || 18, opt.vcfNodes || 200000);
      if (vf) return { type: 'vcf', line: vf };
      if (opt.vctDepth) {
        const vt = this.vct(c, opt.vctDepth, opt.vctTime || 800);
        if (vt) return { type: 'vct', line: vt.line };
      }
      return null;
    }
    /* ===== αβ探索 ===== */
    genMoves(c, depth, ply, ttMove, wide) {
      const bd = this.bd, o = 3 - c, b = bd.b, nb = bd.nb;
      const renju = bd.rule === RENJU;
      const list = [], sc = [];
      const defend = bd.hasWinningFour(o);
      for (let i = 0; i < REAL.length; i++) {
        const q = REAL[i];
        if (b[q] !== EMPTY || nb[q] === 0) continue;
        if (defend && !bd.isFourCell(c, q) && !bd.isFourCell(o, q) && !bd.hasShape(o, q, S_F4)) continue;
        let a = bd.score(q, c), d = bd.score(q, o);
        if (renju) {
          if (c === BLACK && (a >= 1500 || bd.hasShape(BLACK, q, S_OVER)) && bd.forbidden(q) !== F_NONE) continue;
          if (o === BLACK && d >= 1500 && bd.forbidden(q) !== F_NONE) d = 0;
        }
        let s = a + d * 0.85;
        if (q === ttMove) s += 1e9;
        list.push(q); sc.push(s);
      }
      const idx = list.map((_, i) => i).sort((x, y) => sc[y] - sc[x]);
      let K = wide ? 40 : (defend ? 24 : (depth >= 5 ? 14 : depth >= 3 ? 11 : 9));
      const out = [];
      for (let i = 0; i < idx.length && out.length < K; i++) out.push(list[idx[i]]);
      return out;
    }
    _ab(c, depth, alpha, beta, ply) {
      const bd = this.bd, o = 3 - c;
      this.pvTab[ply] = NOLINE;
      if ((++this.nodes & 1023) === 0 && now() > this.deadline) this.stop = true;
      if (this.stop) return 0;
      if (bd.cnt[c][S_FIVE] > 0) { this.pvTab[ply] = [bd.firstCell(c, S_FIVE)]; return WIN - ply; }
      let forced = -1;
      if (bd.cnt[o][S_FIVE] > 0) {
        const cells = bd.findAll(o, S_FIVE);
        if (cells.length >= 2 || !bd.legal(cells[0], c)) { this.pvTab[ply] = [cells[0]]; return -(WIN - ply - 1); }
        forced = cells[0];
      } else {
        const w = bd.winningFourCell(c);
        if (w >= 0) { this.pvTab[ply] = [w]; return WIN - ply - 2; }
      }
      if ((forced < 0 && depth <= 0) || ply >= 56) return bd.evaluate(c);
      const lo = bd.lo ^ (c === WHITE ? ZS_LO : 0), hi = bd.hi ^ (c === WHITE ? ZS_HI : 0);
      const ti = lo & TT_MASK;
      let ttMove = -1;
      if (this.ttF[ti] && this.ttLo[ti] === lo && this.ttHi[ti] === hi) {
        ttMove = this.ttM[ti];
        if (this.ttD[ti] >= depth) {
          let s = this.ttS[ti];
          if (s > WIN_TH) s -= ply; else if (s < -WIN_TH) s += ply;
          const f = this.ttF[ti];
          if (f === TT_EXACT || (f === TT_LOWER && s >= beta) || (f === TT_UPPER && s <= alpha)) {
            if (ttMove >= 0) this.pvTab[ply] = [ttMove];
            return s;
          }
        }
      }
      const moves = forced >= 0 ? [forced] : this.genMoves(c, depth, ply, ttMove, false);
      if (!moves.length) return 0;
      const a0 = alpha;
      let best = -Infinity, bestMove = moves[0];
      const nd = forced >= 0 ? depth : depth - 1;
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        bd.place(m, c);
        let v;
        if (i === 0) v = -this._ab(o, nd, -beta, -alpha, ply + 1);
        else {
          v = -this._ab(o, nd, -alpha - 1, -alpha, ply + 1);
          if (v > alpha && v < beta && !this.stop) v = -this._ab(o, nd, -beta, -alpha, ply + 1);
        }
        bd.remove(m);
        if (this.stop) return 0;
        if (v > best) {
          best = v; bestMove = m;
          if (v > alpha) { alpha = v; this.pvTab[ply] = [m].concat(this.pvTab[ply + 1] || NOLINE); }
        }
        if (alpha >= beta) break;
      }
      let ss = best;
      if (ss > WIN_TH) ss += ply; else if (ss < -WIN_TH) ss -= ply;
      this.ttLo[ti] = lo; this.ttHi[ti] = hi; this.ttD[ti] = depth; this.ttS[ti] = ss; this.ttM[ti] = bestMove;
      this.ttF[ti] = best <= a0 ? TT_UPPER : best >= beta ? TT_LOWER : TT_EXACT;
      return best;
    }
    /* 反復深化。root の全候補の評価を返す */
    alphabeta(c, opt) {
      const bd = this.bd, o = 3 - c, t0 = now();
      this.nodes = 0; this.stop = false; this.deadline = t0 + (opt.time || 1000);
      let roots = opt.roots || this.genMoves(c, 99, 0, -1, true);
      if (!roots.length) return null;
      let scores = new Map(), best = roots[0], bestScore = -Infinity, pv = [roots[0]], depthDone = 0;
      for (let depth = 1; depth <= (opt.maxDepth || 10); depth++) {
        let alpha = -Infinity, iterBest = -1, iterScore = -Infinity, iterPv = null;
        const cur = new Map();
        for (let i = 0; i < roots.length; i++) {
          const m = roots[i];
          bd.place(m, c);
          this.pvTab[1] = NOLINE;
          let v;
          if (i === 0) v = -this._ab(o, depth - 1, -Infinity, Infinity, 1);
          else {
            v = -this._ab(o, depth - 1, -alpha - 1, -alpha, 1);
            if (v > alpha && !this.stop) v = -this._ab(o, depth - 1, -Infinity, -alpha, 1);
          }
          bd.remove(m);
          if (this.stop) break;
          cur.set(m, v);
          if (v > iterScore) { iterScore = v; iterBest = m; iterPv = [m].concat(this.pvTab[1] || NOLINE); }
          if (v > alpha) alpha = v;
        }
        if (this.stop) {
          // 途中結果：前回最善手より良い手が見つかっていれば採用
          if (iterBest >= 0 && cur.has(best) && iterScore > (cur.get(best))) { best = iterBest; bestScore = iterScore; pv = iterPv; }
          break;
        }
        best = iterBest; bestScore = iterScore; pv = iterPv; depthDone = depth; scores = cur;
        roots = roots.slice().sort((a, b2) => (cur.get(b2) ?? -Infinity) - (cur.get(a) ?? -Infinity));
        if (bestScore > WIN_TH || bestScore < -WIN_TH) {
          if (bestScore > WIN_TH) break;
          // 全手負け：最長の抵抗を探すため続けても良いが打ち切る
          let allLose = true; for (const v of cur.values()) if (v > -WIN_TH) { allLose = false; break; }
          if (allLose) break;
        }
        if (now() - t0 > (opt.time || 1000) * 0.45) break;
      }
      const ordered = roots.slice().sort((a, b2) => (scores.get(b2) ?? -Infinity) - (scores.get(a) ?? -Infinity));
      return { move: best, score: bestScore, pv, depth: depthDone, nodes: this.nodes, ordered, scores };
    }
    /* ===== AI の着手 ===== */
    think(c, L, rng = Math.random) {
      const bd = this.bd, o = 3 - c, t0 = now();
      const done = (move, extra) => Object.assign({ move, score: 0, depth: 0, nodes: 0, pv: [move], reason: 'search', ms: Math.round(now() - t0) }, extra);
      if (bd.count === 0) return done(CENTER, { reason: 'opening' });
      if (bd.count === 1) {
        const s = bd.moves[0], cand = [];
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const q = s + dy * W + dx;
          if ((dx || dy) && bd.b[q] === EMPTY) cand.push(q);
        }
        cand.sort((a, b2) => dist(a, CENTER) - dist(b2, CENTER));
        const near = cand.filter(q => dist(q, CENTER) === dist(cand[0], CENTER));
        return done(near[Math.floor(rng() * near.length)], { reason: 'opening' });
      }
      if (bd.cnt[c][S_FIVE] > 0) return done(bd.firstCell(c, S_FIVE), { reason: 'five', score: WIN });
      if (bd.cnt[o][S_FIVE] > 0) {
        const cells = bd.findAll(o, S_FIVE).filter(q => bd.legal(q, c));
        if (cells.length) return done(cells[0], { reason: 'block', score: bd.findAll(o, S_FIVE).length > 1 ? -WIN : 0 });
      }
      // 入門：候補から重み付きでランダム
      if (L.random) {
        if (bd.hasWinningFour(o) && rng() > (L.missBlock || 0)) {
          const r = this.alphabeta(c, { time: L.time, maxDepth: 2, roots: this.genMoves(c, 2, 0, -1, false) });
          if (r) return done(r.move, { score: r.score, depth: r.depth, nodes: r.nodes, pv: r.pv });
        }
        const pool = [], ps = [];
        for (const q of REAL) {
          if (bd.b[q] !== EMPTY || bd.nb[q] === 0 || !bd.legal(q, c)) continue;
          pool.push(q); ps.push(bd.score(q, c) + bd.score(q, o) * 0.5 + rng() * 30);
        }
        const ms = pool.map((_, i) => i).sort((a, b2) => ps[b2] - ps[a]).slice(0, L.random).map(i => pool[i]);
        if (!ms.length) return done(-1, {});
        const wsum = ms.reduce((s, _, i) => s + 1 / (i + 1), 0);
        let x = rng() * wsum;
        for (let i = 0; i < ms.length; i++) { x -= 1 / (i + 1); if (x <= 0) return done(ms[i], { reason: 'casual' }); }
        return done(ms[0], { reason: 'casual' });
      }
      if (L.solver) return this.solverThink(c, L, t0, done);
      if (L.vcfDepth) {
        const r = this.vcf(c, L.vcfDepth, 120000);
        if (r) return done(r[0], { reason: 'vcf', pv: r, score: WIN });
      }
      if (L.vctDepth) {
        const r = this.vct(c, L.vctDepth, L.vctTime || 500);
        if (r) return done(r.line[0], { reason: 'vct', pv: r.line, score: WIN });
      }
      const ab = this.alphabeta(c, { time: L.time, maxDepth: L.maxDepth });
      if (!ab) {
        const any = REAL.find(q => bd.legal(q, c));
        return done(any ?? -1, {});
      }
      let move = ab.move, score = ab.score, pv = ab.pv;
      const ordered = ab.ordered;
      // 安全確認：相手に四追い・三四追いが生じない手を選ぶ
      if (L.safety && score < WIN_TH) {
        const tries = Math.min(ordered.length, L.safety >= 2 ? 10 : 6);
        const tEnd = now() + (L.safetyTime || 800);
        for (let i = 0; i < tries; i++) {
          const m = ordered[i];
          const sv = ab.scores.get(m);
          if (sv !== undefined && sv < -WIN_TH && i > 0) continue;
          bd.place(m, c);
          let bad = !!this.vcf(o, 14, 30000);
          if (!bad && L.safety >= 2 && now() < tEnd) bad = !!this.vct(o, L.safetyVct || 4, L.safetyVctTime || 120);
          bd.remove(m);
          if (!bad) { if (m !== move) { move = m; score = sv ?? score; pv = [m]; } break; }
          if (now() > tEnd) break;
        }
      }
      if (L.noise && score < WIN_TH && score > -WIN_TH) {
        const margin = L.noise;
        const pool = ordered.filter(m => { const v = ab.scores.get(m); return v !== undefined && v >= score - margin; }).slice(0, 4);
        if (pool.length > 1) { move = pool[Math.floor(rng() * pool.length)]; if (move !== ab.move) pv = [move]; }
      }
      return done(move, { score, depth: ab.depth, nodes: ab.nodes + 0, pv });
    }
    /* ===== 最強：証明できる限り数学的に正しい手を選ぶ =====
     * 1) 自分の必勝（四追い・三四追い・仕掛け）を証明できればその手順どおりに打つ
     * 2) できなければ、相手の必勝が証明された手（負けの手）を候補から外し、残りから最善を選ぶ */
    solverThink(c, L, t0, done) {
      const bd = this.bd, o = 3 - c, P = getProver().use(bd);
      const T = L.time || 8000, tEnd = t0 + T, left = () => tEnd - now();
      const vf = this.vcf(c, L.vcfDepth || 25, 300000);
      if (vf) return done(vf[0], { reason: 'vcf', pv: vf, score: WIN, proof: 'win' });
      const pr = P.prove(c, { time: T * 0.16, nodes: 3e6 });
      if (pr.status === 'win' && pr.line && pr.line[0] >= 0) return done(pr.line[0], { reason: 'vct', pv: pr.line, score: WIN, proof: 'win' });
      const v2 = P.vc2(c, { time: T * 0.16 });
      if (v2) return done(v2.line[0], { reason: 'vc2', pv: v2.line, score: WIN, proof: 'win' });
      const ab = this.alphabeta(c, { time: T * 0.22, maxDepth: L.maxDepth || 20 });
      if (!ab) { const any = REAL.find(q => bd.legal(q, c)); return done(any ?? -1, {}); }
      const ordered = ab.ordered;
      let chosen = -1, excluded = 0, longest = null, checked = 0;
      for (let i = 0; i < ordered.length; i++) {
        if (left() < 80 && chosen < 0 && checked > 0) break;
        const m = ordered[i];
        bd.place(m, c);
        checked++;
        let lose = null;
        if (bd.cnt[o][S_FIVE] > 0) lose = [bd.firstCell(o, S_FIVE)];
        if (!lose) { const r = this.vcf(o, 22, 80000); if (r) lose = r; }
        if (!lose) { const r = P.prove(o, { time: Math.max(60, Math.min(left() * 0.35, 900)), nodes: 400000 }); if (r.status === 'win') lose = r.line; }
        if (!lose && left() > 300) { const r = P.vc2(o, { time: Math.min(left() * 0.3, 1200), quiet: 10 }); if (r) lose = r.line; }
        bd.remove(m);
        if (!lose) { chosen = m; break; }
        excluded++;
        if (!longest || lose.length > longest.len) longest = { m, len: lose.length, line: lose };
      }
      let proof = null;
      if (chosen < 0) {
        if (checked >= ordered.length && longest) { chosen = longest.m; proof = 'loss'; }
        else chosen = ordered.find((m, i) => i >= checked) ?? (longest ? longest.m : ordered[0]);
      }
      const sv = ab.scores.get(chosen);
      return done(chosen, { score: proof === 'loss' ? -WIN : (sv ?? ab.score), depth: ab.depth, nodes: ab.nodes, pv: chosen === ab.move ? ab.pv : [chosen], proof, excluded, checked });
    }
    /* 候補手（ヒント） */
    hints(c, time = 900, n = 5) {
      const bd = this.bd, o = 3 - c;
      if (bd.cnt[c][S_FIVE] > 0) return [{ move: bd.firstCell(c, S_FIVE), score: WIN, note: '五' }];
      const vf = this.vcf(c, 16, 80000);
      const res = [];
      if (vf) res.push({ move: vf[0], score: WIN, note: '四追い' });
      const ab = this.alphabeta(c, { time, maxDepth: 10 });
      if (ab) for (const m of ab.ordered) {
        if (res.length >= n) break;
        if (res.some(r => r.move === m)) continue;
        res.push({ move: m, score: ab.scores.get(m) ?? 0 });
      }
      return res;
    }
  }

  /* ===== 証明数探索（df-pn）：三・四追いの勝ちを証明する =====
   * OR 節点＝攻め方の手番（四・三のみ）、AND 節点＝受け方の手番（受けの候補をすべて列挙）。
   * 受け方の手は漏れなく調べるので、見つかった勝ちは数学的に正しい（証明済み）。 */
  const PN_BITS = 19, PN_SIZE = 1 << PN_BITS, PN_MASK = PN_SIZE - 1, INF = 0x3fffffff, INF1 = INF - 1;
  const ZOR_LO = rnd32(), ZOR_HI = rnd32();
  const ZATT_LO = [0, rnd32(), rnd32()], ZATT_HI = [0, rnd32(), rnd32()];
  const K_WIN = 1, K_LOSS = 2;

  class Prover {
    constructor() {
      this.lo = new Int32Array(PN_SIZE); this.hi = new Int32Array(PN_SIZE);
      this.pn = new Int32Array(PN_SIZE); this.dn = new Int32Array(PN_SIZE);
      this.dep = new Int16Array(PN_SIZE); this.used = new Uint8Array(PN_SIZE);
      this.rule = -1; this.nodes = 0; this.abort = false;
    }
    use(bd) {
      if (bd.rule !== this.rule) { this.used.fill(0); this.rule = bd.rule; }
      this.bd = bd;
      return this;
    }
    _get(l, h) {
      let i = l & PN_MASK;
      if (this.used[i] && this.lo[i] === l && this.hi[i] === h) return i;
      i ^= 1;
      if (this.used[i] && this.lo[i] === l && this.hi[i] === h) return i;
      return -1;
    }
    _put(l, h, pn, dn, dep) {
      let i = l & PN_MASK;
      if (!(this.used[i] && this.lo[i] === l && this.hi[i] === h)) {
        const j = i ^ 1;
        if (this.used[j] && this.lo[j] === l && this.hi[j] === h) i = j;
        else if (this.used[i] && (this.pn[i] === 0 || this.dn[i] === 0) && !(this.used[j] && (this.pn[j] === 0 || this.dn[j] === 0))) i = j;
      }
      this.used[i] = 1; this.lo[i] = l; this.hi[i] = h; this.pn[i] = pn; this.dn[i] = dn; this.dep[i] = dep;
    }
    _klo(c, isOr) { return this.bd.lo ^ ZATT_LO[c] ^ (isOr ? ZOR_LO : 0); }
    _khi(c, isOr) { return this.bd.hi ^ ZATT_HI[c] ^ (isOr ? ZOR_HI : 0); }
    /* 節点の子（または勝敗）を求める */
    _kids(c, isOr, ply) {
      const bd = this.bd, o = 3 - c;
      if (isOr) {
        if (bd.cnt[c][S_FIVE] > 0) return { t: K_WIN, dep: 1 };
        if (bd.cnt[o][S_FIVE] > 0) {
          const cells = bd.findAll(o, S_FIVE);
          if (cells.length >= 2 || !bd.legal(cells[0], c)) return { t: K_LOSS };
          return { moves: [cells[0]] };
        }
        if (bd.winningFourCell(c) >= 0) return { t: K_WIN, dep: 3 };
        if (ply >= this.maxPly) return { t: K_LOSS };
        let moves = bd.fourMoves(c);
        if (!bd.hasWinningFour(o)) moves = moves.concat(bd.threeMoves(c, ply < 2 ? 28 : 18));
        if (!moves.length) return { t: K_LOSS };
        return { moves };
      }
      if (bd.cnt[o][S_FIVE] > 0) return { t: K_LOSS };
      if (bd.cnt[c][S_FIVE] > 0) {
        const cells = bd.findAll(c, S_FIVE);
        if (cells.length >= 2 || !bd.legal(cells[0], o)) return { t: K_WIN, dep: 2 };
        return { moves: [cells[0]] };
      }
      if (bd.winningFourCell(c) < 0) return { t: K_LOSS };
      const t = getSearcher().use(bd)._threatDefs(c);
      const moves = t.blocks.concat(t.counters);
      if (!moves.length) return { t: K_WIN, dep: 4 };
      return { moves };
    }
    _mid(c, isOr, thpn, thdn, ply) {
      const bd = this.bd;
      if ((++this.nodes & 127) === 0 && (now() > this.deadline || this.nodes > this.nodeLimit)) this.abort = true;
      const klo = this._klo(c, isOr), khi = this._khi(c, isOr);
      const k = this._kids(c, isOr, ply);
      if (k.t) { if (k.t === K_WIN) this._put(klo, khi, 0, INF, k.dep); else this._put(klo, khi, INF, 0, 0); return; }
      const moves = k.moves, n = moves.length;
      const col = isOr ? c : 3 - c, zl = ZLO[col], zh = ZHI[col];
      const cl = ZATT_LO[c] ^ (isOr ? 0 : ZOR_LO), ch = ZATT_HI[c] ^ (isOr ? 0 : ZOR_HI);
      const cpn = new Int32Array(n), cdn = new Int32Array(n), cdep = new Int16Array(n);
      for (;;) {
        let pn, dn, best = 0, b1 = INF + 1, b2 = INF + 1;
        if (isOr) { pn = INF; dn = 0; } else { pn = 0; dn = INF; }
        for (let i = 0; i < n; i++) {
          const m = moves[i], e = this._get(bd.lo ^ zl[m] ^ cl, bd.hi ^ zh[m] ^ ch);
          let p = 1, d = 1, dp = 0;
          if (e >= 0) { p = this.pn[e]; d = this.dn[e]; dp = this.dep[e]; }
          cpn[i] = p; cdn[i] = d; cdep[i] = dp;
          if (isOr) {
            if (p < b1) { b2 = b1; b1 = p; best = i; } else if (p < b2) b2 = p;
            if (p < pn) pn = p;
            dn = d >= INF ? INF : Math.min(INF1, dn + d);
          } else {
            if (d < b1) { b2 = b1; b1 = d; best = i; } else if (d < b2) b2 = d;
            if (d < dn) dn = d;
            pn = p >= INF ? INF : Math.min(INF1, pn + p);
          }
        }
        if (pn >= thpn || dn >= thdn || pn === 0 || dn === 0 || this.abort) {
          let dep = 0;
          if (pn === 0) {
            if (isOr) { dep = 9999; for (let i = 0; i < n; i++) if (cpn[i] === 0 && cdep[i] < dep) dep = cdep[i]; }
            else { for (let i = 0; i < n; i++) if (cdep[i] > dep) dep = cdep[i]; }
            dep = Math.min(9999, dep + 1);
          }
          this._put(klo, khi, pn, dn, dep);
          return;
        }
        let tp, td;
        if (isOr) { tp = Math.min(thpn, b2 >= INF ? INF : b2 + 1); td = Math.min(INF, thdn - dn + cdn[best]); }
        else { td = Math.min(thdn, b2 >= INF ? INF : b2 + 1); tp = Math.min(INF, thpn - pn + cpn[best]); }
        const m = moves[best];
        bd.place(m, col);
        this._mid(c, !isOr, tp, td, ply + 1);
        bd.remove(m);
        if (this.abort) { this._put(klo, khi, pn, dn, 0); return; }
      }
    }
    _entry(c, isOr) { return this._get(this._klo(c, isOr), this._khi(c, isOr)); }
    _budget(ms, nodes) { this.nodes = 0; this.nodeLimit = nodes; this.deadline = now() + ms; this.abort = false; }
    _solve(c, isOr) {
      const e = this._entry(c, isOr);
      if (e >= 0 && (this.pn[e] === 0 || this.dn[e] === 0)) return this.pn[e] === 0;
      if (this.abort) return false;
      this._mid(c, isOr, INF, INF, 0);
      const e2 = this._entry(c, isOr);
      return e2 >= 0 && this.pn[e2] === 0;
    }
    /* c（攻め方・手番）の三・四追いを証明する */
    prove(c, opt = {}) {
      this._budget(opt.time || 1000, opt.nodes || 300000);
      this.maxPly = opt.maxPly || 56;
      const ok = this._solve(c, true);
      const e = this._entry(c, true);
      const status = ok ? 'win' : (e >= 0 && this.dn[e] === 0 ? 'none' : 'unknown');
      return { status, line: ok ? this.line(c) : null, nodes: this.nodes };
    }
    /* 終端（攻め方の勝ちが確定した節点）での締めくくりの手 */
    _finish(c, isOr) {
      const bd = this.bd, o = 3 - c;
      if (isOr) {
        if (bd.cnt[c][S_FIVE] > 0) return [bd.firstCell(c, S_FIVE)];
        const w = bd.winningFourCell(c);
        bd.place(w, c); const f = bd.fiveNear(c, w); bd.remove(w);
        return f.length >= 2 ? [w, f[0], f[1]] : [w, -1, f[0]];
      }
      const cells = bd.findAll(c, S_FIVE);
      if (cells.length >= 2) return [cells[0], cells[1]];
      if (cells.length === 1) return [-1, cells[0]];
      const w = bd.winningFourCell(c);
      if (bd.legal(w, o)) {
        // 受けきれない形：自然な受け（片方を止める）を示してから勝ち切る
        bd.place(w, o);
        const rest = bd.winningFourCell(c) >= 0 || bd.cnt[c][S_FIVE] > 0 ? this._finish(c, true) : null;
        bd.remove(w);
        if (rest) return [w].concat(rest);
      }
      bd.place(w, c); const f = bd.fiveNear(c, w); bd.remove(w);
      return [-1, w, f[0], f.length > 1 ? f[1] : f[0]];
    }
    /* 証明済みの手順を取り出す（攻めは最短、受けは最も粘る手） */
    line(c) {
      const bd = this.bd, out = [], played = [];
      let isOr = true;
      for (let guard = 0; guard < 120; guard++) {
        const k = this._kids(c, isOr, 0);
        if (k.t === K_WIN) { out.push(...this._finish(c, isOr)); break; }
        if (k.t) break;
        const col = isOr ? c : 3 - c;
        let pick = -1, pd = isOr ? 1e9 : -1;
        for (const m of k.moves) {
          bd.place(m, col);
          let e = this._entry(c, !isOr);
          if (!(e >= 0 && this.pn[e] === 0) && !isOr) { this._budget(300, 60000); this._solve(c, true); e = this._entry(c, true); }
          bd.remove(m);
          if (e < 0 || this.pn[e] !== 0) { if (!isOr) { pick = -2; break; } continue; }
          const d = this.dep[e];
          if (isOr ? d < pd : d > pd) { pd = d; pick = m; }
        }
        if (pick < 0) break;
        out.push(pick); bd.place(pick, col); played.push(pick);
        isOr = !isOr;
      }
      for (let i = played.length - 1; i >= 0; i--) bd.remove(played[i]);
      return out;
    }
    /* 証明木に現れる点をすべて集める（関連領域の計算用） */
    proofCells(c, limit = 20000) {
      const bd = this.bd, cells = new Set(), seenOr = new Set(), seenAnd = new Set();
      let count = 0, ok = true;
      this._budget(600, 120000);
      const rec = (isOr) => {
        if (++count > limit) { ok = false; return; }
        const key = bd.key(c), seen = isOr ? seenOr : seenAnd;
        if (seen.has(key)) return;
        seen.add(key);
        const k = this._kids(c, isOr, 0);
        if (k.t === K_WIN) { for (const q of this._finish(c, isOr)) if (q >= 0) cells.add(q); return; }
        if (k.t) { ok = false; return; }
        const col = isOr ? c : 3 - c;
        if (isOr) {
          let pick = -1, pd = 1e9;
          for (const m of k.moves) {
            bd.place(m, col); const e = this._entry(c, false); bd.remove(m);
            if (e >= 0 && this.pn[e] === 0 && this.dep[e] < pd) { pd = this.dep[e]; pick = m; }
          }
          if (pick < 0) { ok = false; return; }
          cells.add(pick); bd.place(pick, col); rec(false); bd.remove(pick);
        } else {
          for (const m of k.moves) {
            cells.add(m);
            bd.place(m, col);
            if (!this._solve(c, true)) ok = false; else rec(true);
            bd.remove(m);
            if (!ok) return;
          }
        }
      };
      rec(true);
      return ok ? cells : null;
    }
    /* c が手番。勝ちを証明（四追い → 三・四追い） */
    winNow(c, S, opt) {
      const vf = S.vcf(c, 22, opt.vcfNodes || 60000);
      if (vf) return { type: 'vcf', line: vf };
      const r = this.prove(c, { time: opt.time, nodes: opt.nodes });
      if (r.status === 'win' && r.line && r.line.length) return { type: 'vct', line: r.line };
      return null;
    }
    /* 仕掛け：静かな一手 m のあと、受け方がどう打っても c の三・四追いが残る手を探す
     * 受けの候補は「証明木の関連領域」＋「受け方が三以上を作る手」。範囲外の手では証明が崩れない。 */
    vc2(c, opt = {}) {
      const bd = this.bd, o = 3 - c, S = getSearcher().use(bd);
      const tEnd = now() + (opt.time || 2000);
      if (bd.cnt[c][S_FIVE] > 0 || bd.cnt[o][S_FIVE] > 0) return null;
      const nodesNull = opt.nullNodes || 25000, nodesDef = opt.defNodes || 25000;
      // 候補の静かな手
      let cand;
      if (bd.hasWinningFour(o)) {
        const t = S._threatDefs(o);
        cand = t.blocks.filter(q => bd.legal(q, c));
      } else {
        const list = [], sc = [];
        for (const q of REAL) {
          if (bd.b[q] !== EMPTY || bd.nb[q] === 0 || bd.isFourCell(c, q) || bd.hasShape(c, q, S_F3)) continue;
          if (!bd.legal(q, c)) continue;
          list.push(q); sc.push(bd.score(q, c) + bd.score(q, o) * 0.6);
        }
        cand = list.map((_, i) => i).sort((a, b2) => sc[b2] - sc[a]).slice(0, opt.quiet || 14).map(i => list[i]);
      }
      for (const m of cand) {
        if (now() > tEnd) break;
        bd.place(m, c);
        let res = null;
        const tLeft = () => Math.max(30, tEnd - now());
        // 受け方が手抜きしたら勝てるか（ここで証明できなければ候補外）
        let threat = S.vcf(c, 18, 20000) ? true : false;
        if (!threat && (bd.fourMoves(c).length || bd.threeMoves(c, 1).length)) {
          const r = this.prove(c, { time: Math.min(tLeft(), 400), nodes: nodesNull });
          threat = r.status === 'win';
        }
        if (threat) {
          this._budget(Math.min(tLeft(), 500), 80000);
          const zone = this._solve(c, true) ? this.proofCells(c) : null;
          if (zone) {
            const D = this._relevantDefs(c, zone);
            let all = true, worst = null, worstD = -1;
            for (const d of D) {
              if (now() > tEnd) { all = false; break; }
              bd.place(d, o);
              const w = this.winNow(c, S, { time: Math.min(tLeft(), 500), nodes: nodesDef, vcfNodes: 30000 });
              bd.remove(d);
              if (!w) { all = false; break; }
              if (!worst || w.line.length > worst.line.length) { worst = w; worstD = d; }
            }
            if (all && worst) res = { type: 'vc2', line: [m, worstD].concat(worst.line), defenses: D.length };
            else if (all && !D.length) res = { type: 'vc2', line: [m, -1].concat(this.line(c)), defenses: 0 };
          }
        }
        bd.remove(m);
        if (res) return res;
      }
      return null;
    }
    _relevantDefs(c, zone) {
      const bd = this.bd, o = 3 - c, b = bd.b, mark = new Uint8Array(SIZE);
      for (const q of zone) {
        mark[q] = 1;
        for (let d = 0; d < 4; d++) {
          const D = DIRS[d];
          for (let s = -1; s <= 1; s += 2) for (let k = 1, p = q + s * D; k <= 6; k++, p += s * D) { if (b[p] === WALL) break; mark[p] = 1; }
        }
      }
      const res = [], sc = [];
      const so = bd.sh[o];
      for (const q of REAL) {
        if (b[q] !== EMPTY) continue;
        const k = q * 4;
        let own = false;
        for (let d = 0; d < 4; d++) { const s2 = so[k + d]; if (s2 >= S_B3 && s2 !== S_OVER) { own = true; break; } }
        if (!mark[q] && !own) continue;
        if (!bd.legal(q, o)) continue;
        res.push(q); sc.push((zone.has(q) ? 5000 : 0) + bd.score(q, o) + bd.score(q, c));
      }
      return res.map((_, i) => i).sort((a, b2) => sc[b2] - sc[a]).map(i => res[i]);
    }
  }
  let PROVER = null;
  function getProver() { if (!PROVER) PROVER = new Prover(); return PROVER; }

  /* ===== AI の強さ =====
   * 画面の設定値（秒・手数・ミスの多さなど）から探索の設定を作る */
  const PRESETS = {
    1: { time: 0.12, depth: 2, vcf: 0, vct: 0, miss: 9, safety: 0, solver: false },
    2: { time: 0.35, depth: 4, vcf: 4, vct: 0, miss: 4, safety: 0, solver: false },
    3: { time: 0.7, depth: 6, vcf: 10, vct: 2, miss: 1, safety: 1, solver: false },
    4: { time: 1.4, depth: 10, vcf: 16, vct: 5, miss: 0, safety: 2, solver: false },
    5: { time: 2.8, depth: 16, vcf: 22, vct: 7, miss: 0, safety: 2, solver: false },
    6: { time: 8, depth: 20, vcf: 25, vct: 10, miss: 0, safety: 3, solver: true },
  };
  function toLevel(p) {
    p = Object.assign({}, PRESETS[3], p || {});
    const ms = Math.max(50, Math.round(p.time * 1000));
    const L = {
      time: ms, maxDepth: Math.max(1, p.depth | 0), vcfDepth: p.vcf | 0, vctDepth: p.vct | 0, vctTime: Math.max(150, ms * 0.5),
      safety: Math.min(2, p.safety | 0), safetyTime: Math.max(200, ms * 0.6), safetyVct: Math.max(3, Math.min(6, p.vct | 0)),
      safetyVctTime: Math.max(60, ms * 0.07), solver: !!p.solver || (p.safety | 0) >= 3,
    };
    const miss = p.miss | 0;
    if (miss >= 6) { L.random = 3 + (miss - 5); L.missBlock = (miss - 5) * 0.09; }
    else if (miss > 0) L.noise = miss * 22;
    return L;
  }
  const LEVELS = {
    1: { random: 6, missBlock: 0.45, time: 120 },
    2: { time: 350, maxDepth: 4, vcfDepth: 4, noise: 90 },
    3: { time: 700, maxDepth: 6, vcfDepth: 10, vctDepth: 2, vctTime: 250, safety: 1, safetyTime: 400, noise: 25 },
    4: { time: 1400, maxDepth: 10, vcfDepth: 16, vctDepth: 5, vctTime: 700, safety: 2, safetyTime: 900, safetyVct: 4, safetyVctTime: 100 },
    5: { time: 2800, maxDepth: 16, vcfDepth: 22, vctDepth: 7, vctTime: 1600, safety: 2, safetyTime: 1800, safetyVct: 5, safetyVctTime: 180 },
  };

  const REVIEW_LEVEL = { time: 700, maxDepth: 8, vcfDepth: 14, vctDepth: 4, vctTime: 350, safety: 2, safetyTime: 700, safetyVct: 3, safetyVctTime: 80 };

  /* ===== 詰め問題の自動生成 ===== */
  function genPuzzle(rule, kind, minLen, maxLen, timeMs, rng = Math.random) {
    const S = getSearcher();
    const t0 = now();
    let bestFallback = null;
    while (now() - t0 < timeMs) {
      const bd = new Board(rule);
      S.use(bd);
      bd.place(CENTER, BLACK);
      // ランダムな序盤
      const nOpen = 2 + Math.floor(rng() * 3);
      for (let i = 0; i < nOpen; i++) {
        const c = bd.turn();
        const cand = [];
        for (const q of REAL) if (bd.b[q] === EMPTY && bd.nb[q] > 0 && dist(q, CENTER) <= 2 && bd.legal(q, c)) cand.push(q);
        bd.place(cand[Math.floor(rng() * cand.length)], c);
      }
      for (let ply = 0; ply < 70; ply++) {
        const c = bd.turn(), o = 3 - c;
        if (bd.cnt[o][S_FIVE] === 0 && bd.cnt[c][S_FIVE] === 0 && bd.count >= 9 && !bd.hasWinningFour(c) && !bd.hasWinningFour(o)) {
          let found = null;
          const vf = S.vcf(c, kind === 'vcf' ? maxLen : 12, 60000);
          if (kind === 'vcf') {
            if (vf) found = vf;
          } else if (!vf) {
            const vt = S.vct(c, maxLen, 300);
            if (vt) found = vt.line;
          }
          if (found) {
            const k = Math.ceil(found.length / 2);
            const p = { moves: bd.moves.slice(), toMove: c, line: found, len: k, rule, kind };
            if (k >= minLen && k <= maxLen) return p;
            if (k >= 2 && (!bestFallback || Math.abs(k - minLen) < Math.abs(bestFallback.len - minLen))) bestFallback = p;
          }
        }
        if (bd.cnt[c][S_FIVE] > 0) break;
        // 程よく隙のある着手
        let m;
        if (bd.cnt[o][S_FIVE] > 0 && rng() < 0.9) {
          const cells = bd.findAll(o, S_FIVE).filter(q => bd.legal(q, c));
          if (!cells.length) break;
          m = cells[0];
        } else {
          const ms = S.genMoves(c, 2, 0, -1, false);
          if (!ms.length) break;
          m = ms[Math.floor(Math.pow(rng(), 1.6) * Math.min(ms.length, 5))];
        }
        bd.place(m, c);
        if (bd.fiveLine(m)) break;
      }
    }
    return bestFallback;
  }

  /* ===== ワーカー用ハンドラ ===== */
  let SEARCHER = null;
  function getSearcher() { if (!SEARCHER) SEARCHER = new Searcher(); return SEARCHER; }
  const stripLine = l => l ? l.slice() : null;

  /* 局面の検討：浅い読みから順に深め、見つかるたびに途中結果を送る */
  function analyzePosition(msg, post) {
    const bd = Board.from(msg.rule, msg.moves), S = getSearcher().use(bd), P = getProver().use(bd);
    const me = msg.me, opp = 3 - me, toMove = bd.turn();
    const deep = msg.deep, scale = deep ? 2.5 : 1;
    const out = { toMove, me, phase: 0, done: false };
    if (bd.fiveLine(bd.moves[bd.moves.length - 1] ?? -1)) { out.over = true; out.done = true; return out; }
    const send = (phase) => { out.phase = phase; if (post) post(JSON.parse(JSON.stringify(out))); };
    const pvOf = (c, t) => {
      const ab = S.alphabeta(c, { time: t, maxDepth: 12 });
      if (!ab) return null;
      return { type: 'pv', line: (ab.pv || []).slice(0, 8), score: ab.score, depth: ab.depth };
    };
    // 「勝ち筋」側と「負け筋」側：それぞれ誰が攻め、いま手番か（now）手抜き前提か（threat）
    const meMoves = toMove === me;
    const winSide = { c: me, kind: meMoves ? 'now' : 'threat' };
    const loseSide = { c: opp, kind: meMoves ? 'threat' : 'now' };
    const found = (side, w) => Object.assign({ kind: side.kind }, w);
    // 第1段：五・四追い・短い三四追い
    const quick = { vcfDepth: 22, vcfNodes: 200000, vctDepth: 5, vctTime: 300 * scale };
    let w = S.findWin(me, quick), l = S.findWin(opp, quick);
    out.win = w ? found(winSide, w) : null;
    out.lose = l ? found(loseSide, l) : null;
    if (!out.win && meMoves) out.win = Object.assign({ kind: 'best' }, pvOf(me, 900 * scale));
    if (!out.lose && !meMoves) out.lose = Object.assign({ kind: 'best' }, pvOf(opp, 900 * scale));
    send(1);
    const weak = r => !r || r.kind === 'best' || r.kind === 'lost';
    // 第2段：証明数探索で長い三・四追い
    if (weak(out.win)) { const r = P.prove(me, { time: 1200 * scale, nodes: 1.5e6 * scale }); if (r.status === 'win' && r.line.length) out.win = found(winSide, { type: 'vct', line: r.line }); }
    if (weak(out.lose)) { const r = P.prove(opp, { time: 1200 * scale, nodes: 1.5e6 * scale }); if (r.status === 'win' && r.line.length) out.lose = found(loseSide, { type: 'vct', line: r.line }); }
    send(2);
    // 第3段：仕掛け（静かな一手のあとの三・四追い）
    if (weak(out.win)) { const r = P.vc2(me, { time: 2200 * scale, quiet: deep ? 20 : 14 }); if (r) out.win = found(winSide, r); }
    if (weak(out.lose)) { const r = P.vc2(opp, { time: 2200 * scale, quiet: deep ? 20 : 14 }); if (r) out.lose = found(loseSide, r); }
    // どちらかの「最善手順」がもう負けを示しているとき
    if (!out.lose && out.win && out.win.type === 'pv' && out.win.score < -WIN_TH) out.lose = { kind: 'lost', type: 'pv', line: out.win.line, score: out.win.score };
    if (!out.win && out.lose && out.lose.type === 'pv' && out.lose.score < -WIN_TH) out.win = { kind: 'lost', type: 'pv', line: out.lose.line, score: out.lose.score };
    out.phase = 3; out.done = true;
    return out;
  }

  /* 対局中の警告：まず手早く、続けて深く（途中結果を送る） */
  function warnCheck(msg, post) {
    const bd = Board.from(msg.rule, msg.moves), S = getSearcher().use(bd), P = getProver().use(bd);
    const me = msg.me, opp = 3 - me, mine = bd.turn() === me;
    const o = { vcfDepth: 18, vcfNodes: 60000, vctDepth: 4, vctTime: 250 };
    const res = { mine: mine ? S.findWin(me, o) : null, theirs: S.findWin(opp, o), deep: false };
    if (post) post(Object.assign({}, res));
    if (msg.deepTime) {
      const t = msg.deepTime;
      if (!res.theirs) { const r = P.prove(opp, { time: t * 0.25, nodes: 800000 }); if (r.status === 'win' && r.line.length) res.theirs = { type: 'vct', line: r.line }; }
      if (mine && !res.mine) { const r = P.prove(me, { time: t * 0.2, nodes: 600000 }); if (r.status === 'win' && r.line.length) res.mine = { type: 'vct', line: r.line }; }
      if (!res.theirs) { const r = P.vc2(opp, { time: t * 0.35, quiet: 12 }); if (r) res.theirs = r; }
      if (mine && !res.mine) { const r = P.vc2(me, { time: t * 0.2, quiet: 10 }); if (r) res.mine = r; }
    }
    res.deep = true;
    return res;
  }

  function handle(msg, post) {
    const { type, id } = msg;
    try {
      if (type === 'ping') { post({ type, id, result: 'pong' }); return; }
      if (type === 'think') {
        const bd = Board.from(msg.rule, msg.moves), S = getSearcher().use(bd);
        const r = S.think(bd.turn(), msg.params ? toLevel(msg.params) : (LEVELS[msg.level] || LEVELS[3]));
        post({ type, id, result: r });
      } else if (type === 'analyze') {
        post({ type, id, result: analyzePosition(msg, r => post({ type: 'partial', id, result: r })) });
      } else if (type === 'quick') {
        post({ type, id, result: warnCheck(msg, r => post({ type: 'partial', id, result: r })) });
      } else if (type === 'hints') {
        const bd = Board.from(msg.rule, msg.moves), S = getSearcher().use(bd);
        post({ type, id, result: S.hints(bd.turn(), msg.time || 900, 5) });
      } else if (type === 'review') {
        const moves = msg.moves, res = [];
        const o = { vcfDepth: 18, vcfNodes: 120000, vctDepth: 5, vctTime: msg.vctTime || 350 };
        const findAny = (bd, S, c) => {
          const w = S.findWin(c, o);
          if (w) return w;
          const P = getProver().use(bd);
          const r = P.prove(c, { time: msg.deep ? 900 : 300, nodes: msg.deep ? 900000 : 300000 });
          if (r.status === 'win' && r.line.length) return { type: 'vct', line: r.line };
          if (msg.deep) { const v = P.vc2(c, { time: 1500, quiet: 10 }); if (v) return v; }
          return null;
        };
        for (let i = 0; i <= moves.length; i++) {
          const bd = Board.from(msg.rule, moves.slice(0, i)), S = getSearcher().use(bd);
          const last = i ? moves[i - 1] : -1;
          if (last >= 0 && bd.fiveLine(last)) { res.push({ over: true }); break; }
          const c = bd.turn();
          const w = findAny(bd, S, c);
          res.push(w ? { win: true, type: w.type, line: w.line } : { win: false });
          post({ type: 'progress', id, done: i + 1, total: moves.length + 1 });
        }
        // 敗着の局面では代わりの最善手を調べる
        const alts = {};
        for (let i = 1; i < res.length; i++) {
          if (res[i] && res[i].win && !res[i].over && (i < 2 || !(res[i - 2] && res[i - 2].win))) {
            // 手 i（0始まりで i-1 番目の着手）が敗着候補
            const bd = Board.from(msg.rule, moves.slice(0, i - 1)), S = getSearcher().use(bd);
            const c = bd.turn();
            const r = S.think(c, REVIEW_LEVEL);
            let stillLost = false;
            if (r && r.move >= 0) {
              bd.place(r.move, c);
              stillLost = !!findAny(bd, S, 3 - c);
              bd.remove(r.move);
            }
            alts[i - 1] = { move: r ? r.move : -1, stillLost };
          }
        }
        post({ type, id, result: { status: res, alts } });
      } else if (type === 'puzzle') {
        const p = genPuzzle(msg.rule, msg.kind, msg.minLen, msg.maxLen, msg.time || 6000);
        post({ type, id, result: p });
      } else if (type === 'puzzleMove') {
        // msg.moves は受け方の手番の局面（攻め方が打った直後）
        const bd = Board.from(msg.rule, msg.moves), S = getSearcher().use(bd);
        const c = msg.attacker, o = 3 - c;
        const last = msg.moves[msg.moves.length - 1];
        if (bd.fiveLine(last)) { post({ type, id, result: { solved: true } }); return; }
        let result;
        if (msg.kind === 'vcf') {
          if (bd.cnt[c][S_FIVE] === 0) result = { ok: false, why: 'notFour' };
          else {
            const fives = bd.findAll(c, S_FIVE);
            if (fives.length >= 2) result = { ok: true, reply: fives[0], line: [fives[1]] };
            else if (!bd.legal(fives[0], o)) result = { ok: true, reply: -1 };
            else {
              bd.place(fives[0], o);
              const r = S.vcf(c, 20, 300000);
              bd.remove(fives[0]);
              result = r ? { ok: true, reply: fives[0], line: r } : { ok: false, why: 'noFollow', reply: fives[0] };
            }
          }
        } else {
          S.vtNodes = 0; S.vtLimit = 3e6; S.vtDeadline = now() + 3000; S.vtAbort = false; S.memo.clear(); S.vfFail = new Map();
          let r = null;
          for (let d = 1; d <= (msg.maxLen || 8) && !r; d++) { S.vtHit = false; r = S._vctD(c, d, 1); if (S.vtAbort || (!S.vtHit && !r)) break; }
          if (r) result = { ok: true, reply: r[0], line: r.slice(1) };
          else {
            // 攻めが途切れた：受け方の良い手を示す
            const S2 = S.alphabeta(o, { time: 400, maxDepth: 4 });
            result = { ok: false, why: bd.cnt[c][S_FIVE] === 0 && !bd.hasWinningFour(c) ? 'notThreat' : 'escape', reply: S2 ? S2.move : -1 };
          }
        }
        post({ type, id, result });
      }
    } catch (e) {
      post({ type: 'error', id, message: String((e && e.stack) || e) });
    }
  }

  G.GomokuEngine = {
    N, W, PAD, EMPTY, BLACK, WHITE, WALL, FREE, RENJU, WIN, WIN_TH,
    S_FIVE, S_F4, S_44, S_B4, S_F3, F_NONE, F_33, F_44, F_OVER, FNAME,
    REAL, CENTER, toIdx, toX, toY, name, parseMove, dist,
    Board, Searcher, Prover, LEVELS, PRESETS, toLevel, handle, genPuzzle, getSearcher, getProver,
  };
})(typeof self !== 'undefined' ? self : globalThis);
