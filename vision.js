/* Finding a Sudoku grid in a photo and cutting out the numbers.
 *
 * Plain ES5 with typed arrays, no libraries, so it runs on old iPads and
 * Fire tablets. Works on {data, width, height} RGBA images (canvas ImageData
 * or the same shape built in Node for tests).
 *
 * Steps: grayscale -> local (adaptive) threshold -> biggest grid-like blob ->
 * its four corners -> straighten (perspective warp) -> find the grid lines ->
 * guess the size (4, 6 or 9) -> one small picture of each cell's number.
 */
(function (root) {
  'use strict';

  var FEAT = 24;      // feature image is FEAT x FEAT
  var FIT = 20;       // the number is scaled to fit in FIT x FIT

  function gray(img) {
    var d = img.data, n = img.width * img.height, g = new Uint8Array(n);
    for (var i = 0, j = 0; i < n; i++, j += 4) {
      g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    }
    return g;
  }

  /* Shrink an image so its long side is at most `max` (box filter). */
  function downscale(img, max) {
    var w = img.width, h = img.height;
    var f = Math.max(w, h) / max;
    if (f <= 1) return { data: img.data, width: w, height: h, scale: 1 };
    var W = Math.round(w / f), H = Math.round(h / f);
    var out = new Uint8ClampedArray(W * H * 4), d = img.data;
    for (var y = 0; y < H; y++) {
      var sy0 = Math.floor(y * f), sy1 = Math.min(h, Math.max(sy0 + 1, Math.floor((y + 1) * f)));
      for (var x = 0; x < W; x++) {
        var sx0 = Math.floor(x * f), sx1 = Math.min(w, Math.max(sx0 + 1, Math.floor((x + 1) * f)));
        var r = 0, gg = 0, b = 0, c = 0;
        for (var yy = sy0; yy < sy1; yy += 1) {
          for (var xx = sx0; xx < sx1; xx += 1) {
            var k = (yy * w + xx) * 4;
            r += d[k]; gg += d[k + 1]; b += d[k + 2]; c++;
          }
        }
        var o = (y * W + x) * 4;
        out[o] = r / c; out[o + 1] = gg / c; out[o + 2] = b / c; out[o + 3] = 255;
      }
    }
    return { data: out, width: W, height: H, scale: f };
  }

  /* Dark-on-light threshold against the local average. 1 = dark. */
  function adaptiveThreshold(g, w, h, win, offset) {
    var iw = w + 1, integ = new Float64Array(iw * (h + 1)), x, y;
    for (y = 0; y < h; y++) {
      var rowSum = 0;
      for (x = 0; x < w; x++) {
        rowSum += g[y * w + x];
        integ[(y + 1) * iw + x + 1] = integ[y * iw + x + 1] + rowSum;
      }
    }
    var r = win >> 1, out = new Uint8Array(w * h);
    for (y = 0; y < h; y++) {
      var y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (x = 0; x < w; x++) {
        var x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        var s = integ[y1 * iw + x1] - integ[y0 * iw + x1] - integ[y1 * iw + x0] + integ[y0 * iw + x0];
        var mean = s / ((x1 - x0) * (y1 - y0));
        out[y * w + x] = g[y * w + x] < mean - Math.max(offset, mean * 0.07) ? 1 : 0;
      }
    }
    return out;
  }

  /* 8-connected components of a 0/1 mask. */
  function components(mask, w, h) {
    var labels = new Int32Array(w * h), parent = [0], next = 1, x, y, i;
    function find(a) { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; }
    function union(a, b) { a = find(a); b = find(b); if (a !== b) parent[a < b ? b : a] = a < b ? a : b; }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        if (!mask[i]) continue;
        var l = 0, nb;
        if (x > 0 && (nb = labels[i - 1])) l = nb;
        if (y > 0) {
          if (x > 0 && (nb = labels[i - w - 1])) { if (l) union(l, nb); else l = nb; }
          if ((nb = labels[i - w])) { if (l) union(l, nb); else l = nb; }
          if (x < w - 1 && (nb = labels[i - w + 1])) { if (l) union(l, nb); else l = nb; }
        }
        if (!l) { l = next++; parent.push(l); }
        labels[i] = l;
      }
    }
    var remap = new Int32Array(next), comps = [], count = 0;
    for (i = 1; i < next; i++) {
      var root = find(i);
      if (!remap[root]) {
        remap[root] = ++count;
        comps.push({ id: count, n: 0, minx: w, miny: h, maxx: -1, maxy: -1, sx: 0, sy: 0 });
      }
      remap[i] = remap[root];
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        if (!labels[i]) continue;
        var id = remap[labels[i]];
        labels[i] = id;
        var c = comps[id - 1];
        c.n++; c.sx += x; c.sy += y;
        if (x < c.minx) c.minx = x; if (x > c.maxx) c.maxx = x;
        if (y < c.miny) c.miny = y; if (y > c.maxy) c.maxy = y;
      }
    }
    return { labels: labels, comps: comps };
  }

  /* How many separate line crossings a scan through the blob meets. */
  function crossings(labels, w, id, x0, y0, dx, dy, steps) {
    var runs = 0, inside = false, gap = 0;
    for (var s = 0; s < steps; s++) {
      var x = x0 + dx * s, y = y0 + dy * s;
      var on = labels[y * w + x] === id;
      if (on) { if (!inside && gap >= 2) runs++; if (!inside && runs === 0) runs = 1; inside = true; gap = 0; }
      else { inside = false; gap++; }
    }
    return runs;
  }

  function fitLine(pts) {
    // Least squares v = a*u + b, dropping outliers twice.
    var use = pts, a = 0, b = 0;
    for (var pass = 0; pass < 3; pass++) {
      var n = use.length, su = 0, sv = 0, suu = 0, suv = 0, i;
      if (n < 2) break;
      for (i = 0; i < n; i++) { su += use[i][0]; sv += use[i][1]; suu += use[i][0] * use[i][0]; suv += use[i][0] * use[i][1]; }
      var den = n * suu - su * su;
      if (Math.abs(den) < 1e-9) break;
      a = (n * suv - su * sv) / den;
      b = (sv - a * su) / n;
      var res = [];
      for (i = 0; i < pts.length; i++) res.push(Math.abs(pts[i][1] - (a * pts[i][0] + b)));
      var sorted = res.slice().sort(function (p, q) { return p - q; });
      var lim = Math.max(1.5, sorted[Math.floor(sorted.length / 2)] * 2.5);
      use = [];
      for (i = 0; i < pts.length; i++) if (res[i] <= lim) use.push(pts[i]);
    }
    return { a: a, b: b };
  }

  /* Corners of the grid blob: rough corners from extreme points, then
   * straight lines fitted to each outer edge and intersected. */
  function blobCorners(labels, w, h, c) {
    var id = c.id, x, y, i;
    var best = [null, null, null, null], score = [-Infinity, -Infinity, -Infinity, -Infinity];
    var colTop = {}, colBot = {}, rowLeft = {}, rowRight = {};
    for (y = c.miny; y <= c.maxy; y++) {
      for (x = c.minx; x <= c.maxx; x++) {
        if (labels[y * w + x] !== id) continue;
        var s = [-x - y, x - y, x + y, -x + y]; // tl, tr, br, bl
        for (i = 0; i < 4; i++) if (s[i] > score[i]) { score[i] = s[i]; best[i] = [x, y]; }
        if (colTop[x] === undefined) colTop[x] = y;
        colBot[x] = y;
        if (rowLeft[y] === undefined) rowLeft[y] = x;
        rowRight[y] = x;
      }
    }
    var tl = best[0], tr = best[1], br = best[2], bl = best[3];
    function side(from, to, table, horizontal) {
      var pts = [], a = horizontal ? from[0] : from[1], b = horizontal ? to[0] : to[1];
      var lo = Math.min(a, b), hi = Math.max(a, b), span = hi - lo;
      for (var u = Math.round(lo + span * 0.1); u <= hi - span * 0.1; u++) {
        if (table[u] !== undefined) pts.push([u, table[u]]);
      }
      return pts.length >= 5 ? fitLine(pts) : null;
    }
    var top = side(tl, tr, colTop, true), bot = side(bl, br, colBot, true);
    var left = side(tl, bl, rowLeft, false), right = side(tr, br, rowRight, false);
    if (!top || !bot || !left || !right) return [tl, tr, br, bl];
    // horizontal: y = a x + b ; vertical: x = a y + b
    function meet(hz, vt) {
      var yy = (hz.a * vt.b + hz.b) / (1 - hz.a * vt.a);
      return [vt.a * yy + vt.b, yy];
    }
    var refined = [meet(top, left), meet(top, right), meet(bot, right), meet(bot, left)];
    // Keep the refined corners only if they stay near the rough ones.
    var size = Math.max(c.maxx - c.minx, c.maxy - c.miny);
    var rough = [tl, tr, br, bl];
    for (i = 0; i < 4; i++) {
      var dx = refined[i][0] - rough[i][0], dy = refined[i][1] - rough[i][1];
      if (!(dx * dx + dy * dy < size * size * 0.01)) refined[i] = rough[i];
    }
    return refined;
  }

  /* Find the grid's four corners [tl, tr, br, bl] in image coordinates,
   * or null. */
  function findGrid(img) {
    var small = downscale(img, 700);
    var w = small.width, h = small.height;
    var g = gray(small);
    var win = Math.max(15, Math.round(Math.min(w, h) / 25)) | 1;
    var bin = adaptiveThreshold(g, w, h, win, 6);
    var cc = components(bin, w, h);
    var minSide = Math.min(w, h) * 0.2;
    var cands = cc.comps.filter(function (c) {
      var bw = c.maxx - c.minx + 1, bh = c.maxy - c.miny + 1;
      if (bw < minSide || bh < minSide) return false;
      if (Math.max(bw, bh) / Math.min(bw, bh) > 2.5) return false;
      var dens = c.n / (bw * bh);
      return dens > 0.01 && dens < 0.6;
    });
    cands.sort(function (a, b) {
      return (b.maxx - b.minx) * (b.maxy - b.miny) - (a.maxx - a.minx) * (a.maxy - a.miny);
    });
    for (var k = 0; k < Math.min(cands.length, 10); k++) {
      var c = cands[k], bw = c.maxx - c.minx + 1, bh = c.maxy - c.miny + 1;
      var hx = 0, vy = 0;
      for (var f = 0.3; f <= 0.71; f += 0.2) {
        hx = Math.max(hx, crossings(cc.labels, w, c.id, c.minx, Math.round(c.miny + f * bh), 1, 0, bw));
        vy = Math.max(vy, crossings(cc.labels, w, c.id, Math.round(c.minx + f * bw), c.miny, 0, 1, bh));
      }
      if (hx >= 4 && vy >= 4) {
        var corners = blobCorners(cc.labels, w, h, c);
        var s = small.scale;
        return corners.map(function (p) { return [(p[0] + 0.5) * s, (p[1] + 0.5) * s]; });
      }
    }
    return null;
  }

  /* Find the grid from its lines rather than its outline: for boards made of
   * separate sheets with gaps, or tangled up with things around them (the
   * after-school wall board). Keeps only long straight ink runs, finds the
   * tilt, then the set of evenly spaced lines (n+1 for n = 4, 6, 9, 16) with
   * the most ink along one direction. The first and last of those lines are
   * two sides; the other two sides join where those lines start and end.
   * Returns { corners: [tl, tr, br, bl], n } or null. */
  function findGridLines(img) {
    var small = downscale(img, 700), w = small.width, h = small.height, g = gray(small);
    var win = Math.max(15, Math.round(Math.min(w, h) / 25)) | 1;
    var bin = adaptiveThreshold(g, w, h, win, 6);
    var L = Math.round(Math.min(w, h) / 14), x, y, i, run, on;
    var hm = new Uint8Array(w * h), vm = new Uint8Array(w * h);
    for (y = 0; y < h; y++) {
      run = 0;
      for (x = 0; x <= w; x++) {
        on = x < w && bin[y * w + x];
        if (on) run++;
        else { if (run >= L) for (i = x - run; i < x; i++) hm[y * w + i] = 1; run = 0; }
      }
    }
    for (x = 0; x < w; x++) {
      run = 0;
      for (y = 0; y <= h; y++) {
        on = y < h && bin[y * w + x];
        if (on) run++;
        else { if (run >= L) for (i = y - run; i < y; i++) vm[i * w + x] = 1; run = 0; }
      }
    }
    // profile across the lines, sheared by slope t (across - t * along)
    function prof(horiz, t) {
      var len = horiz ? h : w, p = new Float32Array(len), m = horiz ? hm : vm;
      for (var yy = 0; yy < h; yy++) for (var xx = 0; xx < w; xx++) {
        if (!m[yy * w + xx]) continue;
        var u = horiz ? Math.round(yy - t * xx) : Math.round(xx - t * yy);
        if (u >= 0 && u < len) p[u]++;
      }
      return p;
    }
    function slope(horiz) {
      var bt = 0, bs = -1;
      for (var t = -0.1; t <= 0.1001; t += 0.0025) {
        var p = prof(horiz, t), s2 = 0;
        for (var k = 0; k < p.length; k++) s2 += p[k] * p[k];
        if (s2 > bs) { bs = s2; bt = t; }
      }
      return bt;
    }
    function lattice(p) {
      var len = p.length, q = new Float32Array(len), k, mx = 0, pk = [];
      for (k = 0; k < len; k++) q[k] = (k > 0 ? p[k - 1] : 0) + p[k] + (k < len - 1 ? p[k + 1] : 0);
      for (k = 4; k < len - 4; k++) if (q[k] >= q[k - 1] && q[k] > q[k + 1] && q[k] > 8) pk.push(k);
      for (k = 0; k < pk.length; k++) mx = Math.max(mx, q[pk[k]]);
      var best = null, sizes = [4, 6, 9, 16];
      for (var a = 0; a < pk.length; a++) for (var b = a + 1; b < pk.length; b++) {
        var span = pk[b] - pk[a];
        if (span < len * 0.25) continue;
        for (var z = 0; z < sizes.length; z++) {
          var n = sizes[z], sp = span / n;
          if (sp < 6) continue;
          var tol = Math.max(2, sp * 0.15), ok = 0, sum = 0, pos = [];
          for (var j = 0; j <= n; j++) {
            var at = pk[a] + j * sp, m = 0, mp = Math.round(at);
            for (var t2 = Math.floor(at - tol); t2 <= at + tol; t2++) if (t2 >= 0 && t2 < len && q[t2] > m) { m = q[t2]; mp = t2; }
            if (m > Math.max(8, 0.08 * mx)) ok++;
            sum += m; pos.push(mp);
          }
          if (ok === n + 1 && (!best || sum > best.sum)) best = { n: n, pos: pos, tol: tol, s: sp, sum: sum };
        }
      }
      return best;
    }
    var th = slope(true), tv = slope(false);
    var lh = lattice(prof(true, th)), lv = lattice(prof(false, tv));
    if (!lh && !lv) return null;
    var horiz = !lv || (lh && lh.sum > lv.sum), lat = horiz ? lh : lv, t = horiz ? th : tv, m = horiz ? hm : vm;
    // each lattice line's pixels as [along, across], its longest run with
    // gaps under 1.3 cells (magnets cover bits of it)
    var lines = [];
    for (var li = 0; li < lat.pos.length; li++) {
      var pts = [];
      for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
        if (!m[y * w + x]) continue;
        var along = horiz ? x : y, across = horiz ? y : x;
        if (Math.abs(across - t * along - lat.pos[li]) <= lat.tol) pts.push([along, across]);
      }
      pts.sort(function (p1, p2) { return p1[0] - p2[0]; });
      var bs0 = 0, be = -1, s0 = 0;
      for (i = 1; i <= pts.length; i++) {
        if (i === pts.length || pts[i][0] - pts[i - 1][0] > lat.s * 1.3) {
          if (i - 1 - s0 > be - bs0) { bs0 = s0; be = i - 1; }
          s0 = i;
        }
      }
      var chain = pts.slice(bs0, be + 1);
      if (chain.length < 5) return null;
      lines.push({ fit: fitLine(chain), lo: chain[0][0], hi: chain[chain.length - 1][0] });
    }
    // where the lines start and end, as [across, along]; ends more than a
    // quarter cell from the typical one are covered or run on into
    // something else
    function ends(useHi) {
      var e = lines.map(function (Ln) { var u = useHi ? Ln.hi : Ln.lo; return [Ln.fit.a * u + Ln.fit.b, u]; });
      var v = e.map(function (p) { return p[1]; }).sort(function (p1, p2) { return p1 - p2; }), md = v[Math.floor(v.length / 2)];
      var keep = e.filter(function (p) { return Math.abs(p[1] - md) <= lat.s * 0.25; });
      return fitLine(keep.length >= 2 ? keep : e);
    }
    var lo = ends(false), hi = ends(true);
    var acr0 = lat.pos[0], acr1 = lat.pos[lat.pos.length - 1];
    // The ends are often hidden (magnets over the last row, envelopes over
    // the bottom edge): count the cross lines we can see from the other end
    // and extend the board to n cells at their spacing (only ever outward).
    {
      var to = horiz ? tv : th, pq = prof(!horiz, to), qq = new Float32Array(pq.length);
      for (i = 0; i < pq.length; i++) qq[i] = (i > 0 ? pq[i - 1] : 0) + pq[i] + (i < pq.length - 1 ? pq[i + 1] : 0);
      var mid = (acr0 + acr1) / 2;
      // edge e (along = e.a*across + e.b) at mid, in the sheared profile's units
      var uOf = function (e) { var al = e.a * mid + e.b; return al - to * mid; };
      var walk = function (u0, dir) {
        var pos = u0, cnt = 0, sp = lat.s;
        for (var k = 1; k <= lat.n; k++) {
          var at = pos + dir * sp, bm = 0, bp = -1;
          for (var t3 = Math.round(at - sp * 0.2); t3 <= at + sp * 0.2; t3++) if (t3 >= 0 && t3 < qq.length && qq[t3] > bm) { bm = qq[t3]; bp = t3; }
          if (bm <= 8) break;
          sp = Math.abs(bp - pos); pos = bp; cnt++;
        }
        if (cnt < lat.n / 2 || cnt >= lat.n) return null;
        return u0 + dir * Math.abs(pos - u0) / cnt * lat.n;
      };
      var uLo = uOf(lo), uHi = uOf(hi);
      var eHi = walk(uLo, 1), eLo = walk(uHi, -1);
      if (eHi !== null && eHi > uHi + lat.s * 0.1) hi = { a: hi.a, b: hi.b + (eHi - uHi) };
      if (eLo !== null && eLo < uLo - lat.s * 0.1) lo = { a: lo.a, b: lo.b - (uLo - eLo) };
    }
    // across = f.a * along + f.b meets along = e.a * across + e.b
    function meet(f, e) { var al = (e.a * f.b + e.b) / (1 - e.a * f.a); return [f.a * al + f.b, al]; }
    var first = lines[0].fit, last = lines[lines.length - 1].fit;
    var c = [meet(first, lo), meet(last, lo), meet(last, hi), meet(first, hi)];
    c = c.map(function (p) { return horiz ? [p[1], p[0]] : p; });
    if (horiz) c = [c[0], c[3], c[2], c[1]];
    var sc = small.scale;
    return { corners: c.map(function (p) { return [(p[0] + 0.5) * sc, (p[1] + 0.5) * sc]; }), n: lat.n };
  }

  /* ---------------------------------------------------- grid from numbers
   * Boards whose lines are faint, broken or hidden (the after-school wall
   * board: nine separate sheets, lines mostly under magnets) still show
   * their numbers. Find marks the size of a number, keep the ones
   * `accept(feature)` reads as numbers, find the spacing and tilt between
   * them, give each a row and column, and fit the board's perspective to
   * all of them. The outermost rows and columns give the corners, and
   * their count the size, so this only answers when every edge row and
   * column has a number in it.
   * Returns { corners: [tl, tr, br, bl], n, found } or null. */
  var NG_MIN = 12;        // fewest numbers to trust
  /* opts (all optional): n: the size it must be; tol: how far off a square
   * a number may sit (0.2); minFit: share of numbers on the lattice (0.75);
   * boxes: [br, bc] to let each box (a separate sheet on a magnet board) sit
   * a little off the others; then .offsets gives each box's shift in
   * squares, row by row of boxes. */
  function findNumberGrid(img, accept, opts) {
    var small = downscale(img, 1000), w = small.width, h = small.height, g = gray(small);
    var m0 = Math.min(w, h), i, k;
    var bin = adaptiveThreshold(g, w, h, Math.max(15, Math.round(m0 / 20)) | 1, 10);
    var cc = components(bin, w, h), pts = [];
    for (i = 0; i < cc.comps.length; i++) {
      var p = cc.comps[i], bw = p.maxx - p.minx + 1, bh = p.maxy - p.miny + 1;
      if (bh < m0 / 70 || bh > m0 / 6 || bw > bh * 1.2 || p.n < bw * bh * 0.08 || p.n > bw * bh * 0.75) continue;
      var cx = (p.minx + p.maxx + 1) / 2, cy = (p.miny + p.maxy + 1) / 2, r = bh;
      if (cx - r < 0 || cy - r < 0 || cx + r > w || cy + r > h) continue;
      var cell = readCell(small, Math.round(cx - r), Math.round(cy - r), Math.round(cx + r), Math.round(cy + r));
      if (cell.empty) continue;
      // the reader's number must be this mark, not something beside it
      var b = cell.box, bx = (b[0] + b[2]) / 2, by = (b[1] + b[3]) / 2;
      if (Math.abs(bx - cx) > r * 0.25 || Math.abs(by - cy) > r * 0.25) continue;
      if (!accept(cell.feature)) continue;
      pts.push({ x: cx, y: cy, h: bh });
    }
    return gridFromPoints(pts, small, opts);
  }

  /* Magnet boards (D46): find the magnet squares themselves (solid squares
   * a bit darker than the sheets, number and all) and place the grid from
   * them, each 3x3 sheet allowed its own shift. */
  function findTileGrid(img, opts) {
    var small = downscale(img, 1000), w = small.width, h = small.height, g = gray(small);
    var m0 = Math.min(w, h), pts = [], i;
    var bin = adaptiveThreshold(g, w, h, Math.round(m0 / 5) | 1, 8);
    var cc = components(bin, w, h);
    // a magnet square is pale with a small dark number; black letters
    // (a SUDOKU heading) are mostly dark
    var hist = new Float64Array(256), x, y;
    for (i = 0; i < g.length; i += 7) hist[g[i]]++;
    var acc = 0, white = 255, tot = Math.ceil(g.length / 7);
    for (x = 255; x >= 0; x--) { acc += hist[x]; if (acc >= tot * 0.05) { white = x; break; } }
    for (i = 0; i < cc.comps.length; i++) {
      var p = cc.comps[i], bw = p.maxx - p.minx + 1, bh = p.maxy - p.miny + 1;
      if (bh < m0 / 25 || bh > m0 / 7 || bw > bh * 1.3 || bh > bw * 1.3 || p.n < bw * bh * 0.6) continue;
      var dark = 0;
      for (y = p.miny; y <= p.maxy; y++) for (x = p.minx; x <= p.maxx; x++) if (g[y * w + x] < white * 0.4) dark++;
      if (dark > bw * bh * 0.21) continue;
      pts.push({ x: (p.minx + p.maxx + 1) / 2, y: (p.miny + p.maxy + 1) / 2, h: bh, w: bw });
    }
    var o2 = {};
    for (var key in opts || {}) o2[key] = opts[key];
    o2.spacing = 1.05;
    o2.steps = true;
    return gridFromPoints(pts, small, o2);
  }

  function gridFromPoints(pts, small, opts) {
    opts = opts || {};
    var TOL = opts.tol || 0.2, MINFIT = opts.minFit || 0.75, RE = Math.max(0.3, TOL), i, k;
    if (pts.length < NG_MIN) return null;
    var pts0 = pts;
    // numbers on one board are about the same size
    var mh = median(pts.map(function (q) { return q.h; }));
    pts = pts.filter(function (q) { return q.h > mh * 0.75 && q.h < mh * 1.33; });
    if (pts.length < NG_MIN) return null;
    // tilt and spacing from each number's nearest neighbour
    var nn = [], s4 = 0, c4 = 0;
    for (i = 0; i < pts.length; i++) {
      var bd = Infinity, bv = null;
      for (k = 0; k < pts.length; k++) {
        if (k === i) continue;
        var dx = pts[k].x - pts[i].x, dy = pts[k].y - pts[i].y, dd = dx * dx + dy * dy;
        if (dd > mh * mh * 0.64 && dd < bd) { bd = dd; bv = [dx, dy]; }
      }
      if (!bv) continue;
      nn.push(Math.sqrt(bd));
      var a4 = 4 * Math.atan2(bv[1], bv[0]);
      s4 += Math.sin(a4); c4 += Math.cos(a4);
    }
    var th = Math.atan2(s4, c4) / 4, ct = Math.cos(th), st = Math.sin(th);
    var uv = pts.map(function (q) { return [q.x * ct + q.y * st, -q.x * st + q.y * ct]; });
    function phase(vals, sp) {
      var s = 0, c = 0;
      vals.forEach(function (v) { s += Math.sin(2 * Math.PI * v / sp); c += Math.cos(2 * Math.PI * v / sp); });
      return Math.atan2(s, c) / (2 * Math.PI) * sp;
    }
    function fits(sp) {
      var ok = 0, pu = phase(uv.map(function (q) { return q[0]; }), sp), pv = phase(uv.map(function (q) { return q[1]; }), sp);
      uv.forEach(function (q) {
        var fu = (q[0] - pu) / sp, fv = (q[1] - pv) / sp;
        if (Math.abs(fu - Math.round(fu)) < TOL && Math.abs(fv - Math.round(fv)) < TOL) ok++;
      });
      return { ok: ok / uv.length, pu: pu, pv: pv, sp: sp };
    }
    // The nearest neighbour is usually the next square; on a sparse board it
    // may be two or three squares away.
    var md = median(nn), lat = null;
    for (k = 1; k <= 3 && !lat && !opts.forceSteps; k++) {
      if (md / k < mh * (opts.spacing || 1.2)) break;
      var f = fits(md / k);
      if (f.ok >= MINFIT) lat = f;
    }
    var grid;
    if (lat) {
    // Across and down may differ (the camera's angle): each its own spacing.
    function axisFit(ax) {
      var vals = uv.map(function (q) { return q[ax]; }), best = null;
      for (var f = 0.85; f <= 1.151; f += 0.01) {
        var sp = lat.sp * f, ph = phase(vals, sp), ss = 0, cs = 0;
        vals.forEach(function (v) { ss += Math.sin(2 * Math.PI * v / sp); cs += Math.cos(2 * Math.PI * v / sp); });
        var ok = Math.sqrt(ss * ss + cs * cs);
        if (!best || ok > best.ok) best = { ok: ok, sp: sp, ph: ph };
      }
      return best;
    }
    var au = axisFit(0), av = axisFit(1);
    grid = uv.map(function (q) { return [Math.round((q[0] - au.ph) / au.sp), Math.round((q[1] - av.ph) / av.sp)]; });
    } else {
      // A steep angle: squares far off look much smaller, so no one spacing
      // fits. Step from square to neighbouring square instead.
      var lab = opts.steps ? labelBySteps(pts0, th) : null;
      if (!lab) return null;
      pts = lab.pts; grid = lab.grid;
    }
    var img2 = pts.map(function (q) { return [q.x, q.y]; });
    // Fit the perspective to every number, re-assign rows and columns
    // through it, and drop numbers more than 0.3 of a square off.
    var use = pts.map(function () { return true; }), H = null, off = null, org = [0, 0];
    var boxOf = function (q) {
      if (!off) return -1;
      var bu = Math.floor((q[0] - org[0]) / opts.boxes[1]), bv = Math.floor((q[1] - org[1]) / opts.boxes[0]);
      return bu < 0 || bv < 0 || bu >= nb[0] || bv >= nb[1] ? -1 : bv * nb[0] + bu;
    };
    var nb = opts.n && opts.boxes ? [opts.n / opts.boxes[1], opts.n / opts.boxes[0]] : null;
    var passes = nb ? 10 : 4;
    for (var pass = 0; pass < passes; pass++) {
      var fr = [], to = [];
      for (i = 0; i < pts.length; i++) if (use[i]) {
        var bo = off ? off[boxOf(grid[i])] || [0, 0] : [0, 0];
        fr.push([grid[i][0] + bo[0], grid[i][1] + bo[1]]); to.push(img2[i]);
      }
      if (fr.length < NG_MIN) return null;
      H = homographyLS(fr, to);
      if (!H) return null;
      var Hi = invert3(H), res = [];
      for (i = 0; i < pts.length; i++) {
        var gq = applyH(Hi, img2[i][0], img2[i][1]), b0 = off ? off[boxOf(grid[i])] || [0, 0] : [0, 0];
        var ri = [Math.round(gq[0] - b0[0]), Math.round(gq[1] - b0[1])];
        grid[i] = ri;
        res[i] = [gq[0] - ri[0], gq[1] - ri[1]];
        use[i] = Math.abs(res[i][0] - b0[0]) < RE && Math.abs(res[i][1] - b0[1]) < RE;
      }
      // Separate sheets: each box's own shift, from the numbers in it.
      if (nb && pass >= 3) {
        var su0 = span(0), sv0 = span(1);
        if (su0[1] - su0[0] + 1 !== opts.n || sv0[1] - sv0[0] + 1 !== opts.n) continue;
        org = [su0[0], sv0[0]];
        var per = [], nbox = nb[0] * nb[1];
        if (!off) off = [];
        for (k = 0; k < nbox; k++) per.push([[], []]);
        for (i = 0; i < pts.length; i++) {
          if (!use[i] && !off.length) continue;
          var bx = Math.floor((grid[i][0] - org[0]) / opts.boxes[1]), by = Math.floor((grid[i][1] - org[1]) / opts.boxes[0]);
          if (bx < 0 || by < 0 || bx >= nb[0] || by >= nb[1]) continue;
          var bb = off[by * nb[0] + bx] || [0, 0];
          if (Math.abs(res[i][0] - bb[0]) > 0.45 || Math.abs(res[i][1] - bb[1]) > 0.45) continue;
          per[by * nb[0] + bx][0].push(res[i][0]); per[by * nb[0] + bx][1].push(res[i][1]);
        }
        var mu = [0, 0], cntb = 0;
        for (k = 0; k < nbox; k++) if (per[k][0].length) { off[k] = [median(per[k][0]), median(per[k][1])]; mu[0] += off[k][0]; mu[1] += off[k][1]; cntb++; }
        else off[k] = null;
        // keep the shifts centred on the whole board, so H carries the average
        for (k = 0; k < nbox; k++) off[k] = off[k] ? [off[k][0] - mu[0] / cntb, off[k][1] - mu[1] / cntb] : [0, 0];
      }
    }
    // One spacing fitted but gave the wrong shape: try stepping instead.
    function retry() {
      if (!lat || !opts.steps) return null;
      var o3 = {};
      for (var key in opts) o3[key] = opts[key];
      o3.forceSteps = true;
      return gridFromPoints(pts0, small, o3);
    }
    // Rows and columns: the run of indices holding numbers, without strays
    // past an empty row (a number on something beside the board).
    function span(ax) {
      var cnt = {}, keys;
      for (i = 0; i < pts.length; i++) if (use[i]) cnt[grid[i][ax]] = (cnt[grid[i][ax]] || 0) + 1;
      keys = Object.keys(cnt).map(Number).sort(function (a, b2) { return a - b2; });
      var mid = keys[keys.length >> 1], lo = mid, hi = mid;
      while (cnt[lo - 1] || (cnt[lo - 2] && cnt[lo - 2] > 1)) lo -= cnt[lo - 1] ? 1 : 2;
      while (cnt[hi + 1] || (cnt[hi + 2] && cnt[hi + 2] > 1)) hi += cnt[hi + 1] ? 1 : 2;
      return [lo, hi];
    }
    var su = span(0), sv = span(1), n = su[1] - su[0] + 1;
    if (n !== sv[1] - sv[0] + 1 || [4, 6, 9, 16].indexOf(n) < 0) return retry();
    if (opts.n && n !== opts.n) return retry();
    var found = 0;
    for (i = 0; i < pts.length; i++) if (use[i] && grid[i][0] >= su[0] && grid[i][0] <= su[1] && grid[i][1] >= sv[0] && grid[i][1] <= sv[1]) found++;
    if (found < Math.max(NG_MIN, n)) return retry();
    var c = [[su[0] - 0.5, sv[0] - 0.5], [su[1] + 0.5, sv[0] - 0.5], [su[1] + 0.5, sv[1] + 0.5], [su[0] - 0.5, sv[1] + 0.5]];
    var sc = small.scale;
    return { corners: c.map(function (q) { var p2 = applyH(H, q[0], q[1]); return [(p2[0] + 0.5) * sc, (p2[1] + 0.5) * sc]; }), n: n, found: found, offsets: off };
  }

  /* Rows and columns by stepping between neighbours (2026-12-14 board: a
   * photo from below, top squares about half the size of the bottom ones).
   * Each step is measured in the size of the two squares it joins, so the
   * perspective doesn't matter. Returns the squares reached and their
   * (column, row), counted from the start square. */
  function labelBySteps(P, th) {
    var i, k, ct = Math.cos(th), st = Math.sin(th);
    // the size across the photo: a plane through the squares' heights,
    // fitted again without the squares far off it (things beside the board)
    function plane(Q) {
      var A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
      Q.forEach(function (q) {
        var r = [1, q.x, q.y];
        for (var a = 0; a < 3; a++) { b[a] += r[a] * q.h; for (var c = 0; c < 3; c++) A[a][c] += r[a] * r[c]; }
      });
      return solve3(A, b);
    }
    var pts = P, co = null;
    for (var round = 0; round < 3; round++) {
      co = plane(pts);
      if (!co) return null;
      pts = P.filter(function (q) { var e = co[0] + co[1] * q.x + co[2] * q.y; return e > 0 && q.h > e * 0.8 && q.h < e * 1.25; });
      if (pts.length < NG_MIN) return null;
    }
    // only for a real slant: the far squares clearly smaller than the near,
    // and the sizes following the slant closely
    var es = pts.map(function (q) { return co[0] + co[1] * q.x + co[2] * q.y; });
    var dev = median(pts.map(function (q, j) { return Math.abs(q.h - es[j]) / es[j]; }));
    if (Math.max.apply(null, es) < Math.min.apply(null, es) * 1.35 || dev > 0.08) return null;
    var uv = pts.map(function (q) { return [q.x * ct + q.y * st, -q.x * st + q.y * ct, q.w || q.h, q.h]; });
    function step(a, b2) {
      var sw = (uv[a][2] + uv[b2][2]) / 2, sh = (uv[a][3] + uv[b2][3]) / 2;
      return [(uv[b2][0] - uv[a][0]) / sw, (uv[b2][1] - uv[a][1]) / sh];
    }
    // the gap from one square to the next, in square sizes
    var near = [];
    for (i = 0; i < uv.length; i++) {
      var best = Infinity;
      for (k = 0; k < uv.length; k++) if (k !== i) { var d = step(i, k), dd = Math.sqrt(d[0] * d[0] + d[1] * d[1]); if (dd < best) best = dd; }
      if (best > 0.9 && best < 1.8) near.push(best);
    }
    if (near.length < NG_MIN / 2) return null;
    var R = median(near), TOLS = 0.35, edges = uv.map(function () { return []; });
    for (i = 0; i < uv.length; i++) for (k = 0; k < uv.length; k++) {
      if (k === i) continue;
      var s2 = step(i, k), du = s2[0] / R, dv = s2[1] / R, ru = Math.round(du), rv = Math.round(dv);
      if ((ru || rv) && Math.abs(ru) <= 2 && Math.abs(rv) <= 2 && Math.abs(du - ru) < TOLS && Math.abs(dv - rv) < TOLS) edges[i].push([k, ru, rv]);
    }
    var start = 0;
    for (i = 1; i < uv.length; i++) if (edges[i].length > edges[start].length) start = i;
    var grid = uv.map(function () { return null; }), queue = [start];
    grid[start] = [0, 0];
    while (queue.length) {
      var a = queue.shift();
      edges[a].forEach(function (e) {
        if (grid[e[0]]) return;
        grid[e[0]] = [grid[a][0] + e[1], grid[a][1] + e[2]];
        queue.push(e[0]);
      });
    }
    var outP = [], outG = [];
    for (i = 0; i < uv.length; i++) if (grid[i]) { outP.push(pts[i]); outG.push(grid[i]); }
    return outP.length >= NG_MIN ? { pts: outP, grid: outG } : null;
  }

  function solve3(A, b) {
    var M = A.map(function (r, i) { return r.concat([b[i]]); }), i, j, c;
    for (c = 0; c < 3; c++) {
      var p = c;
      for (i = c + 1; i < 3; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
      var t = M[c]; M[c] = M[p]; M[p] = t;
      if (Math.abs(M[c][c]) < 1e-9) return null;
      for (i = 0; i < 3; i++) if (i !== c) { var f = M[i][c] / M[c][c]; for (j = c; j < 4; j++) M[i][j] -= f * M[c][j]; }
    }
    return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
  }

  function applyH(H, u, v) {
    var z = H[6] * u + H[7] * v + H[8];
    return [(H[0] * u + H[1] * v + H[2]) / z, (H[3] * u + H[4] * v + H[5]) / z];
  }

  function invert3(m) {
    var a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g2 = m[6], h2 = m[7], k = m[8];
    var A = e * k - f * h2, B = -(d * k - f * g2), C = d * h2 - e * g2;
    var det = a * A + b * B + c * C;
    return [A / det, -(b * k - c * h2) / det, (b * f - c * e) / det,
      B / det, (a * k - c * g2) / det, -(a * f - c * d) / det,
      C / det, -(a * h2 - b * g2) / det, (a * e - b * d) / det];
  }

  /* Least-squares homography from many point pairs (normal equations). */
  function homographyLS(from, to) {
    var N = [], i, j, r;
    for (i = 0; i < 8; i++) { N.push([]); for (j = 0; j < 9; j++) N[i].push(0); }
    for (var p = 0; p < from.length; p++) {
      var u = from[p][0], v = from[p][1], x = to[p][0], y = to[p][1];
      var rows = [[u, v, 1, 0, 0, 0, -u * x, -v * x, x], [0, 0, 0, u, v, 1, -u * y, -v * y, y]];
      for (r = 0; r < 2; r++) for (i = 0; i < 8; i++) for (j = 0; j < 9; j++) N[i][j] += rows[r][i] * rows[r][j];
    }
    for (var col = 0; col < 8; col++) {
      var piv = col;
      for (i = col + 1; i < 8; i++) if (Math.abs(N[i][col]) > Math.abs(N[piv][col])) piv = i;
      var t = N[col]; N[col] = N[piv]; N[piv] = t;
      if (Math.abs(N[col][col]) < 1e-12) return null;
      for (i = 0; i < 8; i++) {
        if (i === col) continue;
        var f = N[i][col] / N[col][col];
        for (j = col; j < 9; j++) N[i][j] -= f * N[col][j];
      }
    }
    var H = [];
    for (i = 0; i < 8; i++) H.push(N[i][8] / N[i][i]);
    H.push(1);
    return H;
  }

  /* 3x3 homography mapping (u,v) in `from` to (x,y) in `to` (4 points each). */
  function homography(from, to) {
    var A = [], i;
    for (i = 0; i < 4; i++) {
      var u = from[i][0], v = from[i][1], x = to[i][0], y = to[i][1];
      A.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
      A.push([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
    }
    for (var col = 0; col < 8; col++) {
      var piv = col;
      for (i = col + 1; i < 8; i++) if (Math.abs(A[i][col]) > Math.abs(A[piv][col])) piv = i;
      var t = A[col]; A[col] = A[piv]; A[piv] = t;
      for (i = 0; i < 8; i++) {
        if (i === col) continue;
        var f = A[i][col] / A[col][col];
        for (var j = col; j < 9; j++) A[i][j] -= f * A[col][j];
      }
    }
    var h = [];
    for (i = 0; i < 8; i++) h.push(A[i][8] / A[i][i]);
    h.push(1);
    return h;
  }

  /* Straighten the board into an S x S RGBA image. */
  function warp(img, corners, S) {
    var H = homography([[0, 0], [S, 0], [S, S], [0, S]], corners);
    var out = new Uint8ClampedArray(S * S * 4), d = img.data, w = img.width, h = img.height;
    for (var v = 0; v < S; v++) {
      for (var u = 0; u < S; u++) {
        var uu = u + 0.5, vv = v + 0.5;
        var z = H[6] * uu + H[7] * vv + H[8];
        var x = (H[0] * uu + H[1] * vv + H[2]) / z - 0.5;
        var y = (H[3] * uu + H[4] * vv + H[5]) / z - 0.5;
        var o = (v * S + u) * 4;
        if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) {
          out[o] = out[o + 1] = out[o + 2] = 255; out[o + 3] = 255;
          continue;
        }
        var x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
        var k = (y0 * w + x0) * 4, k2 = k + w * 4;
        for (var ch = 0; ch < 3; ch++) {
          var top = d[k + ch] + (d[k + 4 + ch] - d[k + ch]) * fx;
          var bot = d[k2 + ch] + (d[k2 + 4 + ch] - d[k2 + ch]) * fx;
          out[o + ch] = top + (bot - top) * fy;
        }
        out[o + 3] = 255;
      }
    }
    return { data: out, width: S, height: S };
  }

  /* Dark-pixel profiles of the straightened board, rows and columns. */
  function profiles(warped, thinOnly) {
    var S = warped.width, g = gray(warped);
    var bin = adaptiveThreshold(g, S, S, (Math.round(S / 30) | 1), 8);
    var rows = new Float64Array(S), cols = new Float64Array(S);
    var d = Math.round(S / 45);
    for (var y = 0; y < S; y++) {
      for (var x = 0; x < S; x++) {
        var i = y * S + x;
        if (!bin[i]) continue;
        if (!thinOnly) { rows[y]++; cols[x]++; continue; }
        if (!(y >= d && bin[i - d * S]) && !(y + d < S && bin[i + d * S])) rows[y]++;
        if (!(x >= d && bin[i - d]) && !(x + d < S && bin[i + d])) cols[x]++;
      }
    }
    for (var i = 0; i < S; i++) { rows[i] /= S; cols[i] /= S; }
    return { rows: rows, cols: cols };
  }

  function peakNear(p, at, radius) {
    var S = p.length, best = -1, bestPos = Math.round(at);
    for (var i = Math.max(0, Math.round(at - radius)); i <= Math.min(S - 1, Math.round(at + radius)); i++) {
      // a line is a few pixels thick: sum a small window
      var s = p[i] + (i > 0 ? p[i - 1] : 0) + (i < S - 1 ? p[i + 1] : 0);
      if (s > best) { best = s; bestPos = i; }
    }
    return { pos: bestPos, strength: best / 3 };
  }

  function median(a) {
    var s = a.slice().sort(function (p, q) { return p - q; });
    return s.length ? s[Math.floor(s.length / 2)] : 0;
  }

  /* Ink in a line near `at`: profile summed across it, minus the
   * background level just beside it. */
  function lineMass(p, at, S) {
    var pk = peakNear(p, at, S * 0.02).pos, r = Math.max(2, Math.round(S * 0.012));
    var side = [];
    for (var i = pk - 3 * r; i <= pk + 3 * r; i++) {
      if (i >= 0 && i < p.length && Math.abs(i - pk) > r) side.push(p[i]);
    }
    var base = median(side), m = 0;
    for (i = pk - r; i <= pk + r; i++) if (i >= 0 && i < p.length) m += Math.max(0, p[i] - base);
    return m;
  }

  /* Guess the board size from where the grid lines are. */
  function detectSize(prof, S) {
    var sizes = [4, 6, 9, 16], scores = {}, best = 9, bestScore = -Infinity;
    var base = median(Array.prototype.slice.call(prof.rows).concat(Array.prototype.slice.call(prof.cols)));
    for (var k = 0; k < sizes.length; k++) {
      var n = sizes[k], st = [];
      for (var i = 1; i < n; i++) {
        st.push(peakNear(prof.rows, i * S / n, S * 0.012).strength - base);
        st.push(peakNear(prof.cols, i * S / n, S * 0.012).strength - base);
      }
      // The weaker lines decide: every expected line must really be there.
      st.sort(function (a, b) { return a - b; });
      var score = st[Math.floor(st.length * 0.25)];
      scores[n] = score;
      if (score > bestScore * 1.15 || (score > bestScore * 0.85 && n > best)) {
        if (score > bestScore) bestScore = score;
        best = n;
      }
    }
    // A 16x16 board's box lines are a 4x4 grid, usually drawn thicker than
    // its other lines, so 4x4 can win above. It's 16x16 if the lines that
    // only 16x16 has (not on the 4x4 grid) are clearly there too.
    if (best === 4) {
      var thin = [];
      for (i = 1; i < 16; i++) {
        if (i % 4 === 0) continue;
        thin.push(peakNear(prof.rows, i * S / 16, S * 0.012).strength - base);
        thin.push(peakNear(prof.cols, i * S / 16, S * 0.012).strength - base);
      }
      thin.sort(function (a, b) { return a - b; });
      var thinScore = thin[Math.floor(thin.length * 0.25)];
      scores.thin16 = thinScore;
      // Real 4x4 boards scored up to 0.054 here, 16x16 ones mostly far more.
      if (thinScore > THIN16) best = 16;
    }
    var shape = [3, 3];
    if (best === 4) shape = [2, 2];
    if (best === 16) shape = [4, 4];
    if (best === 6) {
      // 2x3 boxes have thick horizontal lines at 1/3, 2/3 and a thick
      // vertical one at 1/2; 3x2 the other way round. Compare how much ink
      // each line has (thickness), not just how dark its middle is.
      var hT = (lineMass(prof.rows, S / 3, S) + lineMass(prof.rows, 2 * S / 3, S)) / 2;
      var hH = lineMass(prof.rows, S / 2, S);
      var vT = (lineMass(prof.cols, S / 3, S) + lineMass(prof.cols, 2 * S / 3, S)) / 2;
      var vH = lineMass(prof.cols, S / 2, S);
      var tall = (hH - hT) + (vT - vH); // > 0 means 3 rows x 2 cols boxes
      shape = tall > 0.25 * Math.max(hT, hH, vT, vH) ? [3, 2] : [2, 3];
    }
    return { n: best, br: shape[0], bc: shape[1], scores: scores };
  }

  /* Positions of the n+1 grid lines along one axis. */
  function linePositions(p, n, plain) {
    if (!plain) return linePositionsDP(p, n);
    var S = p.length, cell = S / n, pos = [];
    if (plain === 'even') { for (var e = 0; e <= n; e++) pos.push(Math.round(e * cell)); return pos; }
    for (var i = 0; i <= n; i++) {
      var at = i * cell;
      var pk = peakNear(p, Math.min(S - 1, Math.max(0, at)), cell * 0.18);
      pos.push(pk.strength > 0.15 ? pk.pos : Math.round(at));
    }
    // keep it monotonic and sane
    for (i = 1; i <= n; i++) {
      if (pos[i] - pos[i - 1] < cell * 0.6 || pos[i] - pos[i - 1] > cell * 1.4) pos[i] = Math.round(pos[i - 1] + cell);
    }
    return pos;
  }

  /* All n+1 lines at once: the strongest lines with each gap between 0.8
   * and 1.2 cells, a little pulled toward even spacing, so gaps between
   * separate sheets don't add up and magnet edges don't win. */
  function minusInf(S) { var a = new Float64Array(S); for (var k = 0; k < S; k++) a[k] = -Infinity; return a; }

  function linePositionsDP(p, n) {
    var S = p.length, cell = S / n, lo = Math.floor(cell * 0.8), hi = Math.ceil(cell * 1.2);
    var LAM = 0.5, edge = Math.round(cell * 0.15);
    var st = new Float64Array(S);
    for (var x = 0; x < S; x++) st[x] = (p[x] + (x > 0 ? p[x - 1] : 0) + (x < S - 1 ? p[x + 1] : 0)) / 3;
    var score = [], from = [], i, a, b;
    score.push(minusInf(S)); from.push(new Int32Array(S));
    for (x = 0; x <= edge; x++) score[0][x] = st[x];
    for (i = 1; i <= n; i++) {
      var sc = minusInf(S), fr = new Int32Array(S);
      for (b = 0; b < S; b++) {
        if (i === n && b < S - 1 - edge) continue;
        for (a = Math.max(0, b - hi); a <= b - lo; a++) {
          if (score[i - 1][a] === -Infinity) continue;
          var g = (b - a - cell) / cell, v = score[i - 1][a] + st[b] - LAM * g * g * 25;
          if (v > sc[b]) { sc[b] = v; fr[b] = a; }
        }
      }
      score.push(sc); from.push(fr);
    }
    var best = S - 1;
    for (b = S - 1 - edge; b < S; b++) if (score[n][b] > score[n][best]) best = b;
    if (score[n][best] === -Infinity) { var ev = []; for (i = 0; i <= n; i++) ev.push(Math.round(i * cell)); return ev; }
    var pos = [best];
    for (i = n; i > 0; i--) { best = from[i][best]; pos.unshift(best); }
    return pos;
  }

  /* Otsu threshold of a histogram; returns {t, eta, lowMean, highMean}. */
  function otsu(hist, total) {
    var sum = 0, i;
    for (i = 0; i < 256; i++) sum += i * hist[i];
    var sumB = 0, wB = 0, best = -1, t = 127, mean = sum / total, varT = 0;
    for (i = 0; i < 256; i++) varT += hist[i] * (i - mean) * (i - mean);
    varT /= total;
    var bestLo = 0, bestHi = 0;
    for (i = 0; i < 256; i++) {
      wB += hist[i];
      if (!wB) continue;
      var wF = total - wB;
      if (!wF) break;
      sumB += i * hist[i];
      var mB = sumB / wB, mF = (sum - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF) / (total * total);
      if (between > best) { best = between; t = i; bestLo = mB; bestHi = mF; }
    }
    return { t: t, eta: varT > 0 ? best / varT : 0, lowMean: bestLo, highMean: bestHi };
  }

  /* Read one cell of the straightened board. Returns
   *   { empty: true }  or
   *   { empty: false, feature: Float32Array(FEAT*FEAT), ink: [r,g,b], paper: [r,g,b], box: [x0,y0,x1,y1] } */
  function readCell(warped, x0, y0, x1, y1) {
    var S = warped.width, d = warped.data;
    var cw = x1 - x0, ch = y1 - y0;
    var inset = 0.1;
    var ax = Math.round(x0 + cw * inset), ay = Math.round(y0 + ch * inset);
    var bx = Math.round(x1 - cw * inset), by = Math.round(y1 - ch * inset);
    var w = bx - ax, h = by - ay, n = w * h, x, y, i, c;
    if (w < 6 || h < 6) return { empty: true };

    // Pick the colour channel where the number stands out most.
    var chans = [];
    for (c = 0; c < 4; c++) chans.push(new Uint8Array(n));
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var k = ((ay + y) * S + ax + x) * 4, j = y * w + x;
        chans[0][j] = d[k]; chans[1][j] = d[k + 1]; chans[2][j] = d[k + 2];
        chans[3][j] = (d[k] * 77 + d[k + 1] * 150 + d[k + 2] * 29) >> 8;
      }
    }
    // Split the cell into ink and background. Try the whole cell first; if
    // that only separates a coloured square from the board around it (the
    // number merges into the square), split again inside the square alone.
    var region = null, mask = null, cc = null, main = null, p, attempt, joined = null;
    for (attempt = 0; attempt < 2 && !main; attempt++) {
      var best = null, bestCh = 0, total = 0;
      for (c = 0; c < 4; c++) {
        var hist = new Float64Array(256);
        total = 0;
        for (i = 0; i < n; i++) if (!region || region[i]) { hist[chans[c][i]]++; total++; }
        if (total < n * 0.2) break;
        var o = otsu(hist, total);
        o.contrast = o.highMean - o.lowMean;
        o.score = o.eta * o.contrast;
        if (!best || o.score > best.score) { best = o; bestCh = c; }
      }
      if (!best || best.contrast < 28 || best.eta < 0.45) break;

      // Ink is whichever side of the threshold is the minority.
      var ch0 = chans[bestCh], dark = 0;
      for (i = 0; i < n; i++) if ((!region || region[i]) && ch0[i] <= best.t) dark++;
      var inkIsDark = dark <= total - dark;
      mask = new Uint8Array(n);
      for (i = 0; i < n; i++) mask[i] = (!region || region[i]) && (ch0[i] <= best.t) === inkIsDark ? 1 : 0;

      cc = components(mask, w, h);
      // How much of each blob lies in a band along the square's edge.
      var edge = {}, bx0 = w * 0.12, bx1 = w * 0.88, by0 = h * 0.12, by1 = h * 0.88;
      for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
        var lb = cc.labels[y * w + x];
        if (lb && (x < bx0 || x > bx1 || y < by0 || y > by1)) edge[lb] = (edge[lb] || 0) + 1;
      }
      // The number: biggest blob near the middle that isn't a magnet edge or
      // a grid line (those run along the border).
      var shorts = [];
      for (i = 0; i < cc.comps.length; i++) {
        p = cc.comps[i];
        var pw = p.maxx - p.minx + 1, ph = p.maxy - p.miny + 1;
        if (p.n < n * 0.01) continue;
        // Grid lines and magnet edges lie along the border. Handwriting may
        // run over the edge of the square, but most of its ink is inside.
        var touches = (p.minx === 0) + (p.miny === 0) + (p.maxx === w - 1) + (p.maxy === h - 1);
        // Only strong ink gets this leeway: faint blobs over the edge are
        // screen stripes or shadows (contrast 30-38 on the owner's photos;
        // pen 59-91).
        var alongEdge = (edge[p.id] || 0) > p.n * 0.5 || best.contrast < 50;
        if ((pw > w * 0.92 || ph > h * 0.95 || touches >= 2) && alongEdge) continue;
        if (pw > w * 0.92 && ph > h * 0.95) continue;
        // a line straight across the middle (top to bottom or side to side)
        if (p.miny === 0 && p.maxy === h - 1 && pw < w * 0.12) continue;
        if (p.minx === 0 && p.maxx === w - 1 && ph < h * 0.12) continue;
        var cx = p.sx / p.n, cy = p.sy / p.n;
        if (Math.abs(cx - w / 2) > w * 0.3 || Math.abs(cy - h / 2) > h * 0.3) continue;
        if (ph < h * 0.25) { shorts.push(p); continue; }
        if (!main || p.n > main.n) main = p;
      }
      // A glare streak across the number cuts it into pieces too short to
      // count alone (real board, 2026-12-10 and -14, D59): pieces stacked in
      // the middle that together are as tall as a number are taken as one.
      if (!main && shorts.length >= 2) {
        var ux0 = w, uy0 = h, ux1 = 0, uy1 = 0, un = 0, usx = 0, usy = 0;
        for (i = 0; i < shorts.length; i++) {
          p = shorts[i];
          ux0 = Math.min(ux0, p.minx); uy0 = Math.min(uy0, p.miny); ux1 = Math.max(ux1, p.maxx); uy1 = Math.max(uy1, p.maxy);
          un += p.n; usx += p.sx; usy += p.sy;
        }
        if (uy1 - uy0 + 1 >= h * 0.3 && ux1 - ux0 + 1 <= w * 0.7 && uy1 - uy0 + 1 <= h * 0.8 &&
            Math.abs(usx / un - w / 2) <= w * 0.25 && Math.abs(usy / un - h / 2) <= h * 0.25) {
          shorts.sort(function (a, b) { return b.n - a.n; });
          main = shorts[0]; joined = shorts.slice(1);
        }
      }
      if (!main && !region) {
        // The square: the side of the split that most of the middle is on.
        var inner = 0, cnt = 0;
        for (y = Math.floor(h * 0.3); y < h * 0.7; y++) for (x = Math.floor(w * 0.3); x < w * 0.7; x++) {
          cnt++; if (mask[y * w + x]) inner++;
        }
        var squareIsMask = inner > cnt / 2;
        region = new Uint8Array(n);
        for (i = 0; i < n; i++) region[i] = (mask[i] === 1) === squareIsMask ? 1 : 0;
      }
    }
    if (!main) return { empty: true };

    // Add nearby pieces (a broken stroke) that sit within the number's box.
    var keep = {}, mx0 = main.minx, my0 = main.miny, mx1 = main.maxx, my1 = main.maxy;
    keep[main.id] = true;
    var padX = (main.maxx - main.minx) * 0.25, padY = (main.maxy - main.miny) * 0.15;
    for (i = 0; i < cc.comps.length; i++) {
      p = cc.comps[i];
      if (p === main || p.n < main.n * 0.04) continue;
      var inside = p.minx >= main.minx - padX && p.maxx <= main.maxx + padX &&
          p.miny >= main.miny - padY && p.maxy <= main.maxy + padY;
      // A stroke cut off by glare: straight under (or over) the number and
      // starting close to it, it may reach twice as far.
      var tail = p.minx >= main.minx && p.maxx <= main.maxx &&
          ((p.miny <= main.maxy + padY && p.miny > main.maxy && p.maxy <= main.maxy + 2 * padY) ||
           (p.maxy >= main.miny - padY && p.maxy < main.miny && p.miny >= main.miny - 2 * padY));
      if (inside || tail) {
        keep[p.id] = true;
        mx0 = Math.min(mx0, p.minx); my0 = Math.min(my0, p.miny);
        mx1 = Math.max(mx1, p.maxx); my1 = Math.max(my1, p.maxy);
      }
    }

    for (i = 0; joined && i < joined.length; i++) {
      p = joined[i]; keep[p.id] = true;
      mx0 = Math.min(mx0, p.minx); my0 = Math.min(my0, p.miny);
      mx1 = Math.max(mx1, p.maxx); my1 = Math.max(my1, p.maxy);
    }

    // Scale into FIT x FIT keeping its shape, centred in FEAT x FEAT,
    // averaging 4x4 samples per output pixel.
    var bw = mx1 - mx0 + 1, bh = my1 - my0 + 1;
    var scale = FIT / Math.max(bw, bh);
    var offX = (FEAT - bw * scale) / 2, offY = (FEAT - bh * scale) / 2;
    var feat = new Float32Array(FEAT * FEAT);
    var SS = 4;
    for (var oy = 0; oy < FEAT; oy++) {
      for (var ox = 0; ox < FEAT; ox++) {
        var acc = 0;
        for (var sy = 0; sy < SS; sy++) {
          var srcY = Math.floor(my0 + (oy + (sy + 0.5) / SS - offY) / scale);
          if (srcY < my0 || srcY > my1) continue;
          for (var sx = 0; sx < SS; sx++) {
            var srcX = Math.floor(mx0 + (ox + (sx + 0.5) / SS - offX) / scale);
            if (srcX < mx0 || srcX > mx1) continue;
            if (keep[cc.labels[srcY * w + srcX]]) acc++;
          }
        }
        feat[oy * FEAT + ox] = acc / (SS * SS);
      }
    }

    // Average colours of the ink and of the paper around it.
    // The paper close around the number counts on its own: a magnet's
    // colour, without the white board or a bag over its corner.
    var ink = [0, 0, 0], paper = [0, 0, 0], near = [0, 0, 0], ni = 0, np = 0, nn2 = 0;
    var nx0 = mx0 - (mx1 - mx0) * 0.35, nx1 = mx1 + (mx1 - mx0) * 0.35, ny0 = my0 - (my1 - my0) * 0.15, ny1 = my1 + (my1 - my0) * 0.15;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        k = ((ay + y) * S + ax + x) * 4;
        var lab = cc.labels[y * w + x];
        if (lab && keep[lab]) { ink[0] += d[k]; ink[1] += d[k + 1]; ink[2] += d[k + 2]; ni++; }
        else if (!mask[y * w + x]) {
          paper[0] += d[k]; paper[1] += d[k + 1]; paper[2] += d[k + 2]; np++;
          if (x >= nx0 && x <= nx1 && y >= ny0 && y <= ny1) { near[0] += d[k]; near[1] += d[k + 1]; near[2] += d[k + 2]; nn2++; }
        }
      }
    }
    if (nn2 >= 20) { paper = near; np = nn2; }
    for (c = 0; c < 3; c++) { ink[c] /= Math.max(1, ni); paper[c] /= Math.max(1, np); }
    return {
      empty: false, feature: feat, ink: ink, paper: paper,
      box: [ax + mx0, ay + my0, ax + mx1 + 1, ay + my1 + 1]
    };
  }

  /* Whole pipeline on a straightened board. size: 'auto' or 4/6/9. */
  /* ---------------------------------------------------------- bent pages
   * A folded newspaper or a curled page can't be flattened by one
   * straightening. So follow the real grid lines: in each of STRIPS strips
   * across the board, find the best set of n+1 lines (gaps 0.6-1.5 of a
   * cell), join them into a mesh, and flatten each square on its own. */
  var STRIPS = 9;
  // Flatten only when the plain grid check is this weak. On the owner's
  // photos, flat boards that read well scored 0.21 or more; a folded
  // newspaper 0.06-0.10; 0.15 hurt some generated boards.
  var WEAK_GRID = 0.12;
  // 16x16 rather than 4x4 when the lines only 16x16 has score above this
  // (generated 4x4 boards: at most 0.054; 16x16: mostly 0.08 to 0.7).
  var THIN16 = 0.07;

  function stripProfiles(warped) {
    var S = warped.width, g = gray(warped);
    var bin = adaptiveThreshold(g, S, S, (Math.round(S / 30) | 1), 8);
    var rows = [], cols = [], k, x, y, w = S / STRIPS;
    for (k = 0; k < STRIPS; k++) { rows.push(new Float64Array(S)); cols.push(new Float64Array(S)); }
    for (y = 0; y < S; y++) {
      var ky = Math.min(STRIPS - 1, Math.floor(y / w));
      for (x = 0; x < S; x++) {
        if (!bin[y * S + x]) continue;
        rows[Math.min(STRIPS - 1, Math.floor(x / w))][y]++;
        cols[ky][x]++;
      }
    }
    for (k = 0; k < STRIPS; k++) for (y = 0; y < S; y++) { rows[k][y] /= w; cols[k][y] /= w; }
    return { rows: rows, cols: cols };
  }

  /* Best n+1 line positions along one strip's profile. */
  function traceStrip(p, n) {
    var S = p.length, cell = S / n, i, y, g;
    var gmin = Math.round(cell * 0.6), gmax = Math.round(cell * 1.5), edge = Math.round(cell * 0.35);
    var s = new Float64Array(S);
    for (y = 0; y < S; y++) s[y] = (p[y] + (y > 0 ? p[y - 1] : 0) + (y < S - 1 ? p[y + 1] : 0)) / 3;
    var pen = [];
    for (g = 0; g <= gmax; g++) { var lr = g ? Math.log(g / cell) : 0; pen.push(0.15 * lr * lr); }
    var NEG = -1e9, prev = new Float64Array(S), cur, back = [];
    for (y = 0; y < S; y++) prev[y] = y <= edge ? s[y] : NEG;
    for (i = 1; i <= n; i++) {
      cur = new Float64Array(S);
      var bk = new Int32Array(S);
      for (y = 0; y < S; y++) {
        var best = NEG, arg = -1;
        for (g = gmin; g <= gmax && g <= y; g++) {
          var v = prev[y - g] - pen[g];
          if (v > best) { best = v; arg = y - g; }
        }
        cur[y] = best > NEG / 2 ? best + s[y] : NEG;
        bk[y] = arg;
      }
      back.push(bk);
      prev = cur;
    }
    var end = -1, bestEnd = NEG;
    for (y = S - 1 - edge; y < S; y++) if (prev[y] > bestEnd) { bestEnd = prev[y]; end = y; }
    if (end < 0) return null;
    var pos = [end];
    for (i = n - 1; i >= 0; i--) pos.unshift(back[i][pos[0]]);
    // Strongest mark inside each square, away from its lines: a real grid
    // line there means the size is too small.
    var inner = [];
    for (i = 0; i < n; i++) {
      var gap = pos[i + 1] - pos[i], mx = 0;
      for (y = Math.round(pos[i] + gap * 0.2); y <= Math.round(pos[i + 1] - gap * 0.2); y++) if (s[y] > mx) mx = s[y];
      inner.push(mx);
    }
    var base = median(Array.prototype.slice.call(p));
    return { pos: pos, str: pos.map(function (q) { return s[q]; }), inner: inner.map(function (v) { return v - base; }), base: base };
  }

  function traceAll(sp, n) {
    var H = [], Vv = [], st = [], inner = [], k, i;
    for (i = 0; i <= n; i++) { H.push([]); Vv.push([]); }
    for (k = 0; k < STRIPS; k++) {
      var a = traceStrip(sp.rows[k], n), b = traceStrip(sp.cols[k], n);
      if (!a || !b) return null;
      for (i = 0; i <= n; i++) { H[i].push(a.pos[i]); Vv[i].push(b.pos[i]); }
      for (i = 1; i < n; i++) { st.push(a.str[i] - a.base); st.push(b.str[i] - b.base); }
      inner = inner.concat(a.inner, b.inner);
    }
    st.sort(function (x, y) { return x - y; });
    inner.sort(function (x, y) { return x - y; });
    // One strip fooled by a number: median with its neighbours.
    function smooth(L) {
      return L.map(function (v, k2) {
        if (k2 === 0 || k2 === L.length - 1) return v;
        return median([L[k2 - 1], v, L[k2 + 1]]);
      });
    }
    return { n: n, H: H.map(smooth), V: Vv.map(smooth), score: st[Math.floor(st.length * 0.25)] - inner[Math.floor(inner.length * 0.75)] };
  }

  /* Value of a traced line at position t along it (linear between strip
   * centres, extended past the ends). */
  function lineAt(vals, t, S) {
    var w = S / STRIPS, f = t / w - 0.5, k = Math.max(0, Math.min(STRIPS - 2, Math.floor(f)));
    return vals[k] + (vals[k + 1] - vals[k]) * (f - k);
  }

  function rectify(warped, m) {
    var S = warped.width, n = m.n, c = S / n, i, j, it;
    var P = [];
    for (i = 0; i <= n; i++) {
      P.push([]);
      for (j = 0; j <= n; j++) {
        var x = j * c, y = i * c;
        for (it = 0; it < 4; it++) { y = lineAt(m.H[i], x, S); x = lineAt(m.V[j], y, S); }
        P[i].push([x, y]);
      }
    }
    var out = new Uint8ClampedArray(S * S * 4), d = warped.data;
    for (i = 0; i < n; i++) {
      for (j = 0; j < n; j++) {
        var Hm = homography([[0, 0], [c, 0], [c, c], [0, c]], [P[i][j], P[i][j + 1], P[i + 1][j + 1], P[i + 1][j]]);
        var v0 = Math.round(i * c), v1 = Math.round((i + 1) * c), u0 = Math.round(j * c), u1 = Math.round((j + 1) * c);
        for (var v = v0; v < v1; v++) {
          for (var u = u0; u < u1; u++) {
            var uu = u + 0.5 - j * c, vv = v + 0.5 - i * c;
            var z = Hm[6] * uu + Hm[7] * vv + Hm[8];
            var sx = (Hm[0] * uu + Hm[1] * vv + Hm[2]) / z - 0.5, sy = (Hm[3] * uu + Hm[4] * vv + Hm[5]) / z - 0.5;
            var o = (v * S + u) * 4;
            out[o + 3] = 255;
            if (sx < 0 || sy < 0 || sx >= S - 1 || sy >= S - 1) { out[o] = out[o + 1] = out[o + 2] = 255; continue; }
            var x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, q = (y0 * S + x0) * 4, q2 = q + S * 4;
            for (var ch = 0; ch < 3; ch++) {
              var top = d[q + ch] + (d[q + 4 + ch] - d[q + ch]) * fx;
              var bot = d[q2 + ch] + (d[q2 + 4 + ch] - d[q2 + ch]) * fx;
              out[o + ch] = top + (bot - top) * fy;
            }
          }
        }
      }
    }
    return { data: out, width: S, height: S };
  }

  /* Size from the traced lines (larger size wins near-ties, as in
   * detectSize), and the board flattened square by square. */
  function flattenBoard(warped, size) {
    var sp = stripProfiles(warped), sizes = size ? [size] : [4, 6, 9, 16], best = null, scores = {};
    for (var k = 0; k < sizes.length; k++) {
      var m = traceAll(sp, sizes[k]);
      if (!m) continue;
      scores[sizes[k]] = m.score;
      if (!best || m.score > best.score * 1.15 || (m.score > best.score * 0.85 && m.n > best.n)) {
        if (best && m.score < best.score) m.score = best.score;
        best = m;
      }
    }
    if (!best) return null;
    return { n: best.n, image: rectify(warped, best), scores: scores };
  }

  /* offsets: optional shift of each box in squares ([dx, dy], boxes row by
   * row), for magnet boards whose sheets sit out of line (findNumberGrid). */
  function readBoard(warped, size, flatten, plainLines, offsets) {
    var forced = size && size !== 'auto' ? +size : 0;
    var S = warped.width;
    var prof = profiles(warped);
    var plain = detectSize(prof, S);
    var info;
    // A weak grid may be a bent page: follow the real lines instead.
    var flat = flatten !== false && plain.scores[forced || plain.n] < WEAK_GRID ? flattenBoard(warped, forced || (plain.n === 16 ? 16 : 0)) : null;
    if (flat) {
      warped = flat.image;
      prof = profiles(warped);
      plain = detectSize(prof, S);
    }
    if (forced || flat) {
      var n = forced || flat.n, shape = n === 4 ? [2, 2] : n === 6 ? [2, 3] : n === 16 ? [4, 4] : [3, 3];
      info = { n: n, br: shape[0], bc: shape[1], scores: flat ? flat.scores : plain.scores };
      if (n === 6 && plain.n === 6) { info.br = plain.br; info.bc = plain.bc; }
    } else {
      info = plain;
    }
    // cell lines from thin strokes only, so magnet bodies don't count as lines
    var lp = plainLines ? prof : profiles(warped, true);
    var ys = linePositions(lp.rows, info.n, offsets ? 'even' : plainLines), xs = linePositions(lp.cols, info.n, offsets ? 'even' : plainLines);
    var cells = [], q = S / info.n;
    for (var r = 0; r < info.n; r++) {
      for (var c = 0; c < info.n; c++) {
        var o = offsets ? offsets[Math.floor(r / info.br) * (info.n / info.bc) + Math.floor(c / info.bc)] || [0, 0] : [0, 0];
        var dx = Math.round(o[0] * q), dy = Math.round(o[1] * q);
        var x0 = Math.max(0, xs[c] + dx), y0 = Math.max(0, ys[r] + dy), x1 = Math.min(S, xs[c + 1] + dx), y1 = Math.min(S, ys[r + 1] + dy);
        var cell = readCell(warped, x0, y0, x1, y1);
        if (!cell.empty) tiltedReads(cell, warped, x0, y0, x1, y1);
        cell.rect = [x0, y0, x1, y1];
        cells.push(cell);
      }
    }
    return { n: info.n, br: info.br, bc: info.bc, xs: xs, ys: ys, cells: cells, scores: info.scores, image: warped };
  }

  /* A magnet turned well off straight (2026-12-14: a 4 turned about 45
   * degrees read as 7): read it again turned upright. Which way is up isn't
   * known, so both nearest turns are kept (cell.alts) for the reader to
   * choose the surer one. */
  var TILT_MIN = 20;
  function tiltedReads(cell, img, x0, y0, x1, y1) {
    var t = tileAngle(img, x0, y0, x1, y1);
    if (!t || Math.abs(t.angle) < TILT_MIN || t.fill < 0.6) return;
    var a = t.angle, other = a > 0 ? a - 90 : a + 90, alts = [];
    [a, other].forEach(function (deg) {
      var rc = readCell(rotateCrop(img, x0, y0, x1, y1, deg), 0, 0, x1 - x0, y1 - y0);
      if (!rc.empty) alts.push(rc.feature);
    });
    if (alts.length) { cell.alts = alts; cell.tilt = a; }
  }

  /* The angle of the magnet square in a cell (-45..45 degrees): the turn
   * whose bounding box around the square's outline is smallest. fill: how
   * much of that box the square fills. null when there's no square. */
  function tileAngle(img, x0, y0, x1, y1) {
    var W = img.width, d = img.data, cw = x1 - x0, ch = y1 - y0, n = cw * ch, i, x, y, e;
    if (cw < 10 || ch < 10) return null;
    var lum = new Float32Array(n);
    for (y = 0; y < ch; y++) for (x = 0; x < cw; x++) {
      var k = ((y0 + y) * W + x0 + x) * 4;
      lum[y * cw + x] = (d[k] * 77 + d[k + 1] * 150 + d[k + 2] * 29) >> 8;
    }
    var srt = Array.prototype.slice.call(lum).sort(function (p, q) { return p - q; }), white = srt[Math.floor(n * 0.9)];
    var m = new Uint8Array(n);
    for (i = 0; i < n; i++) m[i] = lum[i] < white * 0.82 ? 1 : 0;
    // wear away thin grid lines
    for (e = 0; e < 2; e++) {
      var m2 = new Uint8Array(n);
      for (y = 1; y < ch - 1; y++) for (x = 1; x < cw - 1; x++) {
        i = y * cw + x;
        m2[i] = m[i] && m[i - 1] && m[i + 1] && m[i - cw] && m[i + cw] ? 1 : 0;
      }
      m = m2;
    }
    var cc = components(m, cw, ch), big = null;
    for (i = 0; i < cc.comps.length; i++) if (!big || cc.comps[i].n > big.n) big = cc.comps[i];
    if (!big || big.n < n * 0.15) return null;
    var lb = cc.labels, pts = [];
    for (y = 0; y < ch; y++) for (x = 0; x < cw; x++) {
      i = y * cw + x;
      if (lb[i] !== big.id) continue;
      if (x === 0 || y === 0 || x === cw - 1 || y === ch - 1 || lb[i - 1] !== big.id || lb[i + 1] !== big.id || lb[i - cw] !== big.id || lb[i + cw] !== big.id) pts.push(x, y);
    }
    var bestA = 0, bestArea = Infinity;
    for (var deg = -45; deg < 45; deg++) {
      var r = deg * Math.PI / 180, c = Math.cos(r), s2 = Math.sin(r), u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (i = 0; i < pts.length; i += 2) {
        var u = pts[i] * c + pts[i + 1] * s2, v = -pts[i] * s2 + pts[i + 1] * c;
        if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
      }
      var area = (u1 - u0) * (v1 - v0);
      if (area < bestArea) { bestArea = area; bestA = deg; }
    }
    return { angle: bestA, fill: big.n / bestArea, area: big.n / n,
      off: Math.max(Math.abs(big.sx / big.n - cw / 2) / cw, Math.abs(big.sy / big.n - ch / 2) / ch) };
  }

  /* The cell's pixels turned deg degrees about its middle (edges repeated). */
  function rotateCrop(img, x0, y0, x1, y1, deg) {
    var W = img.width, H = img.height, d = img.data, cw = x1 - x0, ch = y1 - y0;
    var out = new Uint8ClampedArray(cw * ch * 4), r = deg * Math.PI / 180, c = Math.cos(r), s2 = Math.sin(r);
    var mx = cw / 2, my = ch / 2;
    for (var y = 0; y < ch; y++) for (var x = 0; x < cw; x++) {
      var dx = x + 0.5 - mx, dy = y + 0.5 - my;
      var sx = Math.round(x0 + mx + dx * c - dy * s2 - 0.5), sy = Math.round(y0 + my + dx * s2 + dy * c - 0.5);
      sx = Math.max(0, Math.min(W - 1, sx)); sy = Math.max(0, Math.min(H - 1, sy));
      var k = (sy * W + sx) * 4, o = (y * cw + x) * 4;
      out[o] = d[k]; out[o + 1] = d[k + 1]; out[o + 2] = d[k + 2]; out[o + 3] = 255;
    }
    return { width: cw, height: ch, data: out };
  }

  /* Split the numbers into two colour groups (e.g. purple starting numbers
   * vs blue ones) when the colours clearly differ. Returns
   *   { groups: [0/1 or -1 per cell], colors: [[r,g,b],[r,g,b]] } or null. */
  /* 2-means on points; returns {lab, cA, cB, ratio} or null. Starts from a
   * split at the median along the direction the points spread most, which
   * one odd point (glare on one square) can't hijack. */
  function twoMeans(pts) {
    var D = pts[0].length, n = pts.length, i, k;
    function dist(p, q) { var s = 0; for (var z = 0; z < D; z++) s += (p[z] - q[z]) * (p[z] - q[z]); return s; }
    var mean = [], vr = [];
    for (k = 0; k < D; k++) { mean.push(0); vr.push(0); }
    for (i = 0; i < n; i++) for (k = 0; k < D; k++) mean[k] += pts[i][k] / n;
    for (i = 0; i < n; i++) for (k = 0; k < D; k++) vr[k] += (pts[i][k] - mean[k]) * (pts[i][k] - mean[k]);
    var ax = 0;
    for (k = 1; k < D; k++) if (vr[k] > vr[ax]) ax = k;
    var vals = pts.map(function (p) { return p[ax]; }).sort(function (x, y) { return x - y; });
    var cut = vals[n >> 1], lab = [];
    for (i = 0; i < n; i++) lab.push(pts[i][ax] >= cut ? 1 : 0);
    var cA, cB, nA, nB;
    for (var it = 0; it < 15; it++) {
      cA = []; cB = []; nA = 0; nB = 0;
      for (k = 0; k < D; k++) { cA.push(0); cB.push(0); }
      for (i = 0; i < n; i++) {
        var t = lab[i] ? cB : cA;
        for (k = 0; k < D; k++) t[k] += pts[i][k];
        if (lab[i]) nB++; else nA++;
      }
      if (!nA || !nB) return null;
      for (k = 0; k < D; k++) { cA[k] /= nA; cB[k] /= nB; }
      var changed = false;
      for (i = 0; i < n; i++) {
        var l = dist(pts[i], cA) <= dist(pts[i], cB) ? 0 : 1;
        if (l !== lab[i]) { lab[i] = l; changed = true; }
      }
      if (!changed) break;
    }
    if (nA < 2 || nB < 2) return null;
    var within = 0;
    for (i = 0; i < n; i++) within += dist(pts[i], lab[i] ? cB : cA);
    within /= n;
    var between = dist(cA, cB);
    if (between < 0.01) return null;
    return { lab: lab, ratio: between / Math.max(within, 1e-6), between: between };
  }

  var MIN_SQUARE_COLOUR = 0.15, MIN_TINT_GAP = 0.12;

  function colorGroups(cells, br, bc) {
    var idx = [], i, n = Math.round(Math.sqrt(cells.length));
    if (!br) { br = Math.floor(Math.sqrt(n)); while (n % br) br--; bc = n / br; }
    // Coloured squares (purple and blue) are strongly coloured; plain
    // white tiles with a faint tint are not, and their tint means nothing.
    function bothColoured(lab) {
      var m = [[0, 0, 0], [0, 0, 0]], c = [0, 0], k, z;
      for (k = 0; k < idx.length; k++) { for (z = 0; z < 3; z++) m[lab[k]][z] += sets.paper[k][z]; c[lab[k]]++; }
      var strong = [0, 1].every(function (g) {
        var q = 0;
        for (z = 0; z < 3; z++) q += (m[g][z] / c[g]) * (m[g][z] / c[g]);
        return Math.sqrt(q) >= MIN_SQUARE_COLOUR;
      });
      if (strong) return strong;
      // pale magnets under warm light: two clearly different tints
      var dq = 0;
      for (z = 0; z < 3; z++) dq += Math.pow(m[0][z] / c[0] - m[1][z] / c[1], 2);
      return Math.sqrt(dq) >= MIN_TINT_GAP;
    }
    // Printed puzzles often shade whole boxes: a split by square colour
    // that just follows the boxes isn't starting vs added pieces.
    function followsBoxes(lab) {
      var box = {}, k;
      for (k = 0; k < idx.length; k++) {
        var r = Math.floor(idx[k] / n), c = idx[k] % n, key = Math.floor(r / br) + ':' + Math.floor(c / bc);
        (box[key] = box[key] || [0, 0])[lab[k]]++;
      }
      var mixed = 0;
      Object.keys(box).forEach(function (key) { if (Math.min(box[key][0], box[key][1]) > 0) mixed++; });
      return mixed <= 1;
    }
    // Starting pieces may differ by ink colour, by the square's own colour
    // (e.g. purple squares), or both. Colours are taken relative to
    // brightness, so overall lighting matters less.
    var sets = { paper: [], both: [] };
    for (i = 0; i < cells.length; i++) {
      var c = cells[i];
      if (c.empty) continue;
      var s = (c.paper[0] + c.paper[1] + c.paper[2]) / 3 || 1;
      var im = (c.ink[0] + c.ink[1] + c.ink[2]) / 3 || 1;
      var pc = [(c.paper[0] - s) / s, (c.paper[1] - s) / s, (c.paper[2] - s) / s];
      var ic = [(c.ink[0] - im) / im, (c.ink[1] - im) / im, (c.ink[2] - im) / im];
      sets.paper.push(pc);
      sets.both.push(ic.concat([im / s], pc));
      idx.push(i);
    }
    if (idx.length < 4) return null;
    // Everything together first (the usual case). If noise muddies that,
    // e.g. ink colour on a photo of a screen, try the squares' own colour
    // alone: purple vs blue magnets.
    var best = twoMeans(sets.both);
    if (!best || best.ratio < 9) {
      best = twoMeans(sets.paper);
      if (best && (best.ratio < 9 || followsBoxes(best.lab) || !bothColoured(best.lab))) best = null;
    }
    if (!best) return null;
    var lab = best.lab;
    var groups = [], cols = [[0, 0, 0], [0, 0, 0]], papers = [[0, 0, 0], [0, 0, 0]], cnt = [0, 0], k2;
    for (i = 0; i < cells.length; i++) groups.push(-1);
    for (i = 0; i < idx.length; i++) {
      groups[idx[i]] = lab[i];
      var ink = cells[idx[i]].ink, paper = cells[idx[i]].paper;
      for (k2 = 0; k2 < 3; k2++) { cols[lab[i]][k2] += ink[k2]; papers[lab[i]][k2] += paper[k2]; }
      cnt[lab[i]]++;
    }
    for (k2 = 0; k2 < 3; k2++) {
      cols[0][k2] /= cnt[0]; cols[1][k2] /= cnt[1]; papers[0][k2] /= cnt[0]; papers[1][k2] /= cnt[1];
    }
    // A magnet whose number couldn't be read (glare) still has a colour:
    // the group whose squares' tint is nearest.
    function tint(c) { var m = (c[0] + c[1] + c[2]) / 3 || 1; return [c[0] / m, c[1] / m, c[2] / m]; }
    var t0 = tint(papers[0]), t1 = tint(papers[1]);
    for (i = 0; i < cells.length; i++) {
      if (!cells[i].empty || !cells[i].tileColour) continue;
      var tc = tint(cells[i].tileColour), d0 = 0, d1 = 0;
      for (k2 = 0; k2 < 3; k2++) { d0 += Math.pow(tc[k2] - t0[k2], 2); d1 += Math.pow(tc[k2] - t1[k2], 2); }
      groups[i] = d0 <= d1 ? 0 : 1;
    }
    // colors: ink of each group; papers: the squares' own colour
    return { groups: groups, colors: cols, papers: papers, separation: best.ratio };
  }

  var api = {
    FEAT: FEAT,
    gray: gray,
    downscale: downscale,
    adaptiveThreshold: adaptiveThreshold,
    components: components,
    findGrid: findGrid,
    findGridLines: findGridLines,
    findNumberGrid: findNumberGrid,
    findTileGrid: findTileGrid,
    tileAngle: tileAngle,
    homography: homography,
    warp: warp,
    profiles: profiles,
    detectSize: detectSize,
    readCell: readCell,
    readBoard: readBoard,
    blobCorners: blobCorners,
    median: median,
    colorGroups: colorGroups
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SudokuVision = api;
})(this);
