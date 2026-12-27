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
    var items = $('main h2:not(.hx h2), .card:not(.rail .card), .rh, .tile, .ctile, .universe, .stats li, .today, .surprise, .chips li, .facts div, .form, .event > p, .lead, .faq details, .steps li, .prose > p, .tips');
    // Ce qui est déjà visible au chargement s'affiche tout de suite (pas d'animation : meilleure mesure de vitesse).
    var vh = window.innerHeight;
    items = items.filter(function (el) { return el.getBoundingClientRect().top > vh; });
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

  // Index des événements (chargé à la demande, partagé avec le moteur de recherche).
  function loadIndex(cb) {
    window.AllonsySearch.load(function (data) { cb(data.ev); });
  }

  // Fenêtre « Rechercher » (loupe de l'en-tête).
  var finder = document.getElementById('finder');
  var fq = document.getElementById('finder-q');
  var fl = document.getElementById('finder-list');
  var last = null;
  var finderUI = null;
  function openFinder(e) {
    if (!finder) return;
    if (e && e.preventDefault) e.preventDefault();
    last = document.activeElement;
    finder.hidden = false;
    document.body.style.overflow = 'hidden';
    if (!finderUI) finderUI = window.AllonsySearch.attach(fq, fl, { max: 8, pages: 4, onClose: closeFinder });
    finderUI.render();
    setTimeout(function () { fq.focus(); fq.select(); }, 30);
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
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !finder.hidden) closeFinder();
      var t = e.target.tagName;
      if ((e.key === '/' || (e.key === 'k' && (e.metaKey || e.ctrlKey))) && finder.hidden && t !== 'INPUT' && t !== 'TEXTAREA' && t !== 'SELECT') { e.preventDefault(); openFinder(); }
    });
  }

  // Recherche de l'accueil : suggestions sous le champ, Entrée pour tous les résultats.
  $('form[data-suggest]').forEach(function (f) {
    var input = f.querySelector('input[type=search]');
    var box = f.querySelector('.suggest');
    var ui = window.AllonsySearch.attach(input, box, {
      max: 6, pages: 3, dropdown: true,
      extra: function () { return { city: f.elements.ville ? f.elements.ville.value : '', cat: f.elements.cat ? f.elements.cat.value : '' }; },
    });
    [f.elements.ville, f.elements.cat].filter(Boolean).forEach(function (sel) { sel.addEventListener('change', function () { if (input.value.trim()) ui.render(); }); });
  });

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
  // Bouton « Me le rappeler la veille » d'une fiche : garde l'événement puis ouvre le calendrier.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-remind]');
    if (!a) return;
    var b = document.querySelector('.fav-big[data-fav]') || document.querySelector('[data-fav]');
    if (b) {
      var f = JSON.parse(b.getAttribute('data-fav'));
      if (!favs.some(function (x) { return x.s === f.s; })) { favs.unshift(f); store.set(KEY, favs); }
    }
  });
  // Calendrier : les événements gardés, mois par mois (lundi en premier).
  var calView = store.get('allonsy.calview', 'cal');
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function renderCal() {
    var box = document.getElementById('cal');
    if (!box) return;
    var dated = favs.filter(function (f) { return f.a; });
    var bar = document.getElementById('cal-bar');
    if (bar) bar.hidden = !favs.length;
    var rem = document.getElementById('rappel');
    if (rem) rem.hidden = !dated.some(function (f) { return f.a > new Date().toISOString().slice(0, 10); });
    if (calView !== 'cal' || !dated.length) { box.innerHTML = ''; box.hidden = true; document.getElementById('fav-grid').hidden = false; return; }
    box.hidden = false; document.getElementById('fav-grid').hidden = true;
    var byDay = {};
    dated.forEach(function (f) { (byDay[f.a] = byDay[f.a] || []).push(f); });
    var days = Object.keys(byDay).sort();
    var now = new Date();
    var y = now.getFullYear(), m = now.getMonth();
    var last = days[days.length - 1].split('-');
    var ly = +last[0], lm = +last[1] - 1;
    var fmt = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' });
    var today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
    var html = '', n = 0;
    while ((y < ly || (y === ly && m <= lm)) && n < 18) {
      var first = new Date(y, m, 1), dim = new Date(y, m + 1, 0).getDate(), off = (first.getDay() + 6) % 7;
      var has = days.some(function (d) { return d.slice(0, 7) === y + '-' + pad(m + 1); });
      if (has || n === 0) {
        html += '<section class="cal-month"><h2>' + esc(fmt.format(first)) + '</h2><div class="cal-grid"><span class="cal-h">lun.</span><span class="cal-h">mar.</span><span class="cal-h">mer.</span><span class="cal-h">jeu.</span><span class="cal-h">ven.</span><span class="cal-h">sam.</span><span class="cal-h">dim.</span>';
        for (var i = 0; i < off; i++) html += '<span class="cal-d cal-x"></span>';
        for (var d = 1; d <= dim; d++) {
          var key = y + '-' + pad(m + 1) + '-' + pad(d), list = byDay[key] || [];
          html += '<div class="cal-d' + (list.length ? ' cal-on' : '') + (key === today ? ' cal-today' : '') + (key < today ? ' cal-past' : '') + '"><b>' + d + '</b>' +
            list.map(function (f) { return '<a href="' + esc(f.u) + '" title="' + esc(f.t) + '"><span aria-hidden="true">' + esc(f.e || '•') + '</span> ' + esc(f.t) + '</a>'; }).join('') + '</div>';
        }
        html += '</div></section>';
      }
      m++; if (m > 11) { m = 0; y++; } n++;
    }
    var undated = favs.filter(function (f) { return !f.a; });
    if (undated.length) html += '<p class="muted">Sans date précise&nbsp;: ' + undated.map(function (f) { return '<a href="' + esc(f.u) + '">' + esc(f.t) + '</a>'; }).join(', ') + '</p>';
    box.innerHTML = html;
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-view]');
    if (t) {
      calView = t.getAttribute('data-view'); store.set('allonsy.calview', calView);
      document.querySelectorAll('[data-view]').forEach(function (x) { x.setAttribute('aria-pressed', x === t ? 'true' : 'false'); });
      renderCal();
      return;
    }
    if (e.target.closest && e.target.closest('#cal-ics')) {
      // Un seul fichier .ics avec tous les événements datés (journée entière).
      var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Allonsy//Calendrier//FR'];
      favs.filter(function (f) { return f.a; }).forEach(function (f) {
        var d = f.a.replace(/-/g, ''), nx = new Date(Date.UTC(+f.a.slice(0, 4), +f.a.slice(5, 7) - 1, +f.a.slice(8, 10) + 1)).toISOString().slice(0, 10).replace(/-/g, '');
        lines.push('BEGIN:VEVENT', 'UID:' + f.s + '@allonsy.live', 'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z', 'DTSTART;VALUE=DATE:' + d, 'DTEND;VALUE=DATE:' + nx,
          'SUMMARY:' + String(f.t).replace(/[,;\\]/g, function (c) { return '\\' + c; }), 'URL:' + location.origin + f.u, 'END:VEVENT');
      });
      lines.push('END:VCALENDAR');
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }));
      a.download = 'allonsy-calendrier.ics';
      document.body.appendChild(a); a.click(); a.remove();
    }
  });
  var remForm = document.getElementById('rem-form');
  if (remForm) {
    remForm.addEventListener('submit', function () {
      var t = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
      document.getElementById('rem-items').value = JSON.stringify(favs.filter(function (f) { return f.a && f.a >= t; }).slice(0, 30).map(function (f) { return { s: f.s, a: f.a, t: f.t, u: f.u }; }));
    });
    var q = new URLSearchParams(location.search).get('rappel');
    var msg = { ok: '📧 Presque fini : ouvrez l’e-mail de confirmation pour activer vos rappels.', deja: '✅ C’est noté : vos rappels sont à jour.', confirme: '✅ Rappels activés : vous recevrez un e-mail la veille de chaque événement.', stop: 'Vos rappels sont arrêtés. Vous ne recevrez plus d’e-mail.' }[q];
    var box = document.getElementById('rem-msg');
    if (msg && box) { box.textContent = msg; box.hidden = false; }
    document.querySelectorAll('[data-view]').forEach(function (x) { x.setAttribute('aria-pressed', x.getAttribute('data-view') === calView ? 'true' : 'false'); });
  }
  function renderFavs() {
    var grid = document.getElementById('fav-grid');
    grid.innerHTML = favs.map(function (f) {
      return '<article class="card"><a href="' + f.u + '" class="card-link"><div class="card-top cat-' + esc(f.k) + (/222x222/.test(f.i || '') ? ' sq' : '') + '">' + (f.i ? '<img src="' + esc(f.i) + '" alt="" loading="lazy" width="640" height="360">' : '<span class="emoji" aria-hidden="true">' + f.e + '</span>') + '</div><div class="card-body"><p class="card-meta">' + esc(f.c) + '</p><h3>' + esc(f.t) + '</h3><p class="card-date">' + esc(f.d) + '</p></div></a>' +
        '<button type="button" class="fav" aria-pressed="true" aria-label="Retirer des favoris" data-fav=\'' + esc(JSON.stringify(f)) + '\'><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.2-2.4 4.3-2.4 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z"/></svg></button></article>';
    }).join('');
    document.getElementById('fav-empty').hidden = favs.length > 0;
    renderCal();
  }
  if (document.getElementById('fav-grid')) renderFavs();
  sync();
  document.addEventListener('allonsy:cards', sync);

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
        url += '?' + new URLSearchParams({ ville: v('ville'), arrivee: v('arrivee'), depart: v('depart'), adultes: '2', vue: 'carte', lang: f.getAttribute('data-lang') || 'fr' });
      }
      window.open(url, '_blank', 'noopener');
    });
  });
})();

