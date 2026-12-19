// Carte des sorties (/carte/, /it/mappa/) : points colorés par catégorie, filtres ville, catégorie et gratuité.
(function () {
  var el = document.getElementById('map');
  if (!el || !window.L) return;
  var COLORS = { concerts: '#6b4dff', sport: '#16a34a', cinema: '#00b8f0', spectacles: '#5233f0', festivals: '#c6ff3a', expositions: '#0ea5e9', soirees: '#9333ea', gastronomie: '#f97316', conferences: '#475569' };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var map = L.map(el, { scrollWheelZoom: false });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  map.on('focus', function () { map.scrollWheelZoom.enable(); });
  var layer = L.layerGroup().addTo(map);
  var cities = JSON.parse(el.getAttribute('data-cities') || '{}');
  var param = el.getAttribute('data-param') || 'ville';
  var freeTxt = el.getAttribute('data-free-label') || 'Gratuit';
  var params = new URLSearchParams(location.search);
  var sel = document.querySelector('[data-city-select]');
  var fromUrl = cities[params.get(param)] ? params.get(param) : null;
  var city = fromUrl || (sel && sel.value);
  var cats = {};
  document.querySelectorAll('[data-cat]').forEach(function (b) { cats[b.getAttribute('data-cat')] = true; });
  var freeOnly = false;
  var data = [];

  function press(b, on) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  function draw(fit) {
    layer.clearLayers();
    var now = Date.now();
    var pts = [];
    data.forEach(function (e) {
      if (e.c !== city || !cats[e.k] || (freeOnly && !e.f) || e.n < now) return;
      var m = L.circleMarker([e.a, e.o], { radius: 8, color: '#fff', weight: 2, fillColor: COLORS[e.k] || '#6b4dff', fillOpacity: 0.9 });
      m.bindPopup('<p class="map-pop-k">' + esc(e.e) + ' ' + esc(e.d) + '</p><p class="map-pop-t"><a href="' + esc(e.u) + '">' + esc(e.t) + '</a></p><p class="map-pop-v">' + esc(e.v) + (e.f ? ' · ' + esc(freeTxt) : '') + '</p>');
      m.addTo(layer);
      pts.push([e.a, e.o]);
    });
    if (fit && pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 15 });
  }
  function pick(c, save) {
    city = c;
    if (sel) sel.value = c;
    if (save) history.replaceState(null, '', '?' + param + '=' + c);
    draw(true);
  }
  if (sel) {
    sel.value = city;
    sel.addEventListener('change', function () { pick(sel.value, true); });
  }
  document.querySelectorAll('[data-cat]').forEach(function (b) {
    b.addEventListener('click', function () { var k = b.getAttribute('data-cat'); cats[k] = !cats[k]; press(b, cats[k]); draw(false); });
  });
  var fb = document.querySelector('[data-free]');
  if (fb) fb.addEventListener('click', function () { freeOnly = !freeOnly; press(fb, freeOnly); draw(false); });
  map.setView((el.getAttribute('data-center') || '48.8566,2.3522').split(',').map(Number), 12);
  fetch(el.getAttribute('data-src') || '/assets/map.json').then(function (r) { return r.json(); }).then(function (d) {
    data = d;
    draw(true);
    if (fromUrl) return;
    // Sans ville demandée : la ville couverte la plus proche du visiteur (position approximative).
    fetch('/api/geo', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (g) {
      if (!g.lat) return;
      var mid = {};
      data.forEach(function (e) { var m = mid[e.c] || (mid[e.c] = { a: 0, o: 0, n: 0 }); m.a += e.a; m.o += e.o; m.n++; });
      var best = null, dist = 150;
      Object.keys(mid).forEach(function (c) {
        if (!cities[c]) return;
        var m = mid[c], la = m.a / m.n, lo = m.o / m.n, r = Math.PI / 180;
        var x = Math.sin((la - g.lat) * r / 2), y = Math.sin((lo - g.lon) * r / 2);
        var k = 12742 * Math.asin(Math.sqrt(x * x + Math.cos(g.lat * r) * Math.cos(la * r) * y * y));
        if (k < dist) { dist = k; best = c; }
      });
      if (best && best !== city) pick(best, false);
    }).catch(function () {});
  });
})();
