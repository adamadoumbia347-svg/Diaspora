// Moteur de recherche d'Allonsy : comprend « gratuit », « ce week-end », « à Nantes »…,
// tolère les fautes de frappe et classe les résultats par pertinence. Tout se passe dans le navigateur.
(function () {
  var data = null;
  var waiting = [];

  var STOP = ' a au aux de des du d l le la les en et ou pour sur dans un une ce cet cette ces quoi que qui faire sortie sorties sortir evenement evenements agenda programme the in at of to on et ';
  // Mots courants → mots présents dans l'index.
  var SYN = {
    expo: ['exposition'], expos: ['exposition'], musee: ['exposition', 'musee'], theatre: ['theatre', 'spectacle'], humour: ['humour', 'spectacle'],
    standup: ['humour', 'spectacle'], comedie: ['comedie', 'spectacle'], danse: ['danse', 'spectacle'], cirque: ['cirque', 'spectacle'],
    opera: ['opera'], foot: ['football', 'foot'], football: ['football', 'foot'], match: ['match', 'sport'], rugby: ['rugby'], basket: ['basket'],
    tennis: ['tennis'], film: ['cinema', 'film'], films: ['cinema', 'film'], cine: ['cinema'], ciné: ['cinema'], movie: ['cinema'],
    concert: ['concert'], concerts: ['concert'], live: ['concert', 'live'], musique: ['concert', 'musique'], dj: ['dj', 'soiree'],
    techno: ['techno', 'soiree', 'electro'], electro: ['electro', 'soiree', 'techno'], fete: ['festival', 'fete', 'soiree'], festoche: ['festival'],
    soiree: ['soiree'], club: ['soiree', 'club'], bouffe: ['gastronomie'], manger: ['gastronomie'], resto: ['gastronomie'], vin: ['vin', 'gastronomie'],
    conf: ['conference'], debat: ['conference', 'debat'], rencontre: ['conference', 'rencontre'], enfant: ['enfant', 'famille'], enfants: ['enfant', 'famille'],
    kids: ['enfant', 'famille'], famille: ['famille', 'enfant'], noel: ['noel'], xmas: ['noel'], christmas: ['noel'],
  };
  var MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
  var WHEN_LABEL = { today: "Aujourd'hui", tonight: 'Ce soir', tomorrow: 'Demain', weekend: 'Ce week-end', week: '7 prochains jours', month: '30 prochains jours' };

  function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function words(s) { return norm(s).split(' ').filter(Boolean); }
  // Mot ramené au singulier simple (« concerts » → « concert »).
  function stem(w) { return w.length > 4 && /[sx]$/.test(w) ? w.slice(0, -1) : w; }

  // Distance d'édition bornée (fautes de frappe).
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prev = [], cur, i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur = [i];
      var best = i;
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev[j - 2] + 1);
        if (cur[j] < best) best = cur[j];
      }
      if (best > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }

  function prepare(d) {
    var now = Date.now();
    d.ev = d.ev.filter(function (e) { return e.n > now; });
    d.ev.forEach(function (e) {
      e.f_ = [[words(e.t).map(stem), 3], [words(e.a).map(stem), 3], [words(e.v).map(stem), 2], [words(e.c), 2.5], [words(e.k).map(stem), 1.5]];
    });
    d.pg.forEach(function (p) { p.f_ = [[words(p.t).map(stem), 3], [words(p.x).map(stem), 1.5]]; });
    // Vocabulaire de l'index : un mot qui y figure (ou en début de mot) n'est pas traité comme une faute de frappe.
    var vocab = {};
    d.ev.concat(d.pg).forEach(function (x) { x.f_.forEach(function (f) { f[0].forEach(function (t) { vocab[t] = 1; }); }); });
    d.vocab = Object.keys(vocab);
    // Villes connues, de la plus longue à la plus courte (« new york » avant « york »).
    var seen = {};
    d.cities = [];
    d.ev.forEach(function (e) {
      if (seen[e.y]) { seen[e.y].n++; return; }
      seen[e.y] = { slug: e.y, name: e.c, key: norm(e.c), n: 1 };
      d.cities.push(seen[e.y]);
    });
    d.cities.sort(function (a, b) { return b.key.length - a.key.length; });
    return d;
  }

  function load(cb) {
    if (data) return cb(data);
    waiting.push(cb);
    if (waiting.length > 1) return;
    fetch('/assets/search.json').then(function (r) { return r.json(); }).then(function (d) {
      data = prepare(Array.isArray(d) ? { ev: d, pg: [] } : d);
      var w = waiting; waiting = [];
      w.forEach(function (f) { f(data); });
    }).catch(function () { waiting = []; });
  }

  // Bornes de dates (heure locale du visiteur).
  function range(when) {
    var d = new Date(); d.setHours(0, 0, 0, 0);
    var day = 864e5, t = d.getTime(), dow = d.getDay();
    if (when === 'today') return [Date.now(), t + day];
    if (when === 'tonight') return [Math.max(Date.now(), t + 17 * 36e5), t + day + 4 * 36e5];
    if (when === 'tomorrow') return [t + day, t + 2 * day];
    if (when === 'weekend') {
      var fri = dow === 0 ? t - 2 * day : dow === 6 ? t - day : t + (5 - dow) * day;
      return [Math.max(Date.now(), fri + 17 * 36e5), fri + 3 * day];
    }
    if (when === 'week') return [Date.now(), t + 8 * day];
    if (when === 'month') return [Date.now(), t + 31 * day];
    var m = /^m(\d+)-(\d+)$/.exec(when || '');
    if (m) { var a = new Date(+m[2], +m[1], 1).getTime(); return [Math.max(Date.now(), a), new Date(+m[2], +m[1] + 1, 1).getTime()]; }
    return null;
  }

  // Lecture de la requête : intentions (date, gratuit, ville) et mots restants.
  function parse(raw, d) {
    var q = ' ' + norm(raw) + ' ';
    var out = { when: '', free: false, city: '', tags: [], words: [] };
    function take(re, fn) { var m = re.exec(q); if (m) { q = q.replace(m[0], ' '); fn(m); } }
    take(/ (ce soir|cette nuit|tonight|stasera) /, function (m) { out.when = 'tonight'; out.tags.push(['when', m[1]]); });
    take(/ (aujourd hui|aujourdhui|auj|today|oggi) /, function (m) { out.when = 'today'; out.tags.push(['when', m[1]]); });
    take(/ (apres demain) /, function () {});
    take(/ (demain|tomorrow|domani) /, function (m) { out.when = 'tomorrow'; out.tags.push(['when', m[1]]); });
    take(/ (ce |le )?(week end|weekend|we|wknd|fin de semaine) /, function (m) { out.when = 'weekend'; out.tags.push(['when', m[0].trim()]); });
    take(/ (cette semaine|this week|7 jours) /, function (m) { out.when = 'week'; out.tags.push(['when', m[1]]); });
    take(/ (ce mois ci|ce mois|this month|30 jours) /, function (m) { out.when = 'month'; out.tags.push(['when', m[1]]); });
    take(new RegExp(' (en )?(' + MONTHS.join('|') + ')( (20\\d\\d))? '), function (m) {
      var mi = MONTHS.indexOf(m[2]), now = new Date();
      var y = m[4] ? +m[4] : (mi < now.getMonth() ? now.getFullYear() + 1 : now.getFullYear());
      out.when = 'm' + mi + '-' + y; out.tags.push(['when', m[0].trim()]);
      WHEN_LABEL[out.when] = m[2].charAt(0).toUpperCase() + m[2].slice(1) + ' ' + y;
    });
    take(/ (gratuits?|gratuites?|gratos|free|gratis|entree libre) /, function (m) { out.free = true; out.tags.push(['free', m[1]]); });
    if (d) {
      for (var i = 0; i < d.cities.length; i++) {
        var c = d.cities[i];
        if (q.indexOf(' ' + c.key + ' ') !== -1) { q = q.replace(' ' + c.key + ' ', ' '); out.city = c.slug; out.cityName = c.name; out.tags.push(['city', c.key]); break; }
      }
    }
    out.words = q.split(' ').filter(function (w) { return w && STOP.indexOf(' ' + w + ' ') === -1; }).map(stem);
    return out;
  }

  // Force de la correspondance entre un mot cherché et les mots d'un champ.
  var exactOnly = {};
  function known(w) {
    if (exactOnly[w] != null) return exactOnly[w];
    var alts = (SYN[w] || []).concat(w);
    return (exactOnly[w] = data.vocab.some(function (t) { return alts.some(function (x) { return t.indexOf(stem(x)) === 0; }); }));
  }
  function matchWord(w, toks) {
    var fuzzy = !known(w);
    var best = 0, alts = SYN[w] || [w];
    if (alts.indexOf(w) === -1) alts = alts.concat(w);
    for (var a = 0; a < alts.length; a++) {
      var x = stem(alts[a]);
      for (var i = 0; i < toks.length; i++) {
        var t = toks[i];
        if (t === x) return 1;
        if (t.indexOf(x) === 0) best = Math.max(best, x.length >= 3 ? 0.85 : 0.6);
        else if (fuzzy && x.length >= 4) {
          var max = x.length >= 8 ? 2 : 1;
          if (lev(x, t, max) <= max || (t.length > x.length && lev(x, t.slice(0, x.length), max) <= max)) best = Math.max(best, 0.55);
        }
      }
    }
    return best;
  }
  function scoreFields(ws, fields) {
    var total = 0;
    for (var i = 0; i < ws.length; i++) {
      var best = 0;
      for (var f = 0; f < fields.length; f++) {
        var m = matchWord(ws[i], fields[f][0]);
        if (m) best = Math.max(best, m * fields[f][1]);
      }
      if (!best) return 0;
      total += best;
    }
    return total;
  }

  // Recherche complète : { ev: [...], pg: [...], q: requête analysée }.
  function search(raw, opts) {
    opts = opts || {};
    var d = data, q = parse(raw, d);
    var city = opts.city || q.city, cat = opts.cat || '', when = opts.when || q.when, free = opts.free || q.free;
    var r = range(when);
    var ev = [];
    d.ev.forEach(function (e) {
      if (city && e.y !== city) return;
      if (cat && e.z !== cat) return;
      if (free && !e.f) return;
      if (r && (e.s >= r[1] || e.n <= r[0])) return;
      var sc = q.words.length ? scoreFields(q.words, e.f_) : 1;
      if (sc) ev.push([sc, e]);
    });
    ev.sort(opts.sort === 'date'
      ? function (a, b) { return a[1].s - b[1].s; }
      : function (a, b) {
        // À pertinence égale, ce qui commence dans la période passe avant les longues expositions déjà en cours.
        var ia = r && a[1].s < r[0] ? 1 : 0, ib = r && b[1].s < r[0] ? 1 : 0;
        return b[0] - a[0] || ia - ib || a[1].s - b[1].s;
      });
    var pg = [];
    if (q.words.length || q.tags.length) {
      d.pg.forEach(function (p) {
        // Pages d'une ville : seulement si cette ville est demandée.
        if (p.y && p.y !== city) return;
        if (q.free && /\/gratuit\/$/.test(p.u) === false && !q.words.length && !p.y) return;
        var ws = q.words.slice();
        if (city && p.y) ws.push(stem(norm(p.t).split(' ').pop()));
        if (q.free) ws.push('gratuit');
        if (q.when === 'weekend') ws.push('weekend');
        if (!ws.length) return;
        var sc = scoreFields(ws, p.f_);
        if (sc) pg.push([sc + (p.w || 0) * 0.3, p]);
      });
      pg.sort(function (a, b) { return b[0] - a[0]; });
    }
    return { ev: ev.map(function (x) { return x[1]; }), pg: pg.map(function (x) { return x[1]; }), q: q, when: when, free: free, city: city };
  }

  // Met en valeur les mots trouvés dans un titre.
  function mark(text, ws) {
    if (!ws.length) return esc(text);
    return String(text).split(/(\s+)/).map(function (part) {
      var n = norm(part);
      var hit = n && ws.some(function (w) { var alts = (SYN[w] || []).concat(w), fz = data && !known(w); return alts.some(function (x) { x = stem(x); var mx = x.length >= 8 ? 2 : 1; return n.indexOf(x) === 0 || (fz && x.length >= 4 && lev(x, n.slice(0, x.length), mx) <= mx); }); });
      return hit ? '<mark>' + esc(part) + '</mark>' : esc(part);
    }).join('');
  }

  var RECENT = 'allonsy.recent';
  function recent() { try { return JSON.parse(localStorage.getItem(RECENT)) || []; } catch (e) { return []; } }
  function remember(q) {
    q = String(q || '').trim();
    if (q.length < 2) return;
    var list = recent().filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); });
    list.unshift(q);
    try { localStorage.setItem(RECENT, JSON.stringify(list.slice(0, 5))); } catch (e) {}
  }

  function resultsUrl(q, extra) {
    var p = new URLSearchParams();
    if (q) p.set('q', q);
    if (extra && extra.city) p.set('ville', extra.city);
    if (extra && extra.cat) p.set('cat', extra.cat);
    var s = p.toString();
    return '/recherche/' + (s ? '?' + s : '');
  }

  // Branche un champ de saisie sur une liste de suggestions (fenêtre de recherche ou accueil).
  function attach(input, box, opts) {
    var timer = null, active = -1;
    function items() { return Array.prototype.slice.call(box.querySelectorAll('[data-i]')); }
    function setActive(i) {
      var list = items();
      list.forEach(function (a) { a.classList.remove('on'); a.setAttribute('aria-selected', 'false'); });
      active = Math.max(-1, Math.min(list.length - 1, i));
      if (active > -1) { list[active].classList.add('on'); list[active].setAttribute('aria-selected', 'true'); list[active].scrollIntoView({ block: 'nearest' }); }
    }
    function show(on) {
      if (!opts.dropdown) return;
      box.hidden = !on;
      input.setAttribute('aria-expanded', on ? 'true' : 'false');
    }
    function chip(label, val) { return '<button type="button" class="s-chip" data-q="' + esc(val) + '">' + label + '</button>'; }
    function render() {
      load(function (d) {
        var raw = input.value;
        var extra = opts.extra ? opts.extra() : {};
        active = -1;
        if (!raw.trim()) {
          if (opts.dropdown) { show(false); return; }
          var rec = recent();
          var top = d.cities.slice().sort(function (a, b) { return b.n - a.n; }).slice(0, 6);
          box.innerHTML = (rec.length ? '<p class="s-head">Recherches récentes</p><div class="s-chips">' + rec.map(function (r) { return chip('🕘 ' + esc(r), r); }).join('') + '</div>' : '') +
            '<p class="s-head">Idées de recherche</p><div class="s-chips">' +
            chip('📅 Ce week-end', 'ce week-end') + chip('🌙 Ce soir', 'ce soir') + chip('🎁 Gratuit', 'gratuit') + chip('🎤 Concerts', 'concerts') + chip('🖼️ Expos', 'expos') + chip('🎭 Spectacles', 'spectacles') + '</div>' +
            '<p class="s-head">Villes</p><div class="s-chips">' + top.map(function (c) { return chip('📍 ' + esc(c.name), c.name); }).join('') + '</div>';
          return;
        }
        var res = search(raw, extra);
        var ws = res.q.words;
        var tags = [];
        if (res.when) tags.push('📅 ' + (WHEN_LABEL[res.when] || ''));
        if (res.free) tags.push('🎁 Gratuit');
        if (res.q.city) tags.push('📍 ' + esc(res.q.cityName));
        var html = tags.length ? '<p class="s-tags" aria-live="polite">' + tags.map(function (t) { return '<span>' + t + '</span>'; }).join('') + '</p>' : '';
        var i = 0;
        var pgs = res.pg.slice(0, opts.pages || 3);
        if (pgs.length) {
          html += '<p class="s-head">Pages</p>' + pgs.map(function (p) {
            return '<a class="s-item s-page" role="option" data-i="' + (i++) + '" href="' + p.u + '"><span class="s-ico">' + p.e + '</span><span class="s-txt"><strong>' + mark(p.t, ws) + '</strong><small>' + esc(p.s || '') + '</small></span><span class="s-go" aria-hidden="true">→</span></a>';
          }).join('');
        }
        var evs = res.ev.slice(0, opts.max || 8);
        if (evs.length) {
          html += '<p class="s-head">Événements <span>' + res.ev.length + '</span></p>' + evs.map(function (e) {
            return '<a class="s-item" role="option" data-i="' + (i++) + '" href="' + e.u + '"><span class="s-ico s-img cat-' + e.z + '">' + (e.i ? '<img src="' + esc(e.i) + '" alt="" loading="lazy">' : e.e) + '</span><span class="s-txt"><strong>' + mark(e.t, ws) + '</strong><small>' + esc(e.d) + ' · ' + esc(e.c) + (e.f ? ' · <b class="s-free">Gratuit</b>' : '') + '</small></span></a>';
          }).join('');
        }
        if (!evs.length) {
          // Rien avec les filtres : on propose la même recherche sans date, sans « gratuit » ni ville.
          var loose = ws.length && (res.when || res.free || res.city) ? search(ws.join(' '), {}) : null;
          if (loose && loose.ev.length) {
            html += '<div class="s-none"><p>Rien ' + (res.when ? (WHEN_LABEL[res.when] || '').toLowerCase() + ' ' : '') + (res.city ? 'à ' + esc(res.q.cityName || '') + ' ' : '') + (res.free ? 'en gratuit ' : '') + 'pour « ' + esc(ws.join(' ')) + ' ».</p><p>À d\'autres dates ou ailleurs :</p></div>' +
              loose.ev.slice(0, 4).map(function (e) {
                return '<a class="s-item" role="option" data-i="' + (i++) + '" href="' + e.u + '"><span class="s-ico s-img cat-' + e.z + '">' + (e.i ? '<img src="' + esc(e.i) + '" alt="" loading="lazy">' : e.e) + '</span><span class="s-txt"><strong>' + mark(e.t, ws) + '</strong><small>' + esc(e.d) + ' · ' + esc(e.c) + '</small></span></a>';
              }).join('');
            raw = ws.join(' '); extra = {};
          } else if (!pgs.length) {
            html += '<div class="s-none"><p>Aucun résultat pour « ' + esc(raw) + ' ».</p><p>Essayez un autre mot, une ville ou retirez un filtre.</p></div>';
          }
        }
        html += '<a class="s-all" data-i="' + (i++) + '" href="' + resultsUrl(raw, extra) + '">' + (res.ev.length > evs.length ? 'Voir les ' + res.ev.length + ' résultats' : 'Ouvrir la page de résultats') + ' →</a>';
        box.innerHTML = html;
        show(true);
      });
    }
    input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(render, 70); });
    input.addEventListener('focus', function () { if (input.value.trim()) render(); else load(function () {}); });
    input.addEventListener('keydown', function (e) {
      var list = items();
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
      else if (e.key === 'Enter') {
        remember(input.value);
        if (active > -1 && list[active]) { e.preventDefault(); location.href = list[active].href; }
      } else if (e.key === 'Escape' && opts.dropdown) { show(false); }
    });
    box.addEventListener('click', function (e) {
      var c = e.target.closest('[data-q]');
      if (c) { input.value = c.getAttribute('data-q'); input.focus(); render(); return; }
      if (e.target.closest('a')) remember(input.value);
    });
    box.addEventListener('mousedown', function (e) { if (e.target.closest('a,button')) e.preventDefault(); });
    if (opts.dropdown) {
      document.addEventListener('click', function (e) { if (!box.contains(e.target) && e.target !== input) show(false); });
    }
    return { render: render };
  }

  window.AllonsySearch = { load: load, search: search, parse: parse, attach: attach, mark: mark, remember: remember, norm: norm, esc: esc, label: WHEN_LABEL };

  // ---------- Page /recherche/ : tous les résultats, filtres et tri ----------
  var grid = document.getElementById('rs-grid');
  if (!grid) return;
  var form = document.getElementById('rs-form');
  var qi = document.getElementById('rs-q');
  var city = document.getElementById('rs-city');
  var cat = document.getElementById('rs-cat');
  var sort = document.getElementById('rs-sort');
  var count = document.getElementById('rs-count');
  var more = document.getElementById('rs-more');
  var empty = document.getElementById('rs-empty');
  var pagesBox = document.getElementById('rs-pages');
  var whenBtns = Array.prototype.slice.call(document.querySelectorAll('[data-when]'));
  var freeBtn = document.querySelector('[data-free]');
  var params = new URLSearchParams(location.search);
  var state = { when: params.get('quand') || '', free: params.get('gratuit') === '1', shown: 48 };
  qi.value = params.get('q') || '';
  city.value = params.get('ville') || '';
  cat.value = params.get('cat') || '';
  sort.value = params.get('tri') || '';
  var HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.2-2.4 4.3-2.4 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z"/></svg>';

  function sync() {
    var p = new URLSearchParams();
    if (qi.value.trim()) p.set('q', qi.value.trim());
    if (city.value) p.set('ville', city.value);
    if (cat.value) p.set('cat', cat.value);
    if (state.when) p.set('quand', state.when);
    if (state.free) p.set('gratuit', '1');
    if (sort.value) p.set('tri', sort.value);
    var s = p.toString();
    history.replaceState(null, '', '/recherche/' + (s ? '?' + s : ''));
  }
  function card(e, ws) {
    var fav = { s: e.sl, t: e.t, u: e.u, i: e.i || '', e: e.e, k: e.z, c: e.c, d: e.d, n: e.n };
    return '<article class="card"><a href="' + e.u + '" class="card-link"><div class="card-top cat-' + e.z + '">' + (e.i ? '<img src="' + esc(e.i) + '" alt="" loading="lazy" width="640" height="360">' : '<span class="emoji" aria-hidden="true">' + e.e + '</span>') + '</div>' +
      '<div class="card-body"><p class="card-meta">' + esc(e.k) + ' · ' + esc(e.c) + '</p><h3>' + mark(e.t, ws) + '</h3><p class="card-date">' + esc(e.d) + '</p><p class="card-foot"><span>' + esc(e.v) + '</span><strong>' + esc(e.p || '') + '</strong></p></div></a>' +
      '<button type="button" class="fav" aria-pressed="false" aria-label="Ajouter « ' + esc(e.t) + ' » à mes favoris" data-fav=\'' + esc(JSON.stringify(fav)) + '\'>' + HEART + '</button></article>';
  }
  function run() {
    load(function () {
      var res = search(qi.value, { city: city.value, cat: cat.value, when: state.when, free: state.free, sort: sort.value });
      // Les intentions comprises dans le texte se reflètent dans les filtres.
      var w = res.when || '';
      whenBtns.forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-when') === w || (!w && !b.getAttribute('data-when')) ? 'true' : 'false'); });
      freeBtn.setAttribute('aria-pressed', res.free ? 'true' : 'false');
      if (res.q.city && !city.value) city.value = res.q.city;
      var ws = res.q.words;
      grid.innerHTML = res.ev.slice(0, state.shown).map(function (e) { return card(e, ws); }).join('');
      more.hidden = res.ev.length <= state.shown;
      empty.hidden = res.ev.length > 0;
      var n = res.ev.length;
      count.innerHTML = '<strong>' + n + '</strong> événement' + (n > 1 ? 's' : '') + (qi.value.trim() ? ' pour « ' + esc(qi.value.trim()) + ' »' : '') + (w ? ' · ' + esc(WHEN_LABEL[w] || '') : '');
      pagesBox.innerHTML = res.pg.slice(0, 4).map(function (p) { return '<a class="chip" href="' + p.u + '">' + p.e + ' ' + esc(p.t) + '</a>'; }).join('');
      document.title = (qi.value.trim() ? qi.value.trim() + ' : ' : '') + 'recherche | Allonsy';
      sync();
      document.dispatchEvent(new CustomEvent('allonsy:cards'));
    });
  }
  var t = null;
  qi.addEventListener('input', function () { state.shown = 48; clearTimeout(t); t = setTimeout(run, 120); });
  [city, cat, sort].forEach(function (el) { el.addEventListener('change', function () { state.shown = 48; run(); }); });
  form.addEventListener('submit', function (e) { e.preventDefault(); remember(qi.value); qi.blur(); run(); });
  whenBtns.forEach(function (b) {
    b.addEventListener('click', function () {
      state.when = b.getAttribute('data-when');
      // Le filtre choisi au bouton remplace celui écrit dans la recherche.
      qi.value = qi.value.replace(/\b(ce soir|aujourd'?hui|demain|(ce )?week-?end|cette semaine|ce mois)\b/gi, '').replace(/\s+/g, ' ').trim();
      state.shown = 48; run();
    });
  });
  freeBtn.addEventListener('click', function () {
    var on = freeBtn.getAttribute('aria-pressed') !== 'true';
    state.free = on;
    if (!on) qi.value = qi.value.replace(/\bgratuit(e|s|es)?\b/gi, '').replace(/\s+/g, ' ').trim();
    state.shown = 48; run();
  });
  more.addEventListener('click', function () { state.shown += 48; run(); });
  if (qi.value) remember(qi.value);
  run();
  if (!qi.value) qi.focus();
})();
