// Keep the app working offline: cache the app files, use the network when it's there.
var CACHE = 'sudoku-v15';
var FILES = ['./', 'index.html', 'house.css', 'app.js', 'play.js', 'logic.js', 'checker.js', 'vision.js', 'model.js', 'digits.js', 'pipeline.js', 'colors.js', 'manifest.json', 'icon-180.png'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }));
});
self.addEventListener('fetch', function (e) {
  e.respondWith(fetch(e.request).then(function (r) {
    var copy = r.clone();
    caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
    return r;
  }).catch(function () { return caches.match(e.request); }));
});