// Recherche de vols : saisie libre d'une ville ou d'un aéroport, avec suggestions.
(function () {
  var fields = Array.prototype.slice.call(document.querySelectorAll('.ac'));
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
  function bind(label) {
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
          return '<li role="option" data-i="' + i + '"' + (i ? '' : ' class="on"') + '><strong>' + esc(a.city) + ' <span>' + a.code + '</span></strong><small>' + esc(a.all ? ({ it: 'Tutti gli aeroporti', en: 'All airports' }[(document.documentElement.lang || '').slice(0, 2)] || 'Tous les aéroports') : a.name) + ' · ' + a.cc + '</small></li>';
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
    label.acChoose = choose;
  }
  fields.forEach(bind);
  window.AllonsyAc = { bind: bind, load: load, find: find };
})();

// Application installable : service worker, bouton « Installer l'application », page /application/ et bandeau mobile.
(function () {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  }
  var lang = (document.documentElement.lang || 'fr').slice(0, 2);
  var APP = { fr: '/application/', it: '/it/app/', en: '/en/app/' }[lang] || '/application/';
  var TXT = {
    fr: { t: 'Allonsy sur votre écran d\'accueil', s: 'Gratuit · sans App Store', b: 'Installer', x: 'Fermer' },
    it: { t: 'Allonsy sulla schermata Home', s: 'Gratis · senza App Store', b: 'Installa', x: 'Chiudi' },
    en: { t: 'Allonsy on your home screen', s: 'Free · no App Store', b: 'Install', x: 'Close' },
  }[lang] || null;
  var ua = navigator.userAgent || '';
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var inApp = /FBAN|FBAV|Instagram|Line\/|TikTok|Snapchat/.test(ua);
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  var deferred = null;
  var buttons = function () { return document.querySelectorAll('[data-install]'); };
  var show = function (on) { buttons().forEach(function (b) { b.hidden = !on; }); };
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    show(true);
  });
  var install = function () {
    if (!deferred) { location.href = APP + (ios ? '#iphone' : ''); return; }
    deferred.prompt();
    deferred.userChoice.finally(function () { deferred = null; show(false); });
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-install]');
    if (b) { e.preventDefault(); install(); }
  });
  window.addEventListener('appinstalled', function () {
    show(false);
    var bar = document.getElementById('appbar'); if (bar) bar.remove();
    try { localStorage.setItem('allonsy.app', '"installed"'); } catch (e) {}
  });

  // Page « Télécharger l'application » : la marche à suivre de l'appareil en premier.
  var steps = document.querySelector('.app-steps');
  if (steps) {
    var os = ios ? 'iphone' : /Android/.test(ua) ? 'android' : 'pc';
    var mine = steps.querySelector('[data-os="' + os + '"]');
    if (mine) { mine.classList.add('app-step-mine'); steps.insertBefore(mine, steps.firstChild); }
    var done = document.querySelector('[data-app-done]'); if (done && standalone) done.hidden = false;
    var ia = document.querySelector('[data-app-inapp]'); if (ia && inApp) ia.hidden = false;
    return;
  }

  // Bandeau sur mobile, à partir de la 2e page vue, une fois les cookies réglés ; masqué 30 jours après fermeture.
  if (!TXT || standalone || inApp || !(window.matchMedia && matchMedia('(max-width: 820px)').matches)) return;
  var get = function (k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  var set = function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  if (get('allonsy.app') === 'installed') return;
  var closed = get('allonsy.appbar');
  if (closed && Date.now() - closed < 30 * 864e5) return;
  var views = (get('allonsy.views') || 0) + 1;
  set('allonsy.views', views);
  if (views < 2) return;
  var consent = document.getElementById('consent');
  var open = function () {
    if (consent && !consent.hidden) return setTimeout(open, 1500);
    var bar = document.createElement('div');
    bar.id = 'appbar';
    bar.className = 'appbar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', TXT.t);
    bar.innerHTML = '<img src="/assets/icon-192.png" alt="" width="40" height="40"><a class="appbar-txt" href="' + APP + (ios ? '#iphone' : '') + '"><strong>' + TXT.t + '</strong><small>' + TXT.s + '</small></a>'
      + '<button type="button" class="btn btn-small appbar-go">' + TXT.b + '</button><button type="button" class="appbar-x" aria-label="' + TXT.x + '">×</button>';
    document.body.appendChild(bar);
    bar.querySelector('.appbar-go').addEventListener('click', install);
    bar.querySelector('.appbar-x').addEventListener('click', function () { set('allonsy.appbar', Date.now()); bar.remove(); });
  };
  setTimeout(open, 2500);
})();

