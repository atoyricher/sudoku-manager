/* Reading which number a cell holds.
 *
 * Two parts:
 *  - a small built-in neural network (weights in model.js), trained on
 *    made-up photos of many fonts;
 *  - numbers the user has taught it: when someone corrects a cell, that
 *    cell's picture is remembered, and close matches later use the taught
 *    answer. This is how it learns the real board's own font.
 *
 * Plain ES5; works in the browser (window.SudokuDigits) and in Node.
 */
(function (root) {
  'use strict';

  function decode(b64) {
    var bin;
    if (typeof atob === 'function') bin = atob(b64);
    else bin = Buffer.from(b64, 'base64').toString('binary');
    var out = new Int8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      var v = bin.charCodeAt(i);
      out[i] = v > 127 ? v - 256 : v;
    }
    return out;
  }

  function create(model) {
    var F = model.inputs, H = model.hidden, O = model.outputs;
    var w1 = decode(model.w1), w2 = decode(model.w2), s1 = model.s1, s2 = model.s2;
    var b1 = model.b1, b2 = model.b2;
    // outputs: 1..9, then A..G as 10..16 in newer models; the last is "turned"
    var TURNED = O - 1;
    var h = new Float32Array(H);
    var taught = []; // { label, feature }

    function net(x) {
      for (var k = 0; k < H; k++) {
        var s = 0, off = k * F;
        for (var p = 0; p < F; p++) if (x[p]) s += w1[off + p] * x[p];
        s = s * s1 + b1[k];
        h[k] = s > 0 ? s : 0;
      }
      var o = [], mx = -Infinity;
      for (k = 0; k < O; k++) {
        s = 0; off = k * H;
        for (p = 0; p < H; p++) s += w2[off + p] * h[p];
        s = s * s2 + b2[k];
        o.push(s); if (s > mx) mx = s;
      }
      var sum = 0;
      for (k = 0; k < O; k++) { o[k] = Math.exp(o[k] - mx); sum += o[k]; }
      for (k = 0; k < O; k++) o[k] /= sum;
      return o;
    }

    function distance(a, b) {
      var s = 0;
      for (var i = 0; i < a.length; i++) { var d = a[i] - b[i]; s += d * d; }
      return s / a.length;
    }

    /* maxDigit: the board size (16x16 boards use 10..16 for A..G).
     * -> { digit 1..maxDigit, confidence 0..1, turned 0..1, probs, taught: bool }
     * turned: how much it looks like a number lying sideways/upside down. */
    function classify(feature, maxDigit) {
      var probs = net(feature);
      maxDigit = Math.min(maxDigit || 9, O > 10 ? 16 : 9);
      // Boards smaller than 9x9 only use 1..n.
      var best = 0, total = 0;
      for (var k = 0; k < maxDigit; k++) total += probs[k];
      for (k = 1; k < maxDigit; k++) if (probs[k] > probs[best]) best = k;
      var res = {
        digit: best + 1, confidence: probs[best] / Math.max(total, 1e-9),
        turned: O > 9 ? probs[TURNED] : 0, upright: probs[best], probs: probs, taught: false
      };

      // A close taught example wins.
      var near = null, nearD = Infinity;
      for (var i = 0; i < taught.length; i++) {
        if (taught[i].label > maxDigit) continue;
        var d = distance(feature, taught[i].feature);
        if (d < nearD) { nearD = d; near = taught[i]; }
      }
      if (near && nearD < 0.035) {
        res.digit = near.label; res.taught = true;
        res.confidence = Math.max(res.confidence, 1 - nearD / 0.035);
      }
      return res;
    }

    function teach(feature, label) {
      // Replace a near-identical example rather than piling up copies.
      for (var i = 0; i < taught.length; i++) {
        if (distance(feature, taught[i].feature) < 0.004) { taught[i].label = label; return; }
      }
      taught.push({ label: label, feature: feature });
      if (taught.length > 400) taught.shift();
    }

    /* Taught examples as a compact string for localStorage (4 bits a pixel). */
    function exportTaught() {
      var hex = '0123456789abcdef';
      return taught.map(function (t) {
        var s = t.label + ':';
        for (var i = 0; i < t.feature.length; i++) s += hex.charAt(Math.round(t.feature[i] * 15));
        return s;
      }).join(';');
    }

    function importTaught(str) {
      taught = [];
      if (!str) return;
      str.split(';').forEach(function (item) {
        var parts = item.split(':');
        if (parts.length !== 2 || parts[1].length !== F) return;
        var f = new Float32Array(F);
        for (var i = 0; i < F; i++) f[i] = parseInt(parts[1].charAt(i), 16) / 15;
        taught.push({ label: +parts[0], feature: f });
      });
    }

    return {
      classify: classify,
      teach: teach,
      exportTaught: exportTaught,
      importTaught: importTaught,
      taughtCount: function () { return taught.length; },
      forget: function () { taught = []; }
    };
  }

  var api = { create: create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SudokuDigits = api;
})(this);
