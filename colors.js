/* Reading colour Sudoku boards (coloured balls or pegs instead of numbers).
 *
 * Each cell's middle is sampled. Cells that look like the bare board are
 * empty; the rest are grouped by colour, one group per "number". Colours are
 * compared after correcting for the light, using the bare board between the
 * holes as the white-balance reference.
 *
 * A remembered palette (from an earlier, fuller board) makes sparse boards
 * reliable: with only a few balls of some colour, grouping alone can't
 * always tell, say, dark blue from purple.
 * Plain ES5.
 */
(function (root) {
  'use strict';

  function median(a) {
    if (!a.length) return 0;
    var s = a.slice().sort(function (p, q) { return p - q; });
    return s[Math.floor(s.length / 2)];
  }

  /* Median colour of a disc. */
  function discColor(img, cx, cy, r) {
    var S = img.width, d = img.data, R = [], G = [], B = [];
    var r2 = r * r, step = Math.max(1, Math.floor(r / 6));
    for (var y = Math.max(0, Math.floor(cy - r)); y <= Math.min(img.height - 1, cy + r); y += step) {
      for (var x = Math.max(0, Math.floor(cx - r)); x <= Math.min(S - 1, cx + r); x += step) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > r2) continue;
        var k = (y * S + x) * 4;
        R.push(d[k]); G.push(d[k + 1]); B.push(d[k + 2]);
      }
    }
    return [median(R), median(G), median(B)];
  }

  /* Colour as 4 numbers that ignore overall brightness changes but keep
   * light vs dark: chromaticity (3) plus lightness relative to the board. */
  function describe(rgb, ref) {
    var r = rgb[0] / Math.max(ref[0], 1), g = rgb[1] / Math.max(ref[1], 1), b = rgb[2] / Math.max(ref[2], 1);
    var s = r + g + b || 1e-6;
    return [r / s * 3, g / s * 3, b / s * 3, Math.log(s / 3 + 0.05) * 0.8];
  }
  function dist(p, q) { var s = 0; for (var i = 0; i < p.length; i++) s += (p[i] - q[i]) * (p[i] - q[i]); return Math.sqrt(s); }

  /* Sample every cell. Returns { refs, samples:[{rgb, desc, bareDist}] }. */
  function sampleBoard(warped, n) {
    var S = warped.width, cell = S / n, i, r, c;
    // The board's own colour: points between holes (cell corners), locally,
    // so uneven light across the board is handled.
    var corner = [];
    for (r = 0; r <= n; r++) {
      corner.push([]);
      for (c = 0; c <= n; c++) {
        var x = Math.min(S - 3, Math.max(2, c * cell)), y = Math.min(S - 3, Math.max(2, r * cell));
        corner[r].push(discColor(warped, Math.round(x), Math.round(y), Math.max(2, cell * 0.06)));
      }
    }
    var samples = [];
    for (i = 0; i < n * n; i++) {
      r = Math.floor(i / n); c = i % n;
      var ref = [0, 0, 0];
      var four = [corner[r][c], corner[r][c + 1], corner[r + 1][c], corner[r + 1][c + 1]];
      for (var k = 0; k < 3; k++) ref[k] = median([four[0][k], four[1][k], four[2][k], four[3][k]]);
      var rgb = discColor(warped, Math.round((c + 0.5) * cell), Math.round((r + 0.5) * cell), cell * 0.2);
      var desc = describe(rgb, ref);
      samples.push({ rgb: rgb, ref: ref, desc: desc, bareDist: dist(desc, [1, 1, 1, Math.log(1.05) * 0.8]) });
    }
    return samples;
  }

  /* k-means on descriptors, started from far-apart points. */
  function kmeans(pts, k) {
    var centers = [pts[0].slice()], i, j;
    while (centers.length < k) {
      var far = -1, farI = 0;
      for (i = 0; i < pts.length; i++) {
        var dm = Infinity;
        for (j = 0; j < centers.length; j++) dm = Math.min(dm, dist(pts[i], centers[j]));
        if (dm > far) { far = dm; farI = i; }
      }
      centers.push(pts[farI].slice());
    }
    var lab = [];
    for (var it = 0; it < 20; it++) {
      var sums = [], cnt = [];
      for (j = 0; j < k; j++) { sums.push([0, 0, 0, 0]); cnt.push(0); }
      for (i = 0; i < pts.length; i++) {
        var best = 0, bd = Infinity;
        for (j = 0; j < k; j++) { var d = dist(pts[i], centers[j]); if (d < bd) { bd = d; best = j; } }
        lab[i] = best; cnt[best]++;
        for (var q = 0; q < 4; q++) sums[best][q] += pts[i][q];
      }
      for (j = 0; j < k; j++) if (cnt[j]) for (q = 0; q < 4; q++) centers[j][q] = sums[j][q] / cnt[j];
    }
    return { labels: lab, centers: centers };
  }

  /* Read a straightened colour board.
   * opts.palette: remembered colour descriptors (array of 4-number arrays).
   * Returns { n, br, bc, cells:[{empty, digit, rgb, confidence}], palette, colors:[rgb per digit] } */
  function readColorBoard(warped, n, opts) {
    opts = opts || {};
    var shape = n === 4 ? [2, 2] : n === 6 ? [2, 3] : [3, 3];
    var samples = sampleBoard(warped, n), i, j;

    // Empty vs filled: bare board is close to the reference colour. Find the
    // split from the data (two-group split on distance), with a floor.
    var ds = samples.map(function (s) { return s.bareDist; }).sort(function (a, b) { return a - b; });
    var cut = 0.12, bestGap = 0;
    for (i = 1; i < ds.length; i++) {
      var mid = (ds[i] + ds[i - 1]) / 2;
      if (mid < 0.08 || mid > 0.4) continue;
      var gap = ds[i] / Math.max(ds[i - 1], 0.02);
      if (gap > bestGap) { bestGap = gap; cut = mid; }
    }
    var filled = [], pts = [];
    for (i = 0; i < samples.length; i++) {
      if (samples[i].bareDist > cut) { filled.push(i); pts.push(samples[i].desc); }
    }

    var palette = opts.palette && opts.palette.length === n ? opts.palette : null;
    var labels = [], centers;
    if (palette) {
      centers = palette;
      for (i = 0; i < pts.length; i++) {
        var b = 0, bd = Infinity;
        for (j = 0; j < n; j++) { var d = dist(pts[i], palette[j]); if (d < bd) { bd = d; b = j; } }
        labels.push(b);
      }
    } else if (pts.length) {
      var km = kmeans(pts, Math.min(n, pts.length));
      labels = km.labels; centers = km.centers;
    } else centers = [];

    // Order groups so the same colours tend to get the same numbers:
    // by hue-ish angle of the chromaticity.
    var order = centers.map(function (cc, k) { return { k: k, a: Math.atan2(cc[1] - cc[2], cc[0] - (cc[1] + cc[2]) / 2) + cc[3] * 0.01 }; });
    if (!palette) order.sort(function (p, q) { return p.a - q.a; });
    var remap = [];
    for (i = 0; i < order.length; i++) remap[order[i].k] = i;

    var cells = [], colors = [];
    for (i = 0; i < order.length; i++) colors.push([0, 0, 0, 0]);
    for (i = 0; i < samples.length; i++) cells.push({ empty: true, digit: 0, rgb: samples[i].rgb, confidence: 1 });
    for (i = 0; i < filled.length; i++) {
      var dg = remap[labels[i]];
      var cl = cells[filled[i]];
      cl.empty = false; cl.digit = dg + 1;
      // confidence: how much nearer its own group than the next one
      var own = dist(pts[i], centers[labels[i]]), other = Infinity;
      for (j = 0; j < centers.length; j++) if (j !== labels[i]) other = Math.min(other, dist(pts[i], centers[j]));
      cl.confidence = other === Infinity ? 1 : Math.max(0, Math.min(1, (other - own) / (other + 1e-6) * 2));
      var cc2 = colors[dg];
      for (j = 0; j < 3; j++) cc2[j] += cl.rgb[j];
      cc2[3]++;
    }
    var outColors = colors.map(function (c) { return c[3] ? [c[0] / c[3], c[1] / c[3], c[2] / c[3]] : [128, 128, 128]; });
    var outPalette = [];
    for (i = 0; i < order.length; i++) outPalette.push(centers[order[i].k]);
    return { n: n, br: shape[0], bc: shape[1], cells: cells, colors: outColors, palette: outPalette, colorMode: true };
  }

  /* Does this straightened board look like a colour board? Fraction of cell
   * middles that are strongly coloured. */
  function looksColored(warped, n) {
    var s = sampleBoard(warped, n), strong = 0;
    for (var i = 0; i < s.length; i++) {
      var rgb = s[i].rgb, mx = Math.max(rgb[0], rgb[1], rgb[2]), mn = Math.min(rgb[0], rgb[1], rgb[2]);
      if (s[i].bareDist > 0.25 && (mx - mn) / Math.max(mx, 1) > 0.3) strong++;
    }
    return strong / s.length;
  }

  /* Grid of a wooden/plastic colour board whose engraved lines may be too
   * faint to find directly: first find the board itself (one big region of
   * the board's colour), straighten it, then look inside for the outline and
   * box lines. Returns grid corners [tl,tr,br,bl] in image coordinates. */
  function findColorGrid(img, n, br, bc) {
    var V = root.SudokuVision || require('./vision.js');
    n = n || 9; br = br || (n === 6 ? 2 : Math.round(Math.sqrt(n))); bc = bc || n / br;
    var small = V.downscale(img, 400), w = small.width, h = small.height, d = small.data, i, x, y;
    // Board colour: the most common colour in the middle of the picture.
    var R = [], G = [], B = [];
    for (y = Math.floor(h * 0.4); y < h * 0.6; y++) for (x = Math.floor(w * 0.4); x < w * 0.6; x++) {
      var k = (y * w + x) * 4; R.push(d[k]); G.push(d[k + 1]); B.push(d[k + 2]);
    }
    var ref = [V.median(R), V.median(G), V.median(B)], rs = ref[0] + ref[1] + ref[2] || 1;
    var mask = new Uint8Array(w * h);
    for (i = 0; i < w * h; i++) {
      var r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], s = r + g + b || 1;
      var cd = Math.abs(r / s - ref[0] / rs) + Math.abs(g / s - ref[1] / rs) + Math.abs(b / s - ref[2] / rs);
      var lr = s / rs;
      mask[i] = cd < 0.07 && lr > 0.45 && lr < 1.6 ? 1 : 0;
    }
    // Close small gaps (balls, holes, lines) so the board is one piece.
    var rad = Math.max(2, Math.round(Math.min(w, h) / 60));
    mask = erode(dilate(mask, w, h, rad), w, h, rad);
    var cc = V.components(mask, w, h), best = null;
    for (i = 0; i < cc.comps.length; i++) {
      var c = cc.comps[i];
      if (c.minx < w / 2 && c.maxx > w / 2 && c.miny < h / 2 && c.maxy > h / 2 && (!best || c.n > best.n)) best = c;
    }
    if (!best || best.n < w * h * 0.08) return null;
    var bq = V.blobCorners(cc.labels, w, h, best).map(function (p) { return [(p[0] + 0.5) * small.scale, (p[1] + 0.5) * small.scale]; });

    // Straighten the board and find the engraved grid inside it.
    var S = 600, warped = V.warp(img, bq, S), prof = V.profiles(warped);
    var ys = bestLines(tophat(prof.rows), n / br), xs = bestLines(tophat(prof.cols), n / bc);
    if (!ys || !xs) return null;
    var H = V.homography([[0, 0], [S, 0], [S, S], [0, S]], bq);
    function map(u, v) {
      var z = H[6] * u + H[7] * v + H[8];
      return [(H[0] * u + H[1] * v + H[2]) / z, (H[3] * u + H[4] * v + H[5]) / z];
    }
    return [map(xs[0], ys[0]), map(xs[1], ys[0]), map(xs[1], ys[1]), map(xs[0], ys[1])];
  }

  function dilate(m, w, h, r) { return morph(m, w, h, r, 1); }
  function erode(m, w, h, r) { return morph(m, w, h, r, 0); }
  function morph(m, w, h, r, want) {
    // separable square max/min filter
    var tmp = new Uint8Array(w * h), out = new Uint8Array(w * h), x, y, k;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var v = 1 - want;
      for (k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) if (m[y * w + k] === want) { v = want; break; }
      tmp[y * w + x] = v;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      v = 1 - want;
      for (k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) if (tmp[k * w + x] === want) { v = want; break; }
      out[y * w + x] = v;
    }
    return out;
  }

  /* Thin lines stand out from their surroundings; broad shadows don't. */
  function tophat(p) {
    var out = new Float64Array(p.length);
    for (var i = 0; i < p.length; i++) {
      var side = [];
      for (var k = 4; k <= 9; k++) { if (i - k >= 0) side.push(p[i - k]); if (i + k < p.length) side.push(p[i + k]); }
      side.sort(function (a, b) { return a - b; });
      out[i] = Math.max(0, p[i] - side[Math.floor(side.length / 2)]);
    }
    return out;
  }

  /* Outline [start, end] whose evenly spaced box lines (`boxes`+1 of them)
   * are strongest. The grid fills most of the board it's engraved in (the
   * picture is the board, straightened), so the outline starts in the first
   * fifth and ends in the last: a run of inner cell lines can look like evenly
   * spaced box lines too (6 cells as "3 boxes of 2"), and chose a grid two
   * thirds the board's size on IMG_6781 and on 5 of the 40 generated colour
   * boards. */
  function bestLines(t, boxes) {
    var S = t.length, best = -1, res = null;
    function at(pos) {
      var m = 0;
      for (var k = Math.max(0, Math.round(pos) - 2); k <= Math.min(S - 1, Math.round(pos) + 2); k++) m = Math.max(m, t[k]);
      return m;
    }
    for (var a = 0; a < S * 0.2; a++) {
      for (var b = Math.ceil(S * 0.8); b < S; b++) {
        var sc = 0, wk = Infinity;
        for (var j = 0; j <= boxes; j++) { var v = at(a + (b - a) * j / boxes); sc += v; wk = Math.min(wk, v); }
        sc += wk * boxes; // every line should be there
        if (sc > best) { best = sc; res = [a, b]; }
      }
    }
    return best > 0 ? res : null;
  }

  var api = { findColorGrid: findColorGrid, readColorBoard: readColorBoard, sampleBoard: sampleBoard, looksColored: looksColored };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SudokuColors = api;
})(this);