// Options des listes : quand, gratuit, catégorie, tri et nombre de résultats.
(function () {
  if (document.documentElement.lang !== 'fr' || document.getElementById('q') || document.getElementById('fav-grid')) return;
  var grids = Array.prototype.slice.call(document.querySelectorAll('main .grid'));
  var cards = Array.prototype.slice.call(document.querySelectorAll('main .grid .card[data-start]'));
  if (cards.length < 6) return;
  // Liste compacte sous les cartes (longues pages ville) : filtrée avec elles.
  var minis = Array.prototype.slice.call(document.querySelectorAll('main .mini li[data-start]'));
  var all = cards.concat(minis);
  var CATS = { concerts: 'Concerts', sport: 'Sport', cinema: 'Cinéma', spectacles: 'Spectacles', festivals: 'Festivals', expositions: 'Expositions', soirees: 'Soirées', gastronomie: 'Gastronomie', conferences: 'Conférences' };
  var cats = {};
  all.forEach(function (c) { cats[c.dataset.cat] = (cats[c.dataset.cat] || 0) + 1; });
  var catKeys = Object.keys(cats);
  var hasFree = all.some(function (c) { return c.dataset.price === '0'; });
  var hasPrice = all.some(function (c) { return c.dataset.price !== ''; });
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
    all.forEach(function (c) {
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
      if (sec && sec !== document.querySelector('main')) sec.hidden = !vis && !sec.querySelector('.mini li[data-start]:not([hidden])');
      else g.hidden = !vis;
    });
    document.querySelectorAll('main .mini').forEach(function (m) {
      var vis = Array.prototype.some.call(m.children, function (li) { return !li.hidden; });
      m.hidden = !vis;
      var h = m.previousElementSibling;
      if (h && h.classList.contains('mini-h')) h.hidden = !vis;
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

// « Chercher un vol » : fenêtre avec départ localisé, destination et dates modifiables.
(function () {
  var ac = window.AllonsyAc;
  if (!ac) return;
  var FROM = 'allonsy.from';
  var LG = (document.documentElement.lang || 'fr').slice(0, 2);
  var TX = {
    fr: { noGeo: 'La localisation n\'est pas disponible sur ce navigateur : tapez votre ville.', searching: '📍 Recherche de votre position…', noAir: 'Aucun aéroport trouvé près de vous : tapez votre ville.', near: function (c, k) { return '📍 Départ le plus proche de vous : ' + c + ' (' + k + '). Modifiable.'; }, denied: 'Localisation refusée : tapez votre ville de départ.', lost: 'Position introuvable : tapez votre ville de départ.', guess: function (c, k) { return '📍 Départ proposé près de chez vous : ' + c + ' (' + k + '). Pas le bon ? Tapez votre ville ou touchez 📍.'; }, me: 'Me localiser', title: '✈️ Chercher un vol', close: 'Fermer', from: 'Départ', fromPh: 'Votre ville ou aéroport', swap: 'Inverser départ et arrivée', to: 'Arrivée', toPh: 'Ville ou aéroport d\'arrivée', go: 'Aller', ret: 'Retour', oneway: 'Aller simple', pax: 'Voyageurs', see: 'Voir les vols et les prix', note: 'Prix en direct sur Escale, notre comparateur partenaire. L\'aéroport proposé est déduit de votre connexion (ou de votre position si vous touchez 📍), uniquement pour ce choix : rien n\'est enregistré.', pickFrom: 'Choisissez une ville de départ dans la liste.', pickTo: 'Choisissez une ville d\'arrivée dans la liste.', same: 'Le départ et l\'arrivée sont identiques.', forW: function (w, c) { return 'Pour « ' + w + ' » · ' + c; }, toW: function (c) { return 'Vers ' + c; }, last: '📍 Votre dernier départ. Touchez 📍 pour vous localiser.', finding: '📍 Recherche de l\'aéroport le plus proche…', type: 'Tapez votre ville de départ, ou touchez 📍 pour vous localiser.' },
    it: { noGeo: 'La localizzazione non è disponibile su questo browser: digita la tua città.', searching: '📍 Ricerca della tua posizione…', noAir: 'Nessun aeroporto trovato vicino a te: digita la tua città.', near: function (c, k) { return '📍 Partenza più vicina a te: ' + c + ' (' + k + '). Modificabile.'; }, denied: 'Localizzazione rifiutata: digita la città di partenza.', lost: 'Posizione non trovata: digita la città di partenza.', guess: function (c, k) { return '📍 Partenza proposta vicino a te: ' + c + ' (' + k + '). Non è giusta? Digita la tua città o tocca 📍.'; }, me: 'Localizzami', title: '✈️ Cerca un volo', close: 'Chiudi', from: 'Partenza', fromPh: 'La tua città o aeroporto', swap: 'Inverti partenza e arrivo', to: 'Arrivo', toPh: 'Città o aeroporto di arrivo', go: 'Andata', ret: 'Ritorno', oneway: 'Solo andata', pax: 'Passeggeri', see: 'Vedi voli e prezzi', note: 'Prezzi in tempo reale su Escale, il nostro comparatore partner. L\'aeroporto proposto è dedotto dalla tua connessione (o dalla tua posizione se tocchi 📍), solo per questa scelta: nulla viene salvato.', pickFrom: 'Scegli una città di partenza dalla lista.', pickTo: 'Scegli una città di arrivo dalla lista.', same: 'Partenza e arrivo coincidono.', forW: function (w, c) { return 'Per «' + w + '» · ' + c; }, toW: function (c) { return 'Verso ' + c; }, last: '📍 La tua ultima partenza. Tocca 📍 per localizzarti.', finding: '📍 Ricerca dell\'aeroporto più vicino…', type: 'Digita la città di partenza, o tocca 📍 per localizzarti.' },
    en: { noGeo: 'Location is not available in this browser: type your city.', searching: '📍 Finding your location…', noAir: 'No airport found near you: type your city.', near: function (c, k) { return '📍 Nearest departure: ' + c + ' (' + k + '). You can change it.'; }, denied: 'Location refused: type your departure city.', lost: 'Location not found: type your departure city.', guess: function (c, k) { return '📍 Suggested departure near you: ' + c + ' (' + k + '). Not right? Type your city or tap 📍.'; }, me: 'Locate me', title: '✈️ Search flights', close: 'Close', from: 'From', fromPh: 'Your city or airport', swap: 'Swap departure and arrival', to: 'To', toPh: 'Arrival city or airport', go: 'Depart', ret: 'Return', oneway: 'One way', pax: 'Travellers', see: 'See flights and prices', note: 'Live prices on Escale, our partner comparison site. The suggested airport is based on your connection (or your location if you tap 📍), only for this choice: nothing is stored.', pickFrom: 'Choose a departure city from the list.', pickTo: 'Choose an arrival city from the list.', same: 'Departure and arrival are the same.', forW: function (w, c) { return 'For “' + w + '” · ' + c; }, toW: function (c) { return 'To ' + c; }, last: '📍 Your last departure. Tap 📍 to locate yourself.', finding: '📍 Finding the nearest airport…', type: 'Type your departure city, or tap 📍 to locate yourself.' }
  };
  var X = TX[LG] || TX.fr;
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var saved = function () { try { return JSON.parse(localStorage.getItem(FROM)) || null; } catch (e) { return null; } };
  var save = function (code, text) { try { localStorage.setItem(FROM, JSON.stringify({ code: code, text: text })); } catch (e) {} };
  var geo = null;
  function loadGeo(cb) {
    if (geo) return cb(geo);
    fetch('/assets/data/airports-geo.json').then(function (r) { return r.json(); }).then(function (g) { geo = g; cb(g); }).catch(function () {});
  }
  // Aéroport le plus proche (les grands aéroports sont favorisés), puis code « tous les aéroports » de la ville s'il existe.
  function nearest(lat, lon, cb) {
    ac.load(function (list) {
      loadGeo(function (g) {
        var best = null, bestD = 1e9, rad = Math.PI / 180;
        Object.keys(g).forEach(function (code) {
          var p = g[code];
          var x = (p[1] - lon) * rad * Math.cos((p[0] + lat) / 2 * rad), y = (p[0] - lat) * rad;
          var d = Math.sqrt(x * x + y * y) * 6371 + (p[2] ? 0 : 60);
          if (d < bestD) { bestD = d; best = code; }
        });
        var a = list.filter(function (x) { return x.code === best; })[0];
        if (!a) return cb(null);
        var metro = list.filter(function (x) { return x.all && x.c === a.c && x.cc === a.cc; })[0];
        cb(metro || a, Math.round(bestD));
      });
    });
  }
  // Bouton « Me localiser » sur un champ Départ.
  function locate(label, status, auto) {
    if (!navigator.geolocation) { if (!auto) say(status, X.noGeo); return; }
    say(status, X.searching);
    navigator.geolocation.getCurrentPosition(function (pos) {
      nearest(pos.coords.latitude, pos.coords.longitude, function (a) {
        if (!a) { say(status, X.noAir); return; }
        label.acChoose(a);
        say(status, X.near(a.city, a.code));
      });
    }, function (err) {
      say(status, err.code === 1 ? X.denied : X.lost);
      if (auto) label.querySelector('input[type=text]').focus();
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 6 * 36e5 });
  }
  function say(el, t) { if (el) { el.textContent = t; el.hidden = !t; } }
  // Sans aucune demande : position GPS si le visiteur l'a déjà autorisée, sinon ville approximative de la connexion.
  var approx = null;
  function quietLocate(label, status, done) {
    function byIp() {
      (approx || (approx = fetch('/api/geo', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; })))
        .then(function (g) {
          if (!g || g.lat == null) { done && done(false); return; }
          nearest(g.lat, g.lon, function (a) {
            if (!a) { done && done(false); return; }
            label.acChoose(a);
            say(status, X.guess(a.city, a.code));
            done && done(true);
          });
        });
    }
    if (navigator.permissions && navigator.geolocation) {
      navigator.permissions.query({ name: 'geolocation' }).then(function (p) {
        if (p.state === 'granted') locate(label, status, true); else byIp();
      }).catch(byIp);
    } else byIp();
  }
  function addLocate(label, status) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'ac-locate';
    b.setAttribute('aria-label', X.me);
    b.title = X.me;
    b.textContent = '📍';
    b.addEventListener('click', function () { locate(label, status, false); });
    label.appendChild(b);
  }
  var ddmm = function (d) { return d.slice(8, 10) + d.slice(5, 7); };
  var day = function (offset) { var d = new Date(Date.now() + offset * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  // Formulaire « Vols » de l'accueil et des pages ville : départ mémorisé et bouton de localisation.
  Array.prototype.slice.call(document.querySelectorAll('.book-form[data-pane=vols]')).forEach(function (f) {
    var label = f.querySelector('input[name=from]').closest('.ac');
    var status = document.createElement('p');
    status.className = 'ac-status'; status.hidden = true; status.setAttribute('aria-live', 'polite');
    label.after(status);
    addLocate(label, status);
    var s = saved();
    if (s && s.code !== f.elements.to.value) { f.elements['from-q'].value = s.text; f.elements.from.value = s.code; }
    else if ('IntersectionObserver' in window) {
      // Le départ par défaut (Paris) est remplacé par la ville la plus proche quand le module devient visible.
      var io = new IntersectionObserver(function (en) {
        if (!en[0].isIntersecting) return;
        io.disconnect();
        var before = f.elements.from.value;
        quietLocate(label, status, function (ok) {
          if (ok && f.elements.from.value === f.elements.to.value) { f.elements['from-q'].value = ''; f.elements.from.value = before; say(status, ''); }
        });
      });
      io.observe(f);
    }
    f.addEventListener('submit', function () { if (f.elements.from.value) save(f.elements.from.value, f.elements['from-q'].value); });
  });

  // Fenêtre ouverte par les boutons « Chercher un vol » des fiches.
  var triggers = Array.prototype.slice.call(document.querySelectorAll('[data-flight]'));
  if (!triggers.length) return;
  var base = '';
  var dlg = document.createElement('div');
  dlg.className = 'fdlg';
  dlg.hidden = true;
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');
  dlg.setAttribute('aria-labelledby', 'fdlg-t');
  dlg.innerHTML = '<div class="fdlg-box">' +
    '<div class="fdlg-head"><h2 id="fdlg-t">' + X.title + '</h2><button type="button" class="fdlg-x" aria-label="' + X.close + '">✕</button></div>' +
    '<p class="fdlg-sub"></p>' +
    '<form class="fdlg-form" novalidate>' +
    '<label class="ac">' + X.from + '<input type="text" name="from-q" placeholder="' + X.fromPh + '" autocomplete="off" required role="combobox" aria-autocomplete="list" aria-expanded="false"><input type="hidden" name="from"><ul class="ac-list" role="listbox" hidden></ul></label>' +
    '<p class="ac-status" aria-live="polite" hidden></p>' +
    '<button type="button" class="fdlg-swap" aria-label="' + X.swap + '">⇅</button>' +
    '<label class="ac">' + X.to + '<input type="text" name="to-q" placeholder="' + X.toPh + '" autocomplete="off" required role="combobox" aria-autocomplete="list" aria-expanded="false"><input type="hidden" name="to"><ul class="ac-list" role="listbox" hidden></ul></label>' +
    '<div class="fdlg-row"><label>' + X.go + '<input type="date" name="dep" required></label><label>' + X.ret + '<input type="date" name="ret"></label></div>' +
    '<div class="fdlg-row"><label class="fdlg-check"><input type="checkbox" name="oneway"> ' + X.oneway + '</label><label>' + X.pax + '<select name="pax"><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option><option>6</option><option>7</option><option>8</option><option>9</option></select></label></div>' +
    '<button class="btn fdlg-go" type="submit">' + X.see + '</button>' +
    '<p class="fdlg-note">' + X.note + '</p>' +
    '</form></div>';
  document.body.appendChild(dlg);
  var form = dlg.querySelector('form');
  var labels = dlg.querySelectorAll('.ac');
  var fromL = labels[0], toL = labels[1];
  var status = dlg.querySelector('.ac-status');
  ac.bind(fromL); ac.bind(toL);
  addLocate(fromL, status);
  var last = null;
  function close() { dlg.hidden = true; document.body.style.overflow = ''; if (last) last.focus(); }
  dlg.querySelector('.fdlg-x').addEventListener('click', close);
  dlg.addEventListener('click', function (e) { if (e.target === dlg) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !dlg.hidden) close(); });
  form.elements.oneway.addEventListener('change', function () { form.elements.ret.disabled = form.elements.oneway.checked; });
  form.elements.dep.addEventListener('change', function () {
    form.elements.ret.min = form.elements.dep.value;
    if (form.elements.ret.value && form.elements.ret.value < form.elements.dep.value) form.elements.ret.value = form.elements.dep.value;
  });
  dlg.querySelector('.fdlg-swap').addEventListener('click', function () {
    var e = form.elements, a = [e['from-q'].value, e.from.value];
    e['from-q'].value = e['to-q'].value; e.from.value = e.to.value;
    e['to-q'].value = a[0]; e.to.value = a[1];
  });
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var e = form.elements;
    if (!e.from.value) { e['from-q'].setCustomValidity(X.pickFrom); e['from-q'].reportValidity(); return; }
    if (!e.to.value) { e['to-q'].setCustomValidity(X.pickTo); e['to-q'].reportValidity(); return; }
    if (!e.dep.value) { e.dep.reportValidity(); return; }
    if (e.from.value === e.to.value) { e['to-q'].setCustomValidity(X.same); e['to-q'].reportValidity(); return; }
    save(e.from.value, e['from-q'].value);
    var ret = e.oneway.checked || !e.ret.value ? '' : ddmm(e.ret.value);
    window.open(base + e.from.value + ddmm(e.dep.value) + e.to.value + ret + e.pax.value, '_blank', 'noopener');
  });
  ['from-q', 'to-q'].forEach(function (n) { form.elements[n].addEventListener('input', function () { form.elements[n].setCustomValidity(''); }); });

  triggers.forEach(function (t) {
    t.addEventListener('click', function (ev) {
      ev.preventDefault();
      var d = JSON.parse(t.getAttribute('data-flight'));
      var e = form.elements;
      base = d.base;
      last = t;
      dlg.querySelector('.fdlg-sub').textContent = d.what ? X.forW(d.what, d.toName) : X.toW(d.toName);
      e.dep.min = day(0); e.ret.min = d.dep || day(0);
      e.dep.value = d.dep && d.dep >= day(0) ? d.dep : day(30);
      e.ret.value = d.ret && d.ret > e.dep.value ? d.ret : '';
      ac.load(function (list) {
        var to = list.filter(function (a) { return a.code === d.to; })[0];
        if (to) toL.acChoose(to); else { e['to-q'].value = d.toName; e.to.value = d.to; }
      });
      dlg.hidden = false;
      document.body.style.overflow = 'hidden';
      var s = saved();
      if (s && s.code !== d.to) {
        e['from-q'].value = s.text; e.from.value = s.code;
        say(status, X.last);
        setTimeout(function () { form.querySelector('.fdlg-go').focus(); }, 30);
      } else if (!e.from.value) {
        say(status, X.finding);
        quietLocate(fromL, status, function (ok) {
          if (ok && e.from.value === d.to) { e['from-q'].value = ''; e.from.value = ''; ok = false; }
          if (!ok) { say(status, X.type); e['from-q'].focus(); }
        });
      }
    });
  });
})();

// ---------- Accueil animé : mot qui change, carrousel, halo qui suit la souris ----------
(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var rot = document.querySelector('[data-rotate]');
  if (rot && !reduce) {
    var words = JSON.parse(rot.getAttribute('data-rotate'));
    var i = 0;
    setInterval(function () {
      var b = rot.querySelector('b');
      b.classList.remove('in');
      b.classList.add('out');
      setTimeout(function () {
        i = (i + 1) % words.length;
        b.textContent = words[i];
        b.classList.remove('out');
        void b.offsetWidth;
        b.classList.add('in');
      }, 420);
    }, 2600);
  }
  document.querySelectorAll('[data-rail]').forEach(function (rail) {
    var track = rail.querySelector('.rail-track');
    rail.querySelectorAll('.rail-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var step = track.clientWidth * 0.85;
        track.scrollBy({ left: btn.classList.contains('prev') ? -step : step, behavior: reduce ? 'auto' : 'smooth' });
      });
    });
  });
  var spot = document.querySelector('[data-spot]');
  if (spot && !reduce && window.matchMedia('(pointer: fine)').matches) {
    var raf = 0;
    spot.addEventListener('pointermove', function (ev) {
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = 0;
        var r = spot.getBoundingClientRect();
        spot.style.setProperty('--mx', ((ev.clientX - r.left) / r.width * 100) + '%');
        spot.style.setProperty('--my', ((ev.clientY - r.top) / r.height * 100) + '%');
      });
    });
  }
})();

