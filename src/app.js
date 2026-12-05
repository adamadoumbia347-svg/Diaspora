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
    var items = $('main h2, .card, .universe, .stats li, .today, .surprise, .chips li, .facts div, .form, .event > p, .lead, .faq details, .steps li, .prose > p, .tips');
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

// ---------- Fonctions inspirées des guides de voyage : annonce, recherche, favoris, surprise ----------
(function () {
  var $ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var store = {
    get: function (k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var norm = function (s) { return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); };

  // Bandeau d'annonce : masqué une fois fermé, jusqu'au week-end suivant.
  var bar = document.querySelector('[data-announce]');
  if (bar) {
    var key = bar.getAttribute('data-announce');
    if (store.get('allonsy.announce', '') !== key) bar.hidden = false;
    bar.querySelector('.announce-x').addEventListener('click', function () { bar.hidden = true; store.set('allonsy.announce', key); });
  }

  // Index des événements (chargé à la demande).
  var index = null;
  function loadIndex(cb) {
    if (index) return cb(index);
    fetch('/assets/search.json').then(function (r) { return r.json(); }).then(function (list) {
      var now = Date.now();
      index = list.filter(function (e) { return e.n > now; });
      index.forEach(function (e) { e.x = ' ' + norm(e.t + ' ' + e.c + ' ' + e.v + ' ' + e.k).replace(/[^a-z0-9]+/g, ' '); });
      cb(index);
    }).catch(function () {});
  }

  // Fenêtre « Rechercher ».
  var finder = document.getElementById('finder');
  var fq = document.getElementById('finder-q');
  var fl = document.getElementById('finder-list');
  var last = null;
  function render() {
    loadIndex(function (list) {
      var words = norm(fq.value).split(/[^a-z0-9]+/).filter(Boolean);
      var hits = words.length ? list.filter(function (e) { return words.every(function (w) { return e.x.indexOf(' ' + w) !== -1; }); }) : list;
      fl.innerHTML = hits.slice(0, 12).map(function (e, i) {
        return '<li><a href="' + e.u + '"' + (i ? '' : ' class="on"') + '><span class="f-emo">' + e.e + '</span><span><strong>' + esc(e.t) + '</strong><small>' + esc(e.c) + ' · ' + esc(e.d) + '</small></span></a></li>';
      }).join('') || '<li class="f-none">Aucun événement trouvé. Essayez une ville ou un artiste.</li>';
    });
  }
  function openFinder() {
    if (!finder) return;
    last = document.activeElement;
    finder.hidden = false;
    document.body.style.overflow = 'hidden';
    fq.value = '';
    render();
    setTimeout(function () { fq.focus(); }, 30);
  }
  function closeFinder() {
    finder.hidden = true;
    document.body.style.overflow = '';
    if (last) last.focus();
  }
  if (finder) {
    $('[data-search-open]').forEach(function (b) { b.addEventListener('click', openFinder); });
    $('[data-search-close]').forEach(function (b) { b.addEventListener('click', closeFinder); });
    finder.addEventListener('click', function (e) { if (e.target === finder) closeFinder(); });
    fq.addEventListener('input', render);
    fq.addEventListener('keydown', function (e) {
      var links = $('a', fl);
      var on = links.findIndex(function (a) { return a.classList.contains('on'); });
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (on > -1) links[on].classList.remove('on');
        on = Math.max(0, Math.min(links.length - 1, on + (e.key === 'ArrowDown' ? 1 : -1)));
        if (links[on]) { links[on].classList.add('on'); links[on].scrollIntoView({ block: 'nearest' }); }
      } else if (e.key === 'Enter' && links[on]) {
        location.href = links[on].href;
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !finder.hidden) closeFinder();
      var t = e.target.tagName;
      if (e.key === '/' && finder.hidden && t !== 'INPUT' && t !== 'TEXTAREA' && t !== 'SELECT') { e.preventDefault(); openFinder(); }
    });
  }

  // « Surprenez-moi » : un événement à venir tiré au sort.
  $('[data-surprise]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      e.preventDefault();
      loadIndex(function (list) {
        if (!list.length) { location.href = b.href; return; }
        b.textContent = '🎲 …';
        location.href = list[Math.floor(Math.random() * list.length)].u;
      });
    });
  });

  // Favoris (enregistrés dans ce navigateur).
  var KEY = 'allonsy.favs';
  var favs = store.get(KEY, []).filter(function (f) { return !f.n || f.n > Date.now(); });
  var count = document.querySelector('.fav-count');
  function sync() {
    var slugs = favs.map(function (f) { return f.s; });
    $('[data-fav]').forEach(function (b) {
      var on = slugs.indexOf(JSON.parse(b.getAttribute('data-fav')).s) !== -1;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var label = b.querySelector('span');
      if (label) label.textContent = on ? 'Dans mes favoris' : 'Favori';
    });
    if (count) { count.textContent = favs.length; count.hidden = !favs.length; }
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-fav]');
    if (!b) return;
    e.preventDefault();
    var f = JSON.parse(b.getAttribute('data-fav'));
    var i = favs.findIndex(function (x) { return x.s === f.s; });
    if (i > -1) favs.splice(i, 1); else favs.unshift(f);
    store.set(KEY, favs);
    b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    sync();
    if (document.getElementById('fav-grid')) renderFavs();
  });
  function renderFavs() {
    var grid = document.getElementById('fav-grid');
    grid.innerHTML = favs.map(function (f) {
      return '<article class="card"><a href="' + f.u + '" class="card-link"><div class="card-top cat-' + esc(f.k) + '">' + (f.i ? '<img src="' + esc(f.i) + '" alt="" loading="lazy" width="640" height="360">' : '<span class="emoji" aria-hidden="true">' + f.e + '</span>') + '</div><div class="card-body"><p class="card-meta">' + esc(f.c) + '</p><h3>' + esc(f.t) + '</h3><p class="card-date">' + esc(f.d) + '</p></div></a>' +
        '<button type="button" class="fav" aria-pressed="true" aria-label="Retirer des favoris" data-fav=\'' + esc(JSON.stringify(f)) + '\'><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.2-2.4 4.3-2.4 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z"/></svg></button></article>';
    }).join('');
    document.getElementById('fav-empty').hidden = favs.length > 0;
  }
  if (document.getElementById('fav-grid')) renderFavs();
  sync();

  // Bonjour dans une langue au hasard.
  var greet = document.querySelector('[data-greet]');
  if (greet) {
    var g = JSON.parse(greet.getAttribute('data-greet'));
    var pick = g[Math.floor(Math.random() * g.length)];
    greet.querySelector('.greet-w').textContent = pick[0];
    greet.querySelector('.greet-l').textContent = pick[1];
  }

  // Chiffres qui défilent.
  var nums = $('[data-count]');
  if (nums.length && 'IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        io.unobserve(en.target);
        var end = +en.target.getAttribute('data-count');
        var t0 = performance.now();
        (function step(t) {
          var p = Math.min(1, (t - t0) / 1100);
          en.target.textContent = Math.round(end * (1 - Math.pow(1 - p, 3)));
          if (p < 1) requestAnimationFrame(step);
        })(t0);
      });
    });
    nums.forEach(function (n) { io.observe(n); });
  }

  // Module Vols / Hôtels : onglets et liens vers escale.live.
  $('.book-tabs button').forEach(function (tab) {
    tab.addEventListener('click', function () {
      $('.book-tabs button').forEach(function (t) { t.setAttribute('aria-selected', t === tab ? 'true' : 'false'); });
      $('.book-form').forEach(function (f) { f.hidden = f.getAttribute('data-pane') !== tab.getAttribute('data-tab'); });
    });
  });
  var ddmm = function (d) { return d.slice(8, 10) + d.slice(5, 7); };
  $('.book-form').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = function (n) { return f.elements[n] ? f.elements[n].value : ''; };
      var url = f.getAttribute('data-site') + f.getAttribute('data-search');
      if (f.getAttribute('data-pane') === 'vols') {
        url += v('from') + ddmm(v('dep')) + v('to') + (v('ret') ? ddmm(v('ret')) : '') + '1';
      } else {
        url += '?' + new URLSearchParams({ ville: v('ville'), arrivee: v('arrivee'), depart: v('depart'), adultes: '2', lang: 'fr' });
      }
      window.open(url, '_blank', 'noopener');
    });
  });
})();

