// Offline support: keeps a copy of the app on the phone so it opens with no signal.
// Files are served from this copy. To ship an update, change VERSION: the phone then
// downloads the new files in the background and uses them from the next time the app opens.
var VERSION = "pubquiz-v1";
var FILES = [
  "./", "index.html", "style.css", "questions.js", "game.js", "refresh.js", "app.js",
  "manifest.webmanifest", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(FILES); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  // Only the app's own files. Claude, Open Trivia DB and the CDN go straight to the network.
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(req).catch(function () {
        if (req.mode === "navigate") return caches.match("index.html");
        throw new Error("offline");
      });
    })
  );
});
