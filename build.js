#!/usr/bin/env node
// Générateur du site Allonsy : lit data/events.json et produit un site statique dans dist/.
// Aucune dépendance : `node build.js`.
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const manualEvents = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/events.json'), 'utf8'));
// Événements importés automatiquement par fetch-events.js (fichier absent si aucune clé d'API).
const apiFile = path.join(ROOT, 'data/events.api.json');
const apiEvents = fs.existsSync(apiFile) ? JSON.parse(fs.readFileSync(apiFile, 'utf8')) : [];

// Sur Netlify, URL contient l'adresse réelle du site (domaine personnalisé compris).
const SITE_URL = (process.env.URL || config.url).replace(/\/$/, '');
const NOW = new Date();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugify = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const abs = (p) => SITE_URL + p;
const catBySlug = Object.fromEntries(config.categories.map((c) => [c.slug, c]));

// ---------- Préparation des données ----------
const seen = new Set();
const dayKeys = new Set(); // titre + ville + jour, pour écarter les doublons venus de l'API
const dayKey = (e) => slugify(`${e.title} ${e.city} ${e.start.slice(0, 10)}`);
const events = [...manualEvents, ...apiEvents].map((e) => {
  if (e.source && (!catBySlug[e.category] || dayKeys.has(dayKey(e)))) return null;
  dayKeys.add(dayKey(e));
  if (!catBySlug[e.category]) throw new Error(`Catégorie inconnue « ${e.category} » pour « ${e.title} »`);
  const start = new Date(e.start);
  if (isNaN(start)) throw new Error(`Date de début invalide pour « ${e.title} »`);
  const end = e.end ? new Date(e.end) : null;
  let slug = e.slug || dayKey(e);
  if (e.source && seen.has(slug)) slug += `-${slugify(e.sourceId || e.venue)}`;
  if (seen.has(slug)) throw new Error(`Deux événements ont la même adresse : ${slug}`);
  seen.add(slug);
  return {
    ...e, slug, startDate: start, endDate: end,
    citySlug: slugify(e.city),
    allDay: e.start.length === 10, // date sans heure : "2027-01-14"
    past: new Date((end || start).getTime() + ((e.end || e.start).length === 10 ? 864e5 : 0)) < NOW,
    url: `/evenement/${slug}/`,
  };
}).filter(Boolean).sort((a, b) => a.startDate - b.startDate);

const upcoming = events.filter((e) => !e.past);
const cities = [...new Map(events.map((e) => [e.citySlug, { slug: e.citySlug, name: e.city, country: e.country }])).values()]
  .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

// ---------- Formatage ----------
const fmtDate = (e, opts, d = e.startDate, iso = e.start) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: iso.length === 10 ? 'UTC' : e.timezone || 'UTC', ...opts }).format(d);
const DAY = { day: 'numeric', month: 'long', year: 'numeric' };
const timeOf = (e) => (e.allDay ? '' : fmtDate(e, { hour: '2-digit', minute: '2-digit' }));
// Événement sur plusieurs jours (plus de 24 h) : « du 14 janvier au 6 février 2027 ».
const multiDay = (e) => e.endDate && e.endDate - e.startDate >= 864e5;
function when(e, long) {
  if (multiDay(e)) {
    const sameYear = fmtDate(e, { year: 'numeric' }) === fmtDate(e, { year: 'numeric' }, e.endDate, e.end);
    const o = long ? DAY : { day: 'numeric', month: 'short', year: 'numeric' };
    const from = fmtDate(e, sameYear ? { day: o.day, month: o.month } : o);
    return `Du ${from} au ${fmtDate(e, o, e.endDate, e.end)}`;
  }
  const d = fmtDate(e, long ? { weekday: 'long', ...DAY } : { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const t = timeOf(e);
  return t ? `${d}${long ? ' à ' : ' · '}${t}` : d;
}
const priceOf = (e) => {
  if (e.price === 0) return 'Gratuit';
  if (e.price == null) return '';
  return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: e.currency || 'EUR', maximumFractionDigits: 0 }).format(e.price);
};