// Barre « Billets » : apparaît quand l'encart billets sort de l'écran.
(function () {
  var bar = document.querySelector('[data-buybar]');
  var box = document.querySelector('[data-tixbox]');
  if (!bar || !box || !('IntersectionObserver' in window)) return;
  bar.hidden = false;
  new IntersectionObserver(function (en) {
    bar.classList.toggle('on', !en[0].isIntersecting && en[0].boundingClientRect.top < 0);
  }).observe(box);
})();

// Partage d'une fiche : menu de partage du téléphone, sinon copie du lien.
(function () {
  function copy(btn, url) {
    var done = function () { var t = btn.textContent; btn.textContent = btn.getAttribute('data-done') || 'OK'; setTimeout(function () { btn.textContent = t; }, 1800); };
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, function () { window.prompt('', url); });
    else window.prompt('', url);
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest && ev.target.closest('[data-share],[data-copy]');
    if (!b) return;
    var url = b.getAttribute('data-share') || b.getAttribute('data-copy');
    if (b.hasAttribute('data-share') && navigator.share) {
      navigator.share({ title: b.getAttribute('data-share-title') || document.title, url: url }).catch(function () {});
    } else copy(b, url);
  });
})();

// Accueil : « Près de chez vous » (ville approximative donnée par Cloudflare, ou position précise sur demande).
(function () {
  var box = document.querySelector('[data-near]');
  var raw = document.getElementById('near-data');
  if (!box || !raw) return;
  var cities = [];
  var src = raw.getAttribute('data-src');
  try { if (!src) cities = JSON.parse(raw.textContent); } catch (e) { return; }
  // Les villes sont chargées au premier besoin (fichier à part : accueil plus léger).
  var ready = src ? null : Promise.resolve(cities);
  function load() {
    if (!ready) ready = fetch(src).then(function (r) { return r.ok ? r.json() : []; }).then(function (d) { cities = d || []; return cities; }).catch(function () { return []; });
    return ready;
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function km(a, b, c, d) {
    var r = Math.PI / 180, x = Math.sin((c - a) * r / 2), y = Math.sin((d - b) * r / 2);
    return 12742 * Math.asin(Math.sqrt(x * x + Math.cos(a * r) * Math.cos(c * r) * y * y));
  }
  function show(lat, lon, max) {
    var best = null, dist = 1e9;
    cities.forEach(function (c) { var k = km(lat, lon, c.la, c.lo); if (k < dist) { dist = k; best = c; } });
    if (!best || dist > (max || 150)) return false;
    box.querySelector('[data-near-city]').textContent = best.n;
    var cu = box.getAttribute('data-city-url');
    box.querySelector('[data-near-link]').href = cu ? cu.replace('{s}', best.s) : '/ville/' + best.s + '/';
    box.querySelector('[data-near-list]').innerHTML = best.e.map(function (e) {
      return '<a class="near-item" href="' + e.u + '"><span class="near-img">' + (e.i ? '<img src="' + esc(e.i) + '" alt="" loading="lazy">' : e.k) + '</span><span><strong>' + esc(e.t) + '</strong><small>' + esc(e.d) + ' · ' + esc(e.v) + '</small></span></a>';
    }).join('');
    var foot = box.getAttribute('data-foot');
    box.querySelector('[data-near-chips]').innerHTML = foot ? foot.replace('{c}', best.c) : '<a href="/ville/' + best.s + '/ce-soir/">🌙 Ce soir</a> · <a href="/ville/' + best.s + '/ce-week-end/">📅 Ce week-end' + (best.w ? ' (' + best.w + ')' : '') + '</a> · <a href="/ville/' + best.s + '/gratuit/">🎁 Gratuit</a> · ' + best.c + ' événements à venir';
    box.hidden = false;
    try { localStorage.setItem('allonsy.near', JSON.stringify({ la: lat, lo: lon, t: Date.now() })); } catch (e) {}
    return true;
  }
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem('allonsy.near') || 'null'); } catch (e) {}
  if (saved && Date.now() - saved.t < 30 * 864e5) load().then(function () { show(saved.la, saved.lo, 300); });
  else fetch('/api/geo', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (g) { if (g.lat) load().then(function () { show(g.lat, g.lon); }); }).catch(function () {});
  var precise = box.querySelector('[data-near-precise]');
  if (precise) precise.addEventListener('click', function () {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(function (p) {
      load().then(function () { if (!show(p.coords.latitude, p.coords.longitude, 400)) { precise.textContent = box.getAttribute('data-none') || 'Aucune grande ville couverte près de vous pour le moment.'; } });
    }, function () {}, { maximumAge: 6e5, timeout: 10000 });
  });
})();

