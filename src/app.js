(function () {
  'use strict';
  const E = window.GomokuEngine;
  const { BLACK, WHITE, RENJU, FREE, WIN_TH, toIdx, toX, toY } = E;
  const nm = E.name;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const CN = c => c === BLACK ? '黒' : '白';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('gomoku-dojo.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('gomoku-dojo.' + k, JSON.stringify(v)); } catch (e) { /* 保存できない環境でも動作は続ける */ } },
  };

  /* ===== 珠型（黒1=天元、白2=直接 h9 / 間接 i9、黒3 の相対位置 dx 右 / dy 上） ===== */
  const OPENINGS = [
    ['寒星', 'かんせい', 'D', 0, 2], ['渓月', 'けいげつ', 'D', 1, 2], ['疎星', 'そせい', 'D', 2, 2], ['花月', 'かげつ', 'D', 1, 1],
    ['残月', 'ざんげつ', 'D', 2, 1], ['雨月', 'うげつ', 'D', 1, 0], ['金星', 'きんせい', 'D', 2, 0], ['松月', 'しょうげつ', 'D', 0, -1],
    ['丘月', 'きゅうげつ', 'D', 1, -1], ['新月', 'しんげつ', 'D', 2, -1], ['瑞星', 'ずいせい', 'D', 0, -2], ['山月', 'さんげつ', 'D', 1, -2],
    ['遊星', 'ゆうせい', 'D', 2, -2],
    ['長星', 'ちょうせい', 'I', 2, 2], ['峡月', 'きょうげつ', 'I', 1, 2], ['恒星', 'こうせい', 'I', 0, 2], ['水月', 'すいげつ', 'I', -1, 2],
    ['流星', 'りゅうせい', 'I', -2, 2], ['雲月', 'うんげつ', 'I', 0, 1], ['浦月', 'ほげつ', 'I', -1, 1], ['嵐月', 'らんげつ', 'I', -2, 1],
    ['銀月', 'ぎんげつ', 'I', -1, 0], ['明星', 'みょうじょう', 'I', -2, 0], ['斜月', 'しゃげつ', 'I', -1, -1], ['名月', 'めいげつ', 'I', -2, -1],
    ['彗星', 'すいせい', 'I', -2, -2],
  ];
  const openingMoves = o => [toIdx(7, 7), o[2] === 'D' ? toIdx(7, 6) : toIdx(8, 6), toIdx(7 + o[3], 7 - o[4])];
  const LEVEL_NAMES = { 0: 'カスタム', 1: '入門', 2: '初級', 3: '中級', 4: '上級', 5: '達人', 6: '最強' };
  const LEVEL_DESC = {
    0: '細かく調整した設定で打ちます。',
    1: 'ほぼ直感で打ちます。三を見落とすこともあります。',
    2: '浅く読みます。短い四追いは見逃しません。',
    3: '中盤の攻防を読み、短い三・四追いも使います。',
    4: '深く読み、相手の四追い・三四追いを警戒して受けます。',
    5: '時間をかけて最も深く読みます（1手数秒）。',
    6: '必勝を証明できればその手順で勝ち切り、負けが証明された手は打ちません。1手に最大8秒ほど解析します。',
  };
  const TYPE_LABEL = { five: '五', vcf: '四追い', vct: '三・四追い', vc2: '仕掛けからの三・四追い', pv: '読み筋' };
  const TIMES = [0.1, 0.2, 0.35, 0.5, 0.7, 1, 1.4, 2, 2.8, 4, 6, 8, 12, 20, 30];
  const SAFETY_NAMES = ['しない', '四追いまで', '三・四追いまで', '完全解析'];
  const presetParams = lv => Object.assign({}, E.PRESETS[lv] || E.PRESETS[3]);
  const fmtSec = t => (+(+t).toFixed(2)) + '秒';

  /* ===== エンジンとの通信（Web Worker。使えない環境ではこのページ内で計算） ===== */
  let workerURL = null;
  function getWorkerURL() {
    if (!workerURL) {
      const src = document.getElementById('engine-src').textContent +
        '\nself.onmessage=function(e){GomokuEngine.handle(e.data,function(m){self.postMessage(m);});};';
      workerURL = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    }
    return workerURL;
  }
  let forceLocal = typeof Worker === 'undefined';
  class Client {
    constructor() { this.seq = 0; this.pending = new Map(); this.w = null; }
    _ensure() {
      if (forceLocal || this.w) return;
      try {
        this.w = new Worker(getWorkerURL());
        this.w.onmessage = e => this._msg(e.data);
        this.w.onerror = ev => { if (ev && ev.preventDefault) ev.preventDefault(); this._fallback(); };
      } catch (e) { this._fallback(); }
    }
    _fallback() {
      if (this.w) { try { this.w.terminate(); } catch (e) { /* noop */ } }
      this.w = null; forceLocal = true;
      for (const p of this.pending.values()) if (!p.local) this._runLocal(p.msg);
      renderChips();
    }
    _runLocal(msg) {
      const p = this.pending.get(msg.id);
      if (p) p.local = true;
      setTimeout(() => { if (this.pending.has(msg.id)) E.handle(msg, m => this._msg(m)); }, 30);
    }
    _msg(m) {
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress' || m.type === 'partial') { if (p.onProgress) p.onProgress(m); return; }
      this.pending.delete(m.id);
      if (m.type === 'error') { console.error(m.message); p.reject(new Error(m.message)); } else p.resolve(m.result);
    }
    call(msg, onProgress) {
      this._ensure();
      const id = ++this.seq;
      msg = Object.assign({}, msg, { id });
      return new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject, onProgress, msg, local: false });
        if (forceLocal || !this.w) this._runLocal(msg); else this.w.postMessage(msg);
      });
    }
    cancel() {
      for (const p of this.pending.values()) p.reject(new Error('cancel'));
      this.pending.clear();
      if (this.w) { this.w.terminate(); this.w = null; }
    }
    get busy() { return this.pending.size > 0; }
  }
  const aiC = new Client(), anC = new Client(), rvC = new Client(), wnC = new Client();

  /* ===== 状態 ===== */
  const prefs = Object.assign({ numbers: true, forbidden: true, warn: true }, store.get('prefs', {}));
  const settings = Object.assign({ rule: RENJU, human: BLACK, level: 3, opening: '' }, store.get('settings', {}));
  if (!(settings.level >= 0 && settings.level <= 6)) settings.level = 3;
  if (!settings.params || typeof settings.params !== 'object') settings.params = presetParams(settings.level || 3);
  let game = null;
  let view = 0;
  let tab = 'play';
  let line = null;          // 盤上で再生中の手順
  let hints = null;         // 候補手の印
  let thinking = false, gen = 0, lastAI = null;
  let warn = null;
  let hover = -1;
  let resignArm = 0;
  const analysis = { key: '', data: null, loading: false, persp: 0, deep: false, err: false };
  let review = null;
  const puzzle = Object.assign({ p: null, moves: [], state: 'idle', msg: '', busy: false, sol: null, peeked: false, counted: false },
    { kind: store.get('pzKind', 'vcf'), len: store.get('pzLen', 3), stats: store.get('pzStats', { solved: 0, tried: 0 }) });

  const isPuzzle = () => tab === 'puzzle' && !!puzzle.p;
  const curMoves = () => isPuzzle() ? puzzle.moves : game.moves.slice(0, view);
  const curRule = () => isPuzzle() ? puzzle.p.rule : game.rule;
  const turnOf = ms => (ms.length & 1) ? WHITE : BLACK;
  let MB = null, MBkey = '';
  function mirror() {
    const ms = curMoves(), key = curRule() + ':' + ms.join(',');
    if (key !== MBkey) { MB = E.Board.from(curRule(), ms); MBkey = key; }
    return MB;
  }
  const live = () => !isPuzzle() && view === game.moves.length;
  const humanTurn = () => live() && !game.result && !thinking && turnOf(game.moves) === game.human;

  function saveGame() {
    store.set('game', {
      rule: game.rule, human: game.human, level: game.level, params: game.params, start: game.start, opening: game.opening,
      moves: game.moves.map(nm), result: game.result ? { winner: game.result.winner, reason: game.result.reason } : null,
    });
  }
  function loadGame() {
    const g = store.get('game', null);
    if (!g || !Array.isArray(g.moves)) return false;
    const moves = g.moves.map(E.parseMove);
    if (moves.some(q => q < 0)) return false;
    const bd = new E.Board(g.rule === FREE ? FREE : RENJU);
    for (let i = 0; i < moves.length; i++) { if (bd.b[moves[i]] !== 0) return false; bd.place(moves[i], (i & 1) ? WHITE : BLACK); }
    const lv = Math.min(6, Math.max(0, g.level == null ? 3 : g.level | 0));
    game = { rule: bd.rule, human: g.human === WHITE ? WHITE : BLACK, level: lv, params: g.params && typeof g.params === 'object' ? g.params : presetParams(lv || 3), moves, start: g.start | 0, opening: g.opening || '', result: null };
    if (moves.length) {
      const five = bd.fiveLine(moves[moves.length - 1]);
      if (five) game.result = { winner: turnOf(moves.slice(0, -1)), reason: 'five', cells: five };
      else if (g.result) game.result = { winner: g.result.winner, reason: g.result.reason };
    }
    view = moves.length;
    return true;
  }

  /* ===== 対局の進行 ===== */
  function cancelAI() { gen++; if (thinking) { thinking = false; aiC.cancel(); } }
  function newGame() {
    cancelAI();
    const s = settings;
    game = { rule: s.rule, human: s.human, level: s.level, params: Object.assign({}, s.params), moves: [], start: 0, opening: s.opening || '', result: null };
    const o = OPENINGS.find(x => x[0] === s.opening);
    if (o) { game.moves = openingMoves(o); game.start = 3; }
    view = game.moves.length; line = null; hints = null; warn = null; review = null; lastAI = null;
    if (tab === 'puzzle') switchTab('play');
    saveGame(); renderAll(); maybeAI(); revealBoard();
    toast(o ? `珠型「${o[0]}」から始めます` : '対局を始めます');
  }
  function maybeAI() {
    if (game.result || isPuzzle()) return;
    if (view !== game.moves.length) return;
    if (turnOf(game.moves) !== game.human) aiTurn();
    else checkWarn();
  }
  async function aiTurn() {
    const g = ++gen;
    thinking = true; warn = null;
    renderAll();
    const t0 = performance.now();
    let r;
    try { r = await aiC.call({ type: 'think', rule: game.rule, moves: game.moves.slice(), params: game.params }); }
    catch (e) { if (g === gen) { thinking = false; renderAll(); } return; }
    const el = performance.now() - t0;
    if (el < 380) await sleep(380 - el);
    if (g !== gen) return;
    thinking = false;
    lastAI = Object.assign({ color: turnOf(game.moves) }, r);
    if (r.move == null || r.move < 0) { game.result = { winner: 0, reason: 'full' }; saveGame(); renderAll(); return; }
    playMove(r.move);
  }
  function playMove(q) {
    cancelWarn();
    const c = turnOf(game.moves);
    game.moves.push(q); view = game.moves.length;
    line = null; hints = null; warn = null; review = null; stopAuto();
    const bd = mirror();
    const five = bd.fiveLine(q);
    if (five) game.result = { winner: c, reason: 'five', cells: five };
    else if (game.moves.length >= 225) game.result = { winner: 0, reason: 'full' };
    saveGame(); renderAll();
    if (game.result) onGameOver(); else maybeAI();
  }
  function onGameOver() {
    const r = game.result;
    if (r.winner === game.human) toast('あなたの勝ちです。振り返りで手順を確かめましょう');
    else if (r.winner) toast('AIの勝ちです。「振り返り」で敗着を探せます');
  }
  function undo() {
    if (isPuzzle()) return;
    cancelAI();
    if (view !== game.moves.length) view = game.moves.length;
    const min = game.start;
    if (game.moves.length <= min) { toast('これ以上は戻せません'); return; }
    // 自分の手番まで戻す（自分の着手を1つ取り消す）
    game.moves.pop();
    while (game.moves.length > min && turnOf(game.moves) !== game.human) game.moves.pop();
    game.result = null; view = game.moves.length; line = null; hints = null; review = null; lastAI = null;
    saveGame(); renderAll(); maybeAI();
  }
  function branchHere(moves, stay) {
    cancelAI();
    game.moves = moves.slice(); game.result = null;
    if (game.start > game.moves.length) game.start = 0;
    view = game.moves.length; line = null; hints = null; review = null; warn = null; stopAuto();
    const last = game.moves[game.moves.length - 1];
    if (last != null) {
      const bd = mirror(), five = bd.fiveLine(last);
      if (five) game.result = { winner: turnOf(game.moves.slice(0, -1)), reason: 'five', cells: five };
    }
    if (!stay && tab !== 'play' && tab !== 'analyze') switchTab('play');
    saveGame(); renderAll(); maybeAI();
    if (!stay) toast('この局面から対局を続けます');
  }
  function setView(v) {
    if (isPuzzle()) return;
    v = Math.max(0, Math.min(game.moves.length, v));
    if (v === view) return;
    view = v; line = null; hints = null; stopAuto();
    renderAll();
    if (v === game.moves.length && !thinking) checkWarn();
  }

  function cancelWarn() { if (wnC.busy) wnC.cancel(); }
  async function checkWarn() {
    const can = prefs.warn && !game.result && live() && turnOf(game.moves) === game.human && game.moves.length >= 4;
    if (!can) { if (warn) { warn = null; renderWarns(); } return; }
    const key = game.rule + ':' + game.moves.join(',');
    if (warn && warn.key === key) return;
    cancelWarn();
    warn = { key, loading: true }; renderWarns();
    const apply = r => { if (warn && warn.key === key) { warn = { key, mine: r.mine, theirs: r.theirs, deep: r.deep }; renderWarns(); } };
    try {
      const r = await wnC.call({ type: 'quick', rule: game.rule, moves: game.moves.slice(), me: game.human, deepTime: 5000 }, m => { if (m.type === 'partial') apply(m.result); });
      apply(r);
    } catch (e) { /* 取り消し */ }
  }
  async function askHints() {
    if (!humanTurn()) { toast('あなたの手番で使えます'); return; }
    const key = game.moves.join(',');
    $('#btn-hint').disabled = true;
    try {
      const r = await aiC.call({ type: 'hints', rule: game.rule, moves: game.moves.slice(), time: 900 });
      if (game.moves.join(',') === key && live()) { hints = r; line = null; renderAll(); toast('候補手を盤に表示しました（1が最有力）'); }
    } catch (e) { /* noop */ }
    renderPlay();
  }

  /* ===== 手順の再生 ===== */
  let autoTimer = 0;
  function showLine(seq, first, kind, title) {
    if (!seq || !seq.length) return;
    const base = curMoves().slice();
    const bd = E.Board.from(curRule(), base);
    const notes = [];
    let col = first;
    for (const q of seq) {
      if (q >= 0 && bd.b[q] === 0) { notes.push(bd.describe(q, col)); bd.place(q, col); }
      else notes.push({ tags: [col === BLACK && curRule() === RENJU ? '禁じ手の点しかなく止められない' : '受ける手がない'], kind: 'none' });
      col = 3 - col;
    }
    line = { base, key: curRule() + ':' + base.join(','), seq: seq.slice(), first, kind, title, step: 1, notes };
    hints = null; stopAuto();
    renderAll(); revealBoard();
  }
  function lineValid() { return line && line.key === curRule() + ':' + curMoves().join(','); }
  function lineStep(s) { if (!line) return; line.step = Math.max(0, Math.min(line.seq.length, s)); renderLinebar(); renderAnalysisSteps(); draw(); }
  function stopAuto() { if (autoTimer) { clearInterval(autoTimer); autoTimer = 0; } setAutoIcon(); }
  function toggleAuto() {
    if (!line) return;
    if (autoTimer) { stopAuto(); return; }
    if (line.step >= line.seq.length) line.step = 0;
    autoTimer = setInterval(() => {
      if (!line || line.step >= line.seq.length) { stopAuto(); return; }
      lineStep(line.step + 1);
      if (line.step >= line.seq.length) stopAuto();
    }, 850);
    setAutoIcon(); lineStep(line.step + 1);
  }
  function setAutoIcon() { const p = $('#lb-auto-ico'); if (p) p.setAttribute('d', autoTimer ? 'M7 5h3.6v14H7zM13.4 5H17v14h-3.6z' : 'M7.5 5v14L18 12z'); }
  function closeLine() { line = null; stopAuto(); renderAll(); }

  /* ===== リセット（2回押しで確定） ===== */
  let resetArm = 0;
  const canReset = () => !!game && (game.moves.length > game.start || !!game.result);
  function resetGame() {
    cancelAI();
    game.moves = game.moves.slice(0, game.start);
    game.result = null;
    view = game.moves.length; line = null; hints = null; warn = null; review = null; lastAI = null; stopAuto();
    saveGame(); renderAll(); maybeAI();
    toast('対局をリセットしました。最初から打てます');
  }
  function onReset() {
    if (!canReset()) return;
    if (!resetArm) {
      resetArm = setTimeout(() => { resetArm = 0; renderResetButtons(); }, 3000);
      renderResetButtons();
      return;
    }
    clearTimeout(resetArm); resetArm = 0;
    const fromHome = screen === 'home';
    resetGame();
    if (fromHome) openApp('play');
  }
  function renderResetButtons() {
    const ok = canReset();
    $$('[data-reset]').forEach(b => {
      b.disabled = !ok;
      const label = resetArm ? 'もう一度押すとリセット' : (b.dataset.label || 'リセット');
      const span = b.querySelector('span');
      (span || b).textContent = label;
      b.classList.toggle('armed', !!resetArm);
    });
  }

  /* ===== ホーム ===== */
  let screen = 'home';
  function showHome() {
    screen = 'home'; stopAuto();
    $('#home').hidden = false; $('#layout').hidden = true; $('#btn-home').hidden = true;
    renderHome(); window.scrollTo(0, 0);
  }
  function openApp(t) {
    screen = 'app';
    $('#home').hidden = true; $('#layout').hidden = false; $('#btn-home').hidden = false;
    if (t) switchTab(t);
    renderAll();
    requestAnimationFrame(() => resize());
    window.scrollTo(0, 0);
  }
  function renderHome() {
    if (screen !== 'home') return;
    const g = game, inProg = !g.result && g.moves.length > g.start, fin = !!g.result;
    const turn = turnOf(g.moves);
    let eb, title, desc, actions;
    if (inProg) {
      eb = '対局の途中です';
      title = '続きから打ちましょう';
      desc = `${g.moves.length}手目まで進んでいます。` + (thinking ? 'AIが次の手を考えています。' : turn === g.human ? '次はあなたの番です。' : '次はAIの番です。');
      actions = '<button class="btn primary" data-act="continue">続きから打つ</button>' +
        '<button class="btn" data-reset data-label="最初からやり直す"></button>' +
        '<button class="btn" data-act="settings">設定を変えて新しく</button>';
    } else if (fin) {
      const r = g.result;
      eb = '前回の対局';
      title = r.winner === 0 ? '引き分けで終わりました' : r.reason === 'resign' ? `投了で${CN(r.winner)}の勝ちになりました` : r.winner === g.human ? 'あなたの勝ちで終わりました' : 'AIの勝ちで終わりました';
      desc = `全${g.moves.length}手の対局です。振り返りで、敗着や勝ちを逃した手を確かめられます。`;
      actions = '<button class="btn primary" data-act="review">振り返る</button>' +
        '<button class="btn" data-reset data-label="同じ設定でもう一局"></button>' +
        '<button class="btn" data-act="settings">設定を変える</button>';
    } else {
      eb = 'オフライン ・ 15路盤';
      title = 'AIと一局打ちましょう';
      desc = 'あなたの手番ごとに、相手の狙い（負け筋）と自分の勝ち筋をAIが確かめます。対局のあとは振り返りで手順を見直せます。';
      actions = '<button class="btn primary" data-act="start">対局を始める</button><button class="btn" data-act="settings">設定を変える</button>';
    }
    const st = inProg || fin ? g : settings;
    $('#hero-eyebrow').textContent = eb;
    $('#hero-title').textContent = title;
    $('#hero-desc').textContent = desc;
    $('#hero-meta').innerHTML = `<span class="chip">ルール <b>${st.rule === RENJU ? '連珠' : '自由'}</b></span><span class="chip">あなた <b>${CN(st.human)}</b></span><span class="chip">AI <b>${LEVEL_NAMES[st.level]}</b></span>` +
      ((inProg || fin ? g.opening : settings.opening) ? `<span class="chip">珠型 <b>${esc(inProg || fin ? g.opening : settings.opening)}</b></span>` : '');
    $('#hero-actions').innerHTML = actions;
    renderResetButtons();
    const ms = g.moves.length ? g.moves : [];
    miniBoard($('#hero-board'), ms.map((q, i) => [q, (i & 1) ? WHITE : BLACK]), [], 0, 0, 15, {
      stars: true, last: ms.length ? ms[ms.length - 1] : -1,
      five: g.result && g.result.cells, fiveColor: g.result && g.result.winner === g.human ? BC.win : BC.lose,
    });
    $('#hc-play').textContent = `${settings.rule === RENJU ? '連珠' : '自由ルール'} ・ あなた${CN(settings.human)} ・ AI${LEVEL_NAMES[settings.level]}`;
    $('#hc-analyze').textContent = g.moves.length ? `${g.moves.length}手目の局面を読めます` : '石を置くと使えます';
    $('#hc-review').textContent = fin ? `前回の対局（${g.moves.length}手）を分析できます` : inProg ? '対局の途中まででも分析できます' : '対局のあとに使います';
    $('#hc-puzzle').textContent = `正解 ${puzzle.stats.solved} ／ 挑戦 ${puzzle.stats.tried}`;
  }

  function revealBoard() {
    const el = $('#status'), r = el.getBoundingClientRect();
    if (r.top < 0 || r.top > window.innerHeight * .4) el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  /* ===== 検討 ===== */
  let anTimer = 0;
  function perspective() { return analysis.persp || (isPuzzle() ? puzzle.p.toMove : game.human); }
  function requestAnalysis(force) {
    if (tab !== 'analyze') return;
    const ms = curMoves().slice(), persp = perspective();
    const key = curRule() + '|' + persp + '|' + (analysis.deep ? 1 : 0) + '|' + ms.join(',');
    if (!force && analysis.key === key && (analysis.data || analysis.loading)) return;
    analysis.key = key; analysis.data = null; analysis.loading = true; analysis.err = false;
    renderAnalysis();
    clearTimeout(anTimer);
    anTimer = setTimeout(async () => {
      if (anC.busy) anC.cancel();
      try {
        const r = await anC.call({ type: 'analyze', rule: curRule(), moves: ms, me: persp, deep: analysis.deep }, m => {
          if (m.type === 'partial' && analysis.key === key) { analysis.data = m.result; analysis.loading = false; renderAnalysis(); }
        });
        if (analysis.key === key) { analysis.data = r; analysis.loading = false; renderAnalysis(); }
      } catch (e) {
        if (analysis.key === key && e.message !== 'cancel') { analysis.loading = false; analysis.err = true; renderAnalysis(); }
      }
    }, 200);
  }
  function evalText(score, c) {
    if (score > WIN_TH) return CN(c) + 'の必勝';
    if (score < -WIN_TH) return CN(3 - c) + 'の必勝';
    const a = Math.abs(score), side = score >= 0 ? c : 3 - c;
    if (a < 60) return '互角';
    if (a < 250) return CN(side) + 'やや良し';
    if (a < 800) return CN(side) + '良し';
    return CN(side) + '優勢';
  }
  function lineCard(res, owner, kind, toMove) {
    // kind: 'win'（勝ち筋）| 'lose'（負け筋）
    const me = perspective();
    const pillCls = kind === 'win' ? 'win' : 'lose';
    const pillTxt = kind === 'win' ? '勝ち筋' : '負け筋';
    if (!res || !res.line || !res.line.length) {
      const txt = kind === 'win'
        ? '相手が正しく受ければ、今のところ必勝の狙いはありません。'
        : '相手には今のところ必勝の狙いが見つかりません。';
      return `<div class="card"><div class="card-head"><span class="pill mute">${pillTxt}</span><h3>${kind === 'win' ? '狙いなし' : '安全'}</h3></div><p>${txt}</p></div>`;
    }
    const n = res.line.length;
    const first = res.kind === 'threat' ? owner : toMove;
    let title = '', desc = '';
    const tl = TYPE_LABEL[res.type] || '';
    if (kind === 'win') {
      if (res.kind === 'now') { title = `${tl}で勝てます`; desc = `${CN(me)}の番です。この手順で${n}手目に五ができます。`; }
      else if (res.kind === 'best') { title = '必勝手順はまだありません'; desc = `AIの読み筋（最善と思われる進行）を表示します。形勢：${evalText(res.score, first)}。`; }
      else if (res.kind === 'threat') { title = `狙い：${tl}`; desc = `相手（${CN(3 - me)}）が受けなければ、${tl}で勝てます（${n}手）。相手はこれを防ぐ必要があります。`; }
      else { title = '相手は受けきれません'; desc = '相手の最善の抵抗でも、こちらの勝ちが見えています。'; }
    } else {
      if (res.kind === 'now') { title = `${tl}で負けます`; desc = `相手（${CN(3 - me)}）の番です。この手順で${n}手目に相手の五ができます。`; }
      else if (res.kind === 'best') { title = '相手の最善手順'; desc = `相手に必勝手順は見つかりませんでした。相手の最善と思われる進行です。形勢：${evalText(res.score, first)}。`; }
      else if (res.kind === 'threat') { title = `相手の狙い：${tl}`; desc = `受けずに放っておくと、${tl}で負けます（${n}手）。次の一手で防ぎましょう。`; }
      else { title = 'どう打っても負けの局面'; desc = '最善の抵抗でも、相手の勝ちが見えています。'; }
    }
    if (res.type === 'vc2') {
      // 仕掛け：最初の一手は直接の脅威ではないが、受け方のどの手にも三・四追いが残る
      const q0 = nm(res.line[0]);
      const proof = '受け方のすべての候補に対して三・四追いが残ることを確かめた、証明済みの手順です（表示している受けは最も粘る一例）。';
      if (kind === 'win') {
        if (res.kind === 'now') { title = `${q0} の仕掛けで勝てます`; desc = `${q0} は四や三ではない静かな手ですが、相手がどう受けても三・四追いで勝てます。${proof}`; }
        else { title = `狙い：${q0} の仕掛け`; desc = `相手が手を抜くと、${q0} からどう受けられても勝てる形になります。相手は先にこれを防ぐ必要があります。`; }
      } else {
        if (res.kind === 'now') { title = `相手の ${q0} の仕掛けで負けます`; desc = `相手（${CN(3 - me)}）が ${q0} に打つと、どう受けても三・四追いで負けます。${proof}`; }
        else { title = `相手の狙い：${q0} の仕掛け`; desc = `このまま放っておくと、相手が ${q0} に打った時点で受けきれなくなります。次の一手で防ぎましょう（${q0} を先に押さえるのも一案です）。`; }
      }
    }
    const strong = res.kind !== 'best';
    const id = kind + '-' + Math.random().toString(36).slice(2, 7);
    cardLines[id] = { seq: res.line, first, kind, title: `${pillTxt}：${title}` };
    const bd = E.Board.from(curRule(), curMoves());
    let col = first;
    const items = res.line.slice(0, 40).map((q, i) => {
      let tags;
      if (q >= 0 && bd.b[q] === 0) { tags = bd.describe(q, col).tags.join('・'); bd.place(q, col); }
      else tags = '受けられない';
      const html = `<li><button data-line="${id}" data-step="${i + 1}"><span class="n">${i + 1}</span><span class="dot ${col === BLACK ? 'b' : 'w'}"></span><span class="co">${q >= 0 ? nm(q) : '—'}</span><span class="tg">${esc(tags)}</span></button></li>`;
      col = 3 - col;
      return html;
    }).join('');
    return `<div class="card ${strong ? 'k-' + pillCls : ''}">
      <div class="card-head"><span class="pill ${strong ? pillCls : 'mute'}">${pillTxt}</span><h3>${esc(title)}</h3></div>
      <p>${esc(desc)}</p>
      <ol class="steps">${items}</ol>
      <button class="btn small" data-play="${id}">盤上で順に見る（${n}手）</button>
    </div>`;
  }
  let cardLines = {};
  function renderAnalysis() {
    if (tab !== 'analyze') return;
    const ms = curMoves(), persp = perspective(), toMove = turnOf(ms);
    $('#an-title').textContent = isPuzzle() ? '問題の局面' : (ms.length ? `${ms.length}手目までの局面` : '初期局面');
    $('#an-sub').textContent = `次は${CN(toMove)}の番 ・ ${CN(persp)}の立場で読みます`;
    $$('#an-persp button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === persp)));
    $('#an-deep').checked = analysis.deep;
    const body = $('#an-body');
    cardLines = {};
    if (ms.length === 0) { body.innerHTML = '<p class="empty">石を置くと検討できます。</p>'; return; }
    if (analysis.loading) { body.innerHTML = '<div class="loading"><span class="spinner"></span>勝ち筋と負け筋を読んでいます…</div>'; return; }
    if (analysis.err) { body.innerHTML = '<p class="empty">読みの途中で問題が起きました。局面を動かすと読み直します。</p>'; return; }
    const d = analysis.data;
    if (!d) { body.innerHTML = ''; return; }
    if (d.over) { body.innerHTML = '<p class="empty">この局面はすでに五ができて終局しています。</p>'; return; }
    const stage = !d.done ? `<div class="deeper"><span class="spinner"></span>${d.phase <= 1 ? 'さらに深く読んでいます（長い三・四追いを証明中）' : '仕掛けの一手（静かな手からの勝ち）を調べています'}…</div>` : '';
    body.innerHTML = `<div style="display:grid;gap:10px">${lineCard(d.win, persp, 'win', d.toMove)}${lineCard(d.lose, 3 - persp, 'lose', d.toMove)}${stage}</div>`;
    renderAnalysisSteps();
  }
  function renderAnalysisSteps() {
    $$('#an-body .steps button').forEach(b => {
      const L = cardLines[b.dataset.line];
      b.classList.toggle('cur', !!(line && lineValid() && L && line.title === L.title && line.seq.join() === L.seq.join() && +b.dataset.step === line.step));
    });
  }

  /* ===== 振り返り ===== */
  async function runReview() {
    if (!game.moves.length) { toast('まだ着手がありません'); return; }
    rvC.cancel();
    const moves = game.moves.slice(), key = game.rule + ':' + moves.join(',');
    review = { key, running: true, done: 0, total: moves.length + 1 };
    renderReview();
    try {
      const r = await rvC.call({ type: 'review', rule: game.rule, moves, vctTime: 350, deep: $('#rv-deep').checked }, m => {
        if (m.type === 'progress' && review && review.key === key) { review.done = m.done; review.total = m.total; renderReviewProgress(); }
      });
      if (!review || review.key !== key) return;
      review = { key, running: false, status: r.status, alts: r.alts, marks: computeMarks(r.status, r.alts, moves), moves };
    } catch (e) { if (review && review.key === key) review = null; }
    renderReview(); renderKifu();
  }
  function computeMarks(st, alts, moves) {
    const marks = [];
    for (let j = 0; j < moves.length; j++) {
      const before = st[j], after = st[j + 1], after2 = st[j + 2], prevOpp = j >= 1 ? st[j - 1] : null;
      let m = null;
      if (after && after.over) m = { k: 'five' };
      else if (after) {
        if (before && before.win && after2 && !after2.over && !after2.win) m = { k: 'miss', line: before.line, type: before.type };
        if (after.win && !(prevOpp && prevOpp.win)) {
          const alt = alts[j];
          m = { k: alt && alt.stillLost ? 'lost' : 'blunder', line: after.line, type: after.type, alt: alt ? alt.move : -1, missed: m };
        } else if (!m && before && before.win && after2 && (after2.win || after2.over)) m = { k: 'keep' };
      }
      marks.push(m);
    }
    return marks;
  }
  function renderReviewProgress() {
    if (!review || !review.running) return;
    $('#rv-ptext').textContent = `分析中 ${review.done} / ${review.total} 局面`;
    $('#rv-pbar').style.width = (100 * review.done / Math.max(1, review.total)) + '%';
  }
  function renderReview() {
    const valid = review && review.key === game.rule + ':' + game.moves.join(',');
    $('#rv-progress').hidden = !(review && review.running);
    $('#btn-review').disabled = !!(review && review.running) || !game.moves.length;
    $('#btn-review').textContent = valid && !review.running ? 'もう一度分析する' : 'この対局を分析する';
    renderReviewProgress();
    const box = $('#rv-result');
    if (!review || review.running) { box.innerHTML = ''; return; }
    if (!valid) { box.innerHTML = '<p class="empty">対局が進んだため、前回の分析結果は消えました。</p>'; return; }
    const ms = review.moves, marks = review.marks;
    const count = (c, k) => marks.filter((m, j) => m && m.k === k && ((j & 1) ? WHITE : BLACK) === c).length;
    const you = game.human, ai = 3 - you;
    const items = [];
    marks.forEach((m, j) => {
      if (!m || !['blunder', 'miss', 'lost'].includes(m.k)) return;
      const c = (j & 1) ? WHITE : BLACK, who = c === you ? 'あなた' : 'AI';
      const n = m.line ? m.line.length : 0, tl = TYPE_LABEL[m.type] || '';
      let pill = '', txt = '', btns = '';
      if (m.k === 'blunder') {
        pill = '<span class="pill lose">敗着</span>';
        txt = `この手のあと、${CN(3 - c)}に${tl}（${n}手）の勝ち筋が生まれました。` + (m.alt >= 0 ? `代わりに <b>${nm(m.alt)}</b> なら防げた可能性があります。` : '');
        if (m.missed) txt += ` また、この局面では${CN(c)}に${TYPE_LABEL[m.missed.type]}の勝ち筋がありました。`;
        btns = `<button class="btn small" data-rv="lose" data-j="${j}">負け筋を見る</button>` + (m.alt >= 0 ? `<button class="btn small" data-rv="alt" data-j="${j}">防ぐ手を見る</button>` : '');
        if (m.missed) btns += `<button class="btn small" data-rv="missline" data-j="${j}">勝ち筋を見る</button>`;
      } else if (m.k === 'miss') {
        pill = '<span class="pill warn">勝ち逃し</span>';
        txt = `ここで${tl}（${m.line.length}手）の勝ち筋がありました。`;
        btns = `<button class="btn small" data-rv="win" data-j="${j}">勝ち筋を見る</button>`;
      } else {
        pill = '<span class="pill mute">受けきれず</span>';
        txt = `この時点で、どこに打っても${CN(3 - c)}の勝ち筋が残る形でした。原因はもっと前の手にあります。`;
        btns = `<button class="btn small" data-rv="lose" data-j="${j}">負け筋を見る</button>`;
      }
      items.push(`<div class="moment"><div class="mh">${pill}<span>${j + 1}手目</span><span class="dot ${c === BLACK ? 'b' : 'w'}"></span><span class="co">${nm(ms[j])}</span><span class="who">${who}</span></div><p>${txt}</p><div class="btn-row">${btns}</div></div>`);
    });
    const sum = `<p class="sub">あなた（${CN(you)}）：敗着 <b>${count(you, 'blunder')}</b>・勝ち逃し <b>${count(you, 'miss')}</b>　／　AI（${CN(ai)}）：敗着 <b>${count(ai, 'blunder')}</b>・勝ち逃し <b>${count(ai, 'miss')}</b></p>`;
    box.innerHTML = sum + (items.length ? `<div class="moments">${items.join('')}</div>` : '<p class="empty">読める範囲では、勝敗を分ける大きな失着は見つかりませんでした。</p>');
  }
  function onReviewAction(kind, j) {
    if (!review || !review.marks) return;
    const m = review.marks[j], c = (j & 1) ? WHITE : BLACK;
    if (tab === 'puzzle') switchTab('review');
    if (kind === 'lose') { setView(j + 1); showLine(m.line, 3 - c, 'lose', `負け筋：${j + 1}手目のあと`); }
    else if (kind === 'win') { setView(j); showLine(m.line, c, 'win', `勝ち筋：${j + 1}手目で`); }
    else if (kind === 'missline') { setView(j); showLine(m.missed.line, c, 'win', `勝ち筋：${j + 1}手目で`); }
    else if (kind === 'alt') { setView(j); line = null; hints = [{ move: m.alt, score: 0 }]; renderAll(); revealBoard(); toast(`${j + 1}手目は ${nm(m.alt)} が有力でした`); }
  }
  function renderKifu() {
    const box = $('#kifu');
    const ms = game.moves, marks = review && review.marks && review.key === game.rule + ':' + ms.join(',') ? review.marks : null;
    if (!ms.length) { box.innerHTML = '<p class="empty">まだ着手がありません。</p>'; return; }
    box.innerHTML = ms.map((q, j) => {
      const m = marks && marks[j];
      const cls = m && ['blunder', 'miss', 'lost'].includes(m.k) ? ' m-' + m.k : '';
      const mk = m ? ({ blunder: '✗', miss: '?', lost: '·', five: '◎', keep: '' }[m.k] || '') : '';
      return `<button data-v="${j + 1}" class="${view === j + 1 && !isPuzzle() ? 'cur' : ''}${cls}"><span class="kn">${j + 1}</span><span class="dot ${(j & 1) ? 'w' : 'b'}"></span>${nm(q)}<span class="mk">${mk}</span></button>`;
    }).join('');
    const ta = $('#kifu-text'), k = game.rule + ':' + ms.join(',');
    if (ta.dataset.key !== k && document.activeElement !== ta) { ta.value = ms.map(nm).join(' '); ta.dataset.key = k; }
  }
  function loadKifu() {
    const txt = $('#kifu-text').value.trim();
    const parts = txt.split(/[\s,、]+/).filter(Boolean).map(s => s.replace(/^\d+[.:]/, ''));
    const moves = [], bd = new E.Board(settings.rule);
    for (let i = 0; i < parts.length; i++) {
      const q = E.parseMove(parts[i]);
      if (q < 0) { $('#io-msg').textContent = `「${parts[i]}」は座標として読めません（a1〜o15）。`; return; }
      if (bd.b[q] !== 0) { $('#io-msg').textContent = `${i + 1}手目 ${parts[i]} はすでに石がある点です。`; return; }
      const c = (i & 1) ? WHITE : BLACK;
      if (!bd.legal(q, c)) { $('#io-msg').textContent = `${i + 1}手目 ${parts[i]} は連珠では黒の禁じ手です。`; return; }
      bd.place(q, c); moves.push(q);
      if (bd.fiveLine(q) && i < parts.length - 1) { $('#io-msg').textContent = `${i + 1}手目で五ができているため、以降は読み込みません。`; break; }
    }
    if (!moves.length) { $('#io-msg').textContent = '棋譜が空です。'; return; }
    cancelAI();
    const done = !!bd.fiveLine(moves[moves.length - 1]);
    const human = done ? settings.human : turnOf(moves);
    game = { rule: settings.rule, human, level: settings.level, params: Object.assign({}, settings.params), moves: [], start: 0, opening: '', result: null };
    branchHere(moves, true);
    $('#io-msg').textContent = `${moves.length}手を読み込みました。` + (done ? '' : `続きはあなたが${CN(human)}を持って打てます。`);
  }

  /* ===== 詰め問題 ===== */
  async function newPuzzle() {
    if (puzzle.busy) return;
    puzzle.busy = true; puzzle.msg = ''; line = null; hints = null;
    renderPuzzle();
    const len = puzzle.len;
    try {
      const p = await rvC.call({ type: 'puzzle', rule: settings.rule, kind: puzzle.kind, minLen: len, maxLen: len >= 5 ? 9 : len, time: 7000 });
      puzzle.busy = false;
      if (!p) { puzzle.msg = '条件に合う問題を作れませんでした。もう一度お試しください。'; renderPuzzle(); return; }
      Object.assign(puzzle, { p, moves: p.moves.slice(), state: 'playing', sol: p.line.slice(), peeked: false, counted: false, msg: '' });
    } catch (e) { puzzle.busy = false; puzzle.msg = '問題の作成を中断しました。'; }
    MBkey = ''; renderAll(); if (puzzle.p) revealBoard();
  }
  async function puzzleClick(q) {
    const P = puzzle;
    if (P.busy || P.state !== 'playing') return;
    const bd = mirror(), c = P.p.toMove;
    if (turnOf(P.moves) !== c) return;
    if (bd.b[q] !== 0) return;
    if (!bd.legal(q, c)) { toast(`禁じ手（${E.FNAME[bd.forbidden(q)]}）です`); return; }
    if (!P.counted) { P.counted = true; P.stats.tried++; store.set('pzStats', P.stats); }
    P.moves.push(q); hints = null; line = null;
    const five = E.Board.from(P.p.rule, P.moves).fiveLine(q);
    if (five) { solvePuzzle(); return; }
    P.busy = true; renderAll();
    try {
      const r = await rvC.call({ type: 'puzzleMove', rule: P.p.rule, moves: P.moves.slice(), attacker: c, kind: P.p.kind, maxLen: 9 });
      P.busy = false;
      if (r.solved) { solvePuzzle(); return; }
      if (r.ok) {
        if (r.reply < 0) { solvePuzzle(`${CN(3 - c)}は禁じ手の点でしか止められません。`); return; }
        P.moves.push(r.reply);
        P.sol = r.line ? r.line.slice() : null;
        P.msg = '';
      } else {
        if (r.reply >= 0 && E.Board.from(P.p.rule, P.moves).b[r.reply] === 0) P.moves.push(r.reply);
        P.state = 'failed';
        P.msg = r.why === 'notFour' ? '四になっていません。四追いの問題では、毎手「四」を打って相手に止めさせます。'
          : r.why === 'noFollow' ? 'この四は止められ、そのあと四が続きません。'
            : r.why === 'notThreat' ? 'この手は脅威になっていないため、相手に好きな手を打たれます。'
              : '相手にうまく受けられ、攻めが途切れました。';
      }
    } catch (e) { P.busy = false; }
    renderAll();
  }
  function solvePuzzle(note) {
    const P = puzzle;
    P.state = 'solved';
    if (!P.peeked) { P.stats.solved++; store.set('pzStats', P.stats); }
    P.msg = (note ? note + ' ' : '') + (P.peeked ? '五ができました（ヒントか答えを見たため、成績には数えません）。' : '正解です。五ができました。');
    renderAll();
  }
  function renderPuzzle() {
    $('#pz-rule').textContent = settings.rule === RENJU ? '連珠' : '自由ルール';
    $$('#pz-kind button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === puzzle.kind)));
    $$('#pz-len button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === puzzle.len)));
    $('#btn-pz-new').disabled = puzzle.busy;
    $('#btn-pz-new').textContent = puzzle.p ? '次の問題を作る' : '問題を作る';
    const box = $('#pz-play'), P = puzzle;
    const stats = `<p class="stats">成績：正解 ${P.stats.solved} ／ 挑戦 ${P.stats.tried}</p>`;
    if (P.busy && !P.p) { box.innerHTML = '<div class="loading"><span class="spinner"></span>実戦の形から問題を探しています…</div>' + stats; return; }
    if (!P.p) { box.innerHTML = `<p class="empty">${esc(P.msg || '「問題を作る」を押すと、盤に問題が表示されます。')}</p>` + stats; return; }
    const c = P.p.toMove, plies = P.p.len * 2 - 1;
    const kindTxt = P.p.kind === 'vcf' ? '四追い' : '三・四追い';
    let msgCls = '', msg = P.msg;
    if (P.state === 'solved') msgCls = 'ok';
    else if (P.state === 'failed') msgCls = 'ng';
    else if (!msg) {
      const played = Math.ceil((P.moves.length - P.p.moves.length) / 2), rem = P.p.len - played;
      msg = played ? `よい調子です。続けて${CN(c)}を打ってください` + (rem > 0 ? `（攻めはあと${rem}手の予定）。` : '。') : `${CN(c)}の番です。${kindTxt}で${plies}手以内に五を作ってください。`;
    }
    if (P.busy) msg = '相手が受けを考えています…';
    box.innerHTML = `
      <div class="pz-head"><span class="dot ${c === BLACK ? 'b' : 'w'}" style="width:16px;height:16px"></span><h3>${CN(c)}番・${plies}手で勝ち</h3><span class="pill mute">${kindTxt}</span><span class="pill mute">${P.p.rule === RENJU ? '連珠' : '自由'}</span></div>
      <div class="pz-msg ${msgCls}">${esc(msg)}</div>
      <div class="btn-row">
        <button class="btn" id="pz-hint" ${P.state !== 'playing' || !P.sol || P.busy ? 'disabled' : ''}>ヒント</button>
        <button class="btn" id="pz-answer" ${!P.sol && P.state === 'playing' ? 'disabled' : ''}>答えを見る</button>
        <button class="btn" id="pz-reset">最初から</button>
      </div>` + stats;
  }

  /* ===== 盤の描画 ===== */
  const cv = $('#board'), ctx = cv.getContext('2d');
  let geo = { size: 0, m: 0, cell: 0, dpr: 1 }, wood = null, sprites = null;
  const MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  let BC = {};
  function readColors() {
    const cs = getComputedStyle(document.documentElement), g = k => cs.getPropertyValue(k).trim();
    BC = { board: g('--board'), board2: g('--board-2'), line: g('--board-line'), label: g('--board-label'), win: g('--win'), lose: g('--lose'), accent: g('--accent') };
  }
  function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function makeWood(size, dpr) {
    const c = document.createElement('canvas');
    c.width = c.height = Math.max(1, Math.round(size * dpr));
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    const grd = g.createLinearGradient(0, 0, size * .3, size);
    grd.addColorStop(0, BC.board); grd.addColorStop(1, BC.board2);
    g.fillStyle = grd; g.fillRect(0, 0, size, size);
    const r = rng(11);
    for (let i = 0; i < 70; i++) {
      const y0 = r() * size * 1.1 - size * .05, amp = 1.5 + r() * 5, f = .003 + r() * .008, ph = r() * 6.3;
      g.beginPath();
      for (let x = -4; x <= size + 4; x += 5) { const y = y0 + Math.sin(x * f + ph) * amp + Math.sin(x * f * 3.3 + ph * 2) * amp * .3; if (x < 0) g.moveTo(x, y); else g.lineTo(x, y); }
      g.strokeStyle = `rgba(95,58,14,${(.025 + r() * .06).toFixed(3)})`;
      g.lineWidth = .5 + r() * 1.8; g.stroke();
    }
    const v = g.createRadialGradient(size / 2, size / 2, size * .3, size / 2, size / 2, size * .75);
    v.addColorStop(0, 'rgba(255,240,210,0.06)'); v.addColorStop(1, 'rgba(60,30,0,0.12)');
    g.fillStyle = v; g.fillRect(0, 0, size, size);
    return c;
  }
  function makeStone(color, r, dpr) {
    const pad = Math.ceil(r * .35), s = Math.ceil((r * 2 + pad * 2) * dpr);
    const c = document.createElement('canvas'); c.width = c.height = s;
    const g = c.getContext('2d'); g.scale(dpr, dpr);
    const cx = r + pad, cy = r + pad;
    g.save(); g.shadowColor = 'rgba(30,15,0,0.45)'; g.shadowBlur = r * .28; g.shadowOffsetX = r * .07 * dpr; g.shadowOffsetY = r * .14 * dpr;
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fillStyle = color === BLACK ? '#111' : '#ddd'; g.fill(); g.restore();
    const grd = g.createRadialGradient(cx - r * .38, cy - r * .42, r * .08, cx, cy, r * 1.02);
    if (color === BLACK) { grd.addColorStop(0, '#6a6d70'); grd.addColorStop(.32, '#2a2c2e'); grd.addColorStop(1, '#070808'); }
    else { grd.addColorStop(0, '#ffffff'); grd.addColorStop(.55, '#f2f1eb'); grd.addColorStop(1, '#c3c0b5'); }
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fillStyle = grd; g.fill();
    if (color === WHITE) { g.lineWidth = Math.max(.6, r * .04); g.strokeStyle = 'rgba(80,70,50,.35)'; g.stroke(); }
    return { c, half: r + pad, size: (r * 2 + pad * 2) };
  }
  function resize() {
    const wrap = cv.parentElement, size = Math.floor(wrap.getBoundingClientRect().width);
    if (!size) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (size === geo.size && dpr === geo.dpr && wood) { draw(); return; }
    cv.width = Math.round(size * dpr); cv.height = Math.round(size * dpr);
    const m = size * .066, cell = (size - 2 * m) / 14;
    geo = { size, m, cell, dpr };
    readColors();
    wood = makeWood(size, dpr);
    sprites = { [BLACK]: makeStone(BLACK, cell * .47, dpr), [WHITE]: makeStone(WHITE, cell * .47, dpr) };
    draw();
  }
  function px(q) { return [geo.m + toX(q) * geo.cell, geo.m + toY(q) * geo.cell]; }
  function stone(q, color, alpha) {
    const s = sprites[color], [x, y] = px(q);
    if (alpha != null) ctx.globalAlpha = alpha;
    ctx.drawImage(s.c, x - s.half, y - s.half, s.size, s.size);
    ctx.globalAlpha = 1;
  }
  function label(q, text, color, scale = 1) {
    const [x, y] = px(q), cell = geo.cell;
    const fs = (String(text).length >= 3 ? cell * .3 : cell * .38) * scale;
    ctx.font = `700 ${fs}px ${MONO}`; ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(text), x, y + fs * .04);
  }
  function ring(q, color, w, rr = .5, dash) {
    const [x, y] = px(q);
    ctx.beginPath(); ctx.arc(x, y, geo.cell * rr, 0, Math.PI * 2);
    ctx.lineWidth = w; ctx.strokeStyle = color;
    if (dash) ctx.setLineDash(dash);
    ctx.stroke(); ctx.setLineDash([]);
  }
  function cross(q, color, s = .17, w = 2) {
    const [x, y] = px(q), d = geo.cell * s;
    ctx.beginPath(); ctx.moveTo(x - d, y - d); ctx.lineTo(x + d, y + d); ctx.moveTo(x + d, y - d); ctx.lineTo(x - d, y + d);
    ctx.lineWidth = w; ctx.strokeStyle = color; ctx.lineCap = 'round'; ctx.stroke(); ctx.lineCap = 'butt';
  }
  function draw() {
    if (!geo.size || !wood) return;
    const { size, m, cell, dpr } = geo;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(wood, 0, 0, size, size);
    // 線
    ctx.strokeStyle = BC.line; ctx.globalAlpha = .85; ctx.lineWidth = Math.max(.8, cell * .028);
    ctx.beginPath();
    for (let k = 0; k < 15; k++) { const p = m + k * cell; ctx.moveTo(m, p); ctx.lineTo(m + 14 * cell, p); ctx.moveTo(p, m); ctx.lineTo(p, m + 14 * cell); }
    ctx.stroke();
    ctx.lineWidth = Math.max(1.4, cell * .055); ctx.strokeRect(m, m, 14 * cell, 14 * cell);
    ctx.globalAlpha = 1; ctx.fillStyle = BC.line;
    for (const [x, y] of [[3, 3], [11, 3], [3, 11], [11, 11], [7, 7]]) { ctx.beginPath(); ctx.arc(m + x * cell, m + y * cell, Math.max(2, cell * .085), 0, Math.PI * 2); ctx.fill(); }
    ctx.fillStyle = BC.label; ctx.font = `600 ${Math.round(m * .34)}px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let x = 0; x < 15; x++) ctx.fillText('ABCDEFGHIJKLMNO'[x], m + x * cell, size - m * .42);
    for (let y = 0; y < 15; y++) ctx.fillText(String(15 - y), m * .42, m + y * cell);

    const ms = curMoves(), bd = mirror();
    const numFrom = isPuzzle() ? puzzle.p.moves.length : 0;
    const showLineNow = lineValid();
    // 石
    for (let i = 0; i < ms.length; i++) stone(ms[i], (i & 1) ? WHITE : BLACK);
    if (prefs.numbers && !showLineNow) {
      for (let i = numFrom; i < ms.length; i++) {
        const c = (i & 1) ? WHITE : BLACK, last = i === ms.length - 1 && !showLineNow;
        label(ms[i], i - numFrom + 1, last ? '#e0463a' : (c === BLACK ? '#f2f0e8' : '#1d1d1d'));
      }
    }
    if (ms.length) {
      const q = ms[ms.length - 1];
      if (!prefs.numbers || ms.length - 1 < numFrom || showLineNow) { const [x, y] = px(q); ctx.fillStyle = '#e0463a'; ctx.fillRect(x - cell * .09, y - cell * .09, cell * .18, cell * .18); }
    }
    // 五の線
    if (!isPuzzle() && game.result && game.result.cells && view === game.moves.length) {
      const cs = game.result.cells, [x1, y1] = px(cs[0]), [x2, y2] = px(cs[cs.length - 1]);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
      ctx.lineWidth = cell * .16; ctx.lineCap = 'round'; ctx.strokeStyle = game.result.winner === game.human ? BC.win : BC.lose; ctx.globalAlpha = .75; ctx.stroke(); ctx.globalAlpha = 1; ctx.lineCap = 'butt';
    }
    // 禁じ手
    const toMove = turnOf(ms);
    if (curRule() === RENJU && toMove === BLACK && prefs.forbidden && !showLineNow && !(game.result && live())) {
      for (const q of E.REAL) if (bd.b[q] === 0 && bd.nb[q] > 0 && bd.forbidden(q)) cross(q, '#c0392b', .16, Math.max(1.6, cell * .07));
    }
    // 候補手
    if (hints && !showLineNow) hints.forEach((h, i) => {
      if (h.move < 0 || bd.b[h.move] !== 0) return;
      const [x, y] = px(h.move);
      ctx.beginPath(); ctx.arc(x, y, cell * .34, 0, Math.PI * 2); ctx.fillStyle = i === 0 ? BC.accent : 'rgba(42,74,123,.55)'; ctx.globalAlpha = i === 0 ? .9 : .75; ctx.fill(); ctx.globalAlpha = 1;
      label(h.move, i + 1, '#ffffff', .9);
    });
    // 手順の重ね表示
    if (showLineNow) {
      const kc = line.kind === 'win' ? BC.win : BC.lose;
      let col = line.first;
      for (let j = 0; j < line.step; j++) {
        const q = line.seq[j];
        if (q >= 0) {
          stone(q, col, .93);
          ring(q, kc, j === line.step - 1 ? Math.max(2.5, cell * .1) : Math.max(1.5, cell * .05), .5);
          label(q, j + 1, col === BLACK ? '#ffffff' : '#111111');
        }
        col = 3 - col;
      }
      if (line.step < line.seq.length && line.seq[line.step] >= 0) ring(line.seq[line.step], kc, 1.5, .3, [3, 3]);
    }
    // ホバー
    if (hover >= 0 && bd.b[hover] === 0 && !showLineNow && canClickBoard()) {
      const c = turnOf(ms);
      if (curRule() === RENJU && c === BLACK && bd.forbidden(hover)) cross(hover, '#c0392b', .24, Math.max(2, cell * .09));
      else stone(hover, c, .42);
    }
  }
  function canClickBoard() {
    if (isPuzzle()) return puzzle.state === 'playing' && !puzzle.busy && turnOf(puzzle.moves) === puzzle.p.toMove;
    return humanTurn();
  }
  function cellAt(ev) {
    const r = cv.getBoundingClientRect();
    const x = (ev.clientX - r.left - geo.m) / geo.cell, y = (ev.clientY - r.top - geo.m) / geo.cell;
    const ix = Math.round(x), iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix > 14 || iy > 14) return -1;
    if (Math.hypot(x - ix, y - iy) > .55) return -1;
    return toIdx(ix, iy);
  }
  cv.addEventListener('pointermove', ev => {
    if (ev.pointerType === 'touch') return;
    const q = cellAt(ev);
    if (q !== hover) { hover = q; draw(); hoverInfo(); }
  });
  cv.addEventListener('pointerleave', () => { if (hover >= 0) { hover = -1; draw(); hoverInfo(); } });
  cv.addEventListener('click', ev => {
    const q = cellAt(ev);
    if (q < 0) return;
    onBoard(q);
  });
  function hoverInfo() {
    const el = $('#status .sub');
    if (!el) return;
    if (hover >= 0) {
      const bd = mirror(), c = turnOf(curMoves());
      let t = nm(hover).toUpperCase();
      if (bd.b[hover] === 0 && curRule() === RENJU && c === BLACK) { const f = bd.forbidden(hover); if (f) t += ` ・ 禁じ手（${E.FNAME[f]}）`; }
      el.textContent = t;
    } else el.textContent = statusSub();
  }
  function onBoard(q) {
    if (lineValid()) { closeLine(); toast('手順の表示を閉じました'); return; }
    if (isPuzzle()) { puzzleClick(q); return; }
    if (view !== game.moves.length) { toast('過去の局面を表示中です。「ここから打ち直す」で分岐できます'); return; }
    if (game.result) { toast('対局は終わっています。新しい対局を始めてください'); return; }
    if (thinking) { toast('AIが考えています'); return; }
    if (turnOf(game.moves) !== game.human) return;
    const bd = mirror();
    if (bd.b[q] !== 0) return;
    if (!bd.legal(q, game.human)) { toast(`そこは禁じ手（${E.FNAME[bd.forbidden(q)]}）です。連珠では黒は打てません`); return; }
    playMove(q);
  }

  /* ===== 画面の更新 ===== */
  function statusSub() {
    if (isPuzzle()) return `${puzzle.moves.length}石`;
    return `${game.rule === RENJU ? '連珠' : '自由ルール'} ・ AI ${LEVEL_NAMES[game.level]}`;
  }
  function renderStatus() {
    const el = $('#status');
    let msg = '', cls = '', turn = '';
    if (isPuzzle()) {
      const c = turnOf(puzzle.moves);
      turn = c === BLACK ? 'b' : 'w';
      if (puzzle.state === 'solved') { msg = '正解！'; cls = 'is-win'; }
      else if (puzzle.state === 'failed') { msg = '失敗。もう一度考えてみましょう'; cls = 'is-lose'; }
      else msg = puzzle.busy ? '受けを考えています' : `詰め問題：${CN(puzzle.p.toMove)}の番`;
    } else if (view !== game.moves.length) {
      const c = turnOf(game.moves.slice(0, view)); turn = c === BLACK ? 'b' : 'w';
      msg = `${view}手目の局面を表示中（全${game.moves.length}手）`;
    } else if (game.result) {
      const r = game.result;
      if (r.winner === 0) msg = '引き分け';
      else if (r.reason === 'resign') { msg = `投了しました（${CN(r.winner)}の勝ち）`; cls = 'is-lose'; }
      else if (r.winner === game.human) { msg = `あなたの勝ち（${CN(r.winner)}の五連）`; cls = 'is-win'; }
      else { msg = `AIの勝ち（${CN(r.winner)}の五連）`; cls = 'is-lose'; }
      turn = r.winner === WHITE ? 'w' : 'b';
    } else {
      const c = turnOf(game.moves); turn = c === BLACK ? 'b' : 'w';
      if (thinking) msg = `<span class="dots">AI（${CN(c)}）が${game.params && (game.params.solver || game.params.safety >= 3) ? '解析しています' : '考えています'}</span>`;
      else msg = c === game.human ? `あなたの番です（${CN(c)}）` : `AI（${CN(c)}）の番`;
    }
    el.className = 'status ' + cls;
    el.innerHTML = `<span class="turn ${turn}"></span><span class="msg">${msg}</span><span class="sub">${esc(statusSub())}</span>`;
    cv.classList.toggle('wait', thinking);
  }
  function renderNav() {
    const nb = $('#navbar');
    nb.hidden = isPuzzle() || lineValid();
    if (nb.hidden) return;
    const len = game.moves.length;
    $('#nv-pos').innerHTML = `<b>${view}</b> / ${len}手`;
    $('#nv-first').disabled = $('#nv-prev').disabled = view === 0;
    $('#nv-next').disabled = $('#nv-last').disabled = view === len;
    $('#nv-branch').hidden = view === len;
  }
  function renderLinebar() {
    const lb = $('#linebar');
    const ok = lineValid();
    lb.hidden = !ok;
    if (!ok) return;
    lb.className = 'bar linebar k-' + line.kind;
    $('#lb-title').textContent = line.title || (line.kind === 'win' ? '勝ち筋' : '負け筋');
    $('#lb-pos').innerHTML = `<b>${line.step}</b> / ${line.seq.length}`;
    $('#lb-first').disabled = $('#lb-prev').disabled = line.step === 0;
    $('#lb-next').disabled = $('#lb-last').disabled = line.step === line.seq.length;
    const j = line.step - 1;
    let note = '';
    if (j < 0) note = '<span class="sub">▶ で一手ずつ進めます</span>';
    else {
      const q = line.seq[j], col = (j & 1) ? 3 - line.first : line.first;
      const n = line.notes[j];
      note = `<span class="dot ${col === BLACK ? 'b' : 'w'}"></span><b>${j + 1}. ${CN(col)} ${q >= 0 ? nm(q) : '—'}</b><span>${esc(n.tags.join('・'))}</span>`;
      if (j === line.seq.length - 1) note += `<span class="sub">— ${CN(col)}の勝ち</span>`;
    }
    $('#lb-note').innerHTML = note;
    const canBranch = !isPuzzle() && turnOf(line.base) === line.first && !line.seq.slice(0, line.step).some(q => q < 0) && line.step > 0;
    $('#lb-actions').hidden = !canBranch;
  }
  function renderWarns() {
    const box = $('#warns');
    if (!warn || isPuzzle() || !live()) { box.innerHTML = ''; return; }
    if (warn.loading) { box.innerHTML = ''; return; }
    const out = [];
    if (warn.theirs) {
      const t = warn.theirs, n = t.line.length;
      const txt = t.type === 'vc2' ? `相手が <b>${nm(t.line[0])}</b> に打つと受けきれなくなります（仕掛け）。先に防ぎましょう。` : `相手に${TYPE_LABEL[t.type]}（${n}手）の狙いがあります。受けないと負けます。`;
      out.push(`<div class="warn k-lose"><span class="wtxt"><b>負け筋あり</b>：${txt}</span><button class="btn small" data-warn="theirs">見る</button></div>`);
    }
    if (warn.mine) {
      const t = warn.mine, n = t.line.length;
      out.push(`<div class="warn k-win"><span class="wtxt"><b>勝ち筋あり</b>：あなたに${TYPE_LABEL[t.type]}（${n}手）の勝ちがあります。</span><button class="btn small" data-warn="mine">見る</button></div>`);
    }
    if (!warn.deep) out.push('<div class="warn k-info"><span class="spinner" style="width:14px;height:14px"></span><span class="wtxt">勝ち筋・負け筋をさらに深く確かめています…</span></div>');
    box.innerHTML = out.join('');
  }
  function renderPlay() {
    $$('#set-rule button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === settings.rule)));
    $$('#set-human button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === settings.human)));
    $$('#set-level button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === settings.level)));
    $('#level-desc').textContent = LEVEL_DESC[settings.level];
    const pp = settings.params;
    let ti = TIMES.findIndex(t => t >= pp.time - 1e-9); if (ti < 0) ti = TIMES.length - 1;
    const setR = (id, v, txt) => { const el = $('#' + id); if (+el.value !== v) el.value = v; $('#' + id + '-v').textContent = txt; };
    setR('tn-time', ti, fmtSec(pp.time));
    setR('tn-depth', pp.depth, pp.depth + '手');
    setR('tn-vcf', pp.vcf, pp.vcf ? pp.vcf + '手まで' : '読まない');
    setR('tn-vct', pp.vct, pp.vct ? pp.vct + '手まで' : '読まない');
    setR('tn-miss', pp.miss, pp.miss ? (pp.miss >= 6 ? `${pp.miss}（気まぐれ）` : String(pp.miss)) : 'しない');
    $$('#tn-safety button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.v === Math.min(3, pp.safety | 0))));
    $("#tune-state").textContent = `（${LEVEL_NAMES[settings.level]} ・ ${fmtSec(pp.time)} ・ 確認：${SAFETY_NAMES[Math.min(3, pp.safety | 0)]}）`;
    const sel = $('#set-opening');
    if (sel.value !== settings.opening) sel.value = settings.opening;
    $('#btn-undo').disabled = game.moves.length <= game.start;
    $('#btn-hint').disabled = !humanTurn();
    $('#btn-resign').disabled = !!game.result || game.moves.length === 0;
    $('#btn-resign').textContent = resignArm ? '本当に投了する' : '投了';
    $('#pref-numbers').checked = prefs.numbers;
    $('#pref-forbidden').checked = prefs.forbidden;
    $('#pref-warn').checked = prefs.warn;
    const info = $('#ai-info');
    if (lastAI && lastAI.move >= 0) {
      const r = lastAI, why = { vcf: '四追いを発見', vct: '三・四追いを発見', vc2: '仕掛けを発見', five: '五', block: '四を止める', opening: '序盤の定型', casual: '直感' }[r.reason];
      const ev = ['vcf', 'vct', 'vc2'].includes(r.reason) ? `${CN(r.color)}の必勝` : (r.depth ? evalText(r.score, r.color) : '—');
      let proof = '';
      if (r.proof === 'win') proof = `<br><span class="proof">証明済み</span>この手から${CN(r.color)}の必勝（${TYPE_LABEL[r.reason] || ''}）`;
      else if (r.proof === 'loss') proof = `<br><span class="proof">証明済み</span>どの候補も相手の必勝を避けられません`;
      else if (r.checked) proof = `<br><span class="proof">解析</span>` + (r.excluded ? `相手の必勝が証明された候補 ${r.excluded} 手を除外しました` : `調べた候補では相手の必勝は見つかりませんでした`);
      const stats = r.depth ? `読み ${r.depth}手 ・ ${(r.nodes || 0).toLocaleString()}局面 ・ ` : '';
      info.innerHTML = `AIの直前の手 <b>${nm(r.move)}</b>　${why ? why + '　' : ''}${stats}${(r.ms / 1000).toFixed(1)}秒<br>AIの形勢判断：<b>${ev}</b>${proof}`;
    } else info.innerHTML = `AI：${LEVEL_NAMES[game.level]}　${forceLocal ? '（このブラウザでは計算中に画面が止まることがあります）' : ''}`;
  }
  function renderChips() {
    const g = game;
    $('#chips').innerHTML = `<span class="chip offline">オフライン</span><span class="chip">ルール <b>${g.rule === RENJU ? '連珠' : '自由'}</b></span><span class="chip">あなた <b>${CN(g.human)}</b></span><span class="chip">AI <b>${LEVEL_NAMES[g.level]}</b></span>` + (g.opening ? `<span class="chip">珠型 <b>${esc(g.opening)}</b></span>` : '');
  }
  function renderAll() {
    renderStatus(); renderNav(); renderLinebar(); renderWarns(); renderPlay(); renderChips();
    if (tab === 'analyze') { renderAnalysis(); requestAnalysis(); }
    if (tab === 'review') { renderReview(); renderKifu(); }
    if (tab === 'puzzle') renderPuzzle();
    renderResetButtons();
    renderHome();
    draw();
  }
  function switchTab(t) {
    if (tab === t) return;
    const wasPuzzle = isPuzzle();
    tab = t;
    $$('.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    $$('.pane').forEach(p => { p.hidden = p.id !== 'pane-' + t; });
    if (wasPuzzle !== isPuzzle()) { line = null; hints = null; stopAuto(); }
    MBkey = '';
    store.set('tab', t);
    renderAll();
  }
  let toastTimer = 0;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  /* ===== 解説の図 ===== */
  function miniBoard(canvas, stones, marks, x0, y0, n, opt = {}) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const size = canvas.clientWidth || 120;
    canvas.width = Math.round(size * dpr); canvas.height = Math.round(size * dpr);
    const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cell = size / n, off = cell / 2;
    g.fillStyle = BC.board; g.fillRect(0, 0, size, size);
    g.strokeStyle = BC.line; g.globalAlpha = .7; g.lineWidth = 1;
    g.beginPath();
    for (let k = 0; k < n; k++) { g.moveTo(off, off + k * cell); g.lineTo(size - off, off + k * cell); g.moveTo(off + k * cell, off); g.lineTo(off + k * cell, size - off); }
    g.stroke(); g.globalAlpha = 1;
    const P = q => [off + (toX(q) - x0) * cell, off + (toY(q) - y0) * cell];
    if (opt.stars) {
      g.fillStyle = BC.line;
      for (const [sx, sy] of [[3, 3], [11, 3], [3, 11], [11, 11], [7, 7]]) { g.beginPath(); g.arc(off + (sx - x0) * cell, off + (sy - y0) * cell, Math.max(1.5, cell * .09), 0, Math.PI * 2); g.fill(); }
    }
    for (const [q, c, num] of stones) {
      const [x, y] = P(q);
      const grd = g.createRadialGradient(x - cell * .15, y - cell * .18, cell * .05, x, y, cell * .46);
      if (c === BLACK) { grd.addColorStop(0, '#666'); grd.addColorStop(1, '#0b0b0b'); } else { grd.addColorStop(0, '#fff'); grd.addColorStop(1, '#c9c6bb'); }
      g.beginPath(); g.arc(x, y, cell * .44, 0, Math.PI * 2); g.fillStyle = grd; g.fill();
      if (num) { g.fillStyle = c === BLACK ? '#fff' : '#111'; g.font = `700 ${cell * .5}px ${MONO}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(num, x, y + 1); }
    }
    for (const q of marks) {
      const [x, y] = P(q), d = cell * .22;
      g.beginPath(); g.moveTo(x - d, y - d); g.lineTo(x + d, y + d); g.moveTo(x + d, y - d); g.lineTo(x - d, y + d);
      g.strokeStyle = '#c0392b'; g.lineWidth = opt.thin ? 1.6 : 2.4; g.lineCap = 'round'; g.stroke();
    }
    if (opt.five && opt.five.length) {
      const [x1, y1] = P(opt.five[0]), [x2, y2] = P(opt.five[opt.five.length - 1]);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.lineWidth = cell * .18; g.lineCap = 'round';
      g.strokeStyle = opt.fiveColor || BC.win; g.globalAlpha = .75; g.stroke(); g.globalAlpha = 1;
    }
    if (opt.last >= 0) { const [x, y] = P(opt.last), d = cell * .11; g.fillStyle = '#e0463a'; g.fillRect(x - d, y - d, d * 2, d * 2); }
  }
  function buildHelp() {
    const P = E.parseMove;
    const ex = [
      ['三三', ['g8', 'h8', 'i9', 'i10'], 'i8'],
      ['四四', ['e8', 'f8', 'g8', 'h9', 'h10', 'h11'], 'h8'],
      ['長連', ['f8', 'g8', 'i8', 'j8', 'k8'], 'h8'],
    ];
    const box = $('#diagrams');
    box.innerHTML = ex.map(e => `<figure><canvas aria-label="${e[0]}の例"></canvas><figcaption>${e[0]}</figcaption></figure>`).join('');
    $$('canvas', box).forEach((c, i) => miniBoard(c, ex[i][1].map(s => [P(s), BLACK]), [P(ex[i][2])], 3, 3, 9));
    const ob = $('#openings');
    ob.innerHTML = OPENINGS.map((o, i) => `<button data-op="${i}" title="${o[0]}（${o[1]}）"><canvas aria-hidden="true"></canvas><span>${o[0]}</span><small>${o[2] === 'D' ? '直接' : '間接'}</small></button>`).join('');
    $$('canvas', ob).forEach((c, i) => { const ms = openingMoves(OPENINGS[i]); miniBoard(c, ms.map((q, k) => [q, k & 1 ? WHITE : BLACK, k + 1]), [], 5, 5, 5, { thin: true }); });
  }
  function buildOpeningSelect() {
    const sel = $('#set-opening');
    const opt = (o) => `<option value="${o[0]}">${o[0]}（${o[1]}）</option>`;
    sel.innerHTML = '<option value="">天元から自由に打つ</option>' +
      `<optgroup label="直接打ち（白2が黒1の真上）">${OPENINGS.filter(o => o[2] === 'D').map(opt).join('')}</optgroup>` +
      `<optgroup label="間接打ち（白2が黒1の斜め）">${OPENINGS.filter(o => o[2] === 'I').map(opt).join('')}</optgroup>`;
  }

  /* ===== イベント ===== */
  function bindSeg(id, fn) { $(id).addEventListener('click', e => { const b = e.target.closest('button'); if (b && b.dataset.v != null) fn(b.dataset.v); }); }
  function saveSettings() { store.set('settings', settings); }
  bindSeg('#set-rule', v => { settings.rule = +v; saveSettings(); renderPlay(); renderPuzzle(); toast('「対局を始める」で新しいルールになります'); });
  bindSeg('#set-human', v => { settings.human = +v; saveSettings(); renderPlay(); });
  function applyStrength() {
    saveSettings();
    if (!game.result) { game.level = settings.level; game.params = Object.assign({}, settings.params); saveGame(); }
    renderPlay(); renderChips(); renderStatus(); renderHome();
  }
  bindSeg('#set-level', v => { settings.level = +v; settings.params = presetParams(+v); applyStrength(); });
  const TUNE = { time: 'tn-time', depth: 'tn-depth', vcf: 'tn-vcf', vct: 'tn-vct', miss: 'tn-miss' };
  for (const [k, id] of Object.entries(TUNE)) {
    $('#' + id).addEventListener('input', e => {
      const v = +e.target.value;
      settings.params[k] = k === 'time' ? TIMES[v] : v;
      settings.level = 0; applyStrength();
    });
  }
  bindSeg('#tn-safety', v => { settings.params.safety = +v; settings.params.solver = +v >= 3; settings.level = 0; applyStrength(); });
  $('#set-opening').addEventListener('change', e => { settings.opening = e.target.value; saveSettings(); });
  $('#btn-new').addEventListener('click', newGame);
  document.addEventListener('click', e => { if (e.target.closest('[data-reset]')) onReset(); });
  $('#btn-home').addEventListener('click', showHome);
  $('#home-grid').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) openApp(b.dataset.go); });
  $('#hero-actions').addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const a = b.dataset.act;
    if (a === 'continue') openApp('play');
    else if (a === 'review') openApp('review');
    else if (a === 'start') { openApp('play'); newGame(); }
    else if (a === 'settings') { openApp('play'); $('#set-rule').scrollIntoView({ block: 'center' }); }
  });
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-hint').addEventListener('click', askHints);
  $('#btn-resign').addEventListener('click', () => {
    if (game.result) return;
    if (!resignArm) { resignArm = setTimeout(() => { resignArm = 0; renderPlay(); }, 3000); renderPlay(); return; }
    clearTimeout(resignArm); resignArm = 0;
    cancelAI();
    view = game.moves.length;
    game.result = { winner: 3 - game.human, reason: 'resign' };
    saveGame(); renderAll(); toast('投了しました。「振り返り」で敗因を調べられます');
  });
  for (const k of ['numbers', 'forbidden', 'warn']) {
    $('#pref-' + k).addEventListener('change', e => {
      prefs[k] = e.target.checked; store.set('prefs', prefs);
      if (k === 'warn') { warn = null; checkWarn(); }
      renderAll();
    });
  }
  $('.tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b) switchTab(b.dataset.tab); });
  $('#nv-first').addEventListener('click', () => setView(0));
  $('#nv-prev').addEventListener('click', () => setView(view - 1));
  $('#nv-next').addEventListener('click', () => setView(view + 1));
  $('#nv-last').addEventListener('click', () => setView(game.moves.length));
  $('#nv-branch').addEventListener('click', () => branchHere(game.moves.slice(0, view)));
  $('#lb-first').addEventListener('click', () => { stopAuto(); lineStep(0); });
  $('#lb-prev').addEventListener('click', () => { stopAuto(); lineStep(line.step - 1); });
  $('#lb-next').addEventListener('click', () => { stopAuto(); lineStep(line.step + 1); });
  $('#lb-last').addEventListener('click', () => { stopAuto(); lineStep(line.seq.length); });
  $('#lb-auto').addEventListener('click', toggleAuto);
  $('#lb-close').addEventListener('click', closeLine);
  $('#lb-branch').addEventListener('click', () => {
    if (!line) return;
    const seq = line.seq.slice(0, line.step);
    if (seq.some(q => q < 0)) return;
    const moves = line.base.concat(seq);
    if (turnOf(line.base) !== line.first) { toast('手抜きを仮定した手順なので、この局面からは対局できません'); return; }
    branchHere(moves);
  });
  $('#warns').addEventListener('click', e => {
    const b = e.target.closest('button[data-warn]');
    if (!b || !warn) return;
    const w = warn[b.dataset.warn];
    if (!w) return;
    if (b.dataset.warn === 'theirs') showLine(w.line, 3 - game.human, 'lose', '負け筋：相手の狙い');
    else showLine(w.line, game.human, 'win', '勝ち筋');
  });
  $('#an-body').addEventListener('click', e => {
    const pb = e.target.closest('button[data-play]');
    const sb = e.target.closest('button[data-line]');
    const id = pb ? pb.dataset.play : sb ? sb.dataset.line : null;
    if (!id || !cardLines[id]) return;
    const L = cardLines[id];
    showLine(L.seq, L.first, L.kind, L.title);
    if (sb) lineStep(+sb.dataset.step);
    renderAnalysisSteps();
  });
  bindSeg('#an-persp', v => { analysis.persp = +v; requestAnalysis(); renderAnalysis(); });
  $('#an-deep').addEventListener('change', e => { analysis.deep = e.target.checked; requestAnalysis(); });
  $('#btn-review').addEventListener('click', runReview);
  $('#rv-result').addEventListener('click', e => { const b = e.target.closest('button[data-rv]'); if (b) onReviewAction(b.dataset.rv, +b.dataset.j); });
  $('#kifu').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) setView(+b.dataset.v); });
  $('#btn-copy').addEventListener('click', () => {
    const ta = $('#kifu-text'), txt = ta.value;
    const done = () => { $('#io-msg').textContent = '棋譜をコピーしました。'; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, () => { ta.focus(); ta.select(); $('#io-msg').textContent = '選択しました。手動でコピーしてください。'; });
    else { ta.focus(); ta.select(); $('#io-msg').textContent = '選択しました。手動でコピーしてください。'; }
  });
  $('#btn-load').addEventListener('click', loadKifu);
  bindSeg('#pz-kind', v => { puzzle.kind = v; store.set('pzKind', v); renderPuzzle(); });
  bindSeg('#pz-len', v => { puzzle.len = +v; store.set('pzLen', +v); renderPuzzle(); });
  $('#btn-pz-new').addEventListener('click', newPuzzle);
  $('#pz-play').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || !puzzle.p) return;
    if (b.id === 'pz-hint' && puzzle.sol) {
      const q = puzzle.sol[0]; puzzle.peeked = true;
      hints = [{ move: q, score: 0 }]; line = null; renderAll(); toast(`ヒント：${nm(q)}`);
    } else if (b.id === 'pz-answer') {
      const P = puzzle;
      puzzle.peeked = true;
      if (P.state === 'playing' && P.sol) showLine(P.sol, P.p.toMove, 'win', '正解手順');
      else {
        P.moves = P.p.moves.slice(); P.state = 'playing'; P.sol = P.p.line.slice(); P.msg = '';
        MBkey = ''; showLine(P.p.line, P.p.toMove, 'win', '正解手順');
      }
      renderPuzzle();
    } else if (b.id === 'pz-reset') {
      Object.assign(puzzle, { moves: puzzle.p.moves.slice(), state: 'playing', sol: puzzle.p.line.slice(), msg: '' });
      line = null; hints = null; renderAll();
    }
  });
  $('#openings').addEventListener('click', e => {
    const b = e.target.closest('button[data-op]');
    if (!b) return;
    const o = OPENINGS[+b.dataset.op];
    settings.opening = o[0]; settings.rule = RENJU; saveSettings();
    switchTab('play'); newGame();
  });
  document.addEventListener('keydown', e => {
    if (screen === 'home' || e.target.closest('input, textarea, select')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
      if (lineValid()) {
        stopAuto();
        const s = e.key === 'ArrowLeft' ? line.step - 1 : e.key === 'ArrowRight' ? line.step + 1 : e.key === 'Home' ? 0 : line.seq.length;
        lineStep(s);
      } else if (!isPuzzle()) {
        const v = e.key === 'ArrowLeft' ? view - 1 : e.key === 'ArrowRight' ? view + 1 : e.key === 'Home' ? 0 : game.moves.length;
        setView(v);
      }
      e.preventDefault();
    } else if (e.key === 'Escape' && line) closeLine();
  });
  if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(cv.parentElement);
  else window.addEventListener('resize', resize);
  const retheme = () => { readColors(); geo.size = 0; resize(); buildHelp(); };
  if (window.matchMedia) { const mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', retheme); }
  new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { draw(); buildHelp(); });

  /* ===== 起動 ===== */
  buildOpeningSelect();
  readColors();
  if (!loadGame()) {
    game = { rule: settings.rule, human: settings.human, level: settings.level, params: Object.assign({}, settings.params), moves: [], start: 0, opening: '', result: null };
    view = 0;
  }
  const savedTab = store.get('tab', 'play');
  if (['play', 'analyze', 'review', 'help'].includes(savedTab)) switchTab(savedTab);
  buildHelp();
  resize();
  renderAll();
  showHome();
  if (!game.result && turnOf(game.moves) !== game.human) maybeAI(); else checkWarn();
})();
