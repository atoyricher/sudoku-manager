/* From photo to board: find the grid, straighten it, work out which way up
 * it is, and read every number. Shared by the app and the Node tests.
 * Plain ES5. */
(function (root) {
  'use strict';
  var V = root.SudokuVision || (typeof require === 'function' && require('./vision.js'));
  var C = root.SudokuColors || (typeof require === 'function' && require('./colors.js'));

  var WARP = 540, WARP16 = 960;

  function rotateFeature(f, F) {
    // 90 degrees clockwise
    var out = new Float32Array(F * F);
    for (var y = 0; y < F; y++) for (var x = 0; x < F; x++) out[x * F + (F - 1 - y)] = f[y * F + x];
    return out;
  }

  function classifyAll(board, reader) {
    for (var i = 0; i < board.cells.length; i++) {
      var c = board.cells[i];
      if (c.empty) { c.digit = 0; c.confidence = 1; continue; }
      var r = reader.classify(c.feature, board.n);
      if (c.alts) {
        // a tilted magnet: the surest of its readings, as it is or turned
        // upright either way
        var best = r.confidence * (1 - r.turned);
        c.alts.forEach(function (f) {
          var ra = reader.classify(f, board.n), sc = ra.confidence * (1 - ra.turned);
          if (sc > best) { best = sc; r = ra; c.feature = f; }
        });
        delete c.alts;
      }
      c.digit = r.digit; c.confidence = r.confidence; c.taught = r.taught;
    }
  }

  /* How many quarter turns clockwise the numbers look rotated by:
   * try reading every number at each turn and keep the most confident. */
  function guessTurns(board, reader) {
    var F = V.FEAT, best = 0, bestScore = -Infinity, k, i;
    var feats = [];
    for (i = 0; i < board.cells.length; i++) if (!board.cells[i].empty) feats.push(board.cells[i].feature);
    if (feats.length < 3) return 0;
    var scores = [];
    for (k = 0; k < 4; k++) {
      var score = 0;
      for (i = 0; i < feats.length; i++) {
        var r = reader.classify(feats[i], 9);
        score += Math.log(1 - r.turned + 1e-4);
        feats[i] = rotateFeature(feats[i], F);
      }
      scores.push(score);
      if (score > bestScore) { bestScore = score; best = k; }
    }
    // Most photos are the right way up: only turn when clearly better.
    if (best && bestScore - scores[0] < 1 + feats.length * 0.15) best = 0;
    return best;
  }

  /* Corners [tl,tr,br,bl] re-ordered to undo `turns` clockwise quarter turns. */
  function turnCorners(corners, turns) {
    var c = corners.slice();
    for (var t = 0; t < ((turns % 4) + 4) % 4; t++) c = [c[3], c[0], c[1], c[2]];
    return c;
  }

  /* Board kinds (D45, D46): what the person says the board is.
   *   magnets: numbers on magnet squares, 3x3 sheets that may sit out of line
   *   paper:   a printed or drawn grid, printed or handwritten numbers
   *   colors:  coloured balls
   *   auto:    try them in that order, keep the first that fits well
   * opts: { kind, size: 'auto'|4|6|9|16, corners, autoTurn, palette }
   * (old callers' mode: 'numbers' = paper, 'colors', 'auto' = the old guess)
   * -> { corners, warped, board, kind, fit } or { error } */
  function readPhoto(img, reader, opts) {
    opts = opts || {};
    var kind = opts.kind || (opts.mode === 'numbers' ? 'paper' : opts.mode === 'colors' ? 'colors' : null);
    if (kind === 'auto') return readAuto(img, reader, opts);
    var res;
    if (kind === 'magnets') res = readMagnets(img, reader, opts);
    else if (kind) res = readGuessing(img, reader, copy(opts, { mode: kind === 'colors' ? 'colors' : 'numbers' }));
    else res = readGuessing(img, reader, opts);
    if (!res.error) {
      if (!res.kind) res.kind = res.mode === 'colors' ? 'colors' : (kind || 'paper');
      res.fit = fitOf(res.board);
    }
    return res;
  }

  function copy(o, extra) {
    var out = {}, k;
    for (k in o) if (o.hasOwnProperty(k)) out[k] = o[k];
    for (k in extra) if (extra.hasOwnProperty(k)) out[k] = extra[k];
    return out;
  }

  function shapeOf(n) { return n === 4 ? [2, 2] : n === 6 ? [2, 3] : n === 16 ? [4, 4] : [3, 3]; }

  /* Magnet boards: the grid from the magnet squares themselves, each sheet
   * with its own small shift; else the usual number reading, never taken
   * for a colour board. */
  function readMagnets(img, reader, opts) {
    var fixedN = opts.size && opts.size !== 'auto' ? +opts.size : 0;
    if (!opts.corners) {
      // the size from the squares themselves first, then each size in turn
      // (separate sheets can blur where the board ends)
      var sizes = fixedN ? [fixedN] : [9, 6, 4, 16];
      if (!fixedN) {
        var tn = V.findTileGrid(img, { tol: 0.35, minFit: 0.6 });
        if (tn) sizes = [tn.n];
      }
      for (var k = 0; k < sizes.length; k++) {
        var n = sizes[k], tg = V.findTileGrid(img, { n: n, boxes: shapeOf(n), tol: 0.35, minFit: 0.6 });
        if (!tg) continue;
        var board = readBoard(img, tg.corners, null, n, false, 'even', tg.offsets), corners = tg.corners;
        classifyAll(board, reader);
        if (opts.autoTurn !== false) {
          var turns = guessTurns(board, reader);
          if (turns) {
            // the sheets' shifts were measured the other way up: read plainly
            corners = turnCorners(corners, turns);
            board = readBoard(img, corners, null, n, false, 'even');
            classifyAll(board, reader);
          }
        }
        doubtful(board);
        return { corners: corners, warped: board.warped, board: board, kind: 'magnets', tiles: true };
      }
    }
    var res = readGuessing(img, reader, copy(opts, { mode: 'numbers' }));
    if (!res.error) res.kind = 'magnets';
    return res;
  }

  /* Magnet boards: every magnet has a number, all printed the same size.
   * A number much shorter than the rest is likely part of one (glare over
   * the top of a 5 left a "9"); a magnet with no number found was likely
   * read through glare. Both get low confidence, so the app asks (a ?). */
  function doubtful(board) {
    var hs = [], i, c, img = board.image || board.warped;
    for (i = 0; i < board.cells.length; i++) { c = board.cells[i]; if (!c.empty && c.box) hs.push(c.box[3] - c.box[1]); }
    if (hs.length < 5) return;
    var mh = V.median(hs);
    for (i = 0; i < board.cells.length; i++) {
      c = board.cells[i];
      if (!c.empty) {
        if (c.box && c.box[3] - c.box[1] < mh * 0.75) { c.confidence = Math.min(c.confidence, 0.5); c.partial = true; }
      } else if (img && c.rect) {
        var t = V.tileAngle(img, c.rect[0], c.rect[1], c.rect[2], c.rect[3]);
        // a magnet's size, square, and in the middle (not a neighbour's
        // corner, a bag or a shadow along the edge)
        if (t && t.fill >= 0.65 && t.area >= 0.22 && t.off <= 0.2) { c.unreadable = true; c.tileColour = middleColour(img, c.rect); }
      }
    }
  }

  /* Average colour of the middle of a cell, leaving out its darkest
   * (ink) and lightest (glare) quarter. */
  function middleColour(img, rect) {
    var W = img.width, d = img.data, px = [], x, y;
    var cw = rect[2] - rect[0], ch = rect[3] - rect[1];
    for (y = Math.round(rect[1] + ch * 0.3); y < rect[3] - ch * 0.3; y++) for (x = Math.round(rect[0] + cw * 0.3); x < rect[2] - cw * 0.3; x++) {
      var k = (y * W + x) * 4;
      px.push([d[k], d[k + 1], d[k + 2], d[k] + d[k + 1] + d[k + 2]]);
    }
    px.sort(function (a, b) { return a[3] - b[3]; });
    var out = [0, 0, 0], n = 0;
    for (var i = Math.floor(px.length * 0.25); i < px.length * 0.75; i++) { out[0] += px[i][0]; out[1] += px[i][1]; out[2] += px[i][2]; n++; }
    return n ? [out[0] / n, out[1] / n, out[2] / n] : null;
  }

  /* How well a reading fits what it was read as: how many pieces read
   * clearly, and how many clash. good: worth showing without asking. */
  function fitOf(board) {
    var n = board.n, cells = board.cells, filled = 0, sure = 0, i, j;
    for (i = 0; i < cells.length; i++) {
      if (cells[i].empty || !cells[i].digit) continue;
      filled++;
      if (cells[i].confidence >= (board.colorMode ? 0.5 : 0.8)) sure++;
    }
    var sh = [board.br || shapeOf(n)[0], board.bc || shapeOf(n)[1]], clashes = 0;
    for (i = 0; i < cells.length; i++) {
      var a = cells[i].digit; if (!a || cells[i].empty) continue;
      var r1 = Math.floor(i / n), c1 = i % n;
      for (j = i + 1; j < cells.length; j++) {
        if (cells[j].digit !== a || cells[j].empty) continue;
        var r2 = Math.floor(j / n), c2 = j % n;
        if (r1 === r2 || c1 === c2 || (Math.floor(r1 / sh[0]) === Math.floor(r2 / sh[0]) && Math.floor(c1 / sh[1]) === Math.floor(c2 / sh[1]))) clashes++;
      }
    }
    var ratio = filled ? sure / filled : 0;
    return { filled: filled, sure: sure, clashes: clashes, score: ratio - clashes / Math.max(filled, 1),
      good: filled >= Math.max(4, n * 0.3) && ratio >= 0.7 && clashes <= Math.max(2, filled * 0.15) };
  }

  /* Figure it out: likeliest kinds first, stop at the first good fit, else
   * keep the best. Skips `except` ({kind, n}) when looking for another way
   * to read a photo that didn't fit its settings. */
  function readAuto(img, reader, opts) {
    var tries = [];
    ['magnets', 'paper', 'colors'].forEach(function (k) {
      if (!opts.only || opts.only.indexOf(k) >= 0) tries.push(k);
    });
    var best = null;
    for (var t = 0; t < tries.length; t++) {
      var res;
      if (tries[t] === 'colors') {
        // Colour balls need the evidence for them (strong colours, few
        // numbers): the old board-type check decides, not a fit score.
        res = readGuessing(img, reader, copy(opts, { mode: 'auto' }));
        if (res.error || res.mode !== 'colors') continue;
        res.kind = 'colors'; res.fit = fitOf(res.board);
      } else {
        res = readPhoto(img, reader, copy(opts, { kind: tries[t], only: null }));
        if (res.error) continue;
        // no magnet squares found: that's the paper reading, tried next
        if (tries[t] === 'magnets' && !res.tiles) continue;
      }
      if (opts.except && res.kind === opts.except.kind && res.board.n === opts.except.n) continue;
      res.auto = true;
      if (res.fit.good) return res;
      if (!best || res.fit.score > best.fit.score) best = res;
    }
    return best || { error: 'nogrid' };
  }

  function readGuessing(img, reader, opts) {
    opts = opts || {};
    var mode = opts.mode || 'auto';
    var fixedN = opts.size && opts.size !== 'auto' ? +opts.size : 0;
    var corners = opts.corners || null, warped;
    if (mode === 'colors') {
      corners = corners || C.findColorGrid(img, fixedN || 9) || V.findGrid(img);
      if (!corners) return { error: 'nogrid' };
      return colorResult(img, corners, fixedN || 9, opts);
    }
    var lined = null, numbered = null;
    if (!corners) {
      corners = V.findGrid(img);
      // The outline can be fooled by things touching the board; the lines
      // can't be. Keep whichever straightens into the clearer grid.
      var gl = V.findGridLines(img);
      if (gl && (!corners || (farApart(corners, gl.corners, gl.n) && gridScore(img, gl.corners) > gridScore(img, corners) * 1.1))) { corners = gl.corners; lined = gl; }
      // The numbers place the grid too, when its lines are hidden. When the
      // two disagree, keep the one that reads more numbers clearly.
      var ng = V.findNumberGrid(img, function (f) { return looksLikeNumber(f, reader); });
      if (ng && (!corners || farApart(corners, ng.corners, ng.n))) {
        var bn = readBoard(img, ng.corners, null, ng.n, false, 'even');
        if (!corners || sureNumbers(bn, reader) > sureNumbers(readBoard(img, corners, null, lined ? lined.n : 'auto', !lined), reader)) {
          corners = ng.corners; lined = ng; numbered = bn;
        }
      }
    }
    if (!corners && mode === 'auto') {
      corners = C.findColorGrid(img, fixedN || 9);
      if (corners) return colorResult(img, corners, fixedN || 9, opts);
    }
    if (!corners) return { error: 'nogrid' };
    warped = V.warp(img, corners, WARP);
    if (mode === 'auto' && looksLikeColorBoard(warped, reader, fixedN || (lined ? lined.n : 0), !lined)) {
      var cg = opts.corners ? corners : (C.findColorGrid(img, fixedN || 9) || corners);
      return colorResult(img, cg, fixedN || 9, opts);
    }
    var size = opts.size && opts.size !== 'auto' ? opts.size : (lined ? lined.n : 'auto');
    var flat = !lined, even = numbered ? 'even' : false;
    var board = numbered || readBoard(img, corners, warped, size, flat);
    warped = board.warped;
    classifyAll(board, reader);
    if (opts.autoTurn !== false) {
      var turns = guessTurns(board, reader);
      if (turns) {
        corners = turnCorners(corners, turns);
        board = readBoard(img, corners, null, opts.size && opts.size !== 'auto' ? opts.size : board.n, flat, even);
        warped = board.warped;
        classifyAll(board, reader);
      }
    }
    // the board flattened square by square (bent pages), as read
    return { corners: corners, warped: board.image || warped, board: board };
  }

  /* Read the board; 16x16 squares are small, so a 16x16 board is
   * straightened again at a larger size before its squares are read. */
  function readBoard(img, corners, warped, size, flatten, lines, offsets) {
    if (+size === 16) warped = null;
    if (!warped) warped = V.warp(img, corners, +size === 16 ? WARP16 : WARP);
    var board = V.readBoard(warped, size, flatten, lines, offsets);
    if (board.n === 16 && warped.width !== WARP16) {
      warped = V.warp(img, corners, WARP16);
      board = V.readBoard(warped, 16, flatten, lines, offsets);
    }
    board.warped = warped;
    return board;
  }

  /* A confident number at some quarter turn (photos may be sideways). */
  function looksLikeNumber(f, reader) {
    for (var k = 0; k < 4; k++) {
      var r = reader.classify(f, 16);
      if (r.confidence > 0.9 && r.turned < 0.3) return true;
      if (k === 0 && r.turned < 0.5) return false;
      f = rotateFeature(f, V.FEAT);
    }
    return false;
  }

  /* How many squares of a board read as confident numbers, at its best turn. */
  function sureNumbers(board, reader) {
    var per = [0, 0, 0, 0];
    board.cells.forEach(function (c) {
      if (c.empty) return;
      var f = c.feature;
      for (var k = 0; k < 4; k++) {
        var r = reader.classify(f, board.n);
        if (r.confidence > 0.9 && r.turned < 0.3) per[k]++;
        f = rotateFeature(f, V.FEAT);
      }
    });
    return Math.max(per[0], per[1], per[2], per[3]);
  }

  /* Some corner more than a cell away from its partner. */
  function farApart(a, b, n) {
    var side = Math.sqrt(Math.pow(b[0][0] - b[2][0], 2) + Math.pow(b[0][1] - b[2][1], 2)) / Math.SQRT2, far = 0;
    for (var k = 0; k < 4; k++) far = Math.max(far, Math.sqrt(Math.pow(a[k][0] - b[k][0], 2) + Math.pow(a[k][1] - b[k][1], 2)));
    return far > side / n;
  }

  /* How clearly the corners straighten into some grid. */
  function gridScore(img, corners) {
    var w = V.warp(img, corners, WARP), sc = V.detectSize(V.profiles(w), WARP).scores;
    return Math.max(sc[4], sc[6], sc[9], sc[16]);
  }

  function colorResult(img, corners, n, opts) {
    var warped = V.warp(img, corners, WARP);
    return { corners: corners, warped: warped, board: C.readColorBoard(warped, n, { palette: opts.palette }), mode: 'colors' };
  }

  /* Strong colours in the cell middles, and hardly anything that reads as
   * a number. */
  function looksLikeColorBoard(warped, reader, n, flatten) {
    if (C.looksColored(warped, n || 9) < 0.12) return false;
    // Count confident upright numbers at each quarter turn and keep the best
    // turn, so a sideways photo of numbers still counts as numbers; round
    // balls don't read as upright numbers at any turn.
    var b = V.readBoard(warped, n || 'auto', flatten, flatten !== false), found = 0, perTurn = [0, 0, 0, 0];
    for (var i = 0; i < b.cells.length; i++) {
      var c = b.cells[i];
      if (c.empty) continue;
      found++;
      var f = c.feature;
      for (var k = 0; k < 4; k++) {
        var r = reader.classify(f, 9);
        if (r.confidence > 0.9 && r.turned < 0.3) perTurn[k]++;
        f = rotateFeature(f, V.FEAT);
      }
    }
    var sure = Math.max(perTurn[0], perTurn[1], perTurn[2], perTurn[3]);
    // Number boards have a line between every pair of cells; colour boards
    // usually only have box lines. Weak cell lines alone settle it; middling
    // ones need the numbers to look unconvincing too.
    // Plenty of confident upright numbers: a number board, even with faint lines.
    if (sure >= Math.max(5, found * 0.6)) return false;
    var ds = V.detectSize(V.profiles(warped), warped.width);
    var lines = Math.max(ds.scores[4], ds.scores[6], ds.scores[9], ds.scores[16]);
    if (lines < 0.1) return true;
    return lines < 0.3 && sure < Math.max(3, found * 0.5);
  }

  var api = { readPhoto: readPhoto, fitOf: fitOf, classifyAll: classifyAll, turnCorners: turnCorners, guessTurns: guessTurns, WARP: WARP };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SudokuPipeline = api;
})(this);