// Langue : un visiteur dont le navigateur est réglé dans une autre langue du site se voit proposer
// la version de la page dans sa langue (jamais de redirection automatique). Son choix est retenu.
(function () {
  var page = (document.documentElement.lang || 'fr').slice(0, 2);
  var alts = {};
  Array.prototype.forEach.call(document.querySelectorAll('link[rel=alternate][hreflang]'), function (l) {
    var h = l.getAttribute('hreflang');
    if (/^(fr|en|it)$/.test(h)) alts[h] = l.getAttribute('href');
  });
  var KEY = 'allonsy.lang';
  var chosen = null;
  try { chosen = localStorage.getItem(KEY); } catch (e) {}
  // Un clic sur FR / EN / IT dans l'en-tête vaut choix de langue.
  Array.prototype.forEach.call(document.querySelectorAll('.lang-switch a[hreflang]'), function (a) {
    a.addEventListener('click', function () { try { localStorage.setItem(KEY, a.getAttribute('hreflang')); } catch (e) {} });
  });
  var want = chosen;
  if (!want) {
    var langs = navigator.languages || [navigator.language || ''];
    for (var i = 0; i < langs.length && !want; i++) { var l = String(langs[i]).slice(0, 2).toLowerCase(); if (/^(fr|en|it)$/.test(l)) want = l; }
  }
  if (!want || want === page || !alts[want]) return;
  try { if (sessionStorage.getItem('allonsy.langbar')) return; } catch (e) {}
  var T = {
    it: { msg: '🇮🇹 Questa pagina è disponibile in italiano', go: 'Apri in italiano', no: 'Resta qui' },
    en: { msg: '🇬🇧 This page is available in English', go: 'Open in English', no: 'Stay here' },
    fr: { msg: '🇫🇷 Cette page existe en français', go: 'Voir en français', no: 'Rester ici' },
  }[want];
  var bar = document.createElement('div');
  bar.className = 'langbar';
  bar.setAttribute('lang', want);
  bar.innerHTML = '<span>' + T.msg + '</span><a class="langbar-go" href="' + alts[want].replace(/^https?:\/\/[^/]+/, '') + '" hreflang="' + want + '">' + T.go + ' →</a><button type="button" class="langbar-x">' + T.no + '</button>';
  bar.querySelector('.langbar-go').addEventListener('click', function () { try { localStorage.setItem(KEY, want); } catch (e) {} });
  bar.querySelector('.langbar-x').addEventListener('click', function () {
    bar.remove();
    try { sessionStorage.setItem('allonsy.langbar', '1'); if (!chosen) localStorage.setItem(KEY, page); } catch (e) {}
  });
  // Accueil : dans le grand bandeau (qui remonte sous l'en-tête) ; ailleurs, en haut du contenu.
  var hx = document.querySelector('.hx-text');
  var main = hx || document.querySelector('main') || document.body;
  if (hx) bar.classList.add('langbar-hx');
  main.insertBefore(bar, main.firstChild);
})();

