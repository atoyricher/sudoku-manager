/* Sudoku board checking: what is wrong with a (possibly corrupted) board?
 *
 * Plain ES5 so it runs on old iPads and Fire tablets. Works in the browser
 * (window.SudokuLogic) and in Node (require) for tests.
 *
 * A board is { n, br, bc, cells } where cells is an array of n*n numbers,
 * 0 for empty, row-major. br x bc is the box shape (3x3 for 9x9, 2x3 for 6x6,
 * 2x2 for 4x4).
 *
 * "Impossible" means more than "two of the same number in a row": a board can
 * have no duplicates and still have no way to finish. So the main answer is
 * the smallest set of magnets to take off so the rest can still be finished.
 */
(function (root) {
  'use strict';

  var BOX_SHAPES = { 4: [2, 2], 6: [2, 3], 8: [2, 4], 9: [3, 3], 12: [3, 4], 16: [4, 4] };

  function geometry(n, br, bc) {
    var key = n + 'x' + br + 'x' + bc;
    if (geometry.cache[key]) return geometry.cache[key];
    var units = [], i, j, r, c;
    for (r = 0; r < n; r++) {
      var row = [];
      for (c = 0; c < n; c++) row.push(r * n + c);
      units.push(row);
    }
    for (c = 0; c < n; c++) {
      var col = [];
      for (r = 0; r < n; r++) col.push(r * n + c);
      units.push(col);
    }
    for (r = 0; r < n; r += br) {
      for (c = 0; c < n; c += bc) {
        var box = [];
        for (i = 0; i < br; i++) for (j = 0; j < bc; j++) box.push((r + i) * n + c + j);
        units.push(box);
      }
    }
    var peers = [], cellUnits = [];
    for (i = 0; i < n * n; i++) { peers.push([]); cellUnits.push([]); }
    for (var u = 0; u < units.length; u++) {
      for (i = 0; i < n; i++) {
        var a = units[u][i];
        cellUnits[a].push(u);
        for (j = 0; j < n; j++) {
          var b = units[u][j];
          if (a !== b && peers[a].indexOf(b) < 0) peers[a].push(b);
        }
      }
    }
    var boxOf = [];
    for (i = 0; i < n * n; i++) {
      r = Math.floor(i / n); c = i % n;
      boxOf.push(Math.floor(r / br) * (n / bc) + Math.floor(c / bc));
    }
    var g = { n: n, br: br, bc: bc, units: units, peers: peers, cellUnits: cellUnits, boxOf: boxOf };
    geometry.cache[key] = g;
    return g;
  }
  geometry.cache = {};

  function boxShape(n) {
    var s = BOX_SHAPES[n];
    if (!s) throw new Error('Unsupported board size ' + n);
    return s;
  }

  function popcount(x) {
    var c = 0;
    while (x) { x &= x - 1; c++; }
    return c;
  }

  /* Pairs of filled cells that see each other and hold the same number. */
  function duplicatePairs(g, cells) {
    var pairs = [], seen = {};
    for (var u = 0; u < g.units.length; u++) {
      var unit = g.units[u];
      for (var i = 0; i < unit.length; i++) {
        var a = unit[i];
        if (!cells[a]) continue;
        for (var j = i + 1; j < unit.length; j++) {
          var b = unit[j];
          if (cells[b] === cells[a]) {
            var key = a < b ? a + ',' + b : b + ',' + a;
            if (!seen[key]) { seen[key] = true; pairs.push([a, b]); }
          }
        }
      }
    }
    return pairs;
  }

  /* Count solutions (stopping at `limit`), returning the first one found.
   * Bitmask search, always branching on the cell with fewest options. */
  function solve(g, cells, limit, maxNodes) {
    var n = g.n, N = n * n, full = (1 << n) - 1;
    var grid = cells.slice();
    var rows = [], cols = [], boxes = [], k;
    for (k = 0; k < n; k++) { rows.push(0); cols.push(0); boxes.push(0); }
    for (k = 0; k < N; k++) {
      var v = grid[k];
      if (!v) continue;
      var bit = 1 << (v - 1), r = (k / n) | 0, c = k % n, b = g.boxOf[k];
      if ((rows[r] | cols[c] | boxes[b]) & bit) return { count: 0, solution: null, complete: true };
      rows[r] |= bit; cols[c] |= bit; boxes[b] |= bit;
    }
    var count = 0, first = null, nodes = 0, aborted = false;
    limit = limit || 1;
    maxNodes = maxNodes || 2000000;

    function search() {
      if (++nodes > maxNodes) { aborted = true; return true; }
      var best = -1, bestMask = 0, bestCount = 99;
      for (var i = 0; i < N; i++) {
        if (grid[i]) continue;
        var m = full & ~(rows[(i / n) | 0] | cols[i % n] | boxes[g.boxOf[i]]);
        var pc = popcount(m);
        if (pc < bestCount) {
          best = i; bestMask = m; bestCount = pc;
          if (pc <= 1) break;
        }
      }
      if (best < 0) {
        count++;
        if (!first) first = grid.slice();
        return count >= limit;
      }
      if (bestCount === 0) return false;
      var r = (best / n) | 0, c = best % n, b = g.boxOf[best];
      var m2 = bestMask;
      while (m2) {
        var bit = m2 & -m2;
        m2 &= m2 - 1;
        var v = 1;
        while ((1 << (v - 1)) !== bit) v++;
        grid[best] = v;
        rows[r] |= bit; cols[c] |= bit; boxes[b] |= bit;
        var stop = search();
        rows[r] &= ~bit; cols[c] &= ~bit; boxes[b] &= ~bit;
        grid[best] = 0;
        if (stop) return true;
      }
      return false;
    }
    search();
    return { count: count, solution: first, complete: !aborted };
  }

  /* Cells one of which must come off for the board to have any hope: a pair
   * of duplicates, the filled neighbours of an empty cell with no options left,
   * or the cells blocking a number from every spot in a row/column/box.
   * Returns null when there is no simple reason (the board may still be stuck
   * for a deeper reason; the caller checks with the solver). */
  function obstruction(g, cells) {
    var n = g.n, N = n * n, full = (1 << n) - 1, i, j;
    var pairs = duplicatePairs(g, cells);
    if (pairs.length) return pairs[0];

    var masks = [];
    var smallest = null;
    for (i = 0; i < N; i++) {
      if (cells[i]) { masks.push(0); continue; }
      var used = 0, p = g.peers[i];
      for (j = 0; j < p.length; j++) if (cells[p[j]]) used |= 1 << (cells[p[j]] - 1);
      var m = full & ~used;
      masks.push(m);
      if (m === 0) {
        var blockers = [];
        for (j = 0; j < p.length; j++) if (cells[p[j]]) blockers.push(p[j]);
        if (!smallest || blockers.length < smallest.length) smallest = blockers;
      }
    }
    if (smallest) return smallest;

    for (var u = 0; u < g.units.length; u++) {
      var unit = g.units[u];
      var present = 0, possible = 0;
      for (i = 0; i < n; i++) {
        var a = unit[i];
        if (cells[a]) present |= 1 << (cells[a] - 1);
        else possible |= masks[a];
      }
      var missing = full & ~present & ~possible;
      if (!missing) continue;
      var v = 1;
      while (!(missing & (1 << (v - 1)))) v++;
      // Number v fits nowhere in this unit. Taking off any filled cell of the
      // unit frees a spot; taking off a v that blocks an empty spot does too.
      var set = [];
      for (i = 0; i < n; i++) {
        a = unit[i];
        if (cells[a]) { set.push(a); continue; }
        var pp = g.peers[a];
        for (j = 0; j < pp.length; j++) {
          if (cells[pp[j]] === v && set.indexOf(pp[j]) < 0) set.push(pp[j]);
        }
      }
      return set;
    }
    return null;
  }

  /* Smallest sets of filled cells whose removal leaves a board that can be
   * finished. pinned[i] true means cell i is trusted and never removed.
   * Returns { size, sets, complete }. */
  function minimalRemovals(g, cells, opts) {
    opts = opts || {};
    var pinned = opts.pinned || [];
    var maxK = opts.maxK == null ? 16 : opts.maxK;
    var maxSets = opts.maxSets || 40;
    var deadline = Date.now() + (opts.timeMs || 4000);
    var N = g.n * g.n;
    var found, seen, timedOut = false;

    function filledUnpinned(cur) {
      var out = [];
      for (var i = 0; i < N; i++) if (cur[i] && !pinned[i]) out.push(i);
      return out;
    }

    function dfs(cur, removed, budget) {
      if (found.length >= maxSets) return;
      if (Date.now() > deadline) { timedOut = true; return; }
      var key = removed.slice().sort(function (a, b) { return a - b; }).join(',');
      if (seen[key]) return;
      seen[key] = true;

      var obs = obstruction(g, cur);
      if (!obs) {
        var res = solve(g, cur, 1, 200000);
        if (res.count > 0 || !res.complete) {
          found.push(removed.slice().sort(function (a, b) { return a - b; }));
          return;
        }
        obs = filledUnpinned(cur); // stuck for a deeper reason: try anything
      }
      if (budget === 0) return;
      for (var i = 0; i < obs.length; i++) {
        var c = obs[i];
        if (pinned[c] || !cur[c]) continue;
        var v = cur[c];
        cur[c] = 0;
        removed.push(c);
        dfs(cur, removed, budget - 1);
        removed.pop();
        cur[c] = v;
        if (found.length >= maxSets || timedOut) return;
      }
    }

    for (var k = 0; k <= maxK; k++) {
      found = []; seen = {};
      dfs(cells.slice(), [], k);
      if (found.length) {
        return { size: k, sets: found, complete: !timedOut && found.length < maxSets };
      }
      if (timedOut) break;
    }
    return { size: -1, sets: [], complete: false };
  }

  /* Like minimalRemovals, but take off as few starting pieces as possible
   * first, and only then as few pieces overall.
   *
   * The fewest starting pieces that must go is decided by the starting
   * pieces alone: any set of them that can be finished stays finishable
   * once every other piece is off. So: (1) find the smallest removals among
   * the starting pieces by themselves; (2) for each such choice, keep the
   * remaining starting pieces fixed and find the fewest other pieces to
   * take off. */
  function protectedRemovals(g, cells, original, opts) {
    var N = g.n * g.n, i, j, k;
    var pinned = opts.pinned || [];
    var start = [], any = false;
    for (i = 0; i < N; i++) {
      start.push(original[i] && cells[i] ? cells[i] : 0);
      if (start[i]) any = true;
    }
    if (!any) return null;
    var half = (opts.timeMs || 4000) / 2;
    var a = minimalRemovals(g, start, { pinned: pinned, maxK: opts.maxK, maxSets: 10, timeMs: half });
    if (a.size < 0) return null;
    var best = Infinity, sets = [], complete = a.complete, deadline = Date.now() + half;
    for (i = 0; i < a.sets.length; i++) {
      var cur = cells.slice(), keep = pinned.slice();
      for (j = 0; j < N; j++) if (start[j]) keep[j] = true;
      for (j = 0; j < a.sets[i].length; j++) { cur[a.sets[i][j]] = 0; keep[a.sets[i][j]] = false; }
      var left = Math.max(200, deadline - Date.now());
      var b = minimalRemovals(g, cur, { pinned: keep, maxK: opts.maxK, maxSets: opts.maxSets || 40, timeMs: left });
      if (b.size < 0) { complete = false; continue; }
      if (!b.complete) complete = false;
      var total = a.sets[i].length + b.size;
      if (total < best) { best = total; sets = []; }
      if (total === best) {
        for (k = 0; k < b.sets.length; k++) {
          sets.push(a.sets[i].concat(b.sets[k]).sort(function (p, q) { return p - q; }));
        }
      }
    }
    if (!sets.length) return null;
    return { size: best, sets: sets, complete: complete, startRemoved: a.size };
  }

  /* Full report on a board.
   *   pinned[i]   - trusted cells, never suggested for removal
   *   original[i] - cells believed to be the puzzle's starting numbers (e.g.
   *                 by magnet colour); used to break ties, because
   *                 starting magnets get moved too.
   *   protectOriginal - take off as few `original` cells as possible first,
   *                 even if that means taking off more pieces in total. */
  function analyze(board, opts) {
    opts = opts || {};
    var n = board.n;
    var shape = board.br ? [board.br, board.bc] : boxShape(n);
    var g = geometry(n, shape[0], shape[1]);
    var cells = board.cells;
    var N = n * n, i, j;
    var original = opts.original || [];

    var pairs = duplicatePairs(g, cells);
    var dup = [];
    for (i = 0; i < N; i++) dup.push(false);
    for (i = 0; i < pairs.length; i++) { dup[pairs[i][0]] = true; dup[pairs[i][1]] = true; }

    // By the answer (D48): when the starting pieces lead to exactly one
    // answer, every other piece that differs from it is wrong: mark them all,
    // never a starting piece. Fast, so it can run on every tap. Starting
    // pieces that can't all be right are reported (probably a misread), not
    // removed. Only when the starting pieces allow several answers is the
    // slow search needed; opts.fastOnly then returns { pending: true }.
    if (opts.byAnswer) {
      var start = [], anyStart = false;
      for (i = 0; i < N; i++) { start.push(original[i] && cells[i] ? cells[i] : 0); if (start[i]) anyStart = true; }
      if (anyStart) {
        var startPairs = duplicatePairs(g, start), bad = null, sres = null;
        if (startPairs.length) {
          bad = [];
          for (i = 0; i < startPairs.length; i++) for (j = 0; j < 2; j++) if (bad.indexOf(startPairs[i][j]) < 0) bad.push(startPairs[i][j]);
        } else {
          sres = solve(g, start, 2, 300000);
          if (sres.count === 0 && sres.complete) {
            bad = obstruction(g, start);
            if (!bad) {
              // No simple reason: the fewest starting pieces to take off, briefly.
              // Any of them could be the misread one, so all are reported.
              var few = minimalRemovals(g, start, { maxK: 3, maxSets: 12, timeMs: 300 });
              bad = [];
              for (i = 0; i < few.sets.length; i++) for (j = 0; j < few.sets[i].length; j++) if (bad.indexOf(few.sets[i][j]) < 0) bad.push(few.sets[i][j]);
            }
          }
        }
        var base = { n: n, br: shape[0], bc: shape[1], duplicates: dup, duplicatePairs: pairs };
        if (bad) {
          base.startProblem = bad; base.ok = false; base.solved = false;
          base.removalSize = -1; base.removalSets = []; base.suggested = []; base.share = [];
          return base;
        }
        if (sres.count === 1) {
          var wrongs = [], emptyN = 0;
          for (i = 0; i < N; i++) {
            if (!cells[i]) emptyN++;
            else if (!start[i] && cells[i] !== sres.solution[i]) wrongs.push(i);
          }
          base.byAnswer = true; base.answer = sres.solution;
          base.removalSize = wrongs.length; base.removalSets = [wrongs]; base.removalComplete = true;
          base.suggested = wrongs; base.share = []; base.startRemoved = 0;
          base.ok = wrongs.length === 0; base.solved = base.ok && emptyN === 0;
          return base;
        }
        if (opts.fastOnly) { base.pending = true; base.removalSize = -1; base.removalSets = []; base.suggested = []; base.share = []; return base; }
        opts.protectOriginal = true;
      }
    }

    var rem = opts.protectOriginal ? protectedRemovals(g, cells, original, opts) : null;
    if (!rem || rem.size < 0) rem = minimalRemovals(g, cells, opts);

    // Pick one suggestion: prefer taking off kid-placed magnets over
    // starting ones, then cells that are in duplicate pairs.
    var suggested = null, bestCost = Infinity;
    for (i = 0; i < rem.sets.length; i++) {
      var cost = 0;
      for (j = 0; j < rem.sets[i].length; j++) {
        var c = rem.sets[i][j];
        cost += (original[c] ? 10 : 0) + (dup[c] ? 0 : 1);
      }
      if (cost < bestCost) { bestCost = cost; suggested = rem.sets[i]; }
    }

    // How often each cell shows up across the alternative minimal sets.
    var share = [];
    for (i = 0; i < N; i++) share.push(0);
    for (i = 0; i < rem.sets.length; i++) {
      for (j = 0; j < rem.sets[i].length; j++) share[rem.sets[i][j]] += 1 / rem.sets.length;
    }

    var filled = 0, empty = 0;
    for (i = 0; i < N; i++) { if (cells[i]) filled++; else empty++; }

    var report = {
      n: n, br: shape[0], bc: shape[1],
      filled: filled, empty: empty,
      duplicates: dup,
      duplicatePairs: pairs,
      removalSize: rem.size,
      removalSets: rem.sets,
      removalComplete: rem.complete,
      suggested: suggested || [],
      share: share,
      startRemoved: rem.startRemoved,
      ok: rem.size === 0,
      solved: rem.size === 0 && empty === 0
    };

    // If we know which cells are the starting puzzle, check the rest against
    // the puzzle's answer: catches wrong numbers that don't clash *yet*.
    if (opts.original && opts.checkAgainstOriginal) {
      var start = [];
      for (i = 0; i < N; i++) start.push(original[i] ? cells[i] : 0);
      var sres = solve(g, start, 2);
      report.originalSolutions = sres.count;
      if (sres.count === 1) {
        var wrong = [];
        for (i = 0; i < N; i++) {
          if (cells[i] && !original[i] && cells[i] !== sres.solution[i]) wrong.push(i);
        }
        report.wrongVsAnswer = wrong;
        report.answer = sres.solution;
      }
    }
    return report;
  }

  /* Can the puzzle be finished just by "only one number fits here" and
   * "this number only fits one place in this row/column/box"? That's the
   * kind of solving kids can do; harder puzzles need more. */
  function solvableBySingles(g, cells) {
    var n = g.n, N = n * n, full = (1 << n) - 1, grid = cells.slice(), i, u, v;
    function cand(i) {
      var m = full, p = g.peers[i];
      for (var k = 0; k < p.length; k++) if (grid[p[k]]) m &= ~(1 << (grid[p[k]] - 1));
      return m;
    }
    var progress = true;
    while (progress) {
      progress = false;
      var left = 0;
      for (i = 0; i < N; i++) {
        if (grid[i]) continue;
        var m = cand(i);
        if (!m) return false;
        if (!(m & (m - 1))) { v = 1; while ((1 << (v - 1)) !== m) v++; grid[i] = v; progress = true; } else left++;
      }
      if (!left) return true;
      for (u = 0; u < g.units.length; u++) {
        var unit = g.units[u];
        for (v = 1; v <= n; v++) {
          var where = -1, count = 0, bit = 1 << (v - 1), placed = false;
          for (var k = 0; k < n; k++) {
            var c = unit[k];
            if (grid[c] === v) { placed = true; break; }
            if (!grid[c] && (cand(c) & bit)) { count++; where = c; }
          }
          if (!placed && count === 1) { grid[where] = v; progress = true; }
        }
      }
    }
    for (i = 0; i < N; i++) if (!grid[i]) return false;
    return true;
  }

  function shuffle(a, rand) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* A random finished board: a valid pattern with its numbers, rows within
   * bands, bands, columns within stacks and stacks all shuffled. */
  function randomSolution(n, br, bc, rand) {
    var digits = shuffle(range(n), rand), rows = [], cols = [], i;
    shuffle(range(n / br), rand).forEach(function (band) {
      shuffle(range(br), rand).forEach(function (k) { rows.push(band * br + k); });
    });
    shuffle(range(n / bc), rand).forEach(function (stack) {
      shuffle(range(bc), rand).forEach(function (k) { cols.push(stack * bc + k); });
    });
    var out = [];
    for (i = 0; i < n * n; i++) {
      var r = rows[Math.floor(i / n)], c = cols[i % n];
      out.push(digits[(bc * (r % br) + Math.floor(r / br) + c) % n] + 1);
    }
    return out;
  }
  function range(k) { var a = []; for (var i = 0; i < k; i++) a.push(i); return a; }

  // Difficulty 1-5: how much of the board starts filled in, and whether it
  // must be solvable by singles alone. 0 = take away as many as possible.
  var LEVELS = [
    { fill: 0.58, singles: true },
    { fill: 0.50, singles: true },
    { fill: 0.42, singles: true },
    { fill: 0, singles: true },
    { fill: 0, singles: false }
  ];

  /* A new puzzle with exactly one answer. Returns {n, br, bc, cells, solution}.
   * The hardest level also needs more than singles to finish, when the
   * board is big enough for that (a few tries). */
  function generate(n, level, rand) {
    rand = rand || Math.random;
    var shape = boxShape(n), br = shape[0], bc = shape[1], g = geometry(n, br, bc);
    var L = LEVELS[Math.max(1, Math.min(LEVELS.length, level || 3)) - 1];
    var p;
    for (var attempt = 0; attempt < 6; attempt++) {
      var solution = randomSolution(n, br, bc, rand), cells = solution.slice();
      var target = Math.round(L.fill * n * n), filled = n * n;
      shuffle(range(n * n), rand).forEach(function (i) {
        if (filled <= target) return;
        var v = cells[i];
        cells[i] = 0;
        var ok = L.singles ? solvableBySingles(g, cells) : solve(g, cells, 2).count === 1;
        if (ok) filled--; else cells[i] = v;
      });
      p = { n: n, br: br, bc: bc, cells: cells, solution: solution, level: level };
      if (L.singles || !solvableBySingles(g, cells)) break;
    }
    return p;
  }

  /* A hint for Play (D43): {cell, value} for one square that isn't right
   * yet. Numbers that don't match the answer are ignored, so the hint can be
   * worked out from the right ones: an empty square with one option left,
   * then a number with one place left in a row, column or box, then any
   * empty square, then a wrong one. null when the board is already right. */
  function hint(g, cells, solution) {
    var n = g.n, N = n * n, full = (1 << n) - 1, i, k, u, v;
    var right = [], open = [], wrong = [];
    for (i = 0; i < N; i++) {
      right.push(cells[i] === solution[i] ? cells[i] : 0);
      if (!cells[i]) open.push(i); else if (cells[i] !== solution[i]) wrong.push(i);
    }
    if (!open.length && !wrong.length) return null;
    function cand(i) {
      var m = full, p = g.peers[i];
      for (var k = 0; k < p.length; k++) if (right[p[k]]) m &= ~(1 << (right[p[k]] - 1));
      return m;
    }
    for (k = 0; k < open.length; k++) {
      var m = cand(open[k]);
      if (m && !(m & (m - 1))) return { cell: open[k], value: solution[open[k]] };
    }
    for (u = 0; u < g.units.length; u++) {
      var unit = g.units[u];
      for (v = 1; v <= n; v++) {
        var where = -1, count = 0, placed = false;
        for (k = 0; k < unit.length; k++) {
          if (right[unit[k]] === v) { placed = true; break; }
          if (!cells[unit[k]] && (cand(unit[k]) & (1 << (v - 1)))) { where = unit[k]; count++; }
        }
        if (!placed && count === 1 && solution[where] === v) return { cell: where, value: v };
      }
    }
    i = open.length ? open[0] : wrong[0];
    return { cell: i, value: solution[i] };
  }

  var api = {
    LEVELS: LEVELS,
    hint: hint,
    generate: generate,
    solvableBySingles: solvableBySingles,
    BOX_SHAPES: BOX_SHAPES,
    boxShape: boxShape,
    geometry: geometry,
    duplicatePairs: duplicatePairs,
    solve: solve,
    obstruction: obstruction,
    minimalRemovals: minimalRemovals,
    analyze: analyze
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SudokuLogic = api;
})(this);
