/* Background checker (D49): the slow search for what to take off runs here,
 * so taps never wait for it. Gets { id, board, opts }, sends back
 * { id, report }. */
importScripts('logic.js');
self.onmessage = function (e) {
  var m = e.data;
  self.postMessage({ id: m.id, report: self.SudokuLogic.analyze(m.board, m.opts) });
};