// Recherche de vols : saisie libre d'une ville ou d'un aéroport, avec suggestions.
(function () {
  var fields = Array.prototype.slice.call(document.querySelectorAll('.ac'));
  if (!fields.length) return;
  var data = null;
  // Pays mis en avant dans les suggestions (destinations courantes des visiteurs francophones).
  var PREF = ['FR', 'BE', 'CH', 'LU', 'CA', 'GB', 'IE', 'ES', 'PT', 'IT', 'DE', 'AT', 'NL', 'US', 'MA', 'DZ', 'TN', 'SN', 'CI'];
  var norm = function (s) { return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function load(cb) {
    if (data) return cb(data);
    fetch('/assets/data/airports.json').then(function (r) { return r.json(); }).then(function (list) {
      data = list.map(function (a) { return { code: a[0], city: a[1], name: a[2], cc: a[3], all: a[2] === 'Tous les aéroports', c: norm(a[1]), n: norm(a[2]) }; });
      cb(data);
    }).catch(function () {});
  }
  function find(q) {
    q = norm(q.replace(/\s*\([A-Z]{3}\)\s*$/, '')).trim();
    if (!q) return [];
    var up = q.toUpperCase();
    var scored = [];
    data.forEach(function (a) {
      var s = a.code === up ? 0 : a.c.indexOf(q) === 0 ? 1 : a.c.indexOf(' ' + q) > -1 ? 2 : a.n.indexOf(q) > -1 ? 3 : -1;
      if (s > -1) scored.push([s * 10 + (a.all ? 0 : 1) + (PREF.indexOf(a.cc) > -1 ? 0 : 5), a]);
    });
    return scored.sort(function (x, y) { return x[0] - y[0] || x[1].city.localeCompare(y[1].city); }).slice(0, 8).map(function (x) { return x[1]; });
  }
  fields.forEach(function (label) {
    var input = label.querySelector('input[type=text]');
    var hidden = label.querySelector('input[type=hidden]');
    var list = label.querySelector('.ac-list');
    var hits = [];
    var on = 0;
    function close() { list.hidden = true; input.setAttribute('aria-expanded', 'false'); }
    function choose(a) {
      input.value = a.city + ' (' + a.code + ')';
      hidden.value = a.code;
      input.setCustomValidity('');
      close();
    }
    function show() {
      load(function () {
        hits = find(input.value);
        on = 0;
        list.innerHTML = hits.map(function (a, i) {
          return '<li role="option" data-i="' + i + '"' + (i ? '' : ' class="on"') + '><strong>' + esc(a.city) + ' <span>' + a.code + '</span></strong><small>' + esc(a.all ? 'Tous les aéroports' : a.name) + ' · ' + a.cc + '</small></li>';
        }).join('');
        list.hidden = !hits.length;
        input.setAttribute('aria-expanded', hits.length ? 'true' : 'false');
      });
    }
    input.addEventListener('focus', function () { load(function () {}); if (!hidden.value) show(); else input.select(); });
    input.addEventListener('input', function () { hidden.value = ''; show(); });
    input.addEventListener('keydown', function (e) {
      if (list.hidden) return;
      var items = list.querySelectorAll('li');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[on].classList.remove('on');
        on = (on + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        items[on].classList.add('on');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (hits[on]) choose(hits[on]);
      } else if (e.key === 'Escape') { close(); }
    });
    list.addEventListener('mousedown', function (e) {
      var li = e.target.closest('li');
      if (li) { e.preventDefault(); choose(hits[+li.getAttribute('data-i')]); }
    });
    input.addEventListener('blur', function () {
      setTimeout(function () {
        // Saisie sans choix dans la liste : on retient la meilleure suggestion.
        if (!hidden.value && input.value.trim() && data) { var best = find(input.value)[0]; if (best) choose(best); }
        close();
      }, 120);
    });
    // Avant l'envoi : il faut une ville reconnue.
    label.closest('form').addEventListener('submit', function (e) {
      if (!hidden.value && input.value.trim() && data) { var best = find(input.value)[0]; if (best) choose(best); }
      if (!hidden.value) {
        e.preventDefault();
        e.stopImmediatePropagation();
        input.setCustomValidity('Choisissez une ville ou un aéroport dans la liste.');
        input.reportValidity();
      }
    }, true);
  });
})();

// Application installable : service worker et bouton « Installer l'application ».
(function () {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  }
  var deferred = null;
  var buttons = document.querySelectorAll('[data-install]');
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    buttons.forEach(function (b) { b.hidden = false; });
  });
  buttons.forEach(function (b) {
    b.addEventListener('click', function () {
      if (!deferred) return;
      deferred.prompt();
      deferred.userChoice.finally(function () { deferred = null; buttons.forEach(function (x) { x.hidden = true; }); });
    });
  });
  window.addEventListener('appinstalled', function () { buttons.forEach(function (x) { x.hidden = true; }); });
})();