// Accueil : les villes du pays du visiteur passent en premier (tuiles et volets par pays).
(function () {
  var tiles = document.querySelector('.ctiles');
  var groups = document.querySelector('.cgroups');
  if (!tiles && !groups) return;
  fetch('/api/geo', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (g) {
    var cc = String(g.country || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) return;
    if (tiles) {
      var mine = Array.prototype.filter.call(tiles.children, function (t) { return t.getAttribute('data-cc') === cc; });
      if (mine.length && mine[0] !== tiles.firstElementChild) {
        var big = tiles.querySelector('.big');
        if (big) big.classList.remove('big');
        mine.slice().reverse().forEach(function (t) { tiles.insertBefore(t, tiles.firstChild); });
        tiles.firstElementChild.classList.add('big');
      }
    }
    if (groups) {
      var grp = groups.querySelector('[data-cc="' + cc + '"]');
      // Accueils français et italien : leur pays reste en tête, celui du visiteur vient juste après.
      var lead = groups.querySelector('[data-cc="' + (groups.getAttribute('data-first') || '-') + '"]');
      if (grp && grp !== lead) { groups.insertBefore(grp, lead ? lead.nextSibling : groups.firstChild); grp.classList.add('mine'); grp.open = true; }
    }
    // Sélections de l'accueil (à l'affiche, tournées, billets, grands rendez-vous) : le pays du visiteur d'abord.
    if (document.querySelector('.hx')) {
      document.querySelectorAll('main .rail-track, main .tours, main .rub .grid').forEach(function (box) {
        var kids = Array.prototype.slice.call(box.children);
        var mine = kids.filter(function (k) { return (k.getAttribute('data-cc') || (k.querySelector('[data-cc]') || { getAttribute: function () { return ''; } }).getAttribute('data-cc')) === cc; });
        if (!mine.length || mine.length === kids.length) return;
        mine.slice().reverse().forEach(function (k) { box.insertBefore(k, box.firstChild); });
      });
    }
  }).catch(function () {});
})();

