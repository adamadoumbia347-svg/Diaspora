// Carte des sorties (/carte/) : points colorés par catégorie, filtres ville, catégorie et gratuité.
(function () {
  var el = document.getElementById('map');
  if (!el || !window.L) return;
  var COLORS = { concerts: '#ff3d6e', sport: '#16a34a', cinema: '#7c3aed', spectacles: '#e11d48', festivals: '#ffb020', expositions: '#0ea5e9', soirees: '#9333ea', gastronomie: '#f97316', conferences: '#475569' };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var map = L.map(el, { scrollWheelZoom: false });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  map.on('focus', function () { map.scrollWheelZoom.enable(); });
  var layer = L.layerGroup().addTo(map);
  var cities = JSON.parse(el.getAttribute('data-cities') || '{}');
  var params = new URLSearchParams(location.search);
  var first = document.querySelector('[data-city]');
  var city = cities[params.get('ville')] ? params.get('ville') : first && first.getAttribute('data-city');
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
      var m = L.circleMarker([e.a, e.o], { radius: 8, color: '#fff', weight: 2, fillColor: COLORS[e.k] || '#ff3d6e', fillOpacity: 0.9 });
      m.bindPopup('<p class="map-pop-k">' + esc(e.e) + ' ' + esc(e.d) + '</p><p class="map-pop-t"><a href="' + esc(e.u) + '">' + esc(e.t) + '</a></p><p class="map-pop-v">' + esc(e.v) + (e.f ? ' · Gratuit' : '') + '</p>');
      m.addTo(layer);
      pts.push([e.a, e.o]);
    });
    if (fit && pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 15 });
  }
  document.querySelectorAll('[data-city]').forEach(function (b) {
    press(b, b.getAttribute('data-city') === city);
    b.addEventListener('click', function () {
      city = b.getAttribute('data-city');
      document.querySelectorAll('[data-city]').forEach(function (x) { press(x, x === b); });
      history.replaceState(null, '', '?ville=' + city);
      draw(true);
    });
  });
  document.querySelectorAll('[data-cat]').forEach(function (b) {
    b.addEventListener('click', function () { var k = b.getAttribute('data-cat'); cats[k] = !cats[k]; press(b, cats[k]); draw(false); });
  });
  var fb = document.querySelector('[data-free]');
  if (fb) fb.addEventListener('click', function () { freeOnly = !freeOnly; press(fb, freeOnly); draw(false); });
  map.setView([48.8566, 2.3522], 12);
  fetch('/assets/map.json').then(function (r) { return r.json(); }).then(function (d) { data = d; draw(true); });
})();
