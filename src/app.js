// Filtre instantané des événements sur la page d'accueil.
(function () {
  var q = document.getElementById('q');
  if (!q) return;
  var city = document.getElementById('f-city');
  var cat = document.getElementById('f-cat');
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'));
  var none = document.getElementById('no-result');
  function norm(s) {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  }
  function apply() {
    var words = norm(q.value).split('-').filter(Boolean);
    var shown = 0;
    cards.forEach(function (c) {
      var ok = (!city.value || c.dataset.city === city.value) &&
        (!cat.value || c.dataset.cat === cat.value) &&
        words.every(function (w) { return c.dataset.text.indexOf(w) !== -1; });
      c.hidden = !ok;
      if (ok) shown++;
    });
    if (none) none.hidden = shown > 0 || cards.length === 0;
  }
  [q, city, cat].forEach(function (el) { el.addEventListener('input', apply); });
})();
