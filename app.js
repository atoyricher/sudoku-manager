/* Sudoku Checker: the screens. Plain ES5 for old iPads / Fire tablets. */
(function () {
  'use strict';

  var V = window.SudokuVision, L = window.SudokuLogic, P = window.SudokuPipeline;
  var reader = window.SudokuDigits.create(window.SUDOKU_MODEL);
  var MAX_PHOTO = 1600; // longest side we keep from a photo

  var store = {
    get: function (k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  };
  reader.importTaught(store.get('taught'));

  function $(id) { return document.getElementById(id); }
  // Screens join the browser's history, so the phone's back gesture (or
  // the browser's Back) goes to the previous screen instead of leaving.
  var curScreen = 'home', trail = ['home'];
  try { history.replaceState({ s: 'home', d: 1 }, ''); } catch (e) { /* file:// */ }
  function show(id, fromHistory) {
    var s = document.querySelectorAll('.screen');
    for (var i = 0; i < s.length; i++) s[i].className = s[i].id === id ? 'screen on' : 'screen';
    window.scrollTo(0, 0);
    curScreen = id;
    if (fromHistory || trail[trail.length - 1] === id) return;
    trail.push(id);
    try { history.pushState({ s: id, d: trail.length }, ''); } catch (e) { /* file:// */ }
  }
  /* An in-app Back: the same as the phone's back when it leads there. */
  function goBack(target) {
    if (trail.length > 1 && trail[trail.length - 2] === target) history.back();
    else show(target);
  }
  window.onpopstate = function (e) {
    var st = e.state || { s: 'home', d: 1 };
    if (curScreen === 'live') stopLive();
    $('picker').classList.remove('on');
    trail.length = Math.max(1, st.d - 1); trail.push(st.s);
    show(st.s, true);
  };
  function busy(on, text) {
    $('busy').className = on ? 'on' : '';
    if (text) $('busy').innerHTML = text;
  }
  function later(fn) { setTimeout(fn, 30); }

  // ------------------------------------------------------------ state
  var S = {
    photo: null,      // {data,width,height} of the photo (scaled)
    photoCanvas: null,
    corners: null,
    warped: null,
    board: null,      // from vision: n, br, bc, cells[{digit, feature, ...}]
    values: null,     // current numbers (after user fixes)
    pinned: null,
    edited: null,     // cells the user changed
    report: null,
    altIndex: 0,
    view: 'photo',    // marks drawn on the photo by default (D49)
    start: null,      // per square: true/false when the user said starting / added (D49)
    skipUnsure: false,
    colors: null,     // colour groups
    startGroup: -1,   // which colour group is the puzzle's starting numbers
    goal: 'check',    // 'check' or 'solve' (D26)
    solution: null    // when solving: the finished board shown
  };

  // ------------------------------------------------------------ home
  $('goCheck').onclick = function () { setGoal('check'); show('check'); };
  $('goSolve').onclick = function () { setGoal('solve'); show('check'); };
  // Check and Solve share the camera screens; the goal decides the result.
  function setGoal(g) {
    S.goal = g;
    $('checkTitle').innerHTML = g === 'solve' ? 'Solve a puzzle' : 'Check a puzzle';
  }
  $('goMake').onclick = function () { showMake(); };
  $('checkBack').onclick = function () { goBack('home'); };

  // ------------------------------------------------------------ check
  $('taughtInfo').innerHTML = reader.taughtCount() ?
    'Remembers ' + reader.taughtCount() + ' number(s) you fixed. <a href="#" id="forget">Forget them</a>' : '';
  document.addEventListener('click', function (e) {
    if (e.target && e.target.id === 'forget') {
      e.preventDefault();
      reader.forget(); store.set('taught', ''); $('taughtInfo').innerHTML = 'Forgotten.';
    }
  });
  // ------------------------------------------------------------ board settings (D45)
  // What the board is: the person says, the app doesn't guess unless asked.
  // The web address can set them (D54): ?kind=magnets&size=9 opens with the
  // after-school board chosen, whatever this device used last. Without it: this
  // device's last choice, or "Figure it out" on a new device (the general app).
  var KIND_NAMES = { magnets: 'Magnet squares', paper: 'Paper grid', colors: 'Colour balls', auto: 'Figure it out' };
  var KIND_SHORT = { magnets: 'magnet board', paper: 'paper grid', colors: 'colour-ball board' };
  function urlParam(name) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(location.search);
    return m ? decodeURIComponent(m[1]) : null;
  }
  var SIZE_OK = /^(4|6|9|16|auto)$/;
  S.kind = KIND_NAMES[urlParam('kind')] ? urlParam('kind') : KIND_NAMES[store.get('boardKind')] ? store.get('boardKind') : 'auto';
  S.size = SIZE_OK.test(urlParam('size') || '') ? urlParam('size') : SIZE_OK.test(store.get('boardSize') || '') ? store.get('boardSize') : 'auto';

  /* Mark the chosen button in a [data-set] group. */
  function chipSet(name, value) {
    var group = document.querySelector('[data-set="' + name + '"]');
    if (!group) return;
    var bs = group.getElementsByTagName('button');
    for (var i = 0; i < bs.length; i++) bs[i].className = bs[i].className.replace(/ ?sel/g, '') + (bs[i].getAttribute('data-v') === String(value) ? ' sel' : '');
  }
  function chipWire(name, cb) {
    var group = document.querySelector('[data-set="' + name + '"]');
    group.onclick = function (e) {
      var t = e.target;
      while (t && t !== group && !t.getAttribute('data-v')) t = t.parentNode;
      if (!t || t === group) return;
      chipSet(name, t.getAttribute('data-v'));
      cb(t.getAttribute('data-v'));
    };
  }
  function saveBoard(kind, size) {
    S.kind = kind; S.size = String(size);
    store.set('boardKind', S.kind); store.set('boardSize', S.size);
    chipSet('kind', S.kind); chipSet('size', S.size);
  }
  chipSet('kind', S.kind); chipSet('size', S.size);
  chipWire('kind', function (v) { saveBoard(v, S.size); });
  chipWire('size', function (v) { saveBoard(S.kind, v); });

  function boardName(kind, n) { return n + ' × ' + n + ' · ' + KIND_NAMES[kind]; }

  function readOpts(extra) {
    var size = extra && extra.size || S.size, n = size === 'auto' ? 9 : +size, pal = null;
    try { pal = JSON.parse(store.get('palette' + n) || 'null'); } catch (e) { pal = null; }
    var o = { size: S.size, kind: S.kind, palette: pal };
    for (var k in extra) if (extra.hasOwnProperty(k)) o[k] = extra[k];
    return o;
  }

  function onFile(input) {
    var f = input.files && input.files[0];
    input.value = '';
    if (!f) return;
    S.replay = null;
    $('homeMsg').innerHTML = '';
    busy(true, 'Looking at the board…');
    loadImageFile(f, function (err, canvas) {
      if (err) { busy(false); show('check'); $('homeMsg').innerHTML = 'Could not open that picture.'; return; }
      later(function () { usePhoto(canvas, null); });
    });
  }
  $('photoInput').onchange = function () { onFile(this); };
  $('pickInput').onchange = function () { onFile(this); };
  $('retakeInput').onchange = function () { onFile(this); };
  $('cornersRetake').onchange = function () { onFile(this); };

  /* Load a photo file into a canvas no bigger than MAX_PHOTO, upright. */
  function loadImageFile(file, cb) {
    var url = (window.URL || window.webkitURL).createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      readOrientation(file, function (orient) {
        // Newer browsers turn photos upright by themselves; old ones don't.
        var auto = window.CSS && CSS.supports && CSS.supports('image-orientation', 'from-image');
        if (auto) orient = 1;
        var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        var f = Math.min(1, MAX_PHOTO / Math.max(w, h));
        var cw = Math.round(w * f), ch = Math.round(h * f);
        var swap = orient >= 5 && orient <= 8;
        var c = document.createElement('canvas');
        c.width = swap ? ch : cw; c.height = swap ? cw : ch;
        var ctx = c.getContext('2d');
        switch (orient) {
          case 3: ctx.transform(-1, 0, 0, -1, cw, ch); break;
          case 6: ctx.transform(0, 1, -1, 0, ch, 0); break;
          case 8: ctx.transform(0, -1, 1, 0, 0, cw); break;
          default: break;
        }
        ctx.drawImage(img, 0, 0, cw, ch);
        (window.URL || window.webkitURL).revokeObjectURL(url);
        cb(null, c);
      });
    };
    img.onerror = function () { cb(new Error('bad image')); };
    img.src = url;
  }

  /* EXIF orientation from a JPEG (1 = normal). */
  function readOrientation(file, cb) {
    if (!window.FileReader || !file.slice) { cb(1); return; }
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var v = new DataView(fr.result);
        if (v.getUint16(0) !== 0xFFD8) { cb(1); return; }
        var off = 2;
        while (off < v.byteLength - 4) {
          var marker = v.getUint16(off);
          if (marker === 0xFFE1) {
            if (v.getUint32(off + 4) !== 0x45786966) break;
            var t = off + 10, little = v.getUint16(t) === 0x4949;
            var ifd = t + v.getUint32(t + 4, little), n = v.getUint16(ifd, little);
            for (var i = 0; i < n; i++) {
              var e = ifd + 2 + i * 12;
              if (v.getUint16(e, little) === 0x0112) { cb(v.getUint16(e + 8, little)); return; }
            }
            break;
          }
          if ((marker & 0xFF00) !== 0xFF00) break;
          off += 2 + v.getUint16(off + 2);
        }
      } catch (err) { /* fall through */ }
      cb(1);
    };
    fr.onerror = function () { cb(1); };
    fr.readAsArrayBuffer(file.slice(0, 128 * 1024));
  }

  function canvasImage(c) {
    var d = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    return { data: d.data, width: c.width, height: c.height };
  }

  function usePhoto(canvas, corners, as) {
    S.photoCanvas = canvas;
    S.photo = canvasImage(canvas);
    var o = { corners: corners || null, autoTurn: !corners };
    if (as) { o.kind = as.kind; o.size = as.size; }
    var res = P.readPhoto(S.photo, reader, readOpts(o));
    busy(false);
    S.found = !res.error;
    if (res.error) {
      // Couldn't find it: let them place the corners by hand, or take another.
      var w = S.photo.width, h = S.photo.height, m = Math.min(w, h) * 0.15;
      S.corners = [[m, m], [w - m, m], [w - m, h - m], [m, h - m]];
      startCorners('I couldn\'t find the grid. Take another picture of the <b>whole</b> board, or <b>drag the 4 dots</b> onto its outside corners.');
      return;
    }
    S.shot = null;
    S.sent = false;
    useResult(res);
    // Doesn't fit what the board is said to be: say so and ask, rather than
    // guess (D45). Another way to read it is offered, never switched to.
    S.poor = !res.auto && !res.fit.good;
    S.alt = null;
    if (S.poor) {
      var alt = P.readPhoto(S.photo, reader, readOpts({ kind: 'auto', size: 'auto', corners: corners || null, autoTurn: !corners,
        except: { kind: res.kind, n: res.board.n } }));
      if (!alt.error && alt.fit.good) S.alt = alt;
    }
    $('refitPanel').style.display = 'none';
    render();
    show('result');
  }

  function useResult(res) {
    S.corners = res.corners;
    S.warped = res.warped;
    S.read = { kind: res.kind, n: res.board.n, fit: res.fit, auto: !!res.auto };
    setBoard(res.board);
  }

  /* Read the same photo again as another kind or size. */
  function rereadAs(kind, size) {
    busy(true, 'Looking at the board…');
    later(function () { usePhoto(S.photoCanvas, null, { kind: kind, size: String(size) }); });
  }

  function setBoard(board) {
    S.board = board;
    var N = board.n * board.n;
    S.values = []; S.pinned = []; S.edited = []; S.start = []; S.skipUnsure = false; S.useAnyway = false; S.solveWithout = null;
    for (var i = 0; i < N; i++) { S.values.push(board.cells[i].digit || 0); S.pinned.push(false); S.edited.push(false); S.start.push(null); }
    S.colors = board.colorMode ? null : V.colorGroups(board.cells, board.br, board.bc);
    if (board.colorMode) {
      // A fairly full colour board teaches the palette for next time.
      var filled = 0;
      for (i = 0; i < N; i++) if (S.values[i]) filled++;
      if (filled >= N * 0.5 && board.palette.length === board.n) store.set('palette' + board.n, JSON.stringify(board.palette));
    }
    S.startGroup = -1;
    if (S.colors) S.startGroup = guessStartGroup();
    S.altIndex = 0;
    analyze();
  }

  /* Which colour group is the starting numbers: the one nearest the colour
   * the user picked before, else the more purple one. */
  function hue(rgb) {
    var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, h = 0;
    if (!d) return 0;
    if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
    return h;
  }
  function hueDist(a, b) { var d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }
  /* The colour that tells the two groups apart: the squares' colour (blue vs
   * purple squares) or the ink's, whichever differs more between them. */
  function telltale(g) {
    var c = S.colors;
    var dp = hueDist(hue(c.papers[0]), hue(c.papers[1])) * sat(c.papers[0]) * sat(c.papers[1]);
    var di = hueDist(hue(c.colors[0]), hue(c.colors[1])) * sat(c.colors[0]) * sat(c.colors[1]);
    return dp >= di ? c.papers[g] : c.colors[g];
  }
  function sat(rgb) { var mx = Math.max(rgb[0], rgb[1], rgb[2]), mn = Math.min(rgb[0], rgb[1], rgb[2]); return mx ? (mx - mn) / mx : 0; }
  function hueKey() { return S.read && S.read.kind === 'paper' ? 'startHuePaper' : 'startHue'; }
  function guessStartGroup() {
    var pref = store.get(hueKey());
    if (pref === 'none') return -1;
    // Paper grids: the printed numbers came with the puzzle, so the blacker
    // ink (plainer and darker than a pen or pencil) is the starting group.
    if (!pref && S.read && S.read.kind === 'paper') {
      var ink = function (g) { var c = S.colors.colors[g]; return sat(c) * 255 + (c[0] * 77 + c[1] * 150 + c[2] * 29) / 256; };
      return ink(0) <= ink(1) ? 0 : 1;
    }
    var target = pref ? +pref : 285; // purple
    var h0 = hue(telltale(0)), h1 = hue(telltale(1));
    return hueDist(h0, target) <= hueDist(h1, target) ? 0 : 1;
  }

  // ------------------------------------------------------------ checking
  /* Is square i a starting piece (came with the puzzle)? The user's word
   * first, then its colour group. */
  function isStart(i) {
    if (S.start[i] !== null) return S.start[i];
    return !!(S.colors && S.startGroup >= 0 && S.colors.groups[i] === S.startGroup);
  }
  function startKnown() {
    if (S.colors && S.startGroup >= 0) return true;
    for (var i = 0; i < S.start.length; i++) if (S.start[i]) return true;
    return false;
  }

  /* Check the board (D48, D49). With the starting pieces known this is the
   * answer check, instant on every tap. Anything slower runs in the
   * background checker and the verdict says "Checking…" meanwhile; taps
   * never wait for it. A newer check replaces an older one. */
  var checkId = 0, worker = null;
  function analyze() {
    var b = S.board, N = b.n * b.n, original = [];
    for (var i = 0; i < N; i++) original.push(!!S.values[i] && isStart(i));
    var board = { n: b.n, br: b.br, bc: b.bc, cells: S.values.slice() };
    var known = startKnown();
    var id = ++checkId;
    var r = known ? L.analyze(board, { original: original, byAnswer: true, fastOnly: true }) : { pending: true };
    if (r.pending) {
      var slow = { original: original, byAnswer: known, protectOriginal: known, timeMs: 4000 };
      if (!checkInBackground(id, board, slow)) r = L.analyze(board, slow);
      else r = { pending: true, removalSize: -1, removalSets: [], suggested: [], share: [], duplicates: [] };
    }
    S.report = r;
    S.altIndex = 0;
    render();
    testLog();
  }
  function checkInBackground(id, board, opts) {
    try {
      if (!worker) {
        worker = new Worker('checker.js');
        worker.onmessage = function (e) {
          if (e.data.id !== checkId || !S.board) return; // a newer check is on its way
          S.report = e.data.report; S.altIndex = 0; render();
        };
        worker.onerror = function () { worker = null; };
      }
      worker.postMessage({ id: id, board: board, opts: opts });
      return true;
    } catch (e) { worker = null; return false; }
  }

  /* Squares to look at before the verdict: read unsurely, or starting pieces
   * that can't all be right. "That's right" (pinned) or a fix clears them. */
  function unsureCells() {
    var out = [], prob = S.report && S.report.startProblem || [];
    for (var i = 0; i < S.values.length; i++) {
      var c = S.board.cells[i];
      if (S.edited[i] || S.pinned[i]) continue;
      // a magnet with no number found (glare): still ask
      if (!S.values[i]) { if (c && c.unreadable) out.push(i); continue; }
      if ((c && !c.empty && c.confidence < 0.8) || prob.indexOf(i) >= 0) out.push(i);
    }
    return out;
  }

  // ------------------------------------------------------------ test log
  /* While testing from the Mac (tools/devserver.py), send each photo, what
   * was read, and any fixes back to the Mac. Only when the app was opened
   * from this computer's own address on the home network; never from the
   * hosted copy. Failures are ignored. */
  var TEST_LOG = /^(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(location.hostname);
  function testLog() {
    if (!TEST_LOG || !S.board || S.replay) return;
    var first = !S.shot;
    var msg = shotReport(first ? 'read' : 'update');
    if (first) {
      try { msg.photo = S.photoCanvas.toDataURL('image/jpeg', 0.92); } catch (e) { /* ignore */ }
    }
    try {
      var x = new XMLHttpRequest();
      x.open('POST', '/log');
      x.setRequestHeader('Content-Type', 'application/json');
      x.send(JSON.stringify(msg));
    } catch (e) { /* not testing */ }
  }

  function currentRemoval() {
    var r = S.report;
    if (!r.removalSets.length) return [];
    if (S.altIndex === 0) return r.suggested;
    return r.removalSets[S.altIndex % r.removalSets.length];
  }

  /* How a value is written: 1-9, then A-G (10-16) on 16x16 boards. */
  function sym(v) { return v > 9 ? String.fromCharCode(55 + v) : String(v); }
  function rgbCss(c) { return 'rgb(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ')'; }

  /* Solve (D26, D29): the answer to the board exactly as read, or null if
   * it can't be finished as it is. */
  function findSolution() {
    // From a check: solve without the pieces marked to take off.
    var b = S.board, vals = S.values.slice();
    for (var k in S.solveWithout || {}) vals[k] = 0;
    var res = L.solve(L.geometry(b.n, b.br, b.bc), vals, 2);
    return res.count ? { cells: res.solution, many: res.count > 1 } : null;
  }

  /* The "Read as" bar, and the panels for a reading that doesn't fit. */
  function renderReadAs() {
    var rd = S.read;
    if (!rd) return;
    var name = boardName(rd.kind, rd.n);
    $('readAsTxt').innerHTML = rd.auto ? 'I think this is a <b>' + rd.n + ' × ' + rd.n + ' ' + KIND_SHORT[rd.kind] + '</b>.' : 'Read as <b>' + name + '</b>';
    $('readAsChange').innerHTML = rd.auto ? 'Not right? Change' : 'Change';
    $('readAsKeep').style.display = rd.auto ? '' : 'none';
    $('readAs').style.display = S.poor ? 'none' : '';
    $('poorPanel').style.display = S.poor ? '' : 'none';
    $('poorPhoto').style.display = S.poor ? '' : 'none';
    $('resultMain').style.display = S.poor ? 'none' : '';
    if (S.poor) {
      $('refitPanel').style.display = '';
      $('refitTitle').innerHTML = S.alt ? 'Or tell me what it is:' : 'Tell me what it is:';
      chipSet('kind2', rd.kind); chipSet('size2', rd.n);
      refit.kind = rd.kind; refit.size = String(rd.n);
      $('poorWhy').innerHTML = 'This doesn\'t look like a ' + rd.n + ' × ' + rd.n + ' ' + KIND_SHORT[rd.kind] + '.';
      var f = rd.fit;
      $('poorMore').innerHTML = (f.filled < Math.max(4, rd.n * 0.3) ? 'I could only find ' + f.filled + ' piece' + (f.filled === 1 ? '' : 's') + '.' :
        f.sure < f.filled * 0.7 ? 'I could only read ' + f.sure + ' of the ' + f.filled + ' pieces clearly.' :
        'Too many pieces clash for this to be read right.') + ' Is the board set up right?';
      $('altPanel').style.display = S.alt ? '' : 'none';
      if (S.alt) $('altName').innerHTML = boardName(S.alt.kind, S.alt.board.n);
    }
  }

  /* Re-draw the result. The text above the board can change length after a
     fix; scroll by the same amount so the board stays under the finger and
     the next tap lands on the square the person aimed at (UI1). */
  function render() {
    var shown = $('result').className.indexOf('on') >= 0, top0 = shown ? $('boardWrap').getBoundingClientRect().top : 0;
    renderResult();
    if (shown) {
      var d = $('boardWrap').getBoundingClientRect().top - top0;
      if (Math.abs(d) > 1) window.scrollBy(0, d);
    }
  }
  function renderResult() {
    renderReadAs();
    renderReplay();
    var r = S.report, rem = currentRemoval(), v = $('verdict'), html = '';
    S.solution = S.goal === 'solve' ? findSolution() : null;
    if (S.goal === 'solve') {
      if (S.solution) {
        v.className = 'good';
        var off = S.solveWithout ? Object.keys(S.solveWithout).length : 0;
        html = '🧩 Here\'s the answer' + (off ? ', without the ' + (off === 1 ? 'piece' : off + ' pieces') + ' to take off' : '') + '. The new numbers are in grey.';
        if (S.solution.many) html += '<div style="font-size:15px;font-weight:normal;margin-top:6px">This puzzle has more than one answer. This is one.</div>';
        if (S.solveWithout) html += '<button class="btn" id="solveCheck" style="margin-top:8px">✅ Back to the check</button>';
      } else {
        v.className = 'bad';
        html = 'This can\'t be solved as it is.' +
          '<div style="font-size:15px;font-weight:normal;margin-top:6px">If I read a number wrong, tap it to fix it.</div>' +
          '<div class="row"><button class="btn" id="solveCheck">✅ Check it</button>' +
          '<label class="btn">📷 Retake<input type="file" accept="image/*" capture="environment" id="solveRetake"></label></div>';
      }
      v.innerHTML = html;
      if (!S.solution) $('solveRetake').onchange = function () { onFile(this); };
      $('retake').style.display = tooUnsure() ? '' : 'none';
      $('sendPanel').style.display = S.found ? '' : 'none';
      if (!S.sent) $('sendMsg').innerHTML = '';
      $('altBtn').style.display = 'none';
      $('viewBtn').innerHTML = S.view === 'clean' ? 'Show photo' : 'Show clean';
      drawBoard([], unsureCells());
      $('legend').innerHTML = '';
      drawColorPanel();
      return;
    }
    var unsure = unsureCells(), prob = r.startProblem || [];
    var piece = S.board.colorMode ? 'ball' : 'number';
    var showRem = [], poorRead = tooUnsure() && !S.useAnyway;
    if (poorRead) {
      // Too much read unsurely to fix square by square (owner, 2026-12-14):
      // offer another photo, or going on with this one. Nothing else asked.
      v.className = 'warn';
      html = 'I couldn\'t read this photo reliably.' +
        '<div style="font-size:15px;font-weight:normal;margin-top:6px">Take another, straight on, with the whole board in view and no glare.</div>' +
        '<label class="btn" style="margin-top:8px;background:#5b3cc4;color:#fff">📷 Take another picture<input type="file" accept="image/*" capture="environment" id="poorReadRetake"></label>' +
        '<button class="btn" id="useAnyway" style="margin-top:8px">Use it anyway</button>';
      unsure = [];
    } else if (unsure.length && !S.skipUnsure) {
      // One screen (D49): the verdict waits until the unsure squares are looked at.
      v.className = 'warn';
      var probUnsure = unsure.filter(function (i) { return prob.indexOf(i) >= 0; }).length;
      html = (probUnsure ? 'Some starting ' + piece + 's can\'t all be right: I read one wrong, or one was moved. ' : '') +
        'Check the ' + (unsure.length === 1 ? 'square' : unsure.length + ' squares') + ' marked <span class="q">?</span>' +
        '<div style="font-size:15px;font-weight:normal;margin-top:6px">Tap ' + (unsure.length === 1 ? 'it' : 'one') + ' to fix it, or to say it\'s right.</div>' +
        '<button class="btn" id="skipUnsure" style="margin-top:8px">Check anyway</button>';
    } else if (r.pending) {
      v.className = 'warn';
      html = '<span class="spin"></span> Checking the board…';
    } else if (r.startProblem) {
      v.className = 'bad';
      html = 'The starting ' + piece + 's clash with each other, so this puzzle can\'t be finished as it is.' +
        '<div style="font-size:15px;font-weight:normal;margin-top:6px">If I read one wrong, tap it to fix it. If one was moved, tap it and choose Added.</div>';
    } else if (r.solved) {
      v.className = 'good'; html = '🎉 Solved! Every ' + piece + ' is right.';
    } else if (r.ok) {
      v.className = 'good';
      html = (r.byAnswer ? '✅ Every ' + piece + ' so far is right. Keep going!' : '✅ Nothing impossible here. Keep going!') + '<button class="btn" id="solveIt" style="margin-top:8px">🧩 Solve it</button>';
    } else if (r.removalSize > 0) {
      v.className = 'bad';
      showRem = rem;
      html = 'Take off the ' + (r.removalSize === 1 ? 'marked ' + piece : r.removalSize + ' marked ' + piece + 's') + '.';
      if (!r.byAnswer && r.removalSets.length > 1) html += '<div style="font-size:15px;font-weight:normal;margin-top:6px">There are other ways to fix it. This is one.</div>';
      html += '<button class="btn" id="solveIt" style="margin-top:8px">🧩 Solve it</button>';
    } else {
      v.className = 'bad';
      html = 'This board is very mixed up. I couldn\'t work out what to take off.';
    }
    v.innerHTML = html;
    if (poorRead) $('poorReadRetake').onchange = function () { onFile(this); };
    $('retake').style.display = 'none';
    $('sendPanel').style.display = S.found ? '' : 'none';
    if (!S.sent) $('sendMsg').innerHTML = '';
    $('altBtn').style.display = showRem.length && !r.byAnswer && r.removalSets.length > 1 ? '' : 'none';
    $('viewBtn').innerHTML = S.view === 'clean' ? 'Show photo' : 'Show clean';
    drawBoard(showRem, unsure);
    drawLegend(showRem, unsure);
    drawColorPanel();
  }

  /* Too many numbers read unsurely: ask for another photo (D24). On the
   * owner's photos, good ones had 0-1 unsure squares, poor ones 3+ and a
   * tenth or more of the numbers. */
  function tooUnsure() {
    var filled = 0, unsure = 0, cells = S.board.cells;
    for (var i = 0; i < cells.length; i++) {
      if (!cells[i] || cells[i].empty) continue;
      filled++;
      if (!S.edited[i] && !S.pinned[i] && cells[i].confidence < 0.8) unsure++;
    }
    return unsure >= 3 && unsure >= filled * 0.1;
  }

  // ------------------------------------------------------------ send a photo (D23)
  /* What was read and what the person fixed, to go with the photo. */
  function shotReport(kind) {
    var b = S.board, r = S.report;
    if (!S.shot) S.shot = String(Date.now());
    return {
      id: S.shot, kind: kind, time: new Date().toISOString(),
      device: navigator.userAgent, screen: (window.screen ? screen.width + 'x' + screen.height : ''),
      settings: { kind: S.kind, size: S.size, readAs: S.read ? S.read.kind : null, fit: S.read ? S.read.fit : null, byAnswer: !!(S.report && S.report.byAnswer) },
      board: { n: b.n, br: b.br, bc: b.bc, colorMode: !!b.colorMode, corners: S.corners,
        read: b.cells.map(function (c) { return c.digit || 0; }),
        confidence: b.cells.map(function (c) { return c.empty ? 1 : Math.round((c.confidence || 0) * 100) / 100; }) },
      values: S.values, edited: S.edited, pinned: S.pinned, start: S.start,
      groups: S.colors ? S.colors.groups : null, startGroup: S.startGroup,
      verdict: { ok: r.ok, solved: r.solved, removalSize: r.removalSize, suggested: r.suggested, ways: r.removalSets.length }
    };
  }
  function dataUrlBlob(url) {
    var parts = url.split(','), bin = atob(parts[1]), a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return new Blob([a], { type: parts[0].split(':')[1].split(';')[0] });
  }
  $('sendBtn').onclick = function () {
    if (!S.board || !S.found) return;
    var msg = shotReport('send'), photo = S.photoCanvas.toDataURL('image/jpeg', 0.92);
    S.sent = true;
    if (TEST_LOG) {
      // Testing at home: straight to the Mac.
      msg.photo = photo;
      var x = new XMLHttpRequest();
      x.open('POST', '/log');
      x.setRequestHeader('Content-Type', 'application/json');
      x.onload = function () { $('sendMsg').innerHTML = x.status < 300 ? 'Sent. Thank you!' : 'Couldn\'t send it.'; };
      x.onerror = function () { $('sendMsg').innerHTML = 'Couldn\'t send it.'; };
      x.send(JSON.stringify(msg));
      return;
    }
    // Hosted: the phone's own share sheet (AirDrop, Messages, email...).
    var name = 'sudoku-' + msg.id, files = null;
    try {
      files = [new File([dataUrlBlob(photo)], name + '.jpg', { type: 'image/jpeg' }),
        new File([JSON.stringify(msg)], name + '.json', { type: 'application/json' })];
    } catch (e) { files = null; }
    if (files && navigator.canShare && navigator.share) {
      if (!navigator.canShare({ files: files })) files = files.slice(0, 1);
      if (navigator.canShare({ files: files })) {
        navigator.share({ files: files, title: 'Sudoku photo' }).then(function () {
          $('sendMsg').innerHTML = 'Sent. Thank you!';
        }, function () { /* cancelled */ });
        return;
      }
    }
    // Old devices: save the photo instead.
    var a = document.createElement('a');
    a.href = photo; a.download = name + '.jpg';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    $('sendMsg').innerHTML = 'Saved the photo. Send it on from your downloads.';
  };

  // ------------------------------------------------------------ make a puzzle (D22)
  var LEVEL_NAMES = ['Very easy', 'Easy', 'Medium', 'Hard', 'Very hard'];
  var made = null;
  try { made = JSON.parse(store.get('made') || 'null'); } catch (e) { made = null; }
  if (store.get('makeSize')) $('makeSize').value = store.get('makeSize');
  if (store.get('makeLevel')) $('levelRange').value = store.get('makeLevel');
  function levelLabel() { $('levelName').innerHTML = LEVEL_NAMES[+$('levelRange').value - 1]; }
  $('levelRange').oninput = $('levelRange').onchange = function () { levelLabel(); store.set('makeLevel', this.value); };
  $('makeSize').onchange = function () { store.set('makeSize', this.value); };
  levelLabel();
  function showMake() { drawMade(); show('make'); drawMade(); }
  $('makeBack').onclick = function () { goBack('home'); };
  $('makeBtn').onclick = function () {
    made = L.generate(+$('makeSize').value, +$('levelRange').value);
    made.showAnswer = false;
    store.set('made', JSON.stringify(made));
    drawMade();
  };
  $('makeAnswerBtn').onclick = function () { if (made) { made.showAnswer = !made.showAnswer; drawMade(); } };
  $('makeCheckBtn').onclick = function () { show('check'); };
  function drawMade() {
    if (!made) { $('madeArea').style.display = 'none'; return; }
    $('madeArea').style.display = '';
    var n = made.n, count = 0, i;
    for (i = 0; i < n * n; i++) if (made.cells[i]) count++;
    $('makeInfo').innerHTML = count + ' starting numbers. ' + LEVEL_NAMES[(made.level || 3) - 1] + ', ' + n + ' × ' + n + '.';
    $('makeAnswerBtn').innerHTML = made.showAnswer ? 'Hide the answer' : 'Show the answer';
    var cv = $('makeCanvas'), cssW = Math.min(cv.parentNode.clientWidth || 340, 700), dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssW * dpr);
    cv.style.width = cssW + 'px'; cv.style.height = cssW + 'px';
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var pad = 6, size = cssW - 2 * pad, cell = size / n;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cssW, cssW);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (i = 0; i < n * n; i++) {
      var x = pad + (i % n) * cell, y = pad + Math.floor(i / n) * cell, v = made.cells[i];
      if (v) {
        ctx.fillStyle = '#111';
        ctx.font = 'bold ' + Math.round(cell * 0.58) + 'px Helvetica, Arial, sans-serif';
        ctx.fillText(sym(v), x + cell / 2, y + cell / 2 + cell * 0.03);
      } else if (made.showAnswer) {
        ctx.fillStyle = '#9aa8c8';
        ctx.font = Math.round(cell * 0.5) + 'px Helvetica, Arial, sans-serif';
        ctx.fillText(sym(made.solution[i]), x + cell / 2, y + cell / 2 + cell * 0.03);
      }
    }
    ctx.strokeStyle = '#333';
    for (i = 0; i <= n; i++) {
      ctx.lineWidth = i % made.br === 0 ? 3 : 1;
      ctx.beginPath(); ctx.moveTo(pad, pad + i * cell); ctx.lineTo(pad + size, pad + i * cell); ctx.stroke();
      ctx.lineWidth = i % made.bc === 0 ? 3 : 1;
      ctx.beginPath(); ctx.moveTo(pad + i * cell, pad); ctx.lineTo(pad + i * cell, pad + size); ctx.stroke();
    }
  }

  // ------------------------------------------------------------ drawing
  var canvas = $('boardCanvas');
  /* rem: squares marked "take this off" (a red ring); unsure: squares
   * marked ? (D49). */
  function drawBoard(rem, unsure) {
    var b = S.board, n = b.n;
    var cssW = Math.min($('boardWrap').clientWidth || 340, 700);
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssW * dpr);
    canvas.style.height = cssW + 'px'; canvas.style.width = cssW + 'px';
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var pad = 6, size = cssW - 2 * pad, cell = size / n;
    var remSet = {}, unsureSet = {}, i;
    for (i = 0; i < rem.length; i++) remSet[rem[i]] = true;
    for (i = 0; i < unsure.length; i++) unsureSet[unsure[i]] = true;

    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cssW, cssW);
    if (S.view === 'photo' && S.warped) {
      var tmp = document.createElement('canvas');
      tmp.width = S.warped.width; tmp.height = S.warped.height;
      var id = tmp.getContext('2d').createImageData(tmp.width, tmp.height);
      id.data.set(S.warped.data);
      tmp.getContext('2d').putImageData(id, 0, 0);
      ctx.drawImage(tmp, pad, pad, size, size);
    }
    for (i = 0; i < n * n; i++) {
      var x = pad + (i % n) * cell, y = pad + Math.floor(i / n) * cell;
      var grp = groupOf(i);
      if (S.view !== 'photo' && S.colors && S.values[i] && grp >= 0 && !(S.solution && S.solveWithout && S.solveWithout[i])) {
        // the magnet's own colour, faintly, so the screen looks like the board
        var pc = S.colors.papers[grp];
        ctx.fillStyle = 'rgba(' + Math.round(pc[0]) + ',' + Math.round(pc[1]) + ',' + Math.round(pc[2]) + ',0.35)';
        ctx.fillRect(x + 3, y + 3, cell - 6, cell - 6);
      }
      var val = S.values[i];
      if (S.solution && S.solveWithout && S.solveWithout[i]) val = 0;
      if (val) {
        if (remSet[i]) {
          // take this one off: a red ring around the piece (under its label)
          ctx.strokeStyle = '#e01010'; ctx.lineWidth = Math.max(3, cell * 0.09);
          ctx.beginPath(); ctx.arc(x + cell / 2, y + cell / 2, cell * 0.42, 0, Math.PI * 2); ctx.stroke();
        }
        var col = '#222';
        if (S.colors && grp >= 0) col = inkColor(S.colors.colors[grp]);
        if (S.board.colorMode) {
          var bc2 = S.board.colors[val - 1] || [128, 128, 128];
          if (S.view !== 'photo' || S.edited[i]) {
            ctx.fillStyle = rgbCss(bc2);
            ctx.beginPath(); ctx.arc(x + cell / 2, y + cell / 2, cell * 0.34, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 1; ctx.stroke();
          }
        } else if (S.view === 'photo') {
          // small, see-through label in the corner so the photo stays
          // visible; orange with a ? when unsure
          // the number read, in the corner, in its colour with a white
          // outline so it reads on any photo without a box hiding it
          var lc = unsureSet[i] ? Q_ORANGE : remSet[i] ? '#e01010' : '#000';
          outlined(ctx, sym(val) + (unsureSet[i] ? '?' : ''), x + 3, y + 3, cell * 0.34, lc);
        } else {
          ctx.fillStyle = col;
          ctx.font = 'bold ' + Math.round(cell * 0.6) + 'px Helvetica, Arial, sans-serif';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(sym(val), x + cell / 2, y + cell / 2 + cell * 0.03);
          if (unsureSet[i]) drawQ(ctx, x + cell * 0.84, y + cell * 0.3, cell * 0.32, Q_ORANGE);
        }
      }
      if (!val && unsureSet[i]) {
        // a magnet whose number couldn't be read
        if (S.view === 'photo') {
          outlined(ctx, '?', x + 3, y + 3, cell * 0.34, Q_ORANGE);
        } else drawQ(ctx, x + cell / 2, y + cell / 2, cell * 0.5, Q_ORANGE);
      }
      if (!val && S.solution && S.view !== 'photo') {
        if (S.board.colorMode) {
          var sc = S.board.colors[S.solution.cells[i] - 1] || [160, 160, 160];
          ctx.globalAlpha = 0.55; ctx.fillStyle = rgbCss(sc);
          ctx.beginPath(); ctx.arc(x + cell / 2, y + cell / 2, cell * 0.28, 0, Math.PI * 2); ctx.fill();
          ctx.globalAlpha = 1;
        } else {
          ctx.fillStyle = '#8a93a8';
          ctx.font = Math.round(cell * 0.55) + 'px Helvetica, Arial, sans-serif';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(sym(S.solution.cells[i]), x + cell / 2, y + cell / 2 + cell * 0.03);
        }
      }
    }
    // grid lines
    ctx.strokeStyle = '#333';
    for (i = 0; i <= n; i++) {
      ctx.lineWidth = i % b.br === 0 ? 3 : 1;
      ctx.beginPath(); ctx.moveTo(pad, pad + i * cell); ctx.lineTo(pad + size, pad + i * cell); ctx.stroke();
      ctx.lineWidth = i % b.bc === 0 ? 3 : 1;
      ctx.beginPath(); ctx.moveTo(pad + i * cell, pad); ctx.lineTo(pad + i * cell, pad + size); ctx.stroke();
    }
    // squares to look at: a thick orange frame, over the grid lines
    ctx.strokeStyle = Q_ORANGE; ctx.lineWidth = Math.max(3, cell * 0.08);
    for (i = 0; i < unsure.length; i++) {
      var qx = pad + (unsure[i] % n) * cell, qy = pad + Math.floor(unsure[i] / n) * cell, ins = ctx.lineWidth / 2;
      ctx.strokeRect(qx + ins, qy + ins, cell - 2 * ins, cell - 2 * ins);
    }
  }

  /* Corner text in a colour with a white outline, top-left at (x, y). */
  function outlined(ctx, text, x, y, px, colour) {
    ctx.font = 'bold ' + Math.round(px) + 'px Helvetica, Arial, sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(3, px * 0.22); ctx.strokeStyle = '#fff';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = colour; ctx.fillText(text, x, y);
  }

  /* The ? on a square not read for sure. */
  var Q_ORANGE = '#f07800';
  function drawQ(ctx, cx, cy, px, colour) {
    ctx.fillStyle = colour;
    ctx.font = 'bold ' + Math.round(px) + 'px Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('?', cx, cy);
  }

  /* Which colour group square i shows: its own, or the one the user said. */
  function groupOf(i) {
    if (!S.colors) return -1;
    if (S.start[i] !== null && S.startGroup >= 0) return S.start[i] ? S.startGroup : 1 - S.startGroup;
    return S.colors.groups[i];
  }

  /* Darken/saturate an ink colour so it reads well on white. */
  function inkColor(rgb) {
    var mx = Math.max(rgb[0], rgb[1], rgb[2], 1), f = Math.min(1, 150 / mx);
    return 'rgb(' + Math.round(rgb[0] * f) + ',' + Math.round(rgb[1] * f) + ',' + Math.round(rgb[2] * f) + ')';
  }

  function drawLegend(rem, unsure) {
    var parts = [];
    if (S.view === 'photo' && !(S.board && S.board.colorMode)) parts.push('<span class="readbox">1–9</span> the number I read there (orange: not sure; red: take it off)');
    if (rem.length) parts.push('<span class="ring"></span>take this piece off');
    if (unsure.length) parts.push('<span class="qbox">?</span> not sure I read this ' + (S.board && S.board.colorMode ? 'ball' : 'number') + ' right: tap it to check');
    $('legend').innerHTML = parts.join('<br>');
  }

  function drawColorPanel() {
    if (!S.colors) { $('colorPanel').style.display = 'none'; return; }
    $('colorPanel').style.display = '';
    var cols = S.colors.colors, html = '';
    for (var g = 0; g < 2; g++) {
      // a little square in that group's colours, with a number on it
      html += '<button class="chip' + (S.startGroup === g ? ' sel' : '') + '" data-g="' + g + '"><span class="tile" style="background:' +
        rgbCss(S.colors.papers[g]) + ';color:' + rgbCss(cols[g]) + '">5</span>These</button>';
    }
    html += '<button class="chip' + (S.startGroup < 0 ? ' sel' : '') + '" data-g="-1">Don\'t know</button>';
    $('colorChips').innerHTML = html;
  }
  $('colorChips').onclick = function (e) {
    var t = e.target;
    while (t && t !== this && !t.getAttribute('data-g')) t = t.parentNode;
    if (!t || t === this) return;
    S.startGroup = +t.getAttribute('data-g');
    store.set(hueKey(), S.startGroup >= 0 ? String(Math.round(hue(telltale(S.startGroup)))) : 'none');
    analyze();
  };

  // ------------------------------------------------------------ result buttons
  $('altBtn').onclick = function () { S.altIndex++; render(); };
  // "Check it" from a board Solve couldn't finish.
  $('verdict').onclick = function (e) {
    if (e.target && e.target.id === 'solveCheck') { S.solveWithout = null; setGoal('check'); render(); window.scrollTo(0, 0); }
    if (e.target && e.target.id === 'solveIt') {
      var rm = S.report && S.report.removalSize > 0 ? currentRemoval() : [];
      S.solveWithout = {}; for (var q = 0; q < rm.length; q++) S.solveWithout[rm[q]] = true;
      S.view = 'clean'; setGoal('solve'); render(); window.scrollTo(0, 0);
    }
    if (e.target && e.target.id === 'skipUnsure') { S.skipUnsure = true; render(); }
    if (e.target && e.target.id === 'useAnyway') { S.useAnyway = true; render(); }
  };
  $('viewBtn').onclick = function () { S.view = S.view === 'clean' ? 'photo' : 'clean'; render(); };
  $('newBtn').onclick = function () { show('check'); };
  $('rotateBtn').onclick = function () {
    busy(true, 'Turning…');
    later(function () {
      var corners = P.turnCorners(S.corners, 1);
      var res = P.readPhoto(S.photo, reader, readOpts({ size: String(S.board.n), corners: corners, autoTurn: false, kind: S.board.colorMode ? 'colors' : 'paper' }));
      busy(false);
      var kind = S.read.kind; S.shot = null; useResult(res); S.read.kind = kind; render();
    });
  };
  $('fixCornersBtn').onclick = function () { startCorners('<b>Drag the 4 dots</b> onto the outside corners of the grid.'); };

  // ------------------------------------------------------------ read as (D45)
  $('readAsChange').onclick = function () {
    var p = $('refitPanel'), open = p.style.display === 'none';
    p.style.display = open ? '' : 'none';
    $('refitTitle').innerHTML = 'What is it?';
    chipSet('kind2', S.read.kind); chipSet('size2', S.read.n);
  };
  $('readAsKeep').onclick = function () { saveBoard(S.read.kind, S.read.n); S.read.auto = false; render(); };
  var refit = { kind: 'magnets', size: '9' };
  chipWire('kind2', function (v) { refit.kind = v; });
  chipWire('size2', function (v) { refit.size = v; });
  $('refitGo').onclick = function () {
    // they've said what the board is: remember it for next time too
    saveBoard(refit.kind, refit.size);
    rereadAs(refit.kind, refit.size);
  };
  $('altUse').onclick = function () {
    var alt = S.alt;
    S.poor = false; S.alt = null; S.shot = null;
    useResult(alt);
    S.read.auto = false;
    render();
  };
  $('poorShow').onclick = function () { S.poor = false; render(); };
  $('poorCorners').onclick = function () { $('fixCornersBtn').onclick(); };
  $('poorRetake').onchange = function () { onFile(this); };

  // ------------------------------------------------------------ fixing a cell
  var pickCell = -1;
  canvas.onclick = function (e) {
    var rect = canvas.getBoundingClientRect(), n = S.board.n;
    var pad = 6 * rect.width / (canvas.width / (window.devicePixelRatio || 1));
    var size = rect.width - 2 * pad;
    var col = Math.floor((e.clientX - rect.left - pad) / size * n), row = Math.floor((e.clientY - rect.top - pad) / size * n);
    if (col < 0 || row < 0 || col >= n || row >= n) return;
    openPicker(row * n + col);
  };
  function openPicker(i) {
    pickCell = i;
    var n = S.board.n, html = '';
    for (var d = 1; d <= n; d++) {
      var label = S.board.colorMode ? '<span class="ball" data-d="' + d + '" style="background:' + rgbCss(S.board.colors[d - 1]) + '"></span>' : sym(d);
      html += '<button data-d="' + d + '"' + (S.values[i] === d ? ' class="cur"' : '') + '>' + label + '</button>';
    }
    $('pickerDigits').innerHTML = html;
    $('pickerDigits').className = n > 9 ? 'many' : '';
    $('pickerTitle').innerHTML = 'What ' + (S.board.colorMode ? 'colour' : n > 9 ? 'number or letter' : 'number') + ' is in this square?';
    pickerKind();
    drawPickZoom(i);
    $('pickPin').innerHTML = S.pinned[i] ? 'Undo “That\'s right”' : '✓ That\'s right';
    $('picker').className = 'on';
  }
  /* The square close up, as photographed, with a little of its neighbours. */
  function drawPickZoom(i) {
    var cv = $('pickZoom'), c = S.board.cells[i], w = S.warped;
    if (!w || !c || !c.rect) { cv.style.display = 'none'; return; }
    cv.style.display = '';
    var dpr = window.devicePixelRatio || 1, px = 120;
    cv.width = Math.round(px * dpr); cv.height = Math.round(px * dpr);
    var r = c.rect, m = (r[2] - r[0]) * 0.2;
    var x0 = Math.max(0, r[0] - m), y0 = Math.max(0, r[1] - m), x1 = Math.min(w.width, r[2] + m), y1 = Math.min(w.height, r[3] + m);
    var tmp = document.createElement('canvas');
    tmp.width = w.width; tmp.height = w.height;
    var id = tmp.getContext('2d').createImageData(w.width, w.height);
    id.data.set(w.data);
    tmp.getContext('2d').putImageData(id, 0, 0);
    var ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tmp, x0, y0, x1 - x0, y1 - y0, 0, 0, cv.width, cv.height);
  }
  /* Starting / added switch: shown when the board has two kinds of piece (D49). */
  function pickerKind() {
    var i = pickCell, two = S.colors && !S.board.colorMode && S.startGroup >= 0;
    $('pickKind').style.display = two ? '' : 'none';
    if (!two) return;
    var st = isStart(i), html = '';
    for (var k = 0; k < 2; k++) {
      var g = k === 0 ? S.startGroup : 1 - S.startGroup, on = (k === 0) === st;
      html += '<button class="chip' + (on ? ' sel' : '') + '" data-start="' + (k === 0 ? 1 : 0) + '"><span class="tile" style="background:' +
        rgbCss(S.colors.papers[g]) + ';color:' + rgbCss(S.colors.colors[g]) + '">' + (S.values[i] ? sym(S.values[i]) : '') + '</span>' + (k === 0 ? 'Came with the puzzle' : 'Added') + '</button>';
    }
    $('pickKind').innerHTML = html;
  }
  $('pickKind').onclick = function (e) {
    var t = e.target;
    while (t && t !== this && !t.getAttribute('data-start')) t = t.parentNode;
    if (!t || t === this) return;
    S.start[pickCell] = t.getAttribute('data-start') === '1';
    S.pinned[pickCell] = true; // looked at: no more ?
    pickerKind();
    pickChanged = true;
  };
  var pickChanged = false;
  /* Close at once; the check runs after the screen has had a chance to
   * redraw, so a tap never looks frozen (D49). */
  function closePicker(fn) {
    $('picker').className = ''; var i = pickCell; pickCell = -1;
    var changed = pickChanged; pickChanged = false;
    if (fn || changed) later(function () { if (fn) fn(i); analyze(); });
  }
  function setCell(v) {
    closePicker(function (i) {
      var c = S.board.cells[i];
      if (S.values[i] === v) { S.pinned[i] = true; return; } // same as read: that's right
      S.values[i] = v; S.edited[i] = true;
      if (v && c && !c.empty && c.feature) {
        reader.teach(c.feature, v);
        store.set('taught', reader.exportTaught());
        // Re-read the other cells: the fix may match them too.
        for (var j = 0; j < S.board.cells.length; j++) {
          var cj = S.board.cells[j];
          if (j === i || S.edited[j] || S.pinned[j] || cj.empty) continue;
          var r = reader.classify(cj.feature, S.board.n);
          if (r.taught) { S.values[j] = r.digit; cj.digit = r.digit; cj.confidence = r.confidence; }
        }
      }
    });
  }
  $('pickerDigits').onclick = function (e) { var d = e.target.getAttribute && e.target.getAttribute('data-d'); if (d) setCell(+d); };
  $('pickEmpty').onclick = function () { setCell(0); };
  $('pickPin').onclick = function () { closePicker(function (i) { S.pinned[i] = !S.pinned[i]; }); };
  $('pickCancel').onclick = function () { closePicker(); };
  $('picker').onclick = function (e) { if (e.target === this) closePicker(); };

  // ------------------------------------------------------------ corner editing
  var cc = $('cornerCanvas'), drag = -1, cScale = 1, cornerMsg = '';
  function startCorners(msg) {
    cornerMsg = msg;
    // Found corners can lie outside the photo; bring the dots in so they can be dragged.
    var cw = S.photoCanvas.width, ch = S.photoCanvas.height;
    S.corners = S.corners.map(function (p) { return [Math.max(0, Math.min(cw, p[0])), Math.max(0, Math.min(ch, p[1]))]; });
    show('corners');
    $('corners').getElementsByTagName('p')[0].innerHTML = msg;
    later(drawCorners);
  }
  function drawCorners() {
    var w = S.photoCanvas.width, h = S.photoCanvas.height;
    var cssW = $('cornerWrap').clientWidth || 340;
    var maxH = (window.innerHeight || 600) * 0.7;
    cScale = Math.min(cssW / w, maxH / h);
    var dw = w * cScale, dh = h * cScale, dpr = window.devicePixelRatio || 1;
    cc.width = Math.round(dw * dpr); cc.height = Math.round(dh * dpr);
    cc.style.width = dw + 'px'; cc.style.height = dh + 'px';
    var ctx = cc.getContext('2d');
    ctx.setTransform(dpr * cScale, 0, 0, dpr * cScale, 0, 0);
    ctx.drawImage(S.photoCanvas, 0, 0);
    var c = S.corners;
    ctx.strokeStyle = '#00d060'; ctx.lineWidth = 3 / cScale;
    ctx.beginPath(); ctx.moveTo(c[0][0], c[0][1]);
    for (var i = 1; i <= 4; i++) ctx.lineTo(c[i % 4][0], c[i % 4][1]);
    ctx.stroke();
    for (i = 0; i < 4; i++) {
      ctx.fillStyle = drag === i ? 'rgba(255,60,60,0.8)' : 'rgba(0,200,90,0.7)';
      ctx.beginPath(); ctx.arc(c[i][0], c[i][1], 14 / cScale, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 / cScale; ctx.stroke();
    }
  }
  function pointer(e) {
    var t = e.touches && e.touches.length ? e.touches[0] : (e.changedTouches && e.changedTouches[0]) || e;
    var r = cc.getBoundingClientRect();
    return [(t.clientX - r.left) / cScale, (t.clientY - r.top) / cScale];
  }
  function down(e) {
    var p = pointer(e), best = -1, bd = Infinity;
    for (var i = 0; i < 4; i++) {
      var d = Math.pow(p[0] - S.corners[i][0], 2) + Math.pow(p[1] - S.corners[i][1], 2);
      if (d < bd) { bd = d; best = i; }
    }
    if (Math.sqrt(bd) * cScale < 60) { drag = best; e.preventDefault(); drawCorners(); }
  }
  function move(e) {
    if (drag < 0) return;
    e.preventDefault();
    var p = pointer(e);
    S.corners[drag] = [Math.max(0, Math.min(S.photoCanvas.width, p[0])), Math.max(0, Math.min(S.photoCanvas.height, p[1]))];
    drawCorners();
  }
  function up() { if (drag >= 0) { drag = -1; drawCorners(); } }
  cc.addEventListener('touchstart', down, false);
  cc.addEventListener('touchmove', move, false);
  cc.addEventListener('touchend', up, false);
  cc.addEventListener('mousedown', down, false);
  window.addEventListener('mousemove', move, false);
  window.addEventListener('mouseup', up, false);
  $('cornersBack').onclick = function () { goBack(S.board ? 'result' : 'check'); };
  $('cornersOk').onclick = function () {
    busy(true, 'Looking at the board…');
    later(function () { usePhoto(S.photoCanvas, S.corners.slice()); });
  };

  // ------------------------------------------------------------ live camera
  var md = navigator.mediaDevices;
  var stream = null, liveTimer = null, lastQuad = null, steady = 0;
  if (md && md.getUserMedia && window.isSecureContext !== false) $('liveBtn').style.display = '';
  $('liveBtn').onclick = function () {
    show('live');
    $('liveMsg').innerHTML = 'Point the camera at the whole board…';
    md.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then(function (s) {
        stream = s;
        var v = $('video');
        v.srcObject = s;
        v.play();
        steady = 0; lastQuad = null;
        liveTimer = setTimeout(liveTick, 600);
      })
      .catch(function () { $('liveMsg').innerHTML = '<span class="err">Couldn\'t use the camera. Use "Take a picture" instead.</span>'; });
  };
  function stopLive() {
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = null;
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  }
  var small = document.createElement('canvas');
  function liveTick() {
    liveTimer = null;
    var v = $('video');
    if (!stream || !v.videoWidth) { liveTimer = setTimeout(liveTick, 400); return; }
    var f = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
    small.width = Math.round(v.videoWidth * f); small.height = Math.round(v.videoHeight * f);
    small.getContext('2d').drawImage(v, 0, 0, small.width, small.height);
    var quad = V.findGrid(canvasImage(small));
    var ov = $('liveOverlay'), r = v.getBoundingClientRect();
    ov.width = r.width; ov.height = r.height;
    var ctx = ov.getContext('2d');
    ctx.clearRect(0, 0, ov.width, ov.height);
    if (quad) {
      var k = r.width / small.width;
      ctx.strokeStyle = '#00e070'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(quad[0][0] * k, quad[0][1] * k);
      for (var i = 1; i <= 4; i++) ctx.lineTo(quad[i % 4][0] * k, quad[i % 4][1] * k);
      ctx.stroke();
      var moved = 0;
      if (lastQuad) for (i = 0; i < 4; i++) moved = Math.max(moved, Math.abs(quad[i][0] - lastQuad[i][0]) + Math.abs(quad[i][1] - lastQuad[i][1]));
      steady = lastQuad && moved < small.width * 0.02 ? steady + 1 : 0;
      lastQuad = quad;
      $('liveMsg').innerHTML = steady >= 2 ? 'Got it!' : 'Found it, hold still…';
      if (steady >= 2) { snap(); return; }
    } else {
      steady = 0; lastQuad = null;
      $('liveMsg').innerHTML = 'Point the camera at the whole board…';
    }
    liveTimer = setTimeout(liveTick, 350);
  }
  function snap() {
    var v = $('video');
    if (!v.videoWidth) return;
    var f = Math.min(1, MAX_PHOTO / Math.max(v.videoWidth, v.videoHeight));
    var c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * f); c.height = Math.round(v.videoHeight * f);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    stopLive();
    S.replay = null;
    busy(true, 'Looking at the board…');
    later(function () { usePhoto(c, null); });
  }
  $('liveSnap').onclick = snap;
  $('liveBack').onclick = function () { stopLive(); goBack('check'); };

  // ------------------------------------------------------------ replay (D50)
  /* Testing from the Mac only: run a saved photo through again, as if just
   * taken, and compare what was read with its truth file when there is one.
   * Replays aren't logged back. */
  if (TEST_LOG) $('replayBtn').style.display = '';
  $('replayBack').onclick = function () { goBack('check'); };
  $('resultBack').onclick = function () { goBack(S.replay ? 'replay' : 'check'); };
  $('replayBtn').onclick = function () {
    show('replay');
    $('replayList').innerHTML = 'Loading…';
    getUrl('/replay/list', 'json', function (list) {
      if (!list) { $('replayList').innerHTML = 'The test server on the Mac needs restarting (tools/devserver.py) to replay photos.'; return; }
      $('replayList').innerHTML = list.map(function (p, k) {
        return '<button data-k="' + k + '"><img loading="lazy" alt="" src="/replay/thumb/' + p.dir + '/' + p.name + '">' +
          '<span>' + (p.truth ? '✓ ' : '') + p.name + (p.dir === 'phone' ? '' : ' (' + p.dir + ')') + '</span></button>';
      }).join('');
      $('replayList').onclick = function (e) {
        var t = e.target; while (t && t !== this && !t.getAttribute('data-k')) t = t.parentNode;
        if (t && t !== this) replay(list[+t.getAttribute('data-k')]);
      };
    });
  };
  function getUrl(url, type, cb) {
    var x = new XMLHttpRequest();
    x.open('GET', url); x.responseType = type;
    x.onload = function () { cb(x.status === 200 ? x.response : null); };
    x.onerror = function () { cb(null); };
    x.send();
  }
  function replay(p) {
    busy(true, 'Looking at the board…');
    var base = '/replay/photo/' + p.dir + '/' + encodeURIComponent(p.name);
    getUrl(base, 'blob', function (blob) {
      if (!blob) { busy(false); return; }
      var done = function (truth) {
        loadImageFile(blob, function (err, canvas) {
          if (err) { busy(false); return; }
          later(function () { S.replay = { name: p.name, truth: truth }; usePhoto(canvas, null); });
        });
      };
      if (p.truth) getUrl(base.replace('/photo/', '/truth/'), 'json', done); else done(null);
    });
  }
  /* What the replay read differently from the photo's truth. */
  function renderReplay() {
    var rp = S.replay, el = $('replayPanel');
    if (!rp || !S.board) { el.style.display = 'none'; return; }
    el.style.display = '';
    var html = '🧪 Replay of <b>' + rp.name + '</b>';
    rp.wrong = {};
    var t = rp.truth, n = S.board.n;
    if (t && t.n === n) {
      var diff = 0, col = 0;
      for (var i = 0; i < n * n; i++) {
        if ((S.values[i] || 0) !== (t.cells[i] || 0)) { diff++; rp.wrong[i] = 'is ' + (t.cells[i] || '–'); }
        else if (t.original && t.cells[i] && S.startGroup >= 0 && isStart(i) !== !!t.original[i]) { col++; rp.wrong[i] = t.original[i] ? 'purple' : 'blue'; }
      }
      html += '<br>' + (diff ? diff + ' read wrong' : 'Every square read right') + (col ? ', ' + col + ' colour wrong' : '') + '.';
    } else if (t) html += '<br>Its truth is a ' + t.n + ' × ' + t.n + ' board; this was read as ' + n + ' × ' + n + '.';
    el.innerHTML = html;
  }

  window.addEventListener('resize', function () { if (S.report && $('result').className.indexOf('on') >= 0) render(); });

  // Shared with play.js (D41).
  window.SudokuApp = { show: show, goBack: goBack, store: store, sym: sym, LEVEL_NAMES: LEVEL_NAMES, made: function () { return made; } };

  // Work offline once loaded (needs https; ignored elsewhere).
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
})();
