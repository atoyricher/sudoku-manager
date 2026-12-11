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

  /* img: {data,width,height};
   * opts: { size: 'auto'|4|6|9, corners, autoTurn, mode: 'auto'|'numbers'|'colors', palette }
   * -> { corners, warped, board } or { error } */
  function readPhoto(img, reader, opts) {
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
  function readBoard(img, corners, warped, size, flatten, lines) {
    if (+size === 16) warped = null;
    if (!warped) warped = V.warp(img, corners, +size === 16 ? WARP16 : WARP);
    var board = V.readBoard(warped, size, flatten, lines);
    if (board.n === 16 && warped.width !== WARP16) {
      warped = V.warp(img, corners, WARP16);
      board = V.readBoard(warped, 16, flatten, lines);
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

  var api = { readPhoto: readPhoto, classifyAll: classifyAll, turnCorners: turnCorners, guessTurns: guessTurns, WARP: WARP };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SudokuPipeline = api;
})(this);
