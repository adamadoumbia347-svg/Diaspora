// Entre deux mises à jour du site : retire les cartes des événements déjà terminés.
document.querySelectorAll('.card[data-until]').forEach(function (c) {
  if (+c.getAttribute('data-until') < Date.now()) c.remove();
});

(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var $ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  // En-tête : ombre dès que la page défile.
  var top = document.querySelector('.top');
  function onScroll() { top.classList.toggle('scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Apparition des éléments au défilement, en cascade.
  if (!reduce && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('js');
    var items = $('main h2, .card, .chips li, .facts div, .form, .event > p, .lead, .faq details, .steps li, .prose > p, .tips');
    items.forEach(function (el) { el.classList.add('reveal'); });
    var io = new IntersectionObserver(function (entries) {
      var n = 0;
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        en.target.style.setProperty('--d', Math.min(n++, 8) * 0.06 + 's');
        en.target.classList.add('in');
        io.unobserve(en.target);
      });
    }, { rootMargin: '0px 0px -6% 0px' });
    items.forEach(function (el) { io.observe(el); });
  }

  // Compte à rebours sur les fiches événement.
  var cd = document.querySelector('[data-countdown]');
  if (cd) {
    var iso = cd.dataset.countdown;
    var start = iso.length === 10 ? new Date(iso + 'T00:00:00') : new Date(iso);
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var day = new Date(start); day.setHours(0, 0, 0, 0);
    var days = Math.round((day - today) / 864e5);
    var label = days > 1 ? 'Dans ' + days + ' jours' : days === 1 ? 'Demain' : days === 0 ? "Aujourd'hui" : (iso.length === 10 || start > new Date() ? 'En ce moment' : '');
    if (label) { cd.textContent = label; cd.hidden = false; }
  }

  // Mot qui change dans le titre d'accueil.
  var rot = document.querySelector('.rotator');
  if (rot && !reduce) {
    var words = rot.dataset.words.split(',');
    var i = words.length - 1;
    setInterval(function () {
      i = (i + 1) % words.length;
      rot.textContent = words[i];
      rot.classList.remove('swap');
      void rot.offsetWidth;
      rot.classList.add('swap');
    }, 2200);
  }

  // Filtre instantané des événements sur la page d'accueil.
  var q = document.getElementById('q');
  if (!q) return;
  var city = document.getElementById('f-city');
  var cat = document.getElementById('f-cat');
  var cards = $('.card');
  var none = document.getElementById('no-result');
  function norm(s) {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  }
  function apply() {
    var words = norm(q.value).split('-').filter(Boolean);
    var shown = 0;
    var active = words.length > 0 || !!city.value || !!cat.value;
    cards.forEach(function (c) {
      var ok = (!city.value || c.dataset.city === city.value) &&
        (!cat.value || c.dataset.cat === cat.value) &&
        words.every(function (w) { return c.dataset.text.indexOf(w) !== -1; });
      // Sans recherche en cours, seule la sélection est affichée.
      c.hidden = !ok || (!active && c.hasAttribute('data-extra'));
      if (!c.hidden) { c.classList.add('in'); shown++; }
    });
    if (none) none.hidden = shown > 0 || cards.length === 0;
  }
  [q, city, cat].forEach(function (el) { el.addEventListener('input', apply); });
})();

// Bandeau cookies : le script partenaire n'est chargé qu'après « Accepter ».
(function () {
  var box = document.getElementById('consent');
  if (!box) return;
  var KEY = 'allonsy.consent';
  var MS = +box.getAttribute('data-ms');
  function get() {
    try {
      var c = JSON.parse(localStorage.getItem(KEY) || 'null');
      return c && Date.now() - c.t < MS ? c : null;
    } catch (e) { return null; }
  }
  function set(v) {
    var before = get();
    try { localStorage.setItem(KEY, JSON.stringify({ v: v, t: Date.now() })); } catch (e) {}
    box.hidden = true;
    if (v === 'yes' && window.allonsyTP) window.allonsyTP();
    // Retrait de l'accord : on recharge pour ne plus exécuter le script partenaire.
    if (v === 'no' && before && before.v === 'yes') location.reload();
  }
  box.querySelectorAll('[data-consent]').forEach(function (b) {
    b.addEventListener('click', function () { set(b.getAttribute('data-consent')); });
  });
  document.querySelectorAll('[data-consent-open]').forEach(function (b) {
    b.addEventListener('click', function () { box.hidden = false; box.querySelector('button').focus(); });
  });
  if (!get()) box.hidden = false;
})();