// Accueil : sommaire des rubriques collé sous l'en-tête, rubrique en cours surlignée.
(function () {
  var nav = document.querySelector('.rnav');
  if (!nav) return;
  var top = document.querySelector('.top');
  function setH() { if (top) document.documentElement.style.setProperty('--toph', top.offsetHeight + 'px'); }
  setH();
  window.addEventListener('resize', setH);
  var links = Array.prototype.slice.call(nav.querySelectorAll('a'));
  if (!('IntersectionObserver' in window)) return;
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (!en.isIntersecting) return;
      links.forEach(function (a) {
        var on = a.getAttribute('href') === '#' + en.target.id;
        a.classList.toggle('on', on);
        var ul = nav.querySelector('ul');
        if (on && ul.scrollWidth > ul.clientWidth && ul.scrollTo) ul.scrollTo({ left: a.offsetLeft - ul.offsetLeft - 16, behavior: 'smooth' });
      });
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  links.forEach(function (a) { var t = document.getElementById(a.getAttribute('href').slice(1)); if (t) io.observe(t); });
})();

// Formulaire « Mettre à la une » : lien de la fiche prérempli depuis le bouton d'une fiche événement (?e=…).
(function () {
  var input = document.querySelector('[data-promo-event]');
  var slug = input && new URLSearchParams(location.search).get('e');
  if (!slug || !/^[a-z0-9-]{3,200}$/.test(slug) || input.value) return;
  var base = { it: '/it/evento/', en: '/en/event/' }[(document.documentElement.lang || 'fr').slice(0, 2)] || '/evenement/';
  input.value = location.origin + base + slug + '/';
})();

// Transition carte → fiche : le nom n'est posé que sur la carte touchée (avant : sur toutes, ce qui alourdissait les listes).
document.addEventListener('click', function (ev) {
  var a = ev.target.closest && ev.target.closest('.card-link'), t = a && a.querySelector('.card-top'), m = a && /\/evenement\/([^\/]+)\//.exec(a.getAttribute('href'));
  if (!t || !m) return;
  document.querySelectorAll('.card-top[style*="view-transition-name"]').forEach(function (x) { x.style.viewTransitionName = ''; });
  t.style.viewTransitionName = 'ev-' + m[1];
});