// ---------- Gabarit commun ----------
function layout({ title, description, pathname, body, jsonLd = [], noindex = false, breadcrumbs = [] }) {
  const crumbs = breadcrumbs.length
    ? [{
        '@context': 'https://schema.org', '@type': 'BreadcrumbList',
        itemListElement: [{ name: 'Accueil', url: '/' }, ...breadcrumbs].map((b, i) => ({
          '@type': 'ListItem', position: i + 1, name: b.name, item: abs(b.url),
        })),
      }]
    : [];
  const ld = [...jsonLd, ...crumbs]
    .map((o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`).join('\n');
  const crumbHtml = breadcrumbs.length
    ? `<nav class="crumbs" aria-label="Fil d'Ariane"><a href="/">Accueil</a>${breadcrumbs.map((b, i) =>
        i === breadcrumbs.length - 1 ? ` › <span>${esc(b.name)}</span>` : ` › <a href="${b.url}">${esc(b.name)}</a>`).join('')}</nav>`
    : '';
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex, follow">' : `<link rel="canonical" href="${abs(pathname)}">`}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(config.name)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${abs(pathname)}">
<meta property="og:locale" content="fr_FR">
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#0f1020">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="stylesheet" href="/assets/style.css">
${ld}
</head>
<body>
<header class="top">
  <div class="wrap top-in">
    <a class="logo" href="/" aria-label="${esc(config.name)} — accueil"><img src="/assets/logo.svg" alt="" width="34" height="34">${esc(config.name)}<span aria-hidden="true">.</span></a>
    <nav class="menu" aria-label="Catégories">
      ${config.categories.slice(0, 5).map((c) => `<a href="/${c.slug}/">${esc(c.name)}</a>`).join('')}
    </nav>
    ${config.publish ? '<a class="btn btn-small" href="/publier/">Publier un événement</a>' : ''}
  </div>
</header>
<main class="wrap">
${crumbHtml}
${body}
</main>
<footer class="foot">
  <div class="wrap foot-in">
    <div>
      <strong class="foot-logo"><img src="/assets/logo.svg" alt="" width="28" height="28" loading="lazy">${esc(config.name)}</strong>
      <p>${esc(config.tagline)}.</p>
    </div>
    <div>
      <strong>Catégories</strong>
      <ul>${config.categories.map((c) => `<li><a href="/${c.slug}/">${esc(c.name)}</a></li>`).join('')}</ul>
    </div>
    <div>
      <strong>Villes</strong>
      <ul>${cities.map((c) => `<li><a href="/ville/${c.slug}/">${esc(c.name)}</a></li>`).join('')}</ul>
    </div>
    ${config.publish ? `<div>
      <strong>Organisateurs</strong>
      <ul><li><a href="/publier/">Publier un événement gratuitement</a></li></ul>
    </div>` : ''}
  </div>
</footer>
<script src="/assets/app.js" defer></script>
</body>
</html>`;
}

function card(e) {
  const c = catBySlug[e.category];
  return `<article class="card" data-cat="${e.category}" data-city="${e.citySlug}" data-text="${esc(slugify(`${e.title} ${e.city} ${e.country} ${e.venue} ${c.name}`))}">
  <a href="${e.url}" class="card-link">
    <div class="card-top cat-${e.category}" style="view-transition-name:ev-${e.slug}">${e.image ? `<img src="${esc(e.image)}" alt="" loading="lazy" width="640" height="360">` : `<span class="emoji" aria-hidden="true">${c.emoji}</span>`}${e.demo ? '<span class="badge">Exemple</span>' : ''}</div>
    <div class="card-body">
      <p class="card-meta">${esc(c.name)} · ${esc(e.city)}</p>
      <h3>${esc(e.title)}</h3>
      <p class="card-date"><time datetime="${esc(e.start)}">${esc(when(e))}</time></p>
      <p class="card-foot"><span>${esc(e.venue)}</span><strong>${esc(priceOf(e))}</strong></p>
    </div>
  </a>
</article>`;
}

const grid = (list, empty) => list.length
  ? `<div class="grid">${list.map(card).join('\n')}</div>`
  : `<p class="empty">${empty}${config.publish ? ' <a href="/publier/">Publiez le premier&nbsp;!</a>' : ''}</p>`;

const chips = (items) => `<ul class="chips">${items.map((i) => `<li><a href="${i.url}">${i.label}</a></li>`).join('')}</ul>`;

function itemList(list) {
  return {
    '@context': 'https://schema.org', '@type': 'ItemList',
    itemListElement: list.map((e, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(e.url), name: e.title })),
  };
}

function eventLd(e) {
  const o = {
    '@context': 'https://schema.org',
    '@type': catBySlug[e.category].schema || 'Event',
    name: e.title,
    description: e.description,
    startDate: e.start,
    ...(e.end && { endDate: e.end }),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    url: abs(e.url),
    location: {
      '@type': 'Place', name: e.venue,
      address: { '@type': 'PostalAddress', streetAddress: e.address, addressLocality: e.city, addressCountry: e.countryCode },
    },
    ...(e.image && { image: [e.image.startsWith('/') ? abs(e.image) : e.image] }),
    ...(e.organizer && { organizer: { '@type': 'Organization', name: e.organizer } }),
  };
  if (e.price != null) {
    o.offers = {
      '@type': 'Offer', price: e.price, priceCurrency: e.currency || 'EUR',
      availability: 'https://schema.org/InStock', url: e.ticketUrl || abs(e.url),
    };
  }
  return o;
}

// ---------- Écriture des pages ----------
const pages = []; // pour le sitemap
function write(pathname, html, { index = true } = {}) {
  const file = path.join(DIST, pathname, pathname.endsWith('/') ? 'index.html' : '');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  if (index) pages.push(pathname);
}
// Une liste composée uniquement d'exemples ne doit pas être indexée par Google.
const hasReal = (list) => list.some((e) => !e.demo);

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(path.join(DIST, 'assets'), { recursive: true });
fs.cpSync(path.join(ROOT, 'src'), path.join(DIST, 'assets'), { recursive: true });

// Accueil
write('/', layout({
  title: `${config.name} — Concerts, sport, cinéma, spectacles : tous les événements`,
  description: config.description,
  pathname: '/',
  jsonLd: [
    { '@context': 'https://schema.org', '@type': 'WebSite', name: config.name, url: abs('/'), inLanguage: 'fr' },
    { '@context': 'https://schema.org', '@type': 'Organization', name: config.name, url: abs('/'), logo: abs('/assets/logo-512.png') },
  ],
  body: `<section class="hero">
  <div class="aurora" aria-hidden="true"><i></i><i></i><i></i></div>
  <p class="kicker">Allons-y&nbsp;!</p>
  <h1>${esc(config.tagline).replace('événements', '<span class="rotator" data-words="concerts,matchs,festivals,spectacles,films,événements">événements</span>')}</h1>
  <p>${esc(config.description)}</p>
  <form class="search" role="search" onsubmit="return false">
    <label class="sr" for="q">Rechercher un événement, une ville, un lieu</label>
    <input id="q" type="search" placeholder="Concert, match, ville, salle…" autocomplete="off">
    <label class="sr" for="f-city">Ville</label>
    <select id="f-city"><option value="">Toutes les villes</option>${cities.map((c) => `<option value="${c.slug}">${esc(c.name)}</option>`).join('')}</select>
    <label class="sr" for="f-cat">Catégorie</label>
    <select id="f-cat"><option value="">Toutes les catégories</option>${config.categories.map((c) => `<option value="${c.slug}">${esc(c.name)}</option>`).join('')}</select>
  </form>
</section>
<div class="marquee" aria-label="Villes">
  <div class="marquee-track">
    ${[0, 1].map((n) => cities.map((c) => `<a href="/ville/${c.slug}/"${n ? ' aria-hidden="true" tabindex="-1"' : ''}>${esc(c.name)}</a>`).join('')).join('')}
  </div>
</div>
<section>
  <h2>Parcourir par catégorie</h2>
  ${chips(config.categories.map((c) => ({ url: `/${c.slug}/`, label: `${c.emoji} ${esc(c.name)}` })))}
</section>
<section>
  <h2>Événements à venir</h2>
  ${grid(upcoming, 'Aucun événement à venir pour le moment.')}
  <p class="empty" id="no-result" hidden>Aucun événement ne correspond à votre recherche.</p>
</section>
<section>
  <h2>Parcourir par ville</h2>
  ${chips(cities.map((c) => ({ url: `/ville/${c.slug}/`, label: `${esc(c.name)} <small>${esc(c.country)}</small>` })))}
</section>`,
}));

// Pages catégorie
for (const c of config.categories) {
  const list = upcoming.filter((e) => e.category === c.slug);
  const inCities = cities.filter((ci) => list.some((e) => e.citySlug === ci.slug));
  write(`/${c.slug}/`, layout({
    title: `${c.name} : agenda et prochaines dates | ${config.name}`,
    description: `${c.intro} Dates, lieux et prix des prochains événements sur ${config.name}.`,
    pathname: `/${c.slug}/`,
    breadcrumbs: [{ name: c.name, url: `/${c.slug}/` }],
    jsonLd: list.length ? [itemList(list)] : [],
    body: `<h1>${c.emoji} ${esc(c.name)}</h1>
<p class="lead">${esc(c.intro)}</p>
${inCities.length ? chips(inCities.map((ci) => ({ url: `/ville/${ci.slug}/${c.slug}/`, label: `${esc(c.name)} à ${esc(ci.name)}` }))) : ''}
${grid(list, `Aucun événement « ${esc(c.name)} » à venir pour le moment.`)}`,
  }));
}

// Pages ville, et ville + catégorie
for (const ci of cities) {
  const list = upcoming.filter((e) => e.citySlug === ci.slug);
  const cats = config.categories.filter((c) => list.some((e) => e.category === c.slug));
  write(`/ville/${ci.slug}/`, layout({
    title: `Que faire à ${ci.name} ? Agenda des événements et sorties | ${config.name}`,
    description: `Concerts, sport, cinéma, spectacles et soirées à ${ci.name} (${ci.country}) : toutes les sorties à venir, avec dates, lieux et prix.`,
    pathname: `/ville/${ci.slug}/`,
    noindex: !hasReal(list),
    breadcrumbs: [{ name: ci.name, url: `/ville/${ci.slug}/` }],
    jsonLd: list.length ? [itemList(list)] : [],
    body: `<h1>Que faire à ${esc(ci.name)}&nbsp;?</h1>
<p class="lead">Tous les événements et sorties à venir à ${esc(ci.name)}, ${esc(ci.country)}.</p>
${chips(cats.map((c) => ({ url: `/ville/${ci.slug}/${c.slug}/`, label: `${c.emoji} ${esc(c.name)}` })))}
${grid(list, `Aucun événement à venir à ${esc(ci.name)} pour le moment.`)}`,
  }), { index: hasReal(list) });

  for (const c of cats) {
    const sub = list.filter((e) => e.category === c.slug);
    write(`/ville/${ci.slug}/${c.slug}/`, layout({
      title: `${c.name} à ${ci.name} : prochaines dates | ${config.name}`,
      description: `${c.name} à ${ci.name} : ${sub.length} événement${sub.length > 1 ? 's' : ''} à venir. Dates, lieux, prix et billets.`,
      pathname: `/ville/${ci.slug}/${c.slug}/`,
      noindex: !hasReal(sub),
      breadcrumbs: [{ name: ci.name, url: `/ville/${ci.slug}/` }, { name: c.name, url: `/ville/${ci.slug}/${c.slug}/` }],
      jsonLd: [itemList(sub)],
      body: `<h1>${c.emoji} ${esc(c.name)} à ${esc(ci.name)}</h1>
<p class="lead">${esc(c.intro)}</p>
${grid(sub, '')}`,
    }), { index: hasReal(sub) });
  }
}

// Pages événement
for (const e of events) {
  const c = catBySlug[e.category];
  const others = upcoming.filter((o) => o.slug !== e.slug && (o.citySlug === e.citySlug || o.category === e.category)).slice(0, 3);
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${e.venue}, ${e.address}`)}`;
  write(e.url, layout({
    title: `${e.title} — ${e.city}, ${fmtDate(e, DAY)} | ${config.name}`,
    description: `${e.title} à ${e.city} (${e.venue}). ${when(e, true)}. ${e.description}`.slice(0, 300),
    pathname: e.url,
    noindex: !!e.demo,
    breadcrumbs: [{ name: e.city, url: `/ville/${e.citySlug}/` }, { name: c.name, url: `/ville/${e.citySlug}/${c.slug}/` }, { name: e.title, url: e.url }],
    jsonLd: e.demo ? [] : [eventLd(e)],
    body: `<article class="event">
  <div class="event-banner cat-${e.category}" style="view-transition-name:ev-${e.slug}">${e.image ? `<img src="${esc(e.image)}" alt="${esc(e.title)}" width="640" height="360">` : `<span class="emoji" aria-hidden="true">${c.emoji}</span>`}</div>
  ${e.imageCredit ? `<p class="credit">${e.imageSource ? `<a href="${esc(e.imageSource)}" target="_blank" rel="noopener nofollow">${esc(e.imageCredit)}</a>` : esc(e.imageCredit)}</p>` : ''}
  ${e.demo ? '<p class="notice">Ceci est un événement d\'exemple, affiché pour montrer le site. Il n\'existe pas réellement.</p>' : ''}
  ${e.past ? '<p class="notice">Cet événement est terminé.</p>' : ''}
  <p class="card-meta"><a href="/${c.slug}/">${esc(c.name)}</a> · <a href="/ville/${e.citySlug}/">${esc(e.city)}</a></p>
  <h1>${esc(e.title)}</h1>
  <dl class="facts">
    <div><dt>Date</dt><dd><time datetime="${esc(e.start)}">${esc(when(e, true))}</time></dd></div>
    <div><dt>Lieu</dt><dd>${esc(e.venue)}<br><small>${esc(e.address)}</small><br><a href="${mapUrl}" target="_blank" rel="noopener nofollow">Voir sur la carte</a></dd></div>
    <div><dt>Prix</dt><dd>${esc(priceOf(e)) || 'Non communiqué'}</dd></div>
    ${e.organizer ? `<div><dt>Organisateur</dt><dd>${esc(e.organizer)}</dd></div>` : ''}
  </dl>
  ${e.ticketUrl && !e.past ? `<p><a class="btn" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">Billetterie et infos officielles</a></p>` : ''}
  <h2>À propos de l'événement</h2>
  <p>${esc(e.description)}</p>
</article>
${others.length ? `<section><h2>Vous aimerez aussi</h2>${grid(others, '')}</section>` : ''}`,
  }), { index: !e.demo });
}

// Publier un événement (formulaire traité par worker/index.js, envoyé par e-mail).
// Désactivé tant que "publish" vaut false dans site.config.json.
if (config.publish) {
const field = (label, input, hint = '') => `<label>${label}${hint ? ` <small>${hint}</small>` : ''}${input}</label>`;
write('/publier/', layout({
  title: `Publier un événement gratuitement | ${config.name}`,
  description: `Organisateurs : annoncez gratuitement votre concert, match, projection, spectacle ou soirée sur ${config.name} et touchez un nouveau public.`,
  pathname: '/publier/',
  breadcrumbs: [{ name: 'Publier un événement', url: '/publier/' }],
  body: `<h1>Publier un événement</h1>
<p class="lead">C'est gratuit. Remplissez ce formulaire : après vérification, votre événement apparaît sur le site.</p>
<form class="form" name="evenement" method="POST" action="/api/publier">
  <p hidden><label>Ne pas remplir <input name="site-web" tabindex="-1" autocomplete="off"></label></p>
  ${field('Nom de l\'événement', '<input name="titre" required maxlength="120">')}
  ${field('Catégorie', `<select name="categorie" required>${config.categories.map((c) => `<option>${esc(c.name)}</option>`).join('')}</select>`)}
  <div class="row">
    ${field('Ville', '<input name="ville" required>')}
    ${field('Pays', '<input name="pays" required>')}
  </div>
  ${field('Lieu', '<input name="lieu" required placeholder="Nom de la salle, du stade…">')}
  ${field('Adresse', '<input name="adresse" required>')}
  <div class="row">
    ${field('Début', '<input name="debut" type="datetime-local" required>')}
    ${field('Fin', '<input name="fin" type="datetime-local">', '(facultatif)')}
  </div>
  <div class="row">
    ${field('Prix', '<input name="prix" placeholder="0 si gratuit">')}
    ${field('Devise', '<input name="devise" placeholder="EUR, USD, CAD…">')}
  </div>
  ${field('Lien de billetterie', '<input name="billetterie" type="url" placeholder="https://">', '(facultatif)')}
  ${field('Description', '<textarea name="description" rows="5" required></textarea>')}
  ${field('Organisateur', '<input name="organisateur" required>')}
  ${field('Votre e-mail', '<input name="email" type="email" required>', '(non publié, pour vous recontacter)')}
  <button class="btn" type="submit">Envoyer mon événement</button>
</form>`,
}));

write('/publier/merci/', layout({
  title: `Merci ! | ${config.name}`, description: 'Votre événement a bien été envoyé.', pathname: '/publier/merci/', noindex: true,
  body: `<h1>Merci&nbsp;!</h1><p class="lead">Votre événement a bien été reçu. Il sera mis en ligne après vérification.</p><p><a class="btn" href="/">Retour à l'accueil</a></p>`,
}), { index: false });
}

fs.writeFileSync(path.join(DIST, '404.html'), layout({
  title: `Page introuvable | ${config.name}`, description: 'Cette page n\'existe pas.', pathname: '/404.html', noindex: true,
  body: `<h1>Page introuvable</h1><p class="lead">Cette page n'existe pas ou plus.</p><p><a class="btn" href="/">Voir tous les événements</a></p>`,
}));

// sitemap.xml et robots.txt
const today = NOW.toISOString().slice(0, 10);
fs.writeFileSync(path.join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((p) => `  <url><loc>${abs(p)}</loc><lastmod>${today}</lastmod></url>`).join('\n')}
</urlset>
`);
fs.writeFileSync(path.join(DIST, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${abs('/sitemap.xml')}\n`);

console.log(`Site généré : ${events.length} événements, ${cities.length} villes, ${pages.length} pages dans le sitemap.`);