// Options des listes : quand, gratuit, catégorie, tri et nombre de résultats.
(function () {
  if (document.documentElement.lang !== 'fr' || document.getElementById('q') || document.getElementById('fav-grid')) return;
  var grids = Array.prototype.slice.call(document.querySelectorAll('main .grid'));
  var cards = Array.prototype.slice.call(document.querySelectorAll('main .grid .card[data-start]'));
  if (cards.length < 6) return;
  var CATS = { concerts: 'Concerts', sport: 'Sport', cinema: 'Cinéma', spectacles: 'Spectacles', festivals: 'Festivals', expositions: 'Expositions', soirees: 'Soirées', gastronomie: 'Gastronomie', conferences: 'Conférences' };
  var cats = {};
  cards.forEach(function (c) { cats[c.dataset.cat] = (cats[c.dataset.cat] || 0) + 1; });
  var catKeys = Object.keys(cats);
  var hasFree = cards.some(function (c) { return c.dataset.price === '0'; });
  var hasPrice = cards.some(function (c) { return c.dataset.price !== ''; });
  var state = { when: 'all', free: false, cat: '', sort: 'date' };
  var WHEN = [['all', 'Toutes les dates'], ['today', 'Aujourd\'hui'], ['weekend', 'Ce week-end'], ['week', '7 jours'], ['month', '30 jours']];
  var bar = document.createElement('div');
  bar.className = 'opts';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Options de la liste');
  bar.innerHTML = '<div class="opts-row" role="group" aria-label="Quand">' +
    WHEN.map(function (w) { return '<button type="button" class="opt' + (w[0] === 'all' ? ' on' : '') + '" data-when="' + w[0] + '" aria-pressed="' + (w[0] === 'all') + '">' + w[1] + '</button>'; }).join('') +
    (hasFree ? '<button type="button" class="opt" data-free aria-pressed="false">🎁 Gratuit</button>' : '') + '</div>' +
    '<div class="opts-row">' +
    (catKeys.length > 1 ? '<label class="opt-sel"><span>Catégorie</span><select data-cat-sel><option value="">Toutes</option>' + catKeys.map(function (k) { return '<option value="' + k + '">' + (CATS[k] || k) + ' (' + cats[k] + ')</option>'; }).join('') + '</select></label>' : '') +
    '<label class="opt-sel"><span>Trier</span><select data-sort><option value="date">Par date</option><option value="soon">Bientôt terminé</option>' + (hasPrice ? '<option value="price">Prix croissant</option>' : '') + '</select></label>' +
    '<span class="opts-count" aria-live="polite"></span><button type="button" class="opt-reset" hidden>Réinitialiser</button></div>';
  var first = grids[0].closest('section') || grids[0];
  first.parentNode.insertBefore(bar, first);
  var empty = document.createElement('p');
  empty.className = 'empty';
  empty.hidden = true;
  empty.textContent = 'Aucun événement ne correspond à ces options.';
  bar.after(empty);

  function day0(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); }
  function range() {
    var now = Date.now(), t0 = day0(now), D = 864e5;
    if (state.when === 'today') return [now, t0 + D];
    if (state.when === 'week') return [now, t0 + 7 * D];
    if (state.when === 'month') return [now, t0 + 30 * D];
    if (state.when === 'weekend') {
      var dow = new Date(now).getDay(); // 0 = dimanche
      var fri = dow === 0 ? t0 - 2 * D : dow === 6 ? t0 - D : t0 + (5 - dow) * D;
      return [Math.max(now, fri), fri + 3 * D];
    }
    return null;
  }
  function apply() {
    var r = range(), shown = 0;
    cards.forEach(function (c) {
      var s = +c.dataset.start, u = +c.dataset.until;
      var ok = (!r || (s < r[1] && u > r[0])) && (!state.free || c.dataset.price === '0') && (!state.cat || c.dataset.cat === state.cat) && u > Date.now();
      c.hidden = !ok;
      if (ok) shown++;
    });
    grids.forEach(function (g) {
      var list = Array.prototype.slice.call(g.querySelectorAll('.card[data-start]'));
      list.sort(function (a, b) {
        if (state.sort === 'price') {
          var pa = a.dataset.price === '' ? Infinity : +a.dataset.price, pb = b.dataset.price === '' ? Infinity : +b.dataset.price;
          return pa - pb || a.dataset.start - b.dataset.start;
        }
        if (state.sort === 'soon') return a.dataset.until - b.dataset.until;
        return a.dataset.start - b.dataset.start;
      }).forEach(function (c) { g.appendChild(c); });
      var sec = g.closest('section');
      var vis = list.some(function (c) { return !c.hidden; });
      if (sec && sec !== document.querySelector('main')) sec.hidden = !vis;
      else g.hidden = !vis;
    });
    var active = state.when !== 'all' || state.free || state.cat || state.sort !== 'date';
    bar.querySelector('.opts-count').textContent = shown + ' événement' + (shown > 1 ? 's' : '');
    bar.querySelector('.opt-reset').hidden = !active;
    empty.hidden = shown > 0;
  }
  bar.addEventListener('click', function (ev) {
    var b = ev.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-when')) {
      state.when = b.getAttribute('data-when');
      bar.querySelectorAll('[data-when]').forEach(function (x) { var on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    } else if (b.hasAttribute('data-free')) {
      state.free = !state.free;
      b.classList.toggle('on', state.free);
      b.setAttribute('aria-pressed', state.free);
    } else if (b.classList.contains('opt-reset')) {
      state = { when: 'all', free: false, cat: '', sort: 'date' };
      bar.querySelectorAll('[data-when]').forEach(function (x) { var on = x.getAttribute('data-when') === 'all'; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
      var f = bar.querySelector('[data-free]'); if (f) { f.classList.remove('on'); f.setAttribute('aria-pressed', 'false'); }
      bar.querySelectorAll('select').forEach(function (s) { s.selectedIndex = 0; });
    } else return;
    apply();
  });
  bar.addEventListener('change', function (ev) {
    if (ev.target.hasAttribute('data-cat-sel')) state.cat = ev.target.value;
    if (ev.target.hasAttribute('data-sort')) state.sort = ev.target.value;
    apply();
  });
  apply();
})();
