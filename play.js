/* Play a puzzle on screen (D41-D44). Plain ES5 for old iPads / Fire tablets. */
(function () {
  'use strict';

  var L = window.SudokuLogic, A = window.SudokuApp, store = A.store;
  function $(id) { return document.getElementById(id); }

  // The game: {n, br, bc, level, givens, solution, entries, notes (bit masks),
  // marked (cells shown wrong), done}. One per device, saved on every move (D44).
  var G = null, sel = -1, notesMode = false;
  try { G = JSON.parse(store.get('playGame') || 'null'); } catch (e) { G = null; }
  function save() { store.set('playGame', JSON.stringify(G)); }
  function unfinished() {
    if (!G || G.done) return false;
    for (var i = 0; i < G.entries.length; i++) if (G.entries[i] || G.notes[i]) return true;
    return false;
  }

  // ------------------------------------------------------------ settings
  function helping() { return store.get('playHelp') === 'help'; } // On my own is the default (D42)
  var helpSels = document.querySelectorAll('.playHelp');
  function syncHelp() {
    for (var i = 0; i < helpSels.length; i++) helpSels[i].value = helping() ? 'help' : 'own';
    $('playHelpRow').style.display = helping() ? '' : 'none';
  }
  for (var h = 0; h < helpSels.length; h++) {
    helpSels[h].onchange = function () {
      store.set('playHelp', this.value);
      syncHelp(); setMsg(''); if (G) draw();
    };
  }
  if (store.get('playSize')) $('playSize').value = store.get('playSize');
  if (store.get('playLevel')) $('playLevel').value = store.get('playLevel');
  function levelLabel() { $('playLevelName').innerHTML = A.LEVEL_NAMES[+$('playLevel').value - 1]; }
  $('playLevel').oninput = $('playLevel').onchange = function () { levelLabel(); store.set('playLevel', this.value); };
  $('playSize').onchange = function () { store.set('playSize', this.value); };
  levelLabel();
  syncHelp();

  // ------------------------------------------------------------ screens
  function describe(g) { return A.LEVEL_NAMES[(g.level || 3) - 1] + ', ' + g.n + ' × ' + g.n; }
  function showSetup() {
    $('playSetup').style.display = ''; $('playGame').style.display = 'none';
    var r = $('playResume');
    if (unfinished()) { r.style.display = ''; r.innerHTML = 'Carry on (' + describe(G) + ')'; } else r.style.display = 'none';
    A.show('play');
  }
  function showGame() {
    $('playSetup').style.display = 'none'; $('playGame').style.display = '';
    A.show('play');
    sel = -1; notesMode = false;
    $('playInfo').innerHTML = describe(G) + '.';
    buildPad(); setMsg(G.done ? 'Solved! 🎉' : '', 'good'); draw();
  }
  $('goPlay').onclick = showSetup;
  $('playBack').onclick = function () { A.goBack('home'); };
  $('playOther').onclick = showSetup;
  $('playResume').onclick = showGame;

  function start(p) {
    if (unfinished() && !window.confirm('Start a new puzzle? The one you are playing will be lost.')) return;
    var N = p.n * p.n, entries = [], notes = [];
    for (var i = 0; i < N; i++) { entries.push(0); notes.push(0); }
    G = { n: p.n, br: p.br, bc: p.bc, level: p.level, givens: p.cells.slice(), solution: p.solution.slice(),
          entries: entries, notes: notes, marked: {}, done: false };
    save(); showGame();
  }
  $('playNew').onclick = function () {
    var b = this; b.disabled = true; b.innerHTML = 'Making it…';
    setTimeout(function () {
      var p = L.generate(+$('playSize').value, +$('playLevel').value);
      b.disabled = false; b.innerHTML = 'New puzzle';
      start(p);
    }, 30);
  };
  $('makePlayBtn').onclick = function () { var m = A.made(); if (m) start(m); };

  // ------------------------------------------------------------ playing
  function value(i) { return G.givens[i] || G.entries[i]; }
  function grid() { var c = []; for (var i = 0; i < G.n * G.n; i++) c.push(value(i)); return c; }
  function geo() { return L.geometry(G.n, G.br, G.bc); }
  function setMsg(text, kind) { var m = $('playMsg'); m.innerHTML = text; m.className = text ? kind : ''; }

  function buildPad() {
    var html = '';
    for (var v = 1; v <= G.n; v++) html += '<button data-v="' + v + '">' + A.sym(v) + '</button>';
    $('playPad').innerHTML = html;
    $('playNotes').innerHTML = '✏️ Notes: off'; $('playNotes').className = 'btn';
  }
  $('playPad').onclick = function (e) {
    var v = e.target.getAttribute && e.target.getAttribute('data-v');
    if (v) put(+v);
  };
  $('playNotes').onclick = function () {
    notesMode = !notesMode;
    this.innerHTML = '✏️ Notes: ' + (notesMode ? 'on' : 'off');
    this.className = notesMode ? 'btn on' : 'btn';
  };
  $('playErase').onclick = function () { put(0); };

  function put(v) {
    if (!G || G.done || sel < 0 || G.givens[sel]) return;
    if (notesMode && v) {
      if (G.entries[sel]) return;
      G.notes[sel] ^= 1 << (v - 1);
    } else {
      G.entries[sel] = v && G.entries[sel] !== v ? v : 0;
      if (!v) G.notes[sel] = 0;
      delete G.marked[sel];
    }
    setMsg('');
    finishCheck(); save(); draw();
  }

  // When the board is full: solved, or show what isn't right (D42, both modes).
  function finishCheck() {
    var N = G.n * G.n, wrong = 0, i;
    for (i = 0; i < N; i++) if (!value(i)) return;
    for (i = 0; i < N; i++) if (value(i) !== G.solution[i]) { G.marked[i] = true; wrong++; }
    if (!wrong) { G.done = true; sel = -1; setMsg('Solved! 🎉', 'good'); }
    else setMsg('Not quite: ' + wrong + (wrong === 1 ? ' square isn\'t right yet. It\'s' : ' squares aren\'t right yet. They\'re') + ' marked red.', 'bad');
  }

  $('playCheck').onclick = function () {
    if (!G || G.done) return;
    var wrong = 0;
    for (var i = 0; i < G.n * G.n; i++) if (G.entries[i] && G.entries[i] !== G.solution[i]) { G.marked[i] = true; wrong++; }
    setMsg(wrong ? wrong + (wrong === 1 ? ' number isn\'t right. It\'s' : ' numbers aren\'t right. They\'re') + ' marked red.' : 'Everything so far is right.', wrong ? 'bad' : 'good');
    save(); draw();
  };
  $('playHint').onclick = function () {
    if (!G || G.done) return;
    var h = L.hint(geo(), grid(), G.solution);
    if (!h) return;
    sel = h.cell;
    G.entries[h.cell] = h.value; G.notes[h.cell] = 0; delete G.marked[h.cell];
    setMsg('');
    finishCheck(); save(); draw();
  };

  // ------------------------------------------------------------ drawing
  var cv = $('playCanvas'), PAD = 6;
  cv.onclick = function (e) {
    if (!G || G.done) return;
    var r = cv.getBoundingClientRect(), size = r.width - 2 * PAD;
    var col = Math.floor((e.clientX - r.left - PAD) / size * G.n), row = Math.floor((e.clientY - r.top - PAD) / size * G.n);
    if (col < 0 || row < 0 || col >= G.n || row >= G.n) return;
    sel = row * G.n + col; draw();
  };

  function draw() {
    var n = G.n, N = n * n, i, k;
    var cssW = Math.min(cv.parentNode.clientWidth || 340, 700), dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssW * dpr);
    cv.style.width = cssW + 'px'; cv.style.height = cssW + 'px';
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var size = cssW - 2 * PAD, cell = size / n, g = geo(), cells = grid();
    var clash = {}, peer = {};
    if (helping()) L.duplicatePairs(g, cells).forEach(function (p) { clash[p[0]] = clash[p[1]] = true; });
    if (sel >= 0) g.peers[sel].forEach(function (p) { peer[p] = true; });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cssW, cssW);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    var font = 'Helvetica, Arial, sans-serif';
    for (i = 0; i < N; i++) {
      var x = PAD + (i % n) * cell, y = PAD + Math.floor(i / n) * cell, fill = null;
      if (G.marked[i]) fill = 'rgba(230,40,40,0.30)';
      else if (i === sel) fill = '#d9ccff';
      else if (peer[i]) fill = '#f3effc';
      if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, y, cell, cell); }
      if (G.marked[i] && i === sel) { ctx.strokeStyle = '#5b3cc4'; ctx.lineWidth = 3; ctx.strokeRect(x + 2.5, y + 2.5, cell - 5, cell - 5); }
      var v = value(i);
      if (v) {
        ctx.fillStyle = clash[i] ? '#d01818' : G.givens[i] ? '#111' : '#3a5bd0';
        ctx.font = (G.givens[i] ? 'bold ' : '') + Math.round(cell * 0.6) + 'px ' + font;
        ctx.fillText(A.sym(v), x + cell / 2, y + cell / 2 + cell * 0.03);
      } else if (G.notes[i]) {
        // pencil notes in a small grid shaped like a box: 1 top left, n bottom right
        ctx.fillStyle = '#666';
        ctx.font = Math.round(cell / Math.max(G.br, G.bc) * 0.9) + 'px ' + font;
        for (k = 1; k <= n; k++) {
          if (!(G.notes[i] & (1 << (k - 1)))) continue;
          var nr = Math.floor((k - 1) / G.bc), nc = (k - 1) % G.bc;
          ctx.fillText(A.sym(k), x + (nc + 0.5) * cell / G.bc, y + (nr + 0.5) * cell / G.br + 1);
        }
      }
    }
    ctx.strokeStyle = '#333';
    for (i = 0; i <= n; i++) {
      ctx.lineWidth = i % G.br === 0 ? 3 : 1;
      ctx.beginPath(); ctx.moveTo(PAD, PAD + i * cell); ctx.lineTo(PAD + size, PAD + i * cell); ctx.stroke();
      ctx.lineWidth = i % G.bc === 0 ? 3 : 1;
      ctx.beginPath(); ctx.moveTo(PAD + i * cell, PAD); ctx.lineTo(PAD + i * cell, PAD + size); ctx.stroke();
    }
    // grey out numbers already placed n times
    var count = {}, btns = $('playPad').getElementsByTagName('button');
    for (i = 0; i < N; i++) if (cells[i]) count[cells[i]] = (count[cells[i]] || 0) + 1;
    for (k = 0; k < btns.length; k++) btns[k].className = count[k + 1] >= n ? 'done' : '';
  }
  window.addEventListener('resize', function () { if (G && $('playGame').style.display !== 'none') draw(); });
})();
