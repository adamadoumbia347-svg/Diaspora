#!/usr/bin/env node
// Générateur du site Allonsy : lit data/events.json et produit un site statique dans dist/.
// Aucune dépendance : `node build.js`.
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const manualEvents = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/events.json'), 'utf8'));
const content = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/content.json'), 'utf8'));
// Présentations détaillées des événements et fiches des lieux.
const details = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/details.json'), 'utf8'));
// Guides « Y aller » des grandes salles (data/acces.json) : transports relevés sur Wikipédia, source citée.
// Fiches pratiques des grandes salles (data/salles.json, par adresse de page) : places, accès, retour, conseil, sources.
const SALLES = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/salles.json'), 'utf8')); } catch { return { salles: {} }; } })();
// Conseils des grandes villes (data/villes-pratique.json) : quartiers, retour le soir, aéroport, astuce, sources.
const VILLES_P = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/villes-pratique.json'), 'utf8')); } catch { return { villes: {} }; } })();
const ACCESS = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/acces.json'), 'utf8')); } catch { return {}; } })();
// Événements importés automatiquement par fetch-events.js (fichier absent si aucune clé d'API).
const apiFile = path.join(ROOT, 'data/events.api.json');
// Les deux fichiers d'import sont facultatifs : Ticketmaster (clé d'API) et données ouvertes de Paris.
// Photos libres trouvées par photos.py (data/photos.json) : par événement, par lieu et par ville.
const PHOTOS = { events: {}, venues: {}, cities: {}, ...(fs.existsSync(path.join(ROOT, 'data/photos.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'data/photos.json'), 'utf8')) : {}) };
// Choix stable d'un élément d'une liste à partir d'un texte (même événement → même photo).
const pickOne = (list, key) => (list && list.length ? list[[...String(key)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % list.length] : null);
// Formateurs de dates et de prix mis en cache : en créer un par date affichée occupe plusieurs Go de
// mémoire hors du tas JavaScript (ICU), que le ramasse-miettes ne libère pas à temps.
const INTL = new Map();
const intl = (Ctor, loc, opts = {}) => {
  const key = `${Ctor.name}|${loc}|${JSON.stringify(opts)}`;
  let f = INTL.get(key);
  if (!f) { f = new Ctor(loc, opts); INTL.set(key, f); }
  return f;
};
const DTF = (loc, opts) => intl(Intl.DateTimeFormat, loc, opts);
const NF = (loc, opts) => intl(Intl.NumberFormat, loc, opts);
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []);
// Diagnostic de l'import Fnac (sans clé), publié pour le suivi : /assets/fnac-diag.json
const FNAC_DIAG = path.join(ROOT, 'data/fnac-diag.json');
const freshEvents = [...readJson(apiFile), ...readJson(path.join(ROOT, 'data/events.paris.json')), ...readJson(path.join(ROOT, 'data/events.madrid.json')), ...readJson(path.join(ROOT, 'data/events.bologna.json')), ...readJson(path.join(ROOT, 'data/events.nantes.json')), ...readJson(path.join(ROOT, 'data/events.openagenda.json')), ...readJson(path.join(ROOT, 'data/events.fnac.json')), ...readJson(path.join(ROOT, 'data/events.ticketone.json')), ...readJson(path.join(ROOT, 'data/events.publies.json'))];
// Archive : événements importés les jours précédents et absents de l'import du jour (terminés, ou retirés
// par la source ou la sélection). Leur page est gardée : « Terminé » s'ils sont passés, sinon non indexée
// avec un avertissement. Sources : archive du dépôt et copie publiée par la construction précédente.
const ARCHIVE_DAYS = 120;
const srcKey = (e) => `${e.source}|${e.sourceId}`;
const freshKeys = new Set(freshEvents.map(srcKey));
const archived = new Map();
for (const e of [...readJson(path.join(ROOT, 'data/archive.json')), ...readJson(path.join(ROOT, 'data/archive.live.json'))]) {
  if (!e || !e.source || !e.sourceId || !e.start || freshKeys.has(srcKey(e))) continue;
  if (Date.now() - Date.parse((e.end || e.start).slice(0, 10)) > ARCHIVE_DAYS * 864e5) continue;
  archived.set(srcKey(e), { ...e, stale: true });
}
// Adresse stable : une fiche importée garde l'adresse (slug) de sa première publication, même quand
// la source avance sa date de début à la prochaine séance.
const savedSlugs = new Map();
for (const e of [...readJson(path.join(ROOT, 'data/archive.json')), ...readJson(path.join(ROOT, 'data/archive.live.json'))]) {
  if (e && e.slug && e.source && e.sourceId) savedSlugs.set(srcKey(e), e.slug);
}
// Nom de salle mal écrit par un catalogue : corrigé ici, pour une seule page par salle. L'adresse des fiches déjà publiées ne change pas.
const VENUE_FIX = { Lolympia: "L'Olympia" };
const apiEvents = [...freshEvents, ...archived.values()].map((e) => (VENUE_FIX[e.venue] ? { ...e, venue: VENUE_FIX[e.venue] } : e))
  .map((e) => (savedSlugs.has(srcKey(e)) ? { ...e, slug: savedSlugs.get(srcKey(e)) } : e));

// Sur Netlify, URL contient l'adresse réelle du site (domaine personnalisé compris).
const SITE_URL = (process.env.URL || config.url).replace(/\/$/, '');
const NOW = new Date();
const CONSENT_MS = 182 * 864e5; // durée de validité du choix cookies (6 mois)

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugify = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const abs = (p) => SITE_URL + p;
// Partenaires d'affiliation affichés dans l'encart « À faire sur place ».
const PARTNERS = [['tiqets', 'Tiqets'], ['klook', 'Klook']];
const catBySlug = Object.fromEntries(config.categories.map((c) => [c.slug, c]));

// ---------- Noms de villes ----------
// Les catalogues écrivent souvent les villes sans accents ni traits d'union (« St Brieuc », « Joue les Tours ») :
// une même ville peut alors avoir deux pages, et le nom ne correspond pas à ce que les gens cherchent.
// L'adresse (slug) de chaque fiche reste calculée sur le nom d'origine : aucune fiche ne change d'adresse.
const CITY_FIX = {
  'Aix les Bains': 'Aix-les-Bains', Amneville: 'Amnéville', Angouleme: 'Angoulême', 'Bourg en Bresse': 'Bourg-en-Bresse',
  'Bourg les Valence': 'Bourg-lès-Valence', 'Brive la Gaillarde': 'Brive-la-Gaillarde', 'Caluire et Cuire': 'Caluire-et-Cuire',
  Chambery: 'Chambéry', 'Chasseneuil du Poitou': 'Chasseneuil-du-Poitou', Chateauroux: 'Châteauroux',
  "Cournon D'auvergne": "Cournon-d'Auvergne", 'Cournon Dauvergne': "Cournon-d'Auvergne", Epernay: 'Épernay', Evreux: 'Évreux',
  'Joue les Tours': 'Joué-lès-Tours', Labege: 'Labège', Maxeville: 'Maxéville', Merignac: 'Mérignac', 'Mont de Marsan': 'Mont-de-Marsan',
  Montlucon: 'Montluçon', 'Mouilleron le Captif': 'Mouilleron-le-Captif', Perigueux: 'Périgueux', 'Ramonville St Agne': 'Ramonville-Saint-Agne',
  'St Brieuc': 'Saint-Brieuc', 'St Gregoire': 'Saint-Grégoire', 'St Nazaire': 'Saint-Nazaire',
  'Bitritto - Bari': 'Bitritto', 'Meran-Merano': 'Merano', 'Figline Valdarno': 'Figline e Incisa Valdarno', 'Cervere Fraz. Grinzano': 'Cervere',
  "L'aquila": "L'Aquila",
};
// Vienne (Isère) et Vienne (Autriche) partageaient la même page.
const fixCity = (city, cc) => {
  if (typeof city !== 'string' || !city) return city;
  let c = CITY_FIX[city] || city;
  if (c === 'Vienne' && cc === 'FR') return 'Vienne (Isère)';
  // Italie : particules en minuscules (« Bassano del Grappa », « Romano d'Ezzelino », « Trezzo sull'Adda »).
  if (cc === 'IT') c = c.replace(/ (Di|Del|Della|Dei|E|A|Al|In|Sul)(?= )| (Sull'|D')(?=[A-Za-zÀ-ÿ])/g, (m, w, x) => ` ${(w || x).toLowerCase()}`)
    .replace(/([dl]')([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase());
  return c;
};
const CITY_RENAMED = new Map(); // ancienne adresse de ville → nouvelle
// Fiches « Tournée » du catalogue Fnac : ni ville ni salle (le nom du spectacle est mis à leur place) → écartées.
const NO_PLACE = (e) => e.source === 'fnac' && /^tourn[ée]e$/i.test(e.city || '');
// Doublons entre catalogues ou dans un même catalogue (« Spectacle — Salle » et « Spectacle - Salle ») :
// même ville, même heure, même salle et même titre une fois retiré le nom de la salle. On garde la fiche
// qui a un lien de billetterie partenaire, sinon celle qui a une image, sinon la première.
const DUP_OF = new Map(); // fiche écartée → fiche gardée
// Dates exactes des grandes tournées (data/dates-tournees.json) : le catalogue Fnac Spectacles ne donne souvent que la
// période de la tournée. La date n'est posée que si elle tombe dans cette période : si la tournée est décalée,
// la fiche redevient « date à confirmer » d'elle-même. Aucun événement n'est ajouté ici.
{
  const { tours = {} } = readJson(path.join(ROOT, 'data/dates-tournees.json'));
  const known = new Map();
  for (const [who, t] of Object.entries(tours)) for (const [place, d] of Object.entries(t.dates)) known.set(slugify(`${who} ${place}`), d.split('/'));
  const shows = new Map();
  const perCity = new Map();
  for (const e of apiEvents) perCity.set(e.city, (perCity.get(e.city) || 0) + 1);
  let n = 0;
  for (const e of apiEvents) {
    if (e.source !== 'fnac' || !e.end || !(e.performers || []).length || e.start.slice(0, 10) === e.end.slice(0, 10)) continue;
    const d = known.get(slugify(`${e.performers[0]} ${e.city} ${e.venue}`));
    if (!d || d[0] < e.start.slice(0, 10) || (d[1] || d[0]) > e.end.slice(0, 10)) continue;
    e.start = d[0];
    if (d[1]) e.end = d[1]; else delete e.end;
    e.dated = true;
    delete e.slug; // l'adresse calculée avec le premier jour de la tournée n'a jamais été publiée
    e.description = `${e.performers[0]} sur scène à ${e.city} (${e.venue}).${e.price > 0 ? ` Billets à partir de ${String(e.price).replace('.', ',')} € sur Fnac Spectacles.` : ''}`;
    n++;
    // Même concert rangé dans deux communes par le catalogue (Poitiers et Chasseneuil-du-Poitou) : une seule fiche.
    const k = `${slugify(e.performers[0])}|${d.join('|')}|${slugify(e.venue)}`;
    const o = shows.get(k);
    if (!o) shows.set(k, e);
    else if (!e.stale && !o.stale) {
      const keep = perCity.get(e.city) > perCity.get(o.city) ? e : o;
      DUP_OF.set(keep === e ? o : e, keep);
      shows.set(k, keep);
    } else if (o.stale) shows.set(k, e);
  }
  console.log(`Dates exactes posées sur ${n} fiche(s) de tournée.`);
}
// Comparateur de billetteries : les fiches écartées comme doublons gardent leur billetterie et leur prix,
// affichés sur la fiche gardée (« Où acheter ? ») quand au moins deux vendeurs officiels proposent le même événement.
const ALT_OFFERS = new Map(); // clé du jour (dayKey de la fiche gardée) → fiches écartées
function altOffer(keep, e) {
  const k = slugify(`${keep.title} ${keep.city} ${keep.start.slice(0, 10)}`);
  if (!ALT_OFFERS.has(k)) ALT_OFFERS.set(k, []);
  ALT_OFFERS.get(k).push(e);
}
{
  const vn = (v) => slugify(String(v || '').replace(/^(la|le|les|l'|the|th[ée][âa]tre|salle)\s*/i, '')).replace(/-/g, '').slice(0, 8);
  const tn = (e) => {
    let t = String(e.title || '');
    const m = t.match(/^(.*\S)\s[—–-]\s(.+)$/);
    if (m && vn(m[2]) && vn(m[2]).slice(0, 5) === vn(e.venue).slice(0, 5)) t = m[1];
    return slugify(t).replace(/-/g, '');
  };
  const groups = new Map();
  for (const e of apiEvents) {
    if (!e.start || !e.title || !e.venue || DUP_OF.has(e)) continue;
    const k = `${slugify(fixCity(e.city || '', e.countryCode))}|${e.start.slice(0, 16)}|${vn(e.venue)}|${tn(e)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const rank = (e) => (e.fnacUrl || /ticketone\.it|fnacspectacles\.com/.test(e.ticketUrl || '') ? 4 : 0) + (e.image ? 2 : 0) + (e.stale ? 0 : 1);
  for (const l of groups.values()) {
    if (l.length < 2) continue;
    const keep = [...l].sort((a, b) => rank(b) - rank(a))[0];
    for (const e of l) if (e !== keep) { DUP_OF.set(e, keep); altOffer(keep, e); }
  }
}

// ---------- Préparation des données ----------
const seen = new Set();
const dayKeys = new Set(); // titre + ville + jour, pour écarter les doublons venus de l'API
const dayKey = (e) => slugify(`${e.title} ${e.city} ${e.start.slice(0, 10)}`);
// Lien direct vers une billetterie partenaire (TicketOne, Fnac Spectacles) : passé par Awin pour être affilié.
const PARTNER_HOSTS = [[/(^|\.)ticketone\.it$/, 'ticketOne', 'TicketOne'], [/(^|\.)fnacspectacles\.com$/, 'fnacSpectacles', 'Fnac Spectacles']];
const viaPartner = (e) => {
  if (e.fnacUrl || !e.ticketUrl) return e;
  let host = '';
  try { host = new URL(e.ticketUrl).hostname; } catch { return e; }
  const p = PARTNER_HOSTS.find(([re, key]) => re.test(host) && config[key]);
  if (!p) return e;
  const url = `${config[p[1]].awin}${encodeURIComponent(e.ticketUrl)}`;
  return { ...e, ticketUrl: url, officialHost: host.replace(/^www\./, ''), fnacUrl: url, partnerName: p[2] };
};
// Ordre des listes : une fiche « date à confirmer » est rangée à la fin de sa tournée.
const sortKey = (e) => (e.tbc ? Date.parse(`${e.tourEnd}T23:00:00Z`) : e.startDate.getTime());
// Heure locale sans fuseau (« 2027-03-12T20:00:00 », catalogues Fnac et TicketOne) : on ajoute le décalage du fuseau de l'événement.
// Noms de salles sans accents dans le catalogue Fnac (« Zenith de Limoges Metropole ») : accents rétablis.
const ACCENTS = [['Theatre', 'Théâtre'], ['Theatres', 'Théâtres'], ['Zenith', 'Zénith'], ['Metropole', 'Métropole'], ['Opera', 'Opéra'], ['Fetes', 'Fêtes'], ['Cite', 'Cité'], ['Eglise', 'Église'], ['Musee', 'Musée'], ['Arenes', 'Arènes'], ['Carre', 'Carré'], ['Congres', 'Congrès'], ['Ecole', 'École'], ['Defense', 'Défense'], ['Celestins', 'Célestins'], ['Comedie', 'Comédie'], ['Republique', 'République'], ['Elysee', 'Élysée'], ['Etoile', 'Étoile'], ['Scene', 'Scène'], ['Scenes', 'Scènes']]
  .map(([a, b]) => [new RegExp(`\\b${a}\\b`, 'g'), b]);
const accentFr = (t) => ACCENTS.reduce((x, [re, b]) => x.replace(re, b), String(t || ''));
const NAIVE_TIME = /T\d{2}:\d{2}(:\d{2})?$/;
const withOffset = (iso, tz) => {
  const full = iso.length === 16 ? `${iso}:00` : iso;
  const guess = new Date(`${full}Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(guess).map((x) => [x.type, x.value]));
  const off = Math.round((Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - guess.getTime()) / 6e4);
  const a = Math.abs(off);
  return `${full}${off < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
};
// Fnac Spectacles : pour beaucoup de tournées, le catalogue ne donne que la période de la tournée
// (la même dans chaque ville), pas la date du spectacle. Ces fiches sont « date à confirmer » :
// pas de fausse date affichée, ni dans les pages ce soir / week-end / mois, ni dans les données envoyées à Google.
const TBC = new Set();
{
  const groups = new Map();
  for (const e of apiEvents) {
    if (e.source !== 'fnac' || !e.end || e.dated || ['expositions', 'festivals'].includes(e.category)) continue;
    const who = slugify((e.performers && e.performers[0]) || e.title.split(/ — | à /)[0]);
    const k = `${who}|${e.start.slice(0, 10)}|${e.end.slice(0, 10)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  for (const list of groups.values()) {
    const multiCity = new Set(list.map((e) => e.city)).size >= 2;
    for (const e of list) {
      const span = (Date.parse(e.end.slice(0, 10)) - Date.parse(e.start.slice(0, 10))) / 864e5;
      if (multiCity || (e.category === 'concerts' && span > 3)) TBC.add(e);
    }
  }
}
// Événements ajoutés à la main aussi vendus chez Fnac Spectacles ou TicketOne : « partnerKey » (data/events.json) donne
// le nom à chercher dans les catalogues reçus chaque nuit. Même ville ou même salle, dates qui se recoupent → bouton
// « Acheter les billets » avec le lien affilié du catalogue. Pas trouvé cette nuit-là : pas de bouton (jamais de lien mort).
{
  const nrm = (t) => ` ${String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const vkey = (v) => nrm(v).replace(/^ (la|le|les|l|the|il|lo) /, ' ').trim().split(' ').slice(0, 2).join(' ');
  const day = (x) => (x || '').slice(0, 10);
  const feed = apiEvents.filter((e) => (e.source === 'fnac' || e.source === 'ticketone') && e.fnacUrl && !e.stale);
  const TRIBUTE = /tribute|tributo|omaggio|hommage|cover|addiction|experience\b|the music of|plays the music|a night of|una notte per|legacy|forever young|celebrat/i;
  let found = 0;
  for (const m of manualEvents) {
    if (!m.partnerKey || m.fnacUrl) continue;
    const k = nrm(m.partnerKey);
    const from = day(m.start), to = day(m.end || m.start);
    // Jamais un hommage ou un groupe de reprises (« U2 Addiction », « Oasis tribute ») à la place de l'artiste.
    const hits = feed.filter((e) => nrm(`${e.title} ${(e.performers || []).join(' ')}`).includes(k) && !TRIBUTE.test(e.title)
      && (nrm(e.city) === nrm(m.city) || vkey(e.venue) === vkey(m.venue))
      && day(e.start) <= to && day(e.end || e.start) >= from)
      .sort((a, b) => (vkey(b.venue) === vkey(m.venue)) - (vkey(a.venue) === vkey(m.venue)) || a.start.localeCompare(b.start));
    if (!hits.length) continue;
    m.fnacUrl = hits[0].fnacUrl;
    m.partnerName = hits[0].partnerName || (hits[0].source === 'ticketone' ? 'TicketOne' : 'Fnac Spectacles');
    if (hits[0].price > 0) m.partnerPrice = hits[0].price;
    if (!m.image && !PHOTOS.events[m.title] && m.category !== 'sport') { const im = hits.find((e) => e.image); if (im) m.image = im.image; }
    found++;
  }
  // Fiche sans photo : celle du même artiste sur une autre date du catalogue.
  const perfImg = new Map();
  for (const e of feed) if (e.image && !TRIBUTE.test(e.title)) for (const n of (e.performers || []).slice(0, 1)) if (!perfImg.has(nrm(n))) perfImg.set(nrm(n), e.image);
  for (const m of manualEvents) {
    if (m.image || PHOTOS.events[m.title] || m.category === 'sport') continue;
    const n = ((details.events[m.title] || {}).performers || m.performers || [])[0];
    if (n && perfImg.has(nrm(n))) m.image = perfImg.get(nrm(n));
  }
  console.log(`Billets partenaires retrouvés pour ${found} événement(s) ajouté(s) à la main.`);
}
// Photo du lieu à défaut de celle de l'événement. Un stade photographié pendant un match n'illustre que le sport :
// un concert sans photo de l'artiste garde le visuel neutre de sa catégorie.
const venuePic = (e) => (e.category !== 'sport' && /\b(stade|stadio)\b/i.test(e.venue || '') ? null : PHOTOS.venues[`${e.city}|${e.venue}`]);
// Titres reçus tout en majuscules (« LE PORTEUR D'HISTOIRE ») : casse normale à l'affichage, adresse de la page inchangée.
// Un nom d'un seul mot (nom de scène) et les sigles courts restent tels quels.
const CAPS_SMALL = new Set('à a au aux avec al alle allo and avec con d da de dei del della des di du e ed en et for i il in l la le les lo of on or ou par per pour s sa se ses sous sui sul sulla sur the to un una une vs y x'.split(' '));
const CAPS_KEEP = /^(DJ|AFP|K-POP|TV|BD|USA|UK|NBA|MC|VIP|II|III|IV|VI|VII|VIII|IX|XX|XXI|[A-Z]?\d.*)$/;
const deCaps = (title) => {
  const [head, ...rest] = title.split(' — ');
  const letters = head.replace(/[^\p{L}]/gu, '');
  if (letters.length < 7 || head.trim().split(/\s+/).length < 2 || letters !== letters.toUpperCase() || letters === letters.toLowerCase()) return title;
  let first = true;
  const out = head.replace(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu, (w) => {
    const lo = w.toLowerCase();
    const start = first; first = false;
    if (CAPS_KEEP.test(w)) return w;
    if (!start && CAPS_SMALL.has(lo)) return lo;
    return lo.replace(/(^|-)(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  });
  return [out, ...rest].join(' — ');
};
const events = [...manualEvents, ...apiEvents].map((e0) => {
  const tbc = TBC.has(e0);
  const e = viaPartner(e0);
  if (e.timezone && NAIVE_TIME.test(e.start || '')) {
    e.start = withOffset(e.start, e.timezone);
    if (e.end && NAIVE_TIME.test(e.end)) e.end = withOffset(e.end, e.timezone);
  }
  // Catalogues partenaires (Fnac Spectacles, TicketOne) : leur texte de présentation n'est jamais repris tel quel.
  if (e.source === 'fnac' || e.source === 'ticketone') delete e.body;
  if (e.source === 'fnac' && ['FR', 'BE', 'CH', 'LU'].includes(e.countryCode)) { e.venue = accentFr(e.venue); e.title = accentFr(e.title); }
  if ((e.source === 'fnac' || e.source === 'ticketone') && e.category === 'sport' && /teatr|th[ée][âa]tre|auditorium|cin[ée]ma|cabaret|com[ée]die/i.test(e.venue || '')) e.category = 'spectacles';
  if (e.source && dayKeys.has(dayKey(e)) && !DUP_OF.has(e0) && !NO_PLACE(e)) altOffer(e, e);
  if (e.source && (!catBySlug[e.category] || dayKeys.has(dayKey(e)) || DUP_OF.has(e0) || NO_PLACE(e))) return null;
  // Import : les « saisons » et articles thématiques sur plus de 200 jours ne sont pas des événements datés.
  // Exception : la longue tournée d'un artiste (Fnac Spectacles ne donne que la période) reste, en « date à confirmer » sur sa page.
  const longTour = tbc && e.category === 'concerts' && (e.performers || []).length > 0;
  if (e.source && !longTour && e.end && Date.parse(e.end.slice(0, 10)) - Date.parse(e.start.slice(0, 10)) > 200 * 864e5) return null;
  dayKeys.add(dayKey(e));
  if (!catBySlug[e.category]) throw new Error(`Catégorie inconnue « ${e.category} » pour « ${e.title} »`);
  const start = new Date(e.start);
  if (isNaN(start)) throw new Error(`Date de début invalide pour « ${e.title} »`);
  const end = e.end ? new Date(e.end) : null;
  let slug = e.slug || dayKey(e);
  if (e.source && seen.has(slug)) slug += `-${slugify(e.sourceId || e.venue)}`;
  if (seen.has(slug)) throw new Error(`Deux événements ont la même adresse : ${slug}`);
  seen.add(slug);
  const dk = dayKey(e);
  { const c = fixCity(e.city, e.countryCode); if (c !== e.city) { if (slugify(c) !== slugify(e.city)) CITY_RENAMED.set(slugify(e.city), slugify(c)); e.city = c; } }
  // Photos libres de droits (Wikimedia Commons) : artiste, lieu, ou à défaut photo d'illustration de la ville.
  const pic = !e.image && (PHOTOS.events[e.title] || venuePic(e)
    || pickOne(PHOTOS.cities[slugify(e.city)], e.sourceId || e.title));
  // Photos des fiches parisiennes : vignette légère du dépôt si elle existe, sinon l'image d'origine.
  const thumb = e.source === 'paris' && fs.existsSync(path.join(ROOT, 'src/img/paris', `${e.sourceId}.jpg`));
  return {
    ...e, slug, startDate: start, endDate: end,
    ...(e.source && !details.events[e.title] && { title: deCaps(e.title) }),
    ...(thumb && { image: `/assets/img/paris/${e.sourceId}.jpg` }),
    ...(pic && { image: `/assets/img/photos/${pic.file}`, imageCredit: `${pic.kind ? `${pic.kind} — ` : ''}Photo : ${pic.artist} — ${pic.license}, via Wikimedia Commons`, imageSource: pic.page }),
    citySlug: slugify(e.city),
    dk,
    allDay: e.start.length === 10, // date sans heure : "2027-01-14"
    until: (end || start).getTime() + ((e.end || e.start).length === 10 ? 864e5 : 0), // fin (ms)
    past: new Date((end || start).getTime() + ((e.end || e.start).length === 10 ? 864e5 : 0)) < NOW,
    // Disparu de la source alors qu'il n'est pas terminé : page gardée, mais hors des listes.
    stale: !!e.stale && new Date((end || start).getTime() + ((e.end || e.start).length === 10 ? 864e5 : 0)) >= NOW,
    url: `/evenement/${slug}/`,
    ...(tbc && {
      tbc: true, tourEnd: (e.end || e.start).slice(0, 10),
      description: `${(e.performers && e.performers[0]) || e.title.split(' — ')[0]} à ${e.city} (${e.venue}) : date à confirmer sur ${e.partnerName || 'Fnac Spectacles'}, tournée jusqu'au ${DTF('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${(e.end || e.start).slice(0, 10)}T12:00:00Z`))}.${e.price > 0 ? ` Billets à partir de ${String(e.price).replace('.', ',')} €.` : ''}`,
    }),
  };
}).filter((e) => e && !/^tourn[ée]e$/i.test(e.city)).sort((a, b) => sortKey(a) - sortKey(b));

const PERF_CANON = new Map();
// Artiste manquant : un nom déjà connu ailleurs dans l'agenda, en tête du titre (« Fontaines D.C. à Rock in Roma »).
{
  const perfOf = (e) => (details.events[e.title] || {}).performers || e.performers || [];
  const known = new Map();
  const seenN = new Map();
  for (const e of events) for (const n of perfOf(e)) {
    seenN.set(n, (seenN.get(n) || 0) + 1);
    if (n.length >= 3 && !/^(divers|various|artistes? divers)/i.test(n)) known.set(n.toLowerCase(), n);
  }
  const names = [...known.values()].sort((a, b) => b.length - a.length);
  let added = 0;
  for (const e of events) {
    if (!['concerts', 'spectacles', 'festivals'].includes(e.category) || perfOf(e).length) continue;
    const t = e.title.toLowerCase();
    // Un nom d'un seul mot (« Tosca », « Beethoven ») n'est retenu que si le titre se réduit à lui ; jamais un intitulé générique.
    // Un nom d'un seul mot suivi d'un tiret (« Guè - Rudeboy Live 2027 ») : seulement pour un artiste que les billetteries donnent déjà
    // sur au moins deux autres dates, écrit avec la même casse, et jamais un titre d'œuvre.
    const n = names.find((x) => t.startsWith(x.toLowerCase()) && !/\b(concerts?|concerto|no[ëe]l|natale|christmas|go[ûu]ter|b[ée]b[ée]s?|requiem|gospel|tosca|traviata|boh[eè]me|carmen|a[iï]da|nabucco|rigoletto|macbeth|bol[ée]ro|messiah|messie|stabat)\b/i.test(x)
      && (x.length >= 4 || seenN.get(x) >= 2)
      && ((/\s/.test(x.trim()) ? /^($|\s*[-–—:,+(|]|\s(à|au|aux|en|a|al|live|in|at|@|tour|world)\b|\s\d{4}\b)/i : /^($|\s+(live|tour|en concert|in concerto)\b)/i).test(e.title.slice(x.length))
        || (seenN.get(x) >= 2 && e.title.startsWith(x) && /^\s+[-–—]\s+\S/.test(e.title.slice(x.length)))));
    if (n) { e.performers = [n]; added++; }
  }
  console.log(`Artistes retrouvés dans les titres : ${added}.`);
  // Artiste en tête du titre, sous la forme « Prénom Nom » (« Paolo Ruffini - Din Don Down », « Francesco De Gregori ») :
  // retenu seulement si le premier mot est un prénom courant, jamais pour un hommage, une reprise ou un titre de pièce.
  const FIRST = new Set(`Aaron Adam Adrien Agnès Alain Alba Albert Alberto Aldo Alessandra Alessandro Alessia Alex Alexander Alexandre Alexandra Alexis Alfredo Ali Alice Alicia Aline Amandine Amélie Ana Andrea Andreas André Andrés Angela Angelo Anna Anne Annie Antoine Antonella Antonio Arianna Arnaud Arthur Audrey Aurélie Aurelie Aurélien Axel Aymeric Barbara Bastien Beatrice Benjamin Benoît Bernard Bertrand Bianca Bruno Camille Carla Carlo Carlos Carmen Caroline Catherine Cécile Céline Cesare Charles Charlotte Chiara Chloé Christian Christine Christophe Claire Clara Claude Claudia Claudio Clément Constance Corentin Cristiano Cristina Damien Daniel Daniela Daniele Danilo Dany Dario David Davide Denis Diana Didier Diego Dominique Edoardo Elena Eleonora Elio Elisa Elisabeth Elise Élise Elodie Élodie Emanuele Emma Emmanuel Enrico Enzo Eric Éric Erika Ermal Ettore Étienne Etienne Eugenio Fabien Fabio Fabrice Fabrizio Fausto Federica Federico Fernando Filippo Fiorella Flavio Florence Florent Florian Francesca Francesco Franck François Françoise Frédéric Gabriel Gabriele Gaël Gaëtan Gérard Giacomo Gianluca Gianmarco Gianni Gigi Gilles Giorgia Giorgio Giovanni Giulia Giuliano Giulio Giuseppe Grégoire Grégory Guillaume Gustavo Hassan Hélène Henri Hugo Hugues Ilaria Inès Irene Isabelle Jacques Jean Jeanne Jérémy Jérôme Jerome Jessica Joe John Johnny Jonathan Joseph Juan Jules Julia Julie Julien Juliette Karim Kamel Kevin Lara Laura Laure Laurent Léa Léo Leonardo Lilian Lionel Lisa Lorenzo Louis Louise Luc Luca Lucas Lucia Luciano Lucio Ludovic Luigi Luisa Malik Manon Manuel Marc Marcel Marco Margaux Maria Marie Marina Mario Marion Martin Martina Massimo Mathieu Mathilde Matteo Matthieu Mattia Maurizio Max Maxime Mélanie Michael Michaël Michel Michele Mickaël Mika Mirko Monica Morgan Morgane Nadia Natalia Nathalie Neri Nicola Nicolas Nicole Nina Nino Noémie Olivia Olivier Pablo Paola Paolo Pascal Patrice Patricia Patrick Paul Pauline Philippe Pierre Pietro Raffaele Raphaël Rebecca Renato Riccardo Richard Roberta Roberto Rocco Romain Roman Rosa Rémi Sabrina Samuel Sandrine Sara Sarah Sébastien Serena Sergio Silvia Simon Simona Simone Sofia Sophie Stefano Stéphane Stéphanie Sylvain Sylvie Teresa Théo Thierry Thomas Tommaso Tony Valentina Valentin Valeria Valérie Vanessa Vasco Vincent Vincenzo Virginie Vittorio Walter Willy Xavier Yann Yannick Yves Zucchero`.split(' '));
  const GROUP = /^(Trio|Quartet|Quartetto|Quintet|Quintetto|4tet|5tet|Band|Orchestra|Sextet)$/;
  const NOT_PERF = /\b(immersion|experience|tribute|tributo|omaggio|hommage|anthology|story|legends?|symphonic|plays|canta|chante|sings|music of|musica di|meets|celebration|forever|spectacle|show|musical|il musical|le musical|renaissance|l'histoire|la storia|by)\b/i;
  const WORD = /^(d['’]|de|di|da|del|della|van|von|De|Di|Da|Del|Van|Von|[A-ZÀ-Ý][\p{L}'’.-]*)$/u;
  const NOT_ON_STAGE = new Set(['michael-jackson', 'johnny-hallyday', 'freddie-mercury', 'whitney-houston', 'elvis-presley', 'lucio-dalla', 'lucio-battisti', 'fabrizio-de-andre', 'pino-daniele', 'charles-aznavour', 'jacques-brel', 'edith-piaf', 'claude-francois', 'daniel-balavoine', 'franco-battiato', 'rino-gaetano', 'luigi-tenco', 'domenico-modugno', 'ennio-morricone', 'giacomo-puccini', 'giuseppe-verdi', 'nino-rota', 'john-lennon', 'george-michael', 'david-bowie', 'amy-winehouse', 'prince-rogers-nelson', 'tina-turner', 'george-gershwin', 'serge-gainsbourg', 'georges-brassens', 'michel-legrand', 'charles-trenet', 'gilbert-becaud', 'jean-ferrat', 'joe-dassin', 'mike-brant', 'mia-martini', 'gabriella-ferri', 'giorgio-gaber', 'enzo-jannacci', 'alice-guy', 'jules-verne', 'roberto-zucco', 'marie-curie', 'marie-antoinette', 'pablo-picasso', 'victor-hugo', 'frida-kahlo', 'vincent-van-gogh', 'leonardo-da-vinci', 'antonio-vivaldi', 'jean-moulin', 'simone-veil', 'louis-xiv', 'charles-de-gaulle', 'oscar-wilde', 'sherlock-holmes', 'harry-potter', 'peter-pan', 'robin-hood', 'romeo-et-juliette', 'anne-frank', 'marie-stuart', 'giulio-cesare', 'mario-bros', 'nicolas-flamel']);
  const PERSON = new Set();
  let added2 = 0;
  for (const e of events) {
    if (!['concerts', 'spectacles'].includes(e.category) || perfOf(e).length || e.demo) continue;
    const parts = e.title.split(' — ');
    const core = (parts.length > 1 ? parts.slice(0, -1).join(' — ') : e.title).replace(/\s(à|a)\s[A-ZÀ-Ý][\p{L}' -]+$/u, '').trim();
    if (NOT_PERF.test(core)) continue;
    let h = core.split(/\s+[-–:]\s+|\s*:\s+|\s+["«“]/)[0].split(/\s+(?:feat\.?|ft\.)\s+/i)[0].trim();
    if (h === h.toUpperCase() && /[A-Z]{3}/.test(h)) h = h.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    const w = h.split(/\s+/);
    if (w.length < 2 || w.length > 4 || !FIRST.has(w[0]) || !w.every((x) => WORD.test(x) || GROUP.test(x))) continue;
    // Le nom doit tenir debout seul : un dernier mot de liaison (« de », « di ») ou un nom d'une lettre ne passe pas.
    if (/^(d['’]|de|di|da|del|della|van|von)$/i.test(w[w.length - 1]) || w.some((x) => x.length < 2)) continue;
    // Ni chiffre romain (« Richard III »), ni possessif (« John Scofield's »), ni apostrophe hors nom de famille (« N'Aime »),
    // ni mot courant après le prénom (« Best Of », « Comptines ») ; quatre mots seulement avec une particule ou un nom de formation.
    if (w.some((x, k) => /^[IVX]+$/.test(x) || /['’]s$/.test(x) || (k && /['’]/.test(x) && !/^(D|O|De)['’]\p{Lu}/u.test(x)) || /^(best|of|live|solo|show|tour|comptines|story|story|experience|sound|songs?|hits)$/i.test(x))) continue;
    if (w.length === 4 && !w.some((x) => /^(d['’]|de|di|da|del|della|van|von)$/i.test(x) || GROUP.test(x))) continue;
    // Personnages, œuvres et artistes disparus : le titre parle d'eux, ils ne sont pas sur scène.
    if (NOT_ON_STAGE.has(slugify(h))) continue;
    e.performers = [h];
    if (!GROUP.test(w[w.length - 1])) PERSON.add(h);
    added2++;
  }
  console.log(`Artistes « Prénom Nom » retrouvés en tête des titres : ${added2}.`);
  globalThis.PERSON_NAMES = PERSON;
  // Même artiste écrit de deux façons (« ABBAshow », « Abbashow ») : une seule graphie, la plus fréquente, donc une seule page.
  const counts = new Map();
  for (const e of events) for (const n of perfOf(e)) {
    const k = slugify(n);
    if (!counts.has(k)) counts.set(k, new Map());
    counts.get(k).set(n, (counts.get(k).get(n) || 0) + 1);
  }
  // Un sigle (« SDM ») écrit ainsi dans une fiche de la rédaction l'emporte sur « Sdm ».
  const acro = new Map();
  for (const e of events) if (!e.source) for (const n of perfOf(e)) if (/^[A-Z0-9]{2,5}$/.test(n)) acro.set(slugify(n), n);
  for (const [k, m] of counts) PERF_CANON.set(k, acro.get(k) || [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]);
}
// Date inconnue (« date à confirmer », catalogue partenaire sans le jour) : pas de fiche ni de place dans les listes,
// seulement une ligne sur la page de l'artiste avec le lien billetterie. L'ancienne adresse renvoie (301) vers l'artiste.
const upcoming = events.filter((e) => !e.past && !e.stale && !e.tbc);
// Fiche d'un événement terminé : gardée 14 jours (noindex), puis redirigée (301) vers la prochaine édition, l'artiste, la salle ou la ville.
const KEEP_PAST_MS = 14 * 864e5;
const hasEventPage = (e) => !e.tbc && (!e.past || NOW - e.until <= KEEP_PAST_MS);
// Fiches festivals (/festival/slug/) : une page durable par festival, d'une édition à l'autre.
// Un festival = les événements de catégorie « festivals » (agenda du site, Fnac, TicketOne) dont le titre est un nom de festival,
// regroupés par nom sans l'année ni le numéro d'édition, et les concerts « Artiste aux I-Days… / à Rock in Roma ».
const FEST_NAME = /festival|\bfest\b|\bfestival\b|i-days|rock in |nuits? de |printemps du rire|fous rires|hellfest|coachella|primavera sound|sónar|sonar|mad cool|nos alive|igloofest|donauinselfest|lollapalooza|solidays|eurock|vieilles charrues|garorock|we love green|rock en seine|main square|francofolies|dance event|kermesse/i;
const festBase = (t) => t.split(' — ')[0].split(' - ')[0]
  .replace(/\b(19|20)\d\d\b/g, '')
  .replace(/\b\d+\s*(?:e|è|ème|eme|er|ère|re|th|st|nd|rd|°)(?![a-zà-ÿ])\.?/gi, '')
  .replace(/\b[IVXLC]+(?:e|ème)\b/g, '')
  .replace(/\s*[:(].*$/, '')
  .replace(/\s+(?:edition|édition)$/i, '')
  .replace(/\s+/g, ' ').replace(/^[\s\-–:·,]+|[\s\-–:·,]+$/g, '');
// Nom trop générique (« Festival de Noël ») : on précise la ville, et chaque ville a sa fiche.
const FEST_GENERIC = /^festival(?: international)? (?:de |du |des |d['’])(?:la |l['’])?(?:noël|noel|magie|humour|l['’]humour|rire|jazz|musique|théâtre|theatre|cinéma|cinema|danse|cirque|contes?|été|ete|hiver)$/i;
const festDe = (n) => (/^Le /.test(n) ? `du ${n.slice(3)}` : /^Les /.test(n) ? `des ${n.slice(4)}` : /^La /.test(n) ? `de la ${n.slice(3)}` : /^[AEIOUYÀÂÉÈÊÎÔÛaeiouyéè]/.test(n) ? `d'${n}` : `de ${n}`);
function festNameOf(e) {
  if (e.tbc || e.demo) return null;
  const okSrc = !e.source || e.source === 'fnac' || e.source === 'ticketone';
  if (!okSrc) return null;
  // « Artiste aux I-Days Milano (…) » / « … à Rock in Roma » / « … aux Nuits de Fourvière »
  const m = !e.source && e.title.match(/\s(?:aux|à|au)\s((?:I-Days|Rock in|Nuits de|Festival)[^()—]*)/);
  if (m) return m[1].trim();
  if (e.category !== 'festivals') return null;
  const n = festBase(e.title);
  if (n.length < 4 || !FEST_NAME.test(n)) return null;
  return FEST_GENERIC.test(n) ? `${n} ${festDe(e.city)}` : n;
}
const festivals = new Map(); // slug → { slug, name, list }
for (const e of events) {
  const name = festNameOf(e);
  if (!name) continue;
  const slug = slugify(name);
  if (!slug) continue;
  if (!festivals.has(slug)) festivals.set(slug, { slug, name, list: [] });
  festivals.get(slug).list.push(e);
}
for (const [k, f] of festivals) {
  f.list.sort((a, b) => a.startDate - b.startDate);
  f.next = f.list.filter((e) => !e.past && !e.stale);
  f.last = f.list.filter((e) => e.past);
  f.partial = f.list.some((e) => e.category !== 'festivals'); // concerts d'un festival : seulement une partie du programme
  if (!f.next.length) festivals.delete(k); // pas de prochaine édition connue : pas de fiche (pour l'instant)
}
const festOf = new Map([...festivals.values()].flatMap((f) => f.list.map((e) => [e.slug, f])));
// Festivals entre deux éditions : la fiche est gardée (« prochaine édition à annoncer ») grâce à la liste
// publiée par la construction précédente (assets/festivals.json, relue par fetch-archive.js), pendant 3 ans.
const festMemory = (() => { try { const l = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/festivals.live.json'), 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } })();
const FEST_KEEP_FROM = new Date(NOW - 3 * 365 * 864e5).toISOString().slice(0, 10);
const festDormant = festMemory.filter((r) => r && /^[a-z0-9-]+$/.test(r.slug || '') && r.name && r.to && !festivals.has(r.slug) && r.to >= FEST_KEEP_FROM)
  .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
HAS_FEST_HUB = festivals.size + festDormant.length >= 3;
// Une page « ville + catégorie » n'existe que s'il y a des événements à venir dans cette catégorie.
const cityCatSet = new Set(upcoming.map((e) => `${e.citySlug}/${e.category}`));
const hasCityCat = (e) => cityCatSet.has(`${e.citySlug}/${e.category}`);
const cityCatHref = (e) => (hasCityCat(e) ? `/ville/${e.citySlug}/${e.category}/` : `/ville/${e.citySlug}/`);
const cities = [...new Map(events.map((e) => [e.citySlug, { slug: e.citySlug, name: e.city, country: e.country }])).values()]
  .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

// Lieux avec une page : ceux décrits dans data/details.json, et ceux qui accueillent au moins
// VENUE_MIN événements à venir (page générée à partir de leur programme).
const VENUE_MIN = 2;
// Noms trop vagues, ou adresses utilisées comme nom de lieu (« via Mascarella, 24/B »).
const VAGUE_VENUE = /plusieurs lieux|divers lieux|en ligne|online|^\d|^(via|viale|piazza|calle|rue|avenue|boulevard|place|plaza|paseo)\b.*\d/i;
// Variantes d'un même nom (« Salle Paul Fort » / « Salle Paul-Fort », « La Compagnie… » / « Compagnie… ») : une seule page.
// Nom coupé par le catalogue (« Comédie de », la ville en moins) et nom complet (« Comédie de Metz ») : une seule salle.
const venueKey = (e) => `${slugify(e.venue.replace(/^(la|le|les|l'|the|el|il|lo)\s*/i, '').replace(/\s*\((la|le|les)\)$/i, '')).replace(new RegExp(`-${e.citySlug}$`), '')}|${e.citySlug}`;
const CUT_NAME = /\s(de|du|des|d'|de la|la|le|les|à|au|aux|en|et|sur|di|del|della)$/i;
const venueNames = new Map();
for (const e of upcoming) {
  if (e.demo || !e.venue || VAGUE_VENUE.test(e.venue)) continue;
  const k = venueKey(e);
  if (!venueNames.has(k)) venueNames.set(k, new Map());
  venueNames.get(k).set(e.venue, (venueNames.get(k).get(e.venue) || 0) + 1);
}
const venueCanon = new Map([...venueNames].map(([k, names]) => {
  const total = [...names.values()].reduce((x, y) => x + y, 0);
  const name = [...names].sort((x, y) => CUT_NAME.test(x[0]) - CUT_NAME.test(y[0]) || y[1] - x[1] || y[0].length - x[0].length)[0][0];
  return [k, { name, total }];
}));
// Pages qui ont déjà des impressions dans Google (export Search Console, data/gsc-keep.json) : jamais retirées,
// jamais passées en noindex, toujours dans le sitemap. On ne casse pas ce qui marche.
const GSC_KEEP = new Set((() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/gsc-keep.json'), 'utf8')).paths || []; } catch { return []; } })());
// Grandes salles : page gardée tant qu'elles ont au moins une date à venir, même « à confirmer ».
const BIG_VENUE = /\b(z[eé]nith|arena|ar[eè]nes?|stade|stadium|stadio|accor|dome|olympia|palais des sports|palasport|halle tony garnier|forum|v[eé]lodrome)\b/i;
const venueLive = new Set(events.filter((e) => !e.past && !e.stale && e.venue && !VAGUE_VENUE.test(e.venue)).map(venueKey));
const venueOf = (e) => {
  if (!e.venue) return null;
  const info = details.venues[e.venue] || null;
  const canon = venueCanon.get(venueKey(e));
  const keepSlug = (n) => { const b0 = slugify(n); const c0 = slugify(e.city); return b0 === c0 || b0.endsWith(`-${c0}`) ? b0 : `${b0}-${c0}`; };
  if (!info && (!canon || canon.total < VENUE_MIN)
    && !(venueLive.has(venueKey(e)) && !VAGUE_VENUE.test(e.venue) && (BIG_VENUE.test(canon ? canon.name : e.venue) || GSC_KEEP.has(`/lieu/${keepSlug(canon ? canon.name : e.venue)}/`)))) return null;
  const name = info ? e.venue : canon ? canon.name : e.venue;
  // Adresse « salle + ville », sans répéter la ville quand elle termine déjà le nom (« Comédie de Metz » → comedie-de-metz).
  const base = slugify(name);
  const cs = slugify(e.city);
  return { name, slug: base === cs || base.endsWith(`-${cs}`) ? base : `${base}-${cs}`, info: info || details.venues[name] || null };
};
// Artistes : renseignés dans data/details.json (ou par l'import Ticketmaster).
// Billetteries partenaires (programme Awin) : Fnac Spectacles (FR, BE, CH, LU) et TicketOne (IT).
// Fiche importée d'un catalogue : lien d'affiliation direct vers la page du spectacle, rien d'autre.
const partnerOf = (e) => {
  if (e.past || e.stale) return null;
  // Lien direct vers la page de l'événement chez la billetterie : bouton affiché, avec ou sans prix.
  if (e.fnacUrl) return { url: e.fnacUrl, name: e.partnerName || 'Fnac Spectacles' };
  // Pas de lien de recherche : un bouton de billetterie partenaire seulement quand le spectacle y est vraiment en vente.
  return null;
};
const fnacUrl = (e) => (partnerOf(e) || {}).url || '';
const partnerName = (e) => (partnerOf(e) || {}).name || 'Fnac Spectacles';
// Comparateur : vendeurs officiels d'un même événement (billetterie partenaire, site officiel, doublons d'autres catalogues).
// Jamais de revente. Prix connus d'abord, du moins cher au plus cher.
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
function offersOf(e) {
  if (e.past || e.stale || e.demo || e.tbc) return [];
  const out = [];
  const add = (url, name, price, partner) => {
    const ph = !partner && PARTNER_HOSTS.find(([re]) => re.test(hostOf(url)));
    const key = slugify(ph ? ph[2] : name || hostOf(url));
    if (!url || !key || out.some((o) => o.key === key)) return;
    out.push({ url, name, price: price > 0 ? price : null, partner, key });
  };
  if (fnacUrl(e)) add(fnacUrl(e), partnerName(e), e.source ? e.price : e.partnerPrice, true);
  if (e.ticketUrl && e.ticketUrl !== fnacUrl(e)) add(e.ticketUrl, e.officialHost || hostOf(e.ticketUrl), e.source ? null : e.price, false);
  for (const x0 of ALT_OFFERS.get(e.dk) || []) {
    const x = viaPartner(x0);
    if (x.slug && x.slug === e.slug) continue;
    if (x.fnacUrl) add(x.fnacUrl, x.partnerName || (x.source === 'ticketone' ? 'TicketOne' : 'Fnac Spectacles'), x.price, true);
    else if (x.ticketUrl) add(x.ticketUrl, hostOf(x.ticketUrl), x.price, false);
  }
  return out.sort((a, b) => (a.price == null) - (b.price == null) || (a.price || 0) - (b.price || 0));
}
const OFFER_T = {
  fr: { h: 'Où acheter ? Comparer les billetteries', seller: 'Vendeur', price: 'Prix relevé', buy: 'Voir les places', na: 'Sur le site', best: 'le moins cher', note: 'Vendeurs officiels uniquement, jamais de revente. Prix des places les moins chères relevés par Allonsy, hors frais éventuels : vérifiez-les avant d\'acheter.', partner: 'lien partenaire' },
  it: { h: 'Dove comprare? Confronta le biglietterie', seller: 'Venditore', price: 'Prezzo rilevato', buy: 'Vedi i posti', na: 'Sul sito', best: 'il più economico', note: 'Solo venditori ufficiali, mai rivendita. Prezzi dei posti più economici rilevati da Allonsy, eventuali commissioni escluse: verificali prima di acquistare.', partner: 'link partner' },
};
function offersHtml(e, lang = 'fr') {
  const list = offersOf(e);
  if (list.length < 2) return '';
  const T = OFFER_T[lang];
  const loc = lang === 'it' ? 'it-IT' : 'fr-FR';
  const fmt = (n) => NF(loc, { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
  const priced = list.filter((o) => o.price != null);
  return `<section class="offers"><h2>${T.h}</h2>
  <div class="tscroll"><table class="sheet"><thead><tr><th scope="col">${T.seller}</th><th scope="col">${T.price}</th><th></th></tr></thead><tbody>${list.map((o, i) => `<tr><th scope="row">${esc(o.name)}${i === 0 && priced.length >= 2 && o.price < priced[priced.length - 1].price ? ` <small class="best">✓ ${T.best}</small>` : ''}</th><td>${o.price != null ? esc(fmt(o.price)) : T.na}</td><td><a class="btn btn-small${o.partner ? ' btn-fnac' : ' btn-ghost'}" href="${esc(o.url)}" target="_blank" rel="noopener nofollow sponsored">${T.buy}${o.partner ? ` <small>${T.partner}</small>` : ''}</a></td></tr>`).join('')}</tbody></table></div>
  <p class="muted">${T.note}</p></section>`;
}
const perfMemo = new WeakMap();
const performersOf = (e) => {
  if (!perfMemo.has(e)) perfMemo.set(e, [...new Set(((details.events[e.title] || {}).performers || e.performers || []).map((n) => PERF_CANON.get(slugify(n)) || n))]);
  return perfMemo.get(e);
};
const artistUrl = (name) => `/artiste/${slugify(name)}/`;
const venueUrl = (e) => (venueOf(e) ? `/lieu/${venueOf(e).slug}/` : null);
// Formulaire d'alerte e-mail (géré par le Worker : /api/alerte, confirmation par e-mail, désabonnement en un clic).
const ALERT_T = {
  fr: { hp: 'Ne pas remplir', ph: 'Votre adresse e-mail', alert: 'M\'alerter', join: 'Je m\'inscris', legal: 'Gratuit. Un e-mail de confirmation vous est envoyé. Désabonnement en un clic. <a href="/confidentialite/">Confidentialité</a>' },
  it: { hp: 'Non compilare', ph: 'Il tuo indirizzo e-mail', alert: 'Avvisami', join: 'Iscriviti', legal: 'Gratis. Ti inviamo un\'e-mail di conferma. Disiscrizione con un clic. <a href="/confidentialite/" hreflang="fr">Privacy</a>' },
  en: { hp: 'Leave empty', ph: 'Your e-mail address', alert: 'Alert me', join: 'Sign up', legal: 'Free. We send you a confirmation e-mail. One-click unsubscribe. <a href="/confidentialite/" hreflang="fr">Privacy (in French)</a>' },
};
const alertFields = (lang = 'fr') => `<p hidden><label>${ALERT_T[lang].hp} <input name="site-web" tabindex="-1" autocomplete="off"></label></p>${lang !== 'fr' ? `<input type="hidden" name="lang" value="${lang}">` : ''}`;
const alertForm = ({ city, artist, billet, title, text, compact = false, lang = 'fr', id = 'alerte' }) => `<section class="alert-box${compact ? ' alert-compact' : ''}" id="${id}">
  <h2>${title}</h2>
  <p>${text}</p>
  <form class="alert-form" method="POST" action="/api/alerte">
    ${alertFields(lang)}
    ${city ? `<input type="hidden" name="ville" value="${esc(city)}">` : ''}${billet ? `<input type="hidden" name="billet" value="${esc(billet.slug)}"><input type="hidden" name="billet-nom" value="${esc(billet.title)}">` : ''}${artist ? `<input type="hidden" name="artiste" value="${esc(slugify(artist))}"><input type="hidden" name="artiste-nom" value="${esc(artist)}">` : ''}
    <input type="email" name="email" required placeholder="${ALERT_T[lang].ph}" autocomplete="email" aria-label="${ALERT_T[lang].ph}">
    <button class="btn" type="submit">${artist || billet ? ALERT_T[lang].alert : ALERT_T[lang].join}</button>
  </form>
  <p class="alert-legal">${ALERT_T[lang].legal}</p>
</section>`;
// Rubrique « Alertes billets » (accueils et pages d'alerte) : cocher un ou plusieurs artistes, ou écrire un nom, puis un seul e-mail.
const TA_T = {
  fr: { nav: '🔔 Alertes billets', eb: 'Alertes billets', h: 'Ne ratez plus <em>une seule date</em>', p: 'Touchez vos artistes : un e-mail vous prévient dès le lendemain quand une nouvelle date apparaît sur Allonsy.', free: 'Un autre artiste ? Écrivez son nom', freeEx: 'Ex. : Shakira', all: ['/alertes/', 'Toutes les alertes'] },
  it: { nav: '🔔 Avvisi biglietti', eb: 'Avvisi biglietti', h: 'Non perderti <em>nessuna data</em>', p: 'Tocca i tuoi artisti: ricevi un\'e-mail entro il giorno dopo quando una nuova data appare su Allonsy.', free: 'Un altro artista? Scrivi il nome', freeEx: 'Es.: Shakira', all: ['/it/avvisi/', 'Tutti gli avvisi'] },
  en: { nav: '🔔 Ticket alerts', eb: 'Ticket alerts', h: 'Never miss <em>a new date</em>', p: 'Tap your artists: you get an e-mail within a day when a new date appears on Allonsy.', free: 'Another artist? Type the name', freeEx: 'E.g. Shakira', all: ['/en/alerts/', 'All alerts'] },
};
const ticketAlertHtml = (list, lang = 'fr', page = false) => {
  const T = TA_T[lang];
  const seen = new Set();
  const l = list.filter((x) => x.img && x.name && !seen.has(slugify(x.name)) && seen.add(slugify(x.name))).slice(0, 12);
  return `<section class="rub ta" id="alertes-billets">
  ${rubric('🔔', T.eb, T.h, page ? undefined : { url: T.all[0], label: T.all[1] })}
  <p>${T.p}</p>
  <form method="POST" action="/api/alerte">
    ${alertFields(lang)}<input type="hidden" name="alerte-billets" value="1">
    <div class="ta-row">${l.map((x) => `<label class="ta-c"><input type="checkbox" name="artistes" value="${esc(slugify(x.name))}"><img src="${esc(x.img)}" alt="" loading="lazy" decoding="async" width="300" height="300"><strong>${esc(x.name)}</strong><span class="ta-b" aria-hidden="true"></span></label>`).join('')}</div>
    <div class="alert-form">
      <label class="ta-f"><span>${T.free}</span><input type="text" name="artiste-libre" maxlength="60" placeholder="${T.freeEx}" autocomplete="off"></label>
      <label class="ta-f"><span>${ALERT_T[lang].ph}</span><input type="email" name="email" required autocomplete="email"></label>
      <button class="btn" type="submit">${ALERT_T[lang].alert}</button>
    </div>
  </form>
  <p class="alert-legal">${ALERT_T[lang].legal}</p>
</section>`;
};
// « Prévenez-moi quand les billets sont en vente » : fiches suivies à la main sans billetterie pour l'instant.
// Le Worker compare chaque nuit avec assets/onsale.json (fiches qui ont désormais un lien d'achat).
const TIX_CATS = ['concerts', 'spectacles', 'festivals', 'sport'];
const waitingTix = (e) => !e.source && !e.demo && !e.past && !e.tbc && e.price !== 0 && TIX_CATS.includes(e.category) && !e.ticketUrl && !fnacUrl(e);
const TIXA_T = {
  fr: { t: '🎟️ Billets pas encore en vente', p: (n) => `Recevez un e-mail le jour où les billets de « ${n} » sont en vente.` },
  it: { t: '🎟️ Biglietti non ancora in vendita', p: (n) => `Ricevi un'e-mail il giorno in cui i biglietti di «${n}» sono in vendita.` },
};
const tixAlert = (e, lang = 'fr') => (waitingTix(e) ? alertForm({ billet: e, compact: true, lang, id: 'alerte-billets', title: TIXA_T[lang].t, text: esc(TIXA_T[lang].p(e.title)) }) : '');
// Page « Télécharger l'application » (site installable sur l'écran d'accueil) par langue.
const APP_URLS = { fr: '/application/', it: '/it/app/', en: '/en/app/' };
// Pages d'alerte par langue (inscription, merci, confirmé, désabonné) : le Worker y renvoie selon la langue de l'abonné.
const ALERT_URLS = { fr: '/alertes/', it: '/it/avvisi/', en: '/en/alerts/' };
// Villes qui ont un programme du week-end dans l'e-mail du jeudi (au moins 10 événements à venir).
const alertCities = cities.filter((ci) => upcoming.filter((e) => e.citySlug === ci.slug).length >= 10);
const canAlertCity = (slug) => alertCities.some((ci) => ci.slug === slug);
const ALERT_PERF_CATS = ['concerts', 'spectacles', 'festivals', 'sport'];
// Sélection du programme du jeudi (remplie avec la version française, réutilisée pour l'italien et l'anglais).
const NL_PICK = { cities: new Map(), artists: new Map() };
// Encart d'alerte des fiches événement en italien et en anglais : artiste (concert, spectacle, festival, sport), sinon week-end de la ville.
const ALERT_L = {
  it: { art: (a) => ({ title: `🔔 Nuove date di ${esc(a)}`, text: `Un'e-mail appena viene annunciata una nuova data di ${esc(a)}. Gratis.` }),
    city: (c) => ({ title: `📬 Il programma del weekend a ${esc(c)}, ogni giovedì`, text: `Le migliori uscite del weekend a ${esc(c)} nella tua casella e-mail. Gratis.` }), btn: 'Avvisami delle nuove date' },
  en: { art: (a) => ({ title: `🔔 New ${esc(a)} dates`, text: `An e-mail as soon as a new ${esc(a)} date is announced. Free.` }),
    city: (c) => ({ title: `📬 The weekend in ${esc(c)}, every Thursday`, text: `The best things to do in ${esc(c)} this weekend, in your inbox. Free.` }), btn: 'Alert me to new dates' },
};
const evAlertL = (e, lang, cityLabel) => {
  if (e.demo) return '';
  const a = ALERT_PERF_CATS.includes(e.category) && performersOf(e)[0];
  if (a) return alertForm({ lang, artist: a, compact: true, ...ALERT_L[lang].art(a) });
  return canAlertCity(e.citySlug) ? alertForm({ lang, city: e.citySlug, compact: true, ...ALERT_L[lang].city(cityLabel) }) : '';
};
// Mises en avant payantes « À la une » (publicité signalée « Sponsorisé ») : demandées sur /mettre-en-avant/, activées sur /api/admin,
// servies par le Worker sur /api/promos.json et écrites dans data/promos.json ([{ path: '/evenement/…/', until: 'AAAA-MM-JJ' }]).
const PROMO_URLS = { fr: '/mettre-en-avant/', it: '/it/promuovi/', en: '/en/promote/' };
const PROMO_OFFERS = config.promoOffers || [{ days: 7, price: 15 }, { days: 30, price: 30 }];
// Offre payante suspendue (« promoPaused » dans site.config.json, et PROMO_PAUSED dans worker/cron.js) : plus aucun tarif, lien
// ni formulaire de demande sur le site. La publication gratuite continue. Les anciennes adresses affichent un message.
const PROMO_ON = !config.promoPaused;
const promoPaths = new Set(readJson(path.join(ROOT, 'data/promos.json')).filter((x) => x && typeof x.path === 'string' && String(x.until) >= new Date().toISOString().slice(0, 10)).map((x) => x.path));
const promoted = upcoming.filter((e) => !e.demo && promoPaths.has(e.url));
const promosIn = (citySlug) => promoted.filter((e) => !citySlug || e.citySlug === citySlug).slice(0, 3);
const PROMO_T = { fr: ['À la une', 'Sponsorisé'], it: ['In evidenza', 'Sponsorizzato'], en: ['Featured', 'Sponsored'] };
// Encart « À la une ».
const promoBox = (list, cards, lang = 'fr') => (list.length ? `<section class="promo-box"><h2>⭐ ${PROMO_T[lang][0]} <small class="sponso">${PROMO_T[lang][1]}</small></h2>
${cards(list)}</section>` : '');
const promoCta = (e, lang = 'fr') => (!PROMO_ON || e.demo || e.past ? '' : `<p class="muted promo-cta">📣 <a href="${PROMO_URLS[lang]}?e=${encodeURIComponent(e.slug)}">${{ fr: 'Vous organisez cet événement ? Mettez-le à la une', it: 'Organizzi questo evento? Mettilo in evidenza', en: 'Organising this event? Feature it' }[lang]}</a></p>`);
const cityAlert = (ci) => alertForm({ city: ci.slug, title: `📬 Le programme du week-end à ${esc(ci.name)}`, text: `Chaque jeudi, les meilleures sorties du week-end à ${esc(ci.name)} dans votre boîte mail.` });


// ---------- Formatage ----------
const fmtDate = (e, opts, d = e.startDate, iso = e.start) =>
  DTF('fr-FR', { timeZone: iso.length === 10 ? 'UTC' : e.timezone || 'UTC', ...opts }).format(d);
const DAY = { day: 'numeric', month: 'long', year: 'numeric' };
const timeOf = (e) => (e.allDay || e.tbc ? '' : fmtDate(e, { hour: '2-digit', minute: '2-digit' }));
// Événement sur plusieurs jours (plus de 24 h) : « du 14 janvier au 6 février 2027 ».
const multiDay = (e) => !e.tbc && e.endDate && e.endDate - e.startDate >= 864e5;
const tourEndDate = (e) => new Date(`${e.tourEnd}T12:00:00Z`);
function when(e, long) {
  if (e.tbc) return long ? `Date à confirmer (tournée jusqu'au ${fmtDate(e, DAY, tourEndDate(e), e.tourEnd)})` : `Date à confirmer · tournée jusqu'au ${fmtDate(e, { day: 'numeric', month: 'short', year: 'numeric' }, tourEndDate(e), e.tourEnd)}`;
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
const euro = (n) => NF('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
const priceOf = (e) => {
  if (e.price === 0) return 'Gratuit';
  if (e.price == null && e.priceText) return e.priceText.length <= 28 ? e.priceText.replace(/\.$/, '') : '';
  if (e.price == null) return '';
  const amount = NF('fr-FR', { style: 'currency', currency: e.currency || 'EUR', minimumFractionDigits: Number.isInteger(e.price) ? 0 : 2, maximumFractionDigits: 2 }).format(e.price);
  return e.priceText ? `Dès ${amount}` : amount;
};

// ---------- Gabarit commun ----------
// Sous-pages françaises des villes italiennes (mois, week-end, catégories) : presque personne ne les cherche en français,
// et les Italiens ont leurs pages en italien. En ligne pour les visiteurs, mais en noindex et hors sitemap : Google garde
// son temps de visite pour les villes françaises. La page principale de chaque ville reste proposée à Google.
const IT_CITY_SLUGS = new Set(cities.filter((c) => c.country === 'Italie').map((c) => c.slug));
const frItSub = (p) => { const m = /^\/ville\/([^/]+)\/./.exec(p); return !!m && IT_CITY_SLUGS.has(m[1]) && !GSC_KEEP.has(p); };
function layout({ title, description, pathname, body, jsonLd = [], noindex = false, breadcrumbs = [], image, head = '', lang = 'fr' }) {
  // Description trop courte (moins de 70 caractères) : Google la remplace souvent par un extrait pris au hasard dans la page.
  // On la complète par une phrase utile, dans la langue de la page.
  if (description && description.length < 70) {
    const more = { fr: 'Date, horaires, adresse et billets officiels sur Allonsy.', it: 'Date, orari, indirizzo e biglietti ufficiali su Allonsy.', en: 'Dates, times, venue address and official tickets on Allonsy.' }[lang] || '';
    description = `${description.replace(/\s+$/, '')}${/[.!?…]$/.test(description.trim()) ? '' : '.'} ${more}`;
  }
  if ((lang === 'en' && SECONDARY.has(pathname)) || frItSub(pathname)) noindex = true;
  const altsAll = ALTS.get(pathname);
  const altsIdx = !noindex && altsAll && Object.fromEntries(Object.entries(altsAll).filter(([, u]) => !SECONDARY.has(u) && !frItSub(u)));
  const alts = altsIdx && Object.keys(altsIdx).length > 1 ? altsIdx : null;
  const T = UI[lang];
  const C = T.ch; // textes de l'interface traduits (anglais, italien) ; sinon français
  const ogImage = abs(image && image.startsWith('/') ? image : '/assets/logo-512.png');
  const crumbs = breadcrumbs.length
    ? [{
        '@context': 'https://schema.org', '@type': 'BreadcrumbList',
        itemListElement: [{ name: C ? C.crumbHome : 'Accueil', url: T.home }, ...breadcrumbs].map((b, i) => ({
          '@type': 'ListItem', position: i + 1, name: b.name, item: abs(b.url),
        })),
      }]
    : [];
  const ld = [...jsonLd, ...crumbs]
    .map((o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`).join('\n');
  const crumbHtml = breadcrumbs.length
    ? `<nav class="crumbs" aria-label="${C ? C.crumbAria : 'Fil d\'Ariane'}"><a href="${T.home}">${C ? C.crumbHome : 'Accueil'}</a>${breadcrumbs.map((b, i) =>
        i === breadcrumbs.length - 1 ? ` › <span>${esc(b.name)}</span>` : ` › <a href="${b.url}">${esc(b.name)}</a>`).join('')}</nav>`
    : '';
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fitTitle(title))}</title>
<meta name="description" content="${esc(metaDesc(description, 158))}">
${noindex ? '<meta name="robots" content="noindex, follow">' : `<link rel="canonical" href="${abs(pathname)}">`}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(config.name)}">
<meta property="og:title" content="${esc(fitTitle(title))}">
<meta property="og:description" content="${esc(metaDesc(description, 200))}">
<meta property="og:url" content="${abs(pathname)}">
<meta property="og:locale" content="${T.locale}">
${alts ? Object.entries(alts).map(([l, u]) => `<link rel="alternate" hreflang="${l}" href="${abs(u)}">`).join('\n') + `\n<link rel="alternate" hreflang="x-default" href="${abs(alts.fr || alts.en || Object.values(alts)[0])}">` : ''}
<meta property="og:image" content="${esc(image && !image.startsWith('/') ? image : ogImage)}">
<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">
<meta name="theme-color" content="#07071a">
${config.impactVerification ? `<meta name='impact-site-verification' value='${esc(config.impactVerification)}'>` : ''}
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="preload" href="/assets/fonts/fraunces-600-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/style.css">
${ld}
${config.travelpayoutsScript ? `<script>
// Script partenaire (Travelpayouts) chargé uniquement après accord, valable 6 mois.
(function () {
  window.allonsyTP = function () {
    if (window.allonsyTPLoaded) return;
    window.allonsyTPLoaded = true;
    var script = document.createElement("script");
    script.async = 1;
    script.setAttribute("data-cmp-ab", "2");
    script.src = ${JSON.stringify(config.travelpayoutsScript)};
    document.head.appendChild(script);
  };
  try {
    var c = JSON.parse(localStorage.getItem("allonsy.consent") || "null");
    if (c && c.v === "yes" && Date.now() - c.t < ${CONSENT_MS}) window.allonsyTP();
  } catch (e) {}
})();
</script>` : ''}
${config.cfAnalyticsToken ? `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: config.cfAnalyticsToken })}'></script>` : ''}
${head}
</head>
<body>
<header class="top">
  <div class="wrap top-in">
    <a class="logo" href="${T.home}" aria-label="${esc(config.name)} — ${C ? C.logoAria : 'accueil'}"><img src="/assets/logo.svg" alt="" width="34" height="34">${esc(config.name)}<span aria-hidden="true">.</span></a>
    <nav class="menu" aria-label="${C ? C.navAria : 'Rubriques'}">
      ${lang === 'it' ? `<a href="${T.weekendUrl}">${T.weekend}</a><a href="/it/esplora/">Esplora</a><a href="/it/citta/">Città</a><a href="/it/categorie/">Categorie</a>${intlArtists.size ? '<a href="/it/artisti/">Artisti e luoghi</a>' : ''}<a href="/it/notizie/">Notizie</a>${guidesIT.length ? '<a href="/it/guida/">Guide</a>' : ''}` : lang === 'en' ? `<a href="${T.weekendUrl}">${T.weekend}</a>${['concerts', 'expositions', 'spectacles'].filter((c) => itCats.some((x) => x.slug === c)).map((c) => `<a href="${T.catUrl(c)}">${T.cats[c]}</a>`).join('')}<a href="/carte/" hreflang="fr">${T.map}</a>` : lang === 'fr' ? `<a href="/ce-week-end/">Ce week-end</a><a href="/explorer/">Explorer</a><a href="/villes/">Villes</a><a href="/categories/">Catégories</a><a href="/artistes/">Artistes et lieux</a>${HAS_NEWS ? '<a href="/actualites/">Actualités</a>' : ''}${guides.length ? '<a href="/guides/">Guides</a>' : ''}` : `<a href="${T.home}">${T.navHome}</a><a href="${T.weekendUrl}">${T.weekend}</a><a href="/carte/">${T.map}</a>`}
    </nav>
    <div class="top-tools">
      ${altsAll ? `<nav class="lang-switch" aria-label="Langue / Language">${Object.entries(altsAll).map(([l, u]) => `<a href="${u}" hreflang="${l}" lang="${l}"${l === lang ? ' aria-current="true"' : SECONDARY.has(u) ? ' rel="nofollow"' : ''}>${l.toUpperCase()}</a>`).join('')}</nav>` : ''}
      <a class="icon-btn" href="/favoris/" aria-label="${C ? C.fav : 'Mon calendrier : mes événements gardés'}" title="${C ? C.fav : 'Mon calendrier'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.2-2.4 4.3-2.4 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z"/></svg><span class="fav-count" hidden></span></a>
      <button type="button" class="search-btn" data-search-open aria-label="${T.search}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><span>${T.search}</span></button>
    </div>
    ${config.publish ? '<a class="btn btn-small" href="/publier/">Publier un événement</a>' : ''}
  </div>
</header>
<div class="finder" id="finder" role="dialog" aria-modal="true" aria-label="${C ? C.finderAria : 'Rechercher un événement'}" hidden>
  <div class="finder-box">
    <form class="finder-field" action="/recherche/" method="get" role="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input type="search" name="q" id="finder-q" placeholder="${C ? C.placeholder : 'Artiste, ville, « gratuit ce week-end »…'}" autocomplete="off" aria-label="${T.search || 'Rechercher'}" role="combobox" aria-expanded="true" aria-controls="finder-list" aria-autocomplete="list"><button type="button" class="finder-x" data-search-close aria-label="${C ? C.close : 'Fermer'}"><span class="kbd">${C ? C.esc : 'Échap'}</span><span class="x" aria-hidden="true">✕</span></button></form>
    <div class="finder-list" id="finder-list" role="listbox"></div>
    <p class="finder-hint"><span>${C ? C.hint1 : '↑ ↓ pour choisir · Entrée pour ouvrir'}</span><span>${C ? C.hint2 : 'Tapez «&nbsp;/&nbsp;» sur n\'importe quelle page pour chercher.'}</span></p>
  </div>
</div>
<main class="wrap">
${crumbHtml}
${body}
</main>
${lang === 'it' ? footerIt(T) : lang === 'en' ? footerEn(T) : `<footer class="foot">
  <div class="wrap foot-in">
    <div>
      <strong class="foot-logo"><img src="/assets/logo.svg" alt="" width="28" height="28" loading="lazy">${esc(config.name)}</strong>
      <p>${esc(config.tagline)}.</p>
      ${config.travelpayoutsScript ? '<p class="foot-note">Certains liens du site sont des liens d\'affiliation&nbsp;: ils peuvent nous valoir une commission, sans aucun surcoût pour vous.</p>' : ''}
    </div>
    <div>
      <strong>Catégories</strong>
      <ul>${config.categories.map((c) => `<li><a href="/${c.slug}/">${esc(c.name)}</a></li>`).join('')}</ul>
    </div>
    <div>
      <strong>Villes</strong>
      <ul>${footCities('FR').map((c) => `<li><a href="/ville/${c.slug}/">${esc(c.name)}</a></li>`).join('')}<li><a href="/villes/"><b>Toutes les villes</b></a></li></ul>
    </div>
    <div>
      <strong>${esc(config.name)}</strong>
      <ul><li><a href="/explorer/">Explorer</a></li><li><a href="/categories/">Toutes les catégories</a></li><li><a href="/ce-soir/">Ce soir</a></li><li><a href="/ce-week-end/">Ce week-end</a></li><li><a href="/agenda/">Agenda par mois</a></li><li><a href="/gratuit/">Sorties gratuites</a></li><li><a href="/alertes/">Alertes e-mail</a></li><li><a href="/favoris/">Mon calendrier</a></li><li><a href="/artistes/">Artistes</a></li><li><a href="/lieux/">Salles et lieux</a></li><li><a href="/carte/">Carte des sorties</a></li>${HAS_NEWS ? '<li><a href="/actualites/">Actualités</a></li>' : ''}${guides.length ? '<li><a href="/guides/">Guides de saison</a></li>' : ''}<li><a href="/a-propos/">À propos</a></li><li><a href="/contact/">Contact</a></li><li><a href="/mentions-legales/">Mentions légales</a></li><li><a href="/confidentialite/">Confidentialité</a></li><li><a href="/application/">📲 Télécharger l'application</a></li>${config.travelpayoutsScript ? '<li><button type="button" class="linklike" data-consent-open>Gérer les cookies</button></li>' : ''}</ul>
    </div>
    ${config.publish ? `<div>
      <strong>Organisateurs</strong>
      <ul><li><a href="/organisateurs/">Espace organisateur</a></li><li><a href="/publier/">Publier un événement gratuitement</a></li>${PROMO_ON ? `<li><a href="${PROMO_URLS.fr}">⭐ Mettre un événement à la une</a></li>` : ''}<li><a href="/integrer/">Agenda gratuit pour votre site</a></li></ul>
    </div>` : ''}
    <div>
      <strong>Le guide</strong>
      <ul><li><a href="/barometre/">Baromètre des sorties</a></li><li><a href="/concerts-en-italie/">Concerts en France et en Italie</a></li><li><a href="/y-aller/">Aller au concert : accès aux salles</a></li><li><a href="/idees-cadeaux/">Idées cadeaux : offrir un concert</a></li><li><a href="/week-end-concert/">Week-ends concert en Italie</a></li><li><a href="/vacances-scolaires/">Vacances scolaires en famille</a></li><li><a href="/presse/">Presse</a></li></ul>
    </div>
  </div>
</footer>`}
${config.travelpayoutsScript ? `<div class="consent" id="consent" role="dialog" aria-labelledby="consent-t" data-ms="${CONSENT_MS}" hidden>
  <div class="wrap consent-in">
    <div>
      <p class="consent-t" id="consent-t">${T.consentT || 'Cookies partenaires'}</p>
      <p>${T.consentP || `Avec votre accord, notre partenaire Travelpayouts utilise des cookies pour savoir que votre réservation vient d'${esc(config.name)}. Refuser ne change rien à votre visite.`} <a href="/confidentialite/" hreflang="fr">${T.consentMore || 'En savoir plus'}</a></p>
    </div>
    <div class="consent-b"><button type="button" class="btn btn-ghost" data-consent="no">${T.no || 'Refuser'}</button><button type="button" class="btn btn-ghost" data-consent="yes">${T.yes || 'Accepter'}</button></div>
  </div>
</div>` : ''}
<script src="/assets/search.js" defer></script>
<script>['click','auxclick','contextmenu'].forEach(function(t){addEventListener(t,function(e){var a=e.isTrusted&&e.target.closest&&e.target.closest('a[href^="/go/?"]');if(a&&!/&h=1/.test(a.search))a.href+='&h=1'},true)});</script>
<script src="/assets/app.js" defer></script>
</body>
</html>`;
}

// Pied de page en italien : liens vers les pages italiennes quand elles existent, sinon pages françaises.
function footerEn(T) {
  const C = T.ch;
  const cityLink = (ci) => (intlCities.includes(ci) ? `<a href="${T.cityUrl(ci.slug)}">` : `<a href="/ville/${ci.slug}/" hreflang="fr">`) + `${esc(cityName(ci, 'en'))}</a>`;
  return `<footer class="foot">
  <div class="wrap foot-in">
    <div>
      <strong class="foot-logo"><img src="/assets/logo.svg" alt="" width="28" height="28" loading="lazy">${esc(config.name)}</strong>
      <p>${esc(C.tagline)}.</p>
      ${config.travelpayoutsScript ? `<p class="foot-note">${esc(C.affil)}</p>` : ''}
    </div>
    <div>
      <strong>${C.catsH}</strong>
      <ul>${itCats.map((c) => `<li><a href="${T.catUrl(c.slug)}">${esc(T.cats[c.slug])}</a></li>`).join('')}</ul>
    </div>
    <div>
      <strong>${C.citiesH}</strong>
      <ul>${footCities('', intlCities).map((ci) => `<li>${cityLink(ci)}</li>`).join('')}<li><a href="/en/city/"><b>All cities</b></a></li></ul>
    </div>
    <div>
      <strong>${esc(config.name)}</strong>
      <ul><li><a href="${T.home}">Home</a></li><li><a href="${T.weekendUrl}">${T.weekend}</a></li><li><a href="/ce-soir/" hreflang="fr">Tonight (in French)</a></li>${itFree.length >= 3 ? `<li><a href="${T.freeUrl}">Free events</a></li>` : ''}${guidesEN.length ? `<li><a href="/en/guide/">Seasonal guides</a></li>` : ''}<li><a href="${ALERT_URLS.en}">E-mail alerts</a></li>${intlArtists.size ? `<li><a href="${ARTS_IDX.en}">Artists</a></li>` : ''}${intlVenues.size ? `<li><a href="${VENS_IDX.en}">Venues</a></li>` : ''}<li><a href="/carte/" hreflang="fr">${T.map}</a></li><li><a href="/a-propos/" hreflang="fr">About us (in French)</a></li><li><a href="/contact/" hreflang="fr">Contact</a></li><li><a href="/mentions-legales/" hreflang="fr">Legal notice (in French)</a></li><li><a href="/confidentialite/" hreflang="fr">Privacy (in French)</a></li>${PROMO_ON ? `<li><a href="${PROMO_URLS.en}">⭐ For organisers</a></li>` : '<li><a href="/publier/" hreflang="fr">🎤 Add your event for free (in French)</a></li>'}<li><a href="${APP_URLS.en}">📲 ${C.install}</a></li>${config.travelpayoutsScript ? `<li><button type="button" class="linklike" data-consent-open>${C.cookies}</button></li>` : ''}<li><a href="/" hreflang="fr" lang="fr">Version française du site</a></li></ul>
    </div>
  </div>
</footer>`;
}

function footerIt(T) {
  const C = T.ch;
  // Italie seulement.
  const cityLink = (ci) => `<a href="${T.cityUrl(ci.slug)}">${esc(cityName(ci, 'it'))}</a>`;
  const itCats = itCatsIT;
  const itFree = itFreeIT;
  const intlArtists = intlArtistsIT;
  const intlVenues = intlVenuesIT;
  return `<footer class="foot">
  <div class="wrap foot-in">
    <div>
      <strong class="foot-logo"><img src="/assets/logo.svg" alt="" width="28" height="28" loading="lazy">${esc(config.name)}</strong>
      <p>${esc(C.tagline)}.</p>
      ${config.travelpayoutsScript ? `<p class="foot-note">${esc(C.affil)}</p>` : ''}
    </div>
    <div>
      <strong>${C.catsH}</strong>
      <ul>${itCats.map((c) => `<li><a href="${T.catUrl(c.slug)}">${esc(T.cats[c.slug])}</a></li>`).join('')}</ul>
    </div>
    <div>
      <strong>${C.citiesH}</strong>
      <ul>${footCities('IT', intlCitiesIT).map((ci) => `<li>${cityLink(ci)}</li>`).join('')}<li><a href="/it/citta/"><b>Tutte le città</b></a></li></ul>
    </div>
    <div>
      <strong>${esc(config.name)}</strong>
      <ul><li><a href="${T.home}">Home</a></li><li><a href="${T.weekendUrl}">${T.weekend}</a></li>${itFree.length >= 3 ? `<li><a href="${T.freeUrl}">Eventi gratuiti</a></li>` : ''}<li><a href="/it/esplora/">Esplora</a></li><li><a href="/it/stasera/">Stasera</a></li><li><a href="/it/calendario/">Calendario mese per mese</a></li><li><a href="/it/categorie/">Categorie</a></li><li><a href="/it/concerti-in-francia/">Concerti in Francia</a></li><li><a href="/it/idee-regalo/">Idee regalo: concerti</a></li><li><a href="/it/weekend-concerto/">Weekend concerto in Francia</a></li><li><a href="/it/notizie/">Notizie</a></li><li><a href="/it/barometro/">Barometro degli eventi</a></li><li><a href="/it/stampa/">Stampa</a></li><li><a href="/it/incorpora/">Agenda da incorporare</a></li>${guidesIT.length ? `<li><a href="/it/guida/">Guide delle feste</a></li>` : ''}${alertCities.some(ciIT) ? `<li><a href="${ALERT_URLS.it}">Avvisi e-mail</a></li>` : ''}${intlArtists.size ? `<li><a href="${ARTS_IDX.it}">Artisti</a></li>` : ''}${intlVenues.size ? `<li><a href="${VENS_IDX.it}">Luoghi</a></li>` : ''}<li><a href="/carte/" hreflang="fr">${T.map}</a></li><li><a href="/a-propos/" hreflang="fr">Chi siamo (in francese)</a></li><li><a href="/contact/" hreflang="fr">Contatti</a></li><li><a href="/mentions-legales/" hreflang="fr">Note legali</a></li><li><a href="/confidentialite/" hreflang="fr">Privacy</a></li><li><a href="/" hreflang="fr" lang="fr">Version française</a></li>${PROMO_ON ? `<li><a href="${PROMO_URLS.it}">⭐ Per gli organizzatori</a></li>` : '<li><a href="/publier/" hreflang="fr">🎤 Pubblica gratis il tuo evento (in francese)</a></li>'}<li><a href="${APP_URLS.it}">📲 ${C.install}</a></li>${config.travelpayoutsScript ? `<li><button type="button" class="linklike" data-consent-open>${C.cookies}</button></li>` : ''}</ul>
    </div>
  </div>
</footer>`;
}

// Onglets « Artistes · Lieux · Festivals » (rubrique Artistes et lieux).
function hubTabs(cur) {
  const t = [['/artistes/', '🎤 Artistes'], ['/lieux/', '🏟️ Salles et lieux'], ['/festival/', '🎪 Festivals']].filter(([u]) => u !== '/festival/' || HAS_FEST_HUB);
  return `<nav class="hub-tabs" aria-label="Artistes et lieux">${t.map(([u, l]) => `<a href="${u}"${u === cur ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
}
var HAS_FEST_HUB; // fixé plus haut, après le repérage des festivals
var festMemoryOut = [];
var HAS_NEWS;
// Affiches carrées des billetteries (222 × 222) : montrées en entier, jamais recadrées (le nom de l'artiste est souvent en haut ou en bas).
function sqImg(e) { return /222x222/.test(e.image || '') ? ' sq' : ''; }
// Années d'une tournée pour les titres : « 2027-2028 » si elle commence en 2027 et finit en 2028 (une tournée déjà lancée ne compte que sa fin).
function tourYears(l) {
  const y = uniq(l.flatMap((e) => (e.tbc ? [...(e.startDate > NOW ? [e.startDate.getUTCFullYear()] : []), +e.tourEnd.slice(0, 4)] : [e.startDate.getUTCFullYear()]))).sort();
  return y.slice(0, 2).join('-');
}
// Pied de page : les 12 villes les plus fournies (du pays demandé), le reste sur la page « Toutes les villes ».
const footMemo = {};
function footCities(cc, from = cities) {
  const k = `${cc}|${from.length}`;
  if (!footMemo[k]) {
    const n = new Map();
    for (const e of upcoming) if (!e.demo && (!cc || e.countryCode === cc)) n.set(e.citySlug, (n.get(e.citySlug) || 0) + 1);
    footMemo[k] = from.filter((c) => n.get(c.slug)).sort((a, b) => n.get(b.slug) - n.get(a.slug)).slice(0, 12);
  }
  return footMemo[k];
}
function card(e, extra = false) {
  const c = catBySlug[e.category];
  return `<article class="card"${extra ? ' data-extra hidden' : ''} data-cat="${e.category}" data-city="${e.citySlug}" data-cc="${e.countryCode || ''}" data-start="${e.startDate.getTime()}" data-until="${e.until}" data-price="${e.price ?? ''}">
  <a href="${e.url}" class="card-link">
    <div class="card-top cat-${e.category}${sqImg(e)}">${e.image ? `<img src="${esc(e.image)}" alt="${esc(e.title)}" loading="lazy" decoding="async" width="640" height="360">` : `<span class="emoji" aria-hidden="true">${c.emoji}</span>`}${e.demo ? '<span class="badge">Exemple</span>' : ''}</div>
    <div class="card-body">
      <p class="card-meta">${esc(c.name)} · ${esc(e.city)}</p>
      <h3>${esc(e.title)}</h3>
      <p class="card-date"><time datetime="${esc(e.start)}">${esc(when(e))}</time></p>
      <p class="card-foot"><span>${esc(e.venue)}</span><strong>${esc(priceOf(e))}</strong></p>
    </div>
  </a>
  ${cardTix(e, 'fr')}${e.past ? '' : favBtn(e)}
</article>`;
}
// Bouton « Billets » (lien partenaire Fnac Spectacles / TicketOne) directement sur la carte.
function cardTix(e, lang) {
  if (e.past || e.tbc || e.demo) return '';
  const url = fnacUrl(e);
  const w = { fr: ['Billets', 'dès', 'Hôtels', 'Hôtels près de'], it: ['Biglietti', 'da', 'Hotel', 'Hotel vicino a'], en: ['Tickets', 'from', 'Hotels', 'Hotels near'] }[lang];
  const price = url && e.price > 0 ? ` · ${w[1]} ${esc(NF({ fr: 'fr-FR', it: 'it-IT', en: 'en-GB' }[lang], { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(e.price) ? 0 : 2 }).format(e.price))}` : '';
  // Hôtels : à côté du bouton Billets, ou seuls pour les grands rendez-vous de l'agenda (matchs, festivals, concerts) ; pas pour les sorties locales des agendas ouverts.
  const hotel = (url || (!e.source && ['festivals', 'sport', 'concerts'].includes(e.category))) && config.hotels ? hotelUrl({ place: `${e.venue}, ${e.city}`, ...stayOf(e), lang }) : null;
  if (!url && !hotel) return '';
  return `<div class="card-acts${url ? '' : ' card-acts-h'}">${url ? `<a class="btn btn-fnac btn-small card-buy" href="${esc(url)}" target="_blank" rel="noopener nofollow sponsored">🎟️ ${w[0]}${price}</a>` : ''}${hotel ? `<a class="btn btn-ghost btn-small card-hotel" href="${esc(hotel)}" target="_blank" rel="noopener" aria-label="${esc(`${w[3]} ${e.venue}`)}">🏨${url ? '' : ` ${w[2]}`}</a>` : ''}</div>`;
}
// Billets en vente dans une ville : les grands concerts d'abord (salle, artiste), une seule date par spectacle, puis par date.
let tixByCity = null;
const tixCityAll = (slug) => {
  if (!tixByCity) { tixByCity = new Map(); for (const e of tixPool) if (!e.tbc && !e.soldOut) { if (!tixByCity.has(e.citySlug)) tixByCity.set(e.citySlug, []); tixByCity.get(e.citySlug).push(e); } }
  return tixByCity.get(slug) || [];
};
const tixOnce = (list) => { const s = new Set(); return list.filter((e) => { const k = slugify(performersOf(e)[0] || e.title.split(/ [—–-] | : /)[0]); return !s.has(k) && s.add(k); }); };
const tixCityTop = (slug, keep = () => true, n = 12) => {
  const score = (e) => (e.category === 'concerts' ? 3 : e.category === 'festivals' ? 2 : 0) + (e.category === 'sport' ? -2 : hallSize(e.venue)) + (performersOf(e).length ? 1 : 0) - (NOT_TOP.test(e.title) ? 3 : 0) - Math.max(0, (e.startDate - NOW) / (45 * 864e5));
  return tixOnce(tixCityAll(slug).filter(keep).sort((a, b) => score(b) - score(a) || a.startDate - b.startDate)).slice(0, n).sort((a, b) => a.startDate - b.startDate);
};
// Fiche sans billets partenaires (gratuit, terminé, complet…) : trois spectacles en vente dans la même ville, du même genre et proches en date.
const ALT_T = {
  fr: { h: (c) => `Concerts et spectacles en vente à ${c}`, from: 'dès', buy: 'Acheter', note: 'Liens partenaires (Fnac Spectacles ou TicketOne). Le prix ne change pas pour vous.', tag: 'fr-FR' },
  it: { h: (c) => `Concerti e spettacoli in vendita a ${c}`, from: 'da', buy: 'Acquista', note: 'Link partner (TicketOne o Fnac Spectacles). Il prezzo per te non cambia.', tag: 'it-IT' },
  en: { h: (c) => `Concerts and shows on sale in ${c}`, from: 'from', buy: 'Buy', note: 'Partner links (Fnac Spectacles or TicketOne). The price is the same for you.', tag: 'en-GB' },
};
const altSets = {};
function altTix(e, lang = 'fr', city = e.city) {
  if (e.demo || (fnacUrl(e) && !e.soldOut)) return '';
  const T = ALT_T[lang];
  if (lang !== 'fr' && !altSets[lang]) altSets[lang] = new Set(setOf(lang).events.map((x) => x.slug));
  const ref = Math.max(NOW, e.startDate);
  const far = (o) => Math.abs(o.startDate - ref) / 864e5 + (o.category === e.category ? 0 : 20) + (o.category === 'concerts' ? 0 : 10);
  const own = slugify(performersOf(e)[0] || e.title.split(/ [—–-] | : /)[0]);
  const list = tixOnce(tixCityAll(e.citySlug).filter((o) => o.slug !== e.slug && o.startDate > NOW && (lang === 'fr' || altSets[lang].has(o.slug)) && slugify(performersOf(o)[0] || o.title.split(/ [—–-] | : /)[0]) !== own)
    .sort((a, b) => far(a) - far(b))).slice(0, 3);
  if (!list.length) return '';
  const d = (o, f) => esc(DTF(T.tag, { timeZone: o.start.length === 10 ? 'UTC' : o.timezone || 'UTC', ...f }).format(o.startDate));
  const eur = (o) => NF(T.tag, { style: 'currency', currency: o.currency || 'EUR', maximumFractionDigits: Number.isInteger(o.price) ? 0 : 2 }).format(o.price);
  return `<aside class="alt-tix"><h2>🎟️ ${esc(T.h(city))}</h2><ol class="tix-list">${list.map((o) => `<li class="tix-row">
  <time class="tix-date" datetime="${esc(o.start)}"><b>${d(o, { day: 'numeric' })}</b><small>${d(o, { month: 'short' }).replace('.', '')}</small></time>
  <div class="tix-info"><a href="${lang === 'fr' ? o.url : UI[lang].eventUrl(o.slug)}">${esc(cutText(o.title.split(' — ')[0], 60))}</a><small>${esc(o.venue)}${o.price > 0 ? ` · <b>${T.from} ${esc(eur(o))}</b>` : ''}</small></div>
  <a class="btn btn-fnac btn-small" href="${esc(fnacUrl(o))}" target="_blank" rel="noopener nofollow sponsored" aria-label="${esc(`${T.buy} : ${o.title}`)}">${T.buy}</a>
</li>`).join('')}</ol><p class="muted tix-note">${T.note}</p></aside>`;
}
// Page artiste : bouton « Billets dès … » en haut. Une seule date en vente : la billetterie ; plusieurs : la liste des dates.
const artistBuy = (next, lang, w) => {
  const on = next.filter((e) => fnacUrl(e) && !e.soldOut);
  if (!on.length) return '';
  const pr = on.filter((e) => e.price > 0 && (e.currency || 'EUR') === 'EUR').map((e) => e.price);
  const min = pr.length ? Math.min(...pr) : 0;
  const label = `🎟️ ${w[0]}${min ? ` ${w[1]} ${esc(NF(ALT_T[lang].tag, { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(min) ? 0 : 2 }).format(min))}` : ''}`;
  return on.length === 1 ? `<a class="btn btn-fnac" href="${esc(fnacUrl(on[0]))}" target="_blank" rel="noopener nofollow sponsored">${label} <small>${esc(partnerName(on[0]))} · ${w[2]}</small></a> `
    : `<a class="btn btn-fnac" href="#dates">${label} <small>${on.length} ${w[3]}</small></a> `;
};
// Bouton « favori » (enregistré dans le navigateur, voir app.js).
function favBtn(e, big = false) {
  const c = catBySlug[e.category];
  const data = { s: e.slug, t: e.title, u: e.url, i: e.image || '', e: c.emoji, k: e.category, c: e.city, d: when(e), n: e.until, ...(e.tbc ? {} : { a: e.start.slice(0, 10) }) };
  return `<button type="button" class="fav${big ? ' fav-big' : ''}" data-fav='${esc(JSON.stringify(data))}' aria-pressed="false" aria-label="Ajouter « ${esc(e.title)} » à mes favoris"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.2-2.4 4.3-2.4 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z"/></svg>${big ? '<span>Favori</span>' : ''}</button>`;
}

// Les dates à confirmer n'ont pas de fiche : jamais de carte pour elles.
const grid = (list0, empty, list = list0.filter((e) => !e.tbc)) => (list.length > GRID_CAP + 12 ? gridMore(list, empty) : list.length
  ? `<div class="grid">${list.map((e) => card(e)).join('\n')}</div>`
  : `<p class="empty">${empty}${config.publish ? ' <a href="/publier/">Publiez le premier&nbsp;!</a>' : ''}</p>`);

// Longues listes (pages ville) : des cartes pour les premières dates, puis une liste compacte sans image, pour une page légère sur mobile.
const GRID_CAP = 48;
const MINI_CAP = 400;
// Lignes « Et aussi » : quand tout ne tient pas, les fiches que Google garde (grands événements, expositions qui durent) passent
// d'abord ; l'ensemble reste affiché par date.
const restOf = (list, cap, max) => {
  const all = list.slice(cap);
  if (all.length <= max - cap) return all;
  const keep = new Set([...all.filter(keepEv), ...all.filter((e) => !keepEv(e))].slice(0, max - cap));
  return all.filter((e) => keep.has(e));
};
const gridMore = (list0, empty, more = '', cap = GRID_CAP, miniCap = MINI_CAP) => {
  const list = list0.filter((e) => !e.tbc);
  if (list.length <= cap + Math.min(12, cap / 2)) return list.length > GRID_CAP + 12 ? gridMore(list, empty, more, GRID_CAP, miniCap) : grid(list, empty);
  const rest = restOf(list, cap, miniCap);
  return `<div class="grid">${list.slice(0, cap).map((e) => card(e)).join('\n')}</div>
<h3 class="mini-h">Et aussi</h3>
<ol class="mini">${rest.map((e) => `<li data-cat="${e.category}" data-start="${e.startDate.getTime()}" data-until="${e.until}" data-price="${e.price ?? ''}"><span>${esc(e.tbc ? 'À confirmer' : multiDay(e) ? `Jusqu'au ${fmtDate(e, { day: 'numeric', month: 'short' }, e.endDate, e.end)}` : fmtDate(e, { weekday: 'short', day: 'numeric', month: 'short' }))}</span> <a href="${e.url}">${esc(e.title)}</a> <small>${esc(e.venue)}</small></li>`).join('')}</ol>${list.length > miniCap ? `<p class="muted">Et ${plural(list.length - miniCap, 'autre événement')}${more ? `&nbsp;: ${more}` : '.'}</p>` : ''}`;
};
// Liste courte sans cartes (guides nationaux : au-delà des 12 premières villes, pour garder une page légère).
const miniOnly = (list) => gridMore(list, '', '', 0).replace('<div class="grid"></div>\n<h3 class="mini-h">Et aussi</h3>\n', '');
const chips = (items) => `<ul class="chips">${items.map((i) => `<li><a href="${i.url}">${i.label}</a></li>`).join('')}</ul>`;

// Blocs de texte : paragraphes, questions fréquentes, listes de conseils.
const paras = (list) => list.map((p) => `<p>${esc(p)}</p>`).join('\n');
const faqHtml = (items) => `<div class="faq">${items.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div>`;
const faqLd = (items) => ({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: items.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
});
const tipsHtml = (items) => `<ul class="tips">${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const lower = (str) => str.charAt(0).toLowerCase() + str.slice(1);
// Titre de page : on retire la marque quand le titre dépasserait ~65 caractères.
// Années couvertes par un programme : « 2026-2027 » ou « 2027 ».
const venueYears = (list) => { const ys = uniq(list.map((e) => e.start.slice(0, 4))).sort(); return ys.length ? (ys.length > 1 ? `${ys[0]}-${ys[ys.length - 1]}` : ys[0]) : String(NOW.getFullYear()); };
const pageTitle = (text) => (text.length + config.name.length + 3 <= 65 ? `${text} | ${config.name}` : text);
// Coupe un texte à la limite affichée par Google (titre ~60 caractères, description ~155), sur un mot entier.
const clipText = (text, max) => {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/[\s,;:.—-]+\S*$/, '')}…`;
};
// Description pour Google (150 à 160 caractères affichés) : phrases entières, jamais coupée au milieu par « … ».
// Trop longue : on garde les premières phrases complètes ; si la première l'est déjà, on coupe à la dernière virgule et on finit par un point.
const metaDesc = (text, max = 158) => {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const end = (x) => x.replace(/[\s,;:–—-]+$/, '').replace(/…$/, '').replace(/([^.!?])$/, '$1.');
  if (t.length <= max) return end(t);
  const sents = t.split(/(?<=[.!?…])\s+(?=[A-ZÀ-ÝÉ0-9«"“¿¡])/);
  let out = '';
  for (const s of sents) {
    const next = out ? `${out} ${s}` : s;
    if (next.length > max) break;
    out = next;
  }
  if (out.length >= 70) return end(out);
  const rest = sents[out ? out.split(/(?<=[.!?…])\s+(?=[A-ZÀ-ÝÉ0-9«"“¿¡])/).length : 0] || t;
  const room = max - (out ? out.length + 1 : 0) - 1;
  const cut = rest.slice(0, room);
  const at = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf(' ; '), cut.lastIndexOf(' – '), cut.lastIndexOf(' — '), cut.lastIndexOf(' : '));
  const piece = at >= 40 ? cut.slice(0, at) : cut.replace(/\s+\S*$/, '').replace(/(\s+(de|du|des|d'|la|le|les|l'|et|à|au|aux|pour|par|en|sur|avec|di|del|della|a|e|il|lo|i|gli|un|una|une|the|of|and|to|in|with|for|y|el|los|las))+$/i, '');
  return end(out ? `${out} ${piece}` : piece);
};
// Titre trop long pour Google : on retire d'abord la marque, puis la précision finale (« (décembre 2026) », « , 21 febbraio 2027 »), puis on coupe.
const fitTitle = (t) => {
  if (t.length <= 65 || (t.length <= TITLE_MAX && !t.endsWith(config.name))) return t;
  const steps = [(x) => x.replace(new RegExp(` \\| ${config.name}$`), ''), (x) => x.replace(/\s*\([^()]*\)$/, ''), (x) => (/ [–—] /.test(x) ? x.replace(/,\s[^,–—]+$/, '') : x)];
  let out = t;
  for (const step of steps) {
    out = step(out);
    if (out.length <= 65) return out;
  }
  return clipText(out, 65);
};
// Titre d'une fiche : « Titre — Ville, date | Allonsy », raccourci par étapes pour rester sous 65 caractères.
// Titre sans « à Ville » final : la ville est remise à part, pour qu'un titre raccourci la garde toujours.
const coreTitle = (e) => e.title.replace(new RegExp(`\\s+(?:à|a|in|—|–|-)\\s+${e.city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '');
// Guillemets droits "…" → « … » dans les titres français.
const quoteFr = (t) => t.replace(/"([^"]+)"/g, '«\u00a0$1\u00a0»');
const TITLE_MAX = 72;
const eventTitle = (e) => {
  const place = e.title.toLowerCase().includes(e.city.toLowerCase()) ? '' : e.city;
  const core = coreTitle(e);
  if (e.tbc) {
    const y = e.tourEnd.slice(0, 4);
    return [`${e.title}${place ? ` — ${place}` : ''} : billets, tournée ${y}`, `${e.title}${place ? ` — ${place}` : ''} : billets`, `${clipText(e.title, 64 - (place ? place.length + 3 : 0))}${place ? ` — ${place}` : ''}`].find((t) => t.length <= 65) || e.title;
  }
  // Plusieurs jours : « 18–21 mars 2027 » plutôt que la seule date de début.
  let date = fmtDate(e, DAY);
  if (multiDay(e) && e.end) {
    const end = fmtDate(e, DAY, e.endDate, e.end);
    const [d1, m1, y1] = date.split(' '), [d2, m2, y2] = end.split(' ');
    date = m1 === m2 && y1 === y2 ? `${d1}–${end}` : y1 === y2 ? `${d1} ${m1}–${end}` : `${date} – ${end}`;
  }
  // Mot-clé d'intention recherché sur Google (« billets », « programme »), seulement s'il tient.
  const intent = fnacUrl(e) || (e.price > 0 && e.ticketUrl) ? ' : billets' : multiDay(e) ? ' : dates et programme' : '';
  const base = `${e.title} — ${place ? `${place}, ` : ''}${date}`;
  const tries = [
    ...(intent ? [pageTitle(`${base}${intent}`), `${base}${intent}`] : []),
    pageTitle(base),
    `${e.title} — ${place ? `${place}, ` : ''}${fmtDate(e, { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '')}`,
    place ? `${e.title} — ${place}` : '',
    // Raccourci : toujours la ville et le jour, pour que deux fiches ne partagent jamais le même titre.
    ((tail) => `${clipText(core, Math.max(24, 65 - tail.length))}${tail}`)(` — ${e.city}, ${fmtDate(e, { day: 'numeric', month: 'short' }).replace('.', '')}`),
    `${clipText(core, 64 - e.city.length - 3)} — ${e.city}`,
  ].filter(Boolean);
  // Titre complet un peu plus long (jusqu'à 72 caractères) plutôt qu'un nom d'artiste ou de spectacle coupé par « … ».
  const full = `${e.title} — ${e.city}, ${fmtDate(e, { day: 'numeric', month: 'short' }).replace('.', '')}`;
  return quoteFr(tries.find((t) => t.length <= 65 && !t.includes('…')) || (full.length <= TITLE_MAX ? full : null) || tries.find((t) => t.length <= 65) || tries[tries.length - 1]);
};
const uniq = (list) => [...new Set(list)];
const joinFr = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} et ${list[list.length - 1]}` : list[0] || '');
// Phrase de date : « a lieu le samedi 3 juillet 2027 à 20:00 » ou « se déroule du 9 au 20 décembre 2026 ».
const whenSentence = (e) => (e.tbc ? `est programmé à une date à confirmer sur la billetterie, dans le cadre d'une tournée qui se poursuit jusqu'au ${fmtDate(e, DAY, tourEndDate(e), e.tourEnd)}` : e.past
  ? (multiDay(e) ? `s'est déroulé ${lower(when(e, true))}` : `a eu lieu le ${when(e, true)}`)
  : (multiDay(e) ? `se déroule ${lower(when(e, true))}` : `a lieu le ${when(e, true)}`));

function itemList(list) {
  return {
    '@context': 'https://schema.org', '@type': 'ItemList',
    // 100 entrées au plus : au-delà, le bloc alourdit la page sans rien apporter.
    itemListElement: list.filter((e) => !e.tbc).slice(0, 100).map((e, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(e.url), name: e.title })),
  };
}

// Prix minimal lisible dans un texte de tarif (« à partir de 5 € », « De 20,80 € à 23,80 € »).
const priceFromText = (t) => {
  const m = String(t || '').match(/(\d+(?:[.,]\d{1,2})?)\s*(?:€|euros?\b|EUR\b)/i);
  return m ? Number(m[1].replace(',', '.')) : null;
};
const BUILD_DAY = new Date().toISOString().slice(0, 10);

// Code postal lu dans l'adresse (« 10 rue Saint-Louis, 35000 Rennes », « L-1855 Luxembourg »).
const postalOf = (e) => { const m = String(e.address || '').match(/\b(?:L-)?(\d{5}|\d{4})\b(?=[ ,]+\p{L})/u); return m ? m[1] : ''; };
function eventLd(e, { context = true } = {}) {
  // Date inconnue : pas de données « Event » (Google exige la vraie date de début).
  if (e.tbc) return null;
  const perf = performersOf(e);
  const price = e.price != null ? e.price : priceFromText(e.priceText);
  const orgUrl = e.organizerUrl || e.sourceUrl || e.ticketUrl || abs(e.url);
  const o = {
    ...(context && { '@context': 'https://schema.org' }),
    '@type': catBySlug[e.category].schema || 'Event',
    name: e.title,
    description: e.description,
    startDate: e.start,
    // Sans date de fin connue, l'événement se termine le jour même.
    endDate: e.end || e.start,
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    url: abs(e.url),
    location: {
      '@type': 'Place', name: e.venue,
      address: { '@type': 'PostalAddress', streetAddress: e.address, addressLocality: e.city, ...(postalOf(e) && { postalCode: postalOf(e) }), addressCountry: e.countryCode },
      ...(e.lat != null && { geo: { '@type': 'GeoCoordinates', latitude: e.lat, longitude: e.lon } }),
    },
    ...(e.image && { image: [e.image.startsWith('/') ? abs(e.image) : e.image] }),
    // À défaut d'organisateur connu, le lieu qui accueille l'événement en est l'hôte.
    organizer: { '@type': 'Organization', name: e.organizer || e.venue, url: orgUrl },
    ...(perf.length && {
      performer: perf.map((name) => ({ '@type': e.category === 'sport' ? 'SportsTeam' : globalThis.PERSON_NAMES.has(name) ? 'Person' : 'PerformingGroup', name, url: abs(artistUrl(name)) })),
    }),
    offers: {
      '@type': 'Offer',
      url: fnacUrl(e) || e.ticketUrl || abs(e.url),
      ...(price != null && { price, priceCurrency: e.currency || 'EUR' }),
      availability: e.soldOut || /complet|sold.?out/i.test(e.booking || '') ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
      validFrom: e.onSaleDate || e.priceDate || BUILD_DAY,
    },
  };
  return o;
}

// Données « Près de chez vous » : fichier à part, chargé seulement quand la ville du visiteur est connue.
const nearFile = (lang, data) => {
  const json = JSON.stringify(data);
  fs.mkdirSync(path.join(DIST, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(DIST, `assets/near-${lang}.json`), json);
  return `/assets/near-${lang}.json?h=${crypto.createHash('sha1').update(json).digest('hex').slice(0, 10)}`;
};
// ---------- Écriture des pages ----------
const pages = []; // pour le sitemap
// Liens affiliés (Awin) : ils passent par /go/, qui redirige les vrais visiteurs vers la billetterie et refuse les robots
// (interdit dans robots.txt, robots connus refusés par le Worker). Les robots qui suivent tous les liens gonflaient les clics
// comptés par Awin (des milliers de clics pour deux ventes). Les données structurées gardent le lien direct.
// « &h=1 » est ajouté par la page au moment d'un vrai clic (script du bas de page) : sans lui, /go/ demande une confirmation.
const goLink = (u) => `/go/?u=${encodeURIComponent(u)}`;
const viaGo = (html) => html.replace(/href="(https:\/\/www\.awin1\.com\/[^"]+)"/g, (m, u) => `href="${goLink(u.replace(/&amp;/g, '&'))}"`);
function write(pathname, html0, { index = true } = {}) {
  const html = /\.(html?|)$/.test(pathname) || pathname.endsWith('/') ? viaGo(html0) : html0;
  const file = path.join(DIST, pathname, pathname.endsWith('/') ? 'index.html' : '');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  // Une page marquée noindex ne va jamais dans le sitemap (sinon : « URL envoyée marquée noindex » dans la Search Console).
  if (index && !html.includes('<meta name="robots" content="noindex')) {
    pages.push(pathname);
    // Empreinte du contenu propre à la page (titre, description, données structurées : événements, listes, FAQ),
    // sans les blocs qui tournent chaque jour (« autour », « même soir »…) : la date du sitemap ne change que si la page change vraiment.
    const own = [/<title>[\s\S]*?<\/title>/, /<meta name="description"[^>]*>/, /<h1[\s\S]*?<\/h1>/].map((r) => (html.match(r) || [''])[0]).join('')
      + (html.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g) || []).join('').replace(/"validFrom":"[^"]*"/g, ''); // validFrom = jour de la construction par défaut
    pageHash.set(pathname, crypto.createHash('sha1').update(own).digest('base64').slice(0, 12));
  } else if (!index && html.includes('<link rel="canonical"')) unlisted.push(pathname);
}
const pageHash = new Map();
const unlisted = []; // pages en ligne, sans consigne noindex, mais hors sitemap (ex. artiste à une seule date)
// Une liste composée uniquement d'exemples ne doit pas être indexée par Google.
const hasReal = (list) => list.some((e) => !e.demo);

const isoDay = (d) => d.toISOString().slice(0, 10);
// ---------- Pages par date : « ce week-end » et agenda par mois ----------
// Le jour de référence est celui de Paris ; chaque événement est daté dans son heure locale.
const parisDay = DTF('en-CA', { timeZone: 'Europe/Paris' }).format(NOW);
const addDays = (day, n) => isoDay(new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5));
const startDay = (e) => e.start.slice(0, 10);
const endDay = (e) => (e.end || e.start).slice(0, 10);
const dayFmt = (day, opts) => DTF('fr-FR', { timeZone: 'UTC', ...opts }).format(new Date(`${day}T12:00:00Z`));
const overlaps = (e, from, to) => !e.tbc && startDay(e) <= to && endDay(e) >= from;
// Week-end en cours (du vendredi au dimanche) ou prochain week-end.
const dow = new Date(`${parisDay}T12:00:00Z`).getUTCDay();
const wkFri = [5, 6, 0].includes(dow) ? addDays(parisDay, dow === 5 ? 0 : dow === 6 ? -1 : -2) : addDays(parisDay, 5 - dow);
const wkSun = addDays(wkFri, 2);
const wkFrom = parisDay > wkFri ? parisDay : wkFri;
const wkRange = (() => {
  const sameMonth = wkFri.slice(0, 7) === wkSun.slice(0, 7);
  return `du ${dayFmt(wkFri, sameMonth ? { weekday: 'long', day: 'numeric' } : { weekday: 'long', day: 'numeric', month: 'long' })} au ${dayFmt(wkSun, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
})();
const wkShort = `${dayFmt(wkFri, { day: 'numeric' })}-${dayFmt(wkSun, { day: 'numeric', month: 'long' })}`;
const freeOf = (list) => list.filter((e) => e.price === 0);
const weekendOf = (list) => list.filter((e) => overlaps(e, wkFrom, wkSun));
// Les 6 prochains mois.
const months = Array.from({ length: 6 }, (_, i) => {
  const d = new Date(Date.UTC(+parisDay.slice(0, 4), +parisDay.slice(5, 7) - 1 + i, 1, 12));
  const first = isoDay(d);
  const last = isoDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12)));
  const label = dayFmt(first, { month: 'long', year: 'numeric' });
  return { first: i ? first : parisDay, last, label, name: dayFmt(first, { month: 'long' }), slug: slugify(label) };
});
const monthStarting = (list, m) => list.filter((e) => !e.tbc && startDay(e) >= m.first && startDay(e) <= m.last);
const monthOngoing = (list, m) => list.filter((e) => !e.tbc && startDay(e) < m.first && endDay(e) >= m.first);
// Pages créées : mois avec au moins un (agenda général) ou deux (ville) événements qui commencent.
const monthPages = months.filter((m) => monthStarting(upcoming, m).length);
const cityMonths = (slug) => months.filter((m) => monthStarting(upcoming.filter((e) => e.citySlug === slug), m).length >= 2);
// Catégorie × mois (pages générées plus bas, avec les autres pages par date).
const CAT_MONTH_MIN = 6;
const catMonthPages = [];
for (const c of config.categories) {
  const cl = upcoming.filter((e) => e.category === c.slug && !e.demo);
  for (const m of monthPages) if (monthStarting(cl, m).length >= CAT_MONTH_MIN) catMonthPages.push({ ci: null, c, m, url: `/${c.slug}/${m.slug}/` });
  for (const ci of cities) {
    const ccl = cl.filter((e) => e.citySlug === ci.slug);
    for (const m of cityMonths(ci.slug)) if (monthStarting(ccl, m).length >= CAT_MONTH_MIN) catMonthPages.push({ ci, c, m, url: `/ville/${ci.slug}/${c.slug}/${m.slug}/` });
  }
}
const catMonthChips = (ci, c) => catMonthPages.filter((x) => x.ci === ci && x.c === c)
  .map((x) => ({ url: x.url, label: `${esc(x.c.name)} en ${esc(x.m.label)}` }));
const wkCities = cities.filter((ci) => weekendOf(upcoming.filter((e) => e.citySlug === ci.slug)).length);
// Ce soir / demain (jour de Paris au moment de la génération, refaite chaque nuit).
const tmDay = addDays(parisDay, 1);
const hourOf = (e) => (e.start.length > 10 ? +e.start.slice(11, 13) : null);
const todayOf = (list) => list.filter((e) => overlaps(e, parisDay, parisDay));
const tomorrowOf = (list) => list.filter((e) => overlaps(e, tmDay, tmDay));
// Pages « ce soir » et « demain » : villes bien fournies, adresses stables d'un jour à l'autre.
const dayCities = cities.filter((ci) => upcoming.filter((e) => e.citySlug === ci.slug && !e.demo).length >= 25);
// « Concerts ce soir », « Spectacles ce soir » : pour tout le site et les villes bien fournies dans la catégorie.
const TONIGHT_CATS = ['concerts', 'spectacles'];
const tonightCat = (ci, cat) => (!ci || dayCities.includes(ci)) && upcoming.filter((e) => (!ci || e.citySlug === ci.slug) && e.category === cat && !e.demo).length >= 12;
const tonightCatUrl = (ci, cat) => `${ci ? `/ville/${ci.slug}` : ''}/${cat}/ce-soir/`;
// Têtes d'affiche d'une liste : soirées, avec image et artiste, avant les rendez-vous de journée.
const headline = (e) => (hourOf(e) !== null && hourOf(e) >= 17 ? 4 : 0) + (e.image ? 2 : 0) + ((e.performers || []).length || e.source === 'fnac' || e.source === 'ticketone' ? 1 : 0) + (['concerts', 'spectacles', 'sport', 'festivals'].includes(e.category) ? 1 : 0);
const headlines = (list, n = 3) => [...list].sort((a, b) => headline(b) - headline(a)).slice(0, n).map((e) => e.title);
// ---------- Versions anglaise et italienne (pages principales) ----------
const UI = {
  fr: { locale: 'fr_FR', home: '/', search: 'Rechercher' },
  en: {
    locale: 'en_GB', tag: 'en-GB', search: 'Search',
    consentT: 'Partner cookies', consentP: `With your consent, our partner Travelpayouts uses cookies to know your booking came from ${esc(config.name)}. Declining changes nothing to your visit.`, consentMore: 'Learn more (in French)', yes: 'Accept', no: 'Decline', home: '/en/', navHome: 'Home', weekend: 'This weekend', weekendUrl: '/en/this-weekend/', map: 'Map', cityUrl: (c) => `/en/city/${c}/`,
    free: 'Free', from: 'From', cats: { concerts: 'Concerts', sport: 'Sport', cinema: 'Cinema', spectacles: 'Shows', festivals: 'Festivals', expositions: 'Exhibitions', soirees: 'Nightlife', gastronomie: 'Food & drink', conferences: 'Talks' },
    cities: { bologne: 'Bologna', londres: 'London', barcelone: 'Barcelona', bruxelles: 'Brussels', lisbonne: 'Lisbon', vienne: 'Vienna', montreal: 'Montreal',
      rome: 'Rome', turin: 'Turin', naples: 'Naples', florence: 'Florence', verone: 'Verona', genes: 'Genoa', padoue: 'Padua', palerme: 'Palermo', venise: 'Venice', catane: 'Catania', mantoue: 'Mantua', syracuse: 'Syracuse', 'reggio-d-emilie': 'Reggio Emilia', geneve: 'Geneva', bale: 'Basel', berne: 'Bern', cantu: 'Cantù', forli: 'Forlì', 'villaggio-mose': 'Villaggio Mosè', 'trezzo-sull-adda': "Trezzo sull'Adda", 'bassano-del-grappa': 'Bassano del Grappa', 'san-benedetto-del-tronto': 'San Benedetto del Tronto' },
    eventUrl: (slug) => (EN_PAGE.has(slug) ? `/en/event/${slug}/` : `/evenement/${slug}/`), catUrl: (c) => `/en/${UI.en.catSlug[c]}/`, cityCatUrl: (ci, c) => `/en/city/${ci}/${UI.en.catSlug[c]}/`, freeUrl: '/en/free/',
    catSlug: { concerts: 'concerts', sport: 'sport', cinema: 'cinema', spectacles: 'shows', festivals: 'festivals', expositions: 'exhibitions', soirees: 'nightlife', gastronomie: 'food-and-drink', conferences: 'talks' },
    catOne: { concerts: 'Concert', sport: 'Sports event', cinema: 'Screening', spectacles: 'Show', festivals: 'Festival', expositions: 'Exhibition', soirees: 'Night out', gastronomie: 'Food event', conferences: 'Talk' },
    countries: { France: 'France', Espagne: 'Spain', Italie: 'Italy', 'Royaume-Uni': 'United Kingdom', Belgique: 'Belgium', Portugal: 'Portugal', Autriche: 'Austria', Allemagne: 'Germany', 'Pays-Bas': 'Netherlands', 'États-Unis': 'United States', Canada: 'Canada', Suisse: 'Switzerland', Luxembourg: 'Luxembourg' },
    ch: {
      crumbHome: 'Home', crumbAria: 'Breadcrumb', navAria: 'Sections', logoAria: 'home', fav: 'My favourites',
      finderAria: 'Search for an event', placeholder: 'Artist, city, “free this weekend”…', close: 'Close', esc: 'Esc',
      hint1: '↑ ↓ to choose · Enter to open', hint2: 'Type «&nbsp;/&nbsp;» on any page to search.',
      tagline: 'All the events near you', affil: 'Some links on this site are affiliate links: we may earn a commission, at no extra cost to you.',
      catsH: 'Categories', citiesH: 'Cities', install: 'Get the app', cookies: 'Manage cookies',
    },
    and: 'and', more: (n) => `and ${n} more`, event: (n) => `${n} event${n > 1 ? 's' : ''}`, frNote: 'Event descriptions come from the organisers, often in French: dates, venue, prices and tickets are translated.',
  },
  it: {
    locale: 'it_IT', tag: 'it-IT', search: 'Cerca',
    consentT: 'Cookie dei partner', consentP: `Con il tuo consenso, il nostro partner Travelpayouts usa dei cookie per sapere che la tua prenotazione arriva da ${esc(config.name)}. Rifiutare non cambia nulla alla tua visita.`, consentMore: 'Maggiori informazioni (in francese)', yes: 'Accetta', no: 'Rifiuta', home: '/it/', navHome: 'Home', weekend: 'Questo weekend', weekendUrl: '/it/questo-weekend/', map: 'Mappa', cityUrl: (c) => `/it/citta/${c}/`,
    free: 'Gratis', from: 'Da', cats: { concerts: 'Concerti', sport: 'Sport', cinema: 'Cinema', spectacles: 'Spettacoli', festivals: 'Festival', expositions: 'Mostre', soirees: 'Serate', gastronomie: 'Gastronomia', conferences: 'Conferenze' },
    cities: { bologne: 'Bologna', londres: 'Londra', barcelone: 'Barcellona', bruxelles: 'Bruxelles', lisbonne: 'Lisbona', vienne: 'Vienna', milan: 'Milano', rome: 'Roma', 'new-york': 'New York', berlin: 'Berlino', amsterdam: 'Amsterdam', montreal: 'Montréal', paris: 'Parigi', lyon: 'Lione',
      turin: 'Torino', naples: 'Napoli', florence: 'Firenze', verone: 'Verona', genes: 'Genova', padoue: 'Padova', palerme: 'Palermo', venise: 'Venezia', catane: 'Catania', mantoue: 'Mantova', syracuse: 'Siracusa', 'reggio-d-emilie': 'Reggio Emilia', bruneck: 'Brunico', marseille: 'Marsiglia', nice: 'Nizza', strasbourg: 'Strasburgo', luxembourg: 'Lussemburgo', madrid: 'Madrid', geneve: 'Ginevra', bale: 'Basilea', zurich: 'Zurigo', berne: 'Berna', cantu: 'Cantù', forli: 'Forlì', 'villaggio-mose': 'Villaggio Mosè', 'trezzo-sull-adda': "Trezzo sull'Adda", 'bassano-del-grappa': 'Bassano del Grappa', 'san-benedetto-del-tronto': 'San Benedetto del Tronto' },
    and: 'e', more: (n) => `e altri ${n}`, event: (n) => `${n} event${n > 1 ? 'i' : 'o'}`, frNote: 'Le presentazioni degli eventi provengono dagli organizzatori, spesso in francese: date, luogo, prezzi e biglietteria sono tradotti.',
    catSlug: { concerts: 'concerti', sport: 'sport', cinema: 'cinema', spectacles: 'spettacoli', festivals: 'festival', expositions: 'mostre', soirees: 'serate', gastronomie: 'gastronomia', conferences: 'conferenze' },
    catOne: { concerts: 'Concerto', sport: 'Evento sportivo', cinema: 'Proiezione', spectacles: 'Spettacolo', festivals: 'Festival', expositions: 'Mostra', soirees: 'Serata', gastronomie: 'Evento gastronomico', conferences: 'Incontro' },
    countries: { France: 'Francia', Espagne: 'Spagna', Italie: 'Italia', 'Royaume-Uni': 'Regno Unito', Belgique: 'Belgio', Portugal: 'Portogallo', Autriche: 'Austria', Allemagne: 'Germania', 'Pays-Bas': 'Paesi Bassi', 'États-Unis': 'Stati Uniti', Canada: 'Canada', Suisse: 'Svizzera', Luxembourg: 'Lussemburgo' },
    eventUrl: (slug) => `/it/evento/${slug}/`, catUrl: (c) => `/it/${UI.it.catSlug[c]}/`, cityCatUrl: (ci, c) => `/it/citta/${ci}/${UI.it.catSlug[c]}/`, freeUrl: '/it/gratis/',
    ch: {
      crumbHome: 'Home', crumbAria: 'Percorso', navAria: 'Sezioni', logoAria: 'home', fav: 'I miei preferiti',
      finderAria: 'Cerca un evento', placeholder: 'Artista, città, «gratis questo weekend»…', close: 'Chiudi', esc: 'Esc',
      hint1: '↑ ↓ per scegliere · Invio per aprire', hint2: 'Digita «&nbsp;/&nbsp;» in qualsiasi pagina per cercare.',
      tagline: 'Tutti gli eventi vicino a te', affil: 'Alcuni link del sito sono link di affiliazione: possono farci guadagnare una commissione, senza alcun costo aggiuntivo per te.',
      catsH: 'Categorie', citiesH: 'Città', install: "Scarica l'app", cookies: 'Gestisci i cookie',
    },
  },
};
const LANGS = ['en', 'it'];
const cityName = (ci, lang) => (UI[lang].cities || {})[ci.slug] || ci.name;
const intlCities = cities.filter((ci) => upcoming.filter((e) => e.citySlug === ci.slug && !e.demo).length >= 3);
// Partie italienne (/it/) : public italien, contenus en Italie uniquement. L'anglais garde toutes les villes.
const IT_ONLY = (e) => e.countryCode === 'IT';
const ciIT = (ci) => !!ci && ci.country === 'Italie';
const intlCitiesIT = intlCities.filter(ciIT);
const hasIt = (ci) => intlCitiesIT.includes(ci);
// Pages qui existent en trois langues : URL française → { fr, en, it }.
const ALTS = new Map([
  ['/', { fr: '/', en: '/en/', it: '/it/' }],
  ['/villes/', { fr: '/villes/', en: '/en/city/', it: '/it/citta/' }],
  ...(weekendOf(upcoming).length ? [['/ce-week-end/', { fr: '/ce-week-end/', en: '/en/this-weekend/', it: '/it/questo-weekend/' }]] : []),
  ...intlCities.map((ci) => [`/ville/${ci.slug}/`, { fr: `/ville/${ci.slug}/`, en: UI.en.cityUrl(ci.slug), ...(hasIt(ci) && { it: UI.it.cityUrl(ci.slug) }) }]),
]);
// Pages en italien : fiches des événements à venir, catégories, ville × catégorie et sorties gratuites.
const itEvents = upcoming.filter((e) => !e.demo);
// Fiches en anglais : seulement ce qu'un visiteur étranger cherche (concerts, festivals, matchs, expositions).
// Les autres (théâtre, humour, conférences… en français ou en italien) restent listées, avec un lien vers la fiche française.
const EN_CATS = new Set(['concerts', 'festivals', 'sport', 'expositions']);
const EN_PAGE = new Set(itEvents.filter((e) => EN_CATS.has(e.category)).map((e) => e.slug));
const itCats = config.categories.filter((c) => itEvents.some((e) => e.category === c.slug));
const capF = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const itCityCats = intlCities.flatMap((ci) => itCats
  .filter((c) => itEvents.filter((e) => e.citySlug === ci.slug && e.category === c.slug).length >= 2).map((c) => ({ ci, c })));
const itCityCatSet = new Set(itCityCats.map(({ ci, c }) => `${ci.slug}/${c.slug}`));
const itFree = freeOf(itEvents);
// Versions « Italie seulement » pour /it/.
const itEventsIT = itEvents.filter(IT_ONLY);
const itCatsIT = config.categories.filter((c) => itEventsIT.some((e) => e.category === c.slug));
const itCityCatsIT = itCityCats.filter(({ ci }) => ciIT(ci));
const itCityCatSetIT = new Set(itCityCatsIT.map(({ ci, c }) => `${ci.slug}/${c.slug}`));
const itFreeIT = freeOf(itEventsIT);
const IT_SET = { events: itEventsIT, cats: itCatsIT, cityCats: itCityCatsIT, cityCatSet: itCityCatSetIT, free: itFreeIT, cities: intlCitiesIT };
const EN_SET = { events: itEvents, cats: itCats, cityCats: itCityCats, cityCatSet: itCityCatSet, free: itFree, cities: intlCities };
const setOf = (lang) => (lang === 'it' ? IT_SET : EN_SET);
// Une fiche d'événement n'est indexée que dans la langue de son public, pour ne pas soumettre à Google
// des milliers de doublons traduits à moitié (titre italien sur une page française, etc.) :
// France, Belgique, Suisse, Luxembourg, Monaco → français ; Italie → italien (sauf nos fiches rédigées en français) ;
// ailleurs → français et anglais. Les autres versions restent en ligne (visiteurs, sélecteur de langue) en noindex.
const FR_AREA = new Set(['FR', 'BE', 'CH', 'LU', 'MC']);
const IDX_FR = (e) => !IT_ONLY(e) || !e.source;
const IDX_EN = (e) => !FR_AREA.has(e.countryCode) && !IT_ONLY(e);
const SECONDARY = new Set();
for (const e of itEvents) {
  if (!IDX_FR(e)) SECONDARY.add(e.url);
  if (EN_PAGE.has(e.slug) && !IDX_EN(e)) SECONDARY.add(UI.en.eventUrl(e.slug));
}
// Pages anglaises de villes et de ville × catégorie avec peu de dates : presque aucun texte propre, elles diluent le site.
// Elles restent en ligne pour les visiteurs, en noindex (sauf celles qui ont déjà des impressions dans Google).
const EN_MIN = 15;
{
  const n = new Map();
  for (const e of itEvents) for (const k of [e.citySlug, `${e.citySlug}/${e.category}`]) n.set(k, (n.get(k) || 0) + 1);
  const thin = [...intlCities.map((ci) => [UI.en.cityUrl(ci.slug), ci.slug]), ...itCityCats.map(({ ci, c }) => [UI.en.cityCatUrl(ci.slug, c.slug), `${ci.slug}/${c.slug}`])]
    .filter(([u, k]) => (n.get(k) || 0) < EN_MIN && !GSC_KEEP.has(u));
  for (const [u] of thin) SECONDARY.add(u);
  console.log(`Pages anglaises de villes trop minces, en noindex : ${thin.length}.`);
}
for (const e of itEvents) if (EN_PAGE.has(e.slug) || IT_ONLY(e)) ALTS.set(e.url, { fr: e.url, ...(EN_PAGE.has(e.slug) && { en: UI.en.eventUrl(e.slug) }), ...(IT_ONLY(e) && { it: UI.it.eventUrl(e.slug) }) });
for (const c of itCats) ALTS.set(`/${c.slug}/`, { fr: `/${c.slug}/`, en: UI.en.catUrl(c.slug), ...(itCatsIT.includes(c) && { it: UI.it.catUrl(c.slug) }) });
for (const { ci, c } of itCityCats) ALTS.set(`/ville/${ci.slug}/${c.slug}/`, { fr: `/ville/${ci.slug}/${c.slug}/`, en: UI.en.cityCatUrl(ci.slug, c.slug), ...(ciIT(ci) && { it: UI.it.cityCatUrl(ci.slug, c.slug) }) });
if (itFree.length >= 3) ALTS.set('/gratuit/', { fr: '/gratuit/', en: UI.en.freeUrl, ...(itFreeIT.length >= 3 && { it: UI.it.freeUrl }) });
// Pages françaises et leur version italienne (pages /it/ écrites plus bas, toujours publiées).
for (const [fr, it] of [['/ce-soir/', '/it/stasera/'], ['/demain/', '/it/domani/'], ['/agenda/', '/it/calendario/'], ['/categories/', '/it/categorie/'], ['/explorer/', '/it/esplora/'], ['/barometre/', '/it/barometro/'], ['/presse/', '/it/stampa/']]) if (!ALTS.has(fr)) ALTS.set(fr, { fr, it });
for (const v of [...ALTS.values()]) for (const u of Object.values(v)) if (u !== v.fr) ALTS.set(u, v);
// Pages artistes (2 dates à venir au moins) et salles (3 au moins) en italien et en anglais.
// Squadre : pages « biglietti e calendario » des clubs (partite in casa, et trasferte repérées dans les titres « Casa – Ospite »).
const TEAMS_IT = new Map([
  ['Inter Milan', { name: 'Inter', full: 'FC Internazionale Milano', aka: ['Inter'] }],
  ['AC Milan', { name: 'Milan', full: 'AC Milan', aka: ['AC Milan', 'Milan'] }],
  ['AS Roma', { name: 'Roma', full: 'AS Roma', aka: ['AS Roma', 'Roma'] }],
  ['SS Lazio', { name: 'Lazio', full: 'SS Lazio', aka: ['SS Lazio', 'Lazio'] }],
  ['Juventus', { name: 'Juventus', full: 'Juventus FC', aka: ['Juventus', 'Juve'] }],
  ['SSC Napoli', { name: 'Napoli', full: 'SSC Napoli', aka: ['SSC Napoli', 'Napoli'] }],
]);
const TEAM_URL = (n) => `/it/squadra/${slugify(TEAMS_IT.get(n).name)}/`;
const ART_L = { it: (n) => (TEAMS_IT.has(n) ? TEAM_URL(n) : `/it/artista/${slugify(n)}/`), en: (n) => `/en/artist/${slugify(n)}/` };
const VEN_L = { it: (s) => `/it/luogo/${s}/`, en: (s) => `/en/venue/${s}/` };
const ARTS_IDX = { it: '/it/artisti/', en: '/en/artists/' };
const VENS_IDX = { it: '/it/luoghi/', en: '/en/venues/' };
const intlArtists = new Map();
for (const e of itEvents) for (const n of performersOf(e)) {
  if (!intlArtists.has(n)) intlArtists.set(n, []);
  if (!intlArtists.get(n).includes(e)) intlArtists.get(n).push(e);
}
for (const [n, l] of intlArtists) if (l.length < 2 || !slugify(n)) intlArtists.delete(n);
const intlVenues = new Map();
for (const e of itEvents) {
  const v = venueOf(e);
  if (!v) continue;
  if (!intlVenues.has(v.slug)) intlVenues.set(v.slug, { ...v, city: e.city, citySlug: e.citySlug, country: e.country, countryCode: e.countryCode, address: e.address, list: [] });
  intlVenues.get(v.slug).list.push(e);
}
for (const [s, v] of intlVenues) if (v.list.length < 3) intlVenues.delete(s);
// Italien : artistes avec au moins 2 dates en Italie (seules ces dates sont montrées), salles situées en Italie.
const intlArtistsIT = new Map();
for (const [n, l] of intlArtists) { const it = l.filter(IT_ONLY); if (it.length >= 2) intlArtistsIT.set(n, it); }
const intlVenuesIT = new Map([...intlVenues].filter(([, v]) => v.countryCode === 'IT'));
const artistsOf = (lang) => (lang === 'it' ? intlArtistsIT : intlArtists);
const venuesOf = (lang) => (lang === 'it' ? intlVenuesIT : intlVenues);
const setAlt = (alt) => { for (const u of Object.values(alt)) ALTS.set(u, alt); };
setAlt({ ...APP_URLS });
setAlt({ ...PROMO_URLS });
setAlt({ fr: '/alertes/', en: ALERT_URLS.en, ...(alertCities.some(ciIT) && { it: ALERT_URLS.it }) });
for (const n of intlArtists.keys()) setAlt({ fr: artistUrl(n), en: ART_L.en(n), ...(intlArtistsIT.has(n) && { it: ART_L.it(n) }) });
for (const s of intlVenues.keys()) setAlt({ fr: `/lieu/${s}/`, en: VEN_L.en(s), ...(intlVenuesIT.has(s) && { it: VEN_L.it(s) }) });
if (intlArtists.size) setAlt({ fr: '/artistes/', ...ARTS_IDX });
if (intlVenues.size) setAlt({ fr: '/lieux/', ...VENS_IDX });
const artL = (lang, n) => (artistsOf(lang).has(n) ? ART_L[lang](n) : null);
const venL = (lang, e) => { const v = venueOf(e); return v && venuesOf(lang).has(v.slug) ? VEN_L[lang](v.slug) : null; };
// Guides de saison : sélection automatique des événements d'une période (Noël, 31 décembre…).
// Une page n'est publiée que si la période n'est pas terminée et qu'elle compte assez d'événements.
const isoAdd = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const todayIso = isoDay(NOW);
const textOf = (e) => `${e.title} ${e.description || ''} ${e.audience || ''}`;
// Pages « intention de recherche » (en famille, petits prix, gratuit par catégorie) : critères communs.
const FAMILY_RE = /\benfants?\b|en famille|\bfamilia(l|le|les|ux)\b|jeune public|marionnet|\bcontes?\b|t[ií]teres|cuentacuentos|\bniñ[oa]s\b|\bcirque\b|\bbambini\b|\bfamiglie\b/i;
// « Public enfants, jeunes et adultes », « à partir de 0 ans » ou « tarif enfant » ne disent pas qu'une sortie vise les enfants ;
// un âge minimum de 1 à 8 ans, si.
const FAMILY_NOISE = /public\s*:?\s*enfants?,\s*jeunes et adultes|tarifs?\s+(r[ée]duits?\s*\(?)?enfants?|gratuit (pour les|aux) enfants?[^.]*|enfants? de moins de \d+ ans[^.]*/gi;
const isFamily = (e) => {
  if (['soirees', 'conferences', 'sport'].includes(e.category)) return false;
  const t = textOf(e).replace(FAMILY_NOISE, ' ');
  const age = t.match(/(?:à partir de|a partir de|dès|des)\s*(\d{1,2})\s*ans/i);
  if (age && +age[1] >= 10) return false;
  return FAMILY_RE.test(t) || !!(age && +age[1] >= 1 && +age[1] <= 8);
};
const CHEAP_MAX = 15;
// Les soirées en club (souvent classées « concerts » par les billetteries) n'ont pas leur place dans « petits prix ».
const CLUB_RE = /\b(dj|dj set|all night long|b2b|clubbing|club night|techno|tech house|deep house|reggaeton|perreo|rave|afterparty|after party|party|discoteca|elettronica|electronic|electro|dance)\b/i;
const isClub = (e) => e.category === 'soirees' || CLUB_RE.test(`${e.title} ${e.genre || ''}`) || /\bclub\b|discoteca/i.test(e.venue);
const isCheap = (e) => e.price > 0 && e.price <= CHEAP_MAX && !isClub(e);
const LONG_RUN = (e) => e.endDate && e.endDate - e.startDate > 7 * 864e5;
const FREE_CAT = { concerts: 'Concerts gratuits', spectacles: 'Spectacles gratuits', expositions: 'Expositions gratuites', festivals: 'Festivals gratuits', conferences: 'Conférences gratuites', cinema: 'Cinéma gratuit', soirees: 'Soirées gratuites', gastronomie: 'Marchés et dégustations gratuits', sport: 'Sport gratuit' };
const INTENT_MIN = { city: 4, all: 8 };
// cc : limite à un pays (« IT » pour les pages nationales en italien).
const pool = (ci, cc) => upcoming.filter((e) => !e.demo && !e.tbc && (!ci || e.citySlug === ci.slug) && (!cc || e.countryCode === cc));
const famList = (ci, cc) => pool(ci, cc).filter(isFamily);
const cheapList = (ci, cc) => pool(ci, cc).filter(isCheap).sort((a, b) => sortKey(a) - sortKey(b));
const freeCatList = (ci, c, cc) => freeOf(pool(ci, cc)).filter((e) => e.category === c.slug);
const famOK = (ci, cc) => famList(ci, cc).length >= (ci ? INTENT_MIN.city : INTENT_MIN.all);
const cheapOK = (ci, cc) => cheapList(ci, cc).length >= (ci ? INTENT_MIN.city + 2 : INTENT_MIN.all);
const freeCatOK = (ci, c, cc) => freeCatList(ci, c, cc).length >= (ci ? INTENT_MIN.city : INTENT_MIN.all);
// Adresses des pages d'intention en italien et en anglais (villes ayant une version traduite), et correspondances hreflang.
const INTENT_URL = {
  it: { fam: (ci) => (ci ? `/it/citta/${ci.slug}/con-i-bambini/` : '/it/con-i-bambini/'), cheap: (ci) => (ci ? `/it/citta/${ci.slug}/economici/` : '/it/economici/'), free: (ci, c) => (ci ? `/it/citta/${ci.slug}/gratis/${UI.it.catSlug[c.slug]}/` : `/it/gratis/${UI.it.catSlug[c.slug]}/`) },
  en: { fam: (ci) => (ci ? `/en/city/${ci.slug}/with-kids/` : '/en/with-kids/'), cheap: (ci) => (ci ? `/en/city/${ci.slug}/cheap/` : '/en/cheap/'), free: (ci, c) => (ci ? `/en/city/${ci.slug}/free/${UI.en.catSlug[c.slug]}/` : `/en/free/${UI.en.catSlug[c.slug]}/`) },
};
const FR_INTENT_URL = { fam: (ci) => (ci ? `/ville/${ci.slug}/en-famille/` : '/en-famille/'), cheap: (ci) => (ci ? `/ville/${ci.slug}/petits-prix/` : '/petits-prix/'), free: (ci, c) => (ci ? `/ville/${ci.slug}/gratuit/${c.slug}/` : `/gratuit/${c.slug}/`) };
// Pages traduites : France entière et villes traduites, mêmes seuils que les pages françaises.
// x.langs : langues qui ont la page ; x.cc : pays retenu (pages nationales en italien : Italie seulement).
const intlIntents = [];
for (const ci of [null, ...intlCities]) {
  const langs = ci ? (ciIT(ci) ? ['en', 'it'] : ['en']) : ['en'];
  if (famOK(ci)) intlIntents.push({ kind: 'fam', ci, langs });
  if (cheapOK(ci)) intlIntents.push({ kind: 'cheap', ci, langs });
  for (const c of config.categories) if (freeCatOK(ci, c)) intlIntents.push({ kind: 'free', ci, c, langs });
}
if (famOK(null, 'IT')) intlIntents.push({ kind: 'fam', ci: null, cc: 'IT', langs: ['it'] });
if (cheapOK(null, 'IT')) intlIntents.push({ kind: 'cheap', ci: null, cc: 'IT', langs: ['it'] });
for (const c of config.categories) if (freeCatOK(null, c, 'IT')) intlIntents.push({ kind: 'free', ci: null, c, cc: 'IT', langs: ['it'] });
const intentUrlOf = (lang, x) => (lang === 'fr' ? FR_INTENT_URL : INTENT_URL[lang])[x.kind](x.ci, x.c);
const intlIntentSet = new Set(intlIntents.flatMap((x) => x.langs.map((l) => intentUrlOf(l, x))));
for (const x of intlIntents) {
  const fr = intentUrlOf('fr', x);
  const alt = ALTS.get(fr) && ALTS.get(fr).fr === fr ? ALTS.get(fr) : { fr };
  for (const l of x.langs) alt[l] = intentUrlOf(l, x);
  for (const u of Object.values(alt)) ALTS.set(u, alt);
}
const GUIDE_DEFS = (y) => [
  {
    slug: `noel-${y}`, from: `${y}-12-01`, to: `${y + 1}-01-06`, min: 6, maxSpan: 120,
    cityTitle: (at) => `Noël ${y}${at} : marchés, spectacles et sorties`,
    name: `Noël ${y}`, h1: `Que faire à Noël ${y}&nbsp;?`,
    title: `Noël ${y} : marchés, crèches, spectacles et sorties de fêtes`,
    match: /no[eë]l|crèches?|bel[eé]n|navidad|navideñ|reyes|rois mages|fin d'année|christmas|nacimiento|cabalgata|hiver|patinoire|illumination/i,
    lead: (n) => `Marchés de Noël, crèches, spectacles, concerts et animations des fêtes&nbsp;: ${n} rendez-vous sélectionnés du 1er décembre ${y} au 6 janvier ${y + 1}.`,
    tips: ['Les marchés et animations de Noël sont très fréquentés le week-end : venez en semaine ou en fin de journée pour plus de calme.', 'Les jours fériés (25 décembre, 1er janvier) modifient souvent les horaires : vérifiez-les sur la fiche officielle.', 'Les spectacles jeune public affichent vite complet pendant les vacances : réservez dès que possible.'],
  },
  {
    slug: `vacances-de-noel-${y}-en-famille`, from: `${y}-12-19`, to: `${y + 1}-01-03`, min: 6, maxSpan: 120,
    cityTitle: (at) => `Vacances de Noël ${y}${at} : sorties en famille`,
    name: `Vacances de Noël ${y} en famille`, h1: `Vacances de Noël ${y}&nbsp;: <em>sorties en famille</em>`,
    title: `Vacances de Noël ${y} : sorties en famille et spectacles enfants`,
    match: /enfant|famil|jeune public|marionnet|conte|t[ií]teres|cuentacuentos|niñ|ans et plus|à partir de \d+ ans|dès \d+ ans|cirque|magie/i,
    lead: (n) => `Spectacles jeune public, contes, cirque, ateliers et expositions à partager&nbsp;: ${n} idées de sorties en famille du 19 décembre ${y} au 3 janvier ${y + 1}.`,
    tips: ['Vérifiez l\'âge conseillé indiqué sur chaque fiche avant de réserver.', 'Beaucoup de bibliothèques et de centres culturels proposent des séances gratuites, dans la limite des places : arrivez un peu en avance.', 'Pensez aux expositions : elles se visitent à votre rythme, sans horaire fixe.'],
  },
  {
    slug: `reveillon-31-decembre-${y}`, from: `${y}-12-31`, to: `${y}-12-31`, min: 4, maxSpan: 45,
    cityTitle: (at) => `Que faire le 31 décembre ${y}${at} ? Réveillon et soirées`,
    name: `31 décembre ${y}`, h1: `Que faire le 31 décembre ${y}&nbsp;?`,
    title: `Que faire le 31 décembre ${y} ? Réveillon, concerts et sorties`,
    lead: (n) => `Concerts, spectacles, soirées et expositions ouverts le jour du réveillon&nbsp;: ${n} idées pour finir l'année ${y}.`,
    tips: ['Le soir du 31 décembre, les transports sont très sollicités : prévoyez votre trajet retour à l\'avance.', 'Certains lieux ferment plus tôt ce jour-là : vérifiez les horaires sur la fiche officielle.', 'Les spectacles et soirées du réveillon se réservent souvent des semaines à l\'avance.'],
  },
  {
    slug: `saint-valentin-${y + 1}`, from: `${y + 1}-02-12`, to: `${y + 1}-02-15`, min: 4, maxSpan: 45, cats: ['concerts', 'spectacles', 'soirees', 'gastronomie', 'expositions', 'cinema'],
    cityTitle: (at) => `Saint-Valentin ${y + 1}${at} : sorties en amoureux`,
    name: `Saint-Valentin ${y + 1}`, h1: `Saint-Valentin ${y + 1}&nbsp;: <em>sorties à deux</em>`,
    title: `Saint-Valentin ${y + 1} : idées de sorties en amoureux`,
    lead: (n) => `Concerts, spectacles, expositions et dîners&nbsp;: ${n} idées de sorties à deux autour du 14 février ${y + 1}.`,
    tips: ['Le 14 février, les restaurants et les spectacles affichent vite complet : réservez tôt.', 'Une exposition en fin d\'après-midi suivie d\'un concert est une bonne formule pour une soirée à deux.'],
  },
  {
    slug: `fete-de-la-musique-${y + 1}`, from: `${y + 1}-06-21`, to: `${y + 1}-06-21`, min: 4, maxSpan: 3, cats: ['concerts', 'festivals', 'soirees'],
    cityTitle: (at) => `Fête de la musique ${y + 1}${at} : concerts du 21 juin`,
    name: `Fête de la musique ${y + 1}`, h1: `Fête de la musique ${y + 1}`,
    title: `Fête de la musique ${y + 1} : concerts et programme du 21 juin`,
    lead: (n) => `Concerts et soirées du 21 juin ${y + 1}&nbsp;: ${n} rendez-vous référencés.`,
    tips: ['Le 21 juin, la plupart des concerts de rue sont gratuits.', 'Les transports fonctionnent souvent plus tard ce soir-là : vérifiez auprès du réseau de votre ville.'],
  },
];
const guides = [NOW.getUTCFullYear() - 1, NOW.getUTCFullYear()].flatMap(GUIDE_DEFS)
  .filter((g) => g.to >= todayIso && g.from <= isoAdd(todayIso, 240))
  .map((g) => ({ ...g, url: `/guides/${g.slug}/`, list: upcoming.filter((e) => !e.demo && overlaps(e, g.from, g.to) && (!g.cats || g.cats.includes(e.category)) && (!g.match || g.match.test(textOf(e))) && (Date.parse(endDay(e)) - Date.parse(startDay(e))) / 864e5 <= g.maxSpan)
    .sort((a, b) => (startDay(b) >= g.from) - (startDay(a) >= g.from) || a.startDate - b.startDate) }))
  .filter((g) => g.list.length >= g.min);
// ---------- Italien : guides de saison, stasera / questo weekend par ville, catégorie × mois, squadre ----------
// Italie seulement (public de /it/). Calculé ici pour que les pages ville et les hreflang connaissent ces adresses.
const IT_GUIDE_DEFS = (y) => [
  {
    slug: `natale-${y}`, fr: `noel-${y}`, from: `${y}-12-01`, to: `${y + 1}-01-06`, min: 6, cityMin: 4, maxSpan: 120,
    name: `Natale ${y}`, short: 'Natale', h1: (at) => `Cosa fare a Natale ${y}${at}?`,
    title: (at) => (at ? `Natale ${y}${at}: eventi, concerti e spettacoli` : `Natale ${y} in Italia: eventi, presepi e spettacoli`),
    match: /natal|presep|christmas|xmas|gospel|befana|epifania|mercatin|babbo|pattin|on ice|luminari|no[eë]l|schiaccianoci|nutcracker|fine anno|capodanno/i,
    lead: (n, at) => `Concerti di Natale, gospel, presepi, spettacoli sul ghiaccio e appuntamenti delle feste${at}: ${n} eventi selezionati dal 1° dicembre ${y} al 6 gennaio ${y + 1}.`,
    tips: ['Nei weekend di dicembre mercatini e spettacoli sono molto affollati: se puoi, scegli un giorno feriale o il tardo pomeriggio.', 'Il 25 e il 26 dicembre e il 1° gennaio gli orari cambiano spesso: verificali sulla biglietteria o sul sito ufficiale.', 'Gli spettacoli per famiglie durante le vacanze di Natale vanno esauriti in fretta: prenota appena possibile.'],
  },
  {
    slug: `capodanno-${y + 1}`, fr: `reveillon-31-decembre-${y}`, from: `${y}-12-31`, to: `${y}-12-31`, min: 4, cityMin: 3, maxSpan: 45,
    prefer: /capodanno|san silvestro|new year|31 dicembre|fine anno|countdown/i,
    name: `Capodanno ${y + 1}`, short: 'Capodanno', h1: (at) => `Capodanno ${y + 1}${at}: <em>cosa fare il 31 dicembre</em>`,
    title: (at) => (at ? `Capodanno ${y + 1}${at}: cosa fare, concerti e feste` : `Capodanno ${y + 1}: concerti, spettacoli e feste in Italia`),
    lead: (n, at) => `Concerti, cenoni a teatro, spettacoli comici e feste della notte di San Silvestro${at}: ${n} idee per salutare il ${y} e festeggiare l'arrivo del ${y + 1}.`,
    tips: ['La sera del 31 dicembre i mezzi pubblici sono molto affollati e spesso cambiano orario: organizza in anticipo il rientro.', 'Gli spettacoli speciali di Capodanno si prenotano settimane prima: i posti migliori finiscono presto.', 'Molti teatri propongono due repliche il 31 dicembre, una nel tardo pomeriggio e una a mezzanotte: controlla l\'orario sulla scheda.'],
  },
  {
    slug: `vacanze-di-natale-${y}-con-i-bambini`, fr: `vacances-de-noel-${y}-en-famille`, from: `${y}-12-20`, to: `${y + 1}-01-06`, min: 6, cityMin: 3, maxSpan: 120,
    match: /bambin|famigli|ragazzi|per tutti|marionett|burattin|fiab|circo|magia|magic|disney|frozen|cartoon|on ice|befana|babbo|piccoli|enfant|famil|jeune public|cirque/i,
    name: `Vacanze di Natale ${y} con i bambini`, short: 'Vacanze di Natale con i bambini', h1: (at) => `Vacanze di Natale ${y}${at}: <em>cosa fare con i bambini</em>`,
    title: (at) => `Vacanze di Natale ${y}${at}: cosa fare con i bambini`,
    lead: (n, at) => `Spettacoli per bambini, burattini, musical, circo e show sul ghiaccio${at}: ${n} idee da fare in famiglia dal 20 dicembre ${y} al 6 gennaio ${y + 1}.`,
    tips: ['Controlla sulla scheda l\'età consigliata prima di prenotare.', 'Molti teatri propongono repliche pomeridiane durante le feste: sono le più comode con i più piccoli.', 'Per la Befana (6 gennaio) tante città organizzano eventi gratuiti in piazza: arriva con un po\' di anticipo.'],
  },
];
const IT_GUIDE_URL = (g, ci) => `/it/guida/${g.slug}/${ci ? `${ci.slug}/` : ''}`;
const guidesIT = [NOW.getUTCFullYear() - 1, NOW.getUTCFullYear()].flatMap(IT_GUIDE_DEFS)
  .filter((g) => g.to >= todayIso && g.from <= isoAdd(todayIso, 240))
  .map((g) => {
    const list = itEventsIT.filter((e) => overlaps(e, g.from, g.to) && (!g.match || g.match.test(textOf(e))) && (Date.parse(endDay(e)) - Date.parse(startDay(e))) / 864e5 <= g.maxSpan)
      .sort((a, b) => (g.prefer ? (g.prefer.test(b.title) - g.prefer.test(a.title)) : 0) || (startDay(b) >= g.from) - (startDay(a) >= g.from) || a.startDate - b.startDate);
    const byCity = intlCitiesIT.map((ci) => ({ ci, list: list.filter((e) => e.citySlug === ci.slug) })).filter((c) => c.list.length >= g.cityMin)
      .sort((a, b) => b.list.length - a.list.length);
    return { ...g, url: IT_GUIDE_URL(g), list, byCity };
  })
  .filter((g) => g.list.length >= g.min);
const itGuidesOf = (ci) => guidesIT.filter((g) => g.byCity.some((c) => c.ci === ci));
// Stasera / questo weekend : villes italiennes bien fournies (adresses stables d'un jour à l'autre).
const itDayCities = intlCitiesIT.filter((ci) => itEventsIT.filter((e) => e.citySlug === ci.slug).length >= 25);
const IT_TONIGHT = (ci) => `/it/citta/${ci.slug}/stasera/`;
const IT_WKND = (ci) => `/it/citta/${ci.slug}/questo-weekend/`;
// Catégorie × mois en italien (« concerti a Milano a gennaio 2027 »).
const itMonthLabel = (m) => DTF('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m.first.slice(0, 7)}-01T12:00:00Z`));
const itMonthSlug = (m) => slugify(itMonthLabel(m));
const itCatMonthPages = [];
for (const c of itCatsIT) {
  const cl = itEventsIT.filter((e) => e.category === c.slug);
  const cs = UI.it.catSlug[c.slug];
  for (const m of months) if (monthStarting(cl, m).length >= CAT_MONTH_MIN) itCatMonthPages.push({ ci: null, c, m, url: `/it/${cs}/${itMonthSlug(m)}/` });
  for (const ci of intlCitiesIT) {
    if (!itCityCatSetIT.has(`${ci.slug}/${c.slug}`)) continue;
    const ccl = cl.filter((e) => e.citySlug === ci.slug);
    for (const m of months) if (monthStarting(ccl, m).length >= CAT_MONTH_MIN) itCatMonthPages.push({ ci, c, m, url: `/it/citta/${ci.slug}/${cs}/${itMonthSlug(m)}/` });
  }
}
for (const x of itCatMonthPages) {
  const fr = catMonthPages.find((y) => y.ci === x.ci && y.c === x.c && y.m === x.m);
  if (fr) setAlt({ ...(ALTS.get(fr.url) || {}), fr: fr.url, it: x.url });
}
// Fiches festivals en italien (/it/festival/slug/) : festivals avec des dates à venir en Italie.
// Les slugs qui ressemblent à une page mois/saison de la catégorie (/it/festival/luglio-2027/) sont écartés.
const FEST_IT_SKIP = /^(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|estate|inverno|primavera|autunno)(?:-\d{4})?$|^\d{4}$/;
const FEST_IT = new Map([...festivals.values()]
  .filter((f) => !FEST_IT_SKIP.test(f.slug) && f.next.some((e) => IT_ONLY(e) && !e.tbc && !e.demo))
  .map((f) => [f.slug, f]));
for (const s of FEST_IT.keys()) setAlt({ ...(ALTS.get(`/festival/${s}/`) || {}), fr: `/festival/${s}/`, it: `/it/festival/${s}/` });
const MAP_IT = upcoming.filter((e) => e.lat && e.lon && !e.demo && IT_ONLY(e));
if (MAP_IT.length >= 20) setAlt({ fr: '/carte/', it: '/it/mappa/' });
const itCatMonthChips = (ci, c) => itCatMonthPages.filter((x) => x.ci === ci && x.c === c)
  .map((x) => ({ url: x.url, label: `${esc(UI.it.cats[c.slug])} a ${esc(itMonthLabel(x.m))}` }));
const matchSides = (e) => { const m = /^(.+?)\s+[–-]\s+(.+?),/.exec(e.title); return m && { home: m[1].trim(), away: m[2].trim() }; };
const teamsIT = [];
for (const [n, t] of TEAMS_IT) {
  if (!intlArtistsIT.has(n)) continue;
  const home = intlArtistsIT.get(n);
  const away = itEventsIT.filter((e) => e.category === 'sport' && !home.includes(e) && ((s) => s && t.aka.includes(s.away))(matchSides(e)));
  teamsIT.push({ perf: n, ...t, url: TEAM_URL(n), home: [...home].sort((a, b) => a.tbc - b.tbc || a.startDate - b.startDate), away: away.sort((a, b) => a.startDate - b.startDate) });
}
const teamOfPerf = new Map(teamsIT.map((t) => [t.perf, t]));
// ---------- Guides par ville (français, anglais), pages « année » (concerts 2027…) ----------
// Français : une page par ville pour chaque guide de saison (« Que faire le 31 décembre à Lyon ? »).
const GUIDE_CITY_URL = (g, ci) => `${g.url}${ci.slug}/`;
for (const g of guides) {
  g.cityMin = g.from === g.to ? 3 : 4;
  g.byCity = cities.map((ci) => ({ ci, list: g.list.filter((e) => e.citySlug === ci.slug) })).filter((c) => c.list.length >= g.cityMin)
    .sort((a, b) => b.list.length - a.list.length);
}
const frGuidesOf = (ci) => guides.filter((g) => g.byCity.some((c) => c.ci === ci));
// Anglais : touristes (Christmas, New Year's Eve), toutes les villes.
const EN_GUIDE_DEFS = (y) => [
  {
    slug: `christmas-${y}`, fr: `noel-${y}`, from: `${y}-12-01`, to: `${y + 1}-01-06`, min: 6, cityMin: 4, maxSpan: 120,
    match: new RegExp(`${GUIDE_DEFS(y)[0].match.source}|${IT_GUIDE_DEFS(y)[0].match.source}`, 'i'),
    name: `Christmas ${y}`, short: 'Christmas', h1: (at) => `What to do at Christmas ${y}${at}`,
    title: (at) => (at ? `Christmas ${y}${at}: events, concerts and shows` : `Christmas ${y} in Europe: markets, concerts and shows`),
    lead: (n, at) => `Christmas concerts, gospel, nativity scenes, ice shows and festive events${at}: ${n} picks from 1 December ${y} to 6 January ${y + 1}.`,
    tips: ['Christmas markets and shows are packed at weekends: go on a weekday or in the late afternoon if you can.', 'Opening hours often change on 25 and 26 December and on 1 January: check them on the official website.', 'Family shows during the Christmas holidays sell out fast: book as early as possible.'],
  },
  {
    slug: `new-years-eve-${y}`, fr: `reveillon-31-decembre-${y}`, from: `${y}-12-31`, to: `${y}-12-31`, min: 4, cityMin: 3, maxSpan: 45,
    prefer: /capodanno|r[ée]veillon|nochevieja|new year|saint[- ]sylvestre|san silvestro|31 d[ée]c|countdown/i,
    name: `New Year's Eve ${y}`, short: "New Year's Eve", h1: (at) => `New Year's Eve ${y}${at}: <em>what to do on 31 December</em>`,
    title: (at) => (at ? `New Year's Eve ${y}${at}: concerts, shows and parties` : `New Year's Eve ${y} in Europe: concerts, shows and parties`),
    lead: (n, at) => `Concerts, theatre shows, comedy specials and parties on the night of 31 December${at}: ${n} ideas to see ${y} out and welcome ${y + 1}.`,
    tips: ['Public transport is very busy on 31 December and timetables often change: plan your way home in advance.', 'New Year\'s Eve shows sell out weeks ahead: the best seats go first.', 'Many venues run two performances on 31 December, one early evening and one around midnight: check the time on each listing.'],
  },
];
const EN_GUIDE_URL = (g, ci) => `/en/guide/${g.slug}/${ci ? `${ci.slug}/` : ''}`;
const guidesEN = [NOW.getUTCFullYear() - 1, NOW.getUTCFullYear()].flatMap(EN_GUIDE_DEFS)
  .filter((g) => g.to >= todayIso && g.from <= isoAdd(todayIso, 240))
  .map((g) => {
    const list = itEvents.filter((e) => overlaps(e, g.from, g.to) && (!g.match || g.match.test(textOf(e))) && (Date.parse(endDay(e)) - Date.parse(startDay(e))) / 864e5 <= g.maxSpan)
      .sort((a, b) => (g.prefer ? (g.prefer.test(b.title) - g.prefer.test(a.title)) : 0) || (startDay(b) >= g.from) - (startDay(a) >= g.from) || a.startDate - b.startDate);
    const byCity = intlCities.map((ci) => ({ ci, list: list.filter((e) => e.citySlug === ci.slug) })).filter((c) => c.list.length >= g.cityMin)
      .sort((a, b) => b.list.length - a.list.length);
    return { ...g, url: EN_GUIDE_URL(g), list, byCity };
  })
  .filter((g) => g.list.length >= g.min);
const enGuidesOf = (ci) => guidesEN.filter((g) => g.byCity.some((c) => c.ci === ci));
// hreflang des guides : page nationale et pages ville, entre les langues où elles existent.
for (const g of guides) {
  const it = guidesIT.find((x) => x.fr === g.slug);
  const en = guidesEN.find((x) => x.fr === g.slug);
  if (it || en) setAlt({ fr: g.url, ...(en && { en: en.url }), ...(it && { it: it.url }) });
  for (const { ci } of g.byCity) {
    const hasIn = (x) => x && x.byCity.some((c) => c.ci === ci);
    if (hasIn(it) || hasIn(en)) setAlt({ fr: GUIDE_CITY_URL(g, ci), ...(hasIn(en) && { en: EN_GUIDE_URL(en, ci) }), ...(hasIn(it) && { it: IT_GUIDE_URL(it, ci) }) });
  }
}
// Pages « année » : « Concerts à Paris en 2027 », « Concerti a Milano 2027 ». Années à venir (l'année en cours jusqu'en septembre).
const YEARS = NOW.getUTCMonth() <= 8 ? [NOW.getUTCFullYear(), NOW.getUTCFullYear() + 1] : [NOW.getUTCFullYear() + 1];
const YEAR_MIN = 10;
const yearStarting = (list, y) => list.filter((e) => !e.tbc && startDay(e).startsWith(`${y}-`));
const yearPages = [];
const itYearPages = [];
for (const c of config.categories) {
  const cl = upcoming.filter((e) => e.category === c.slug && !e.demo);
  const cs = UI.it.catSlug[c.slug];
  for (const y of YEARS) {
    if (yearStarting(cl, y).length >= YEAR_MIN) yearPages.push({ ci: null, c, y, url: `/${c.slug}/${y}/` });
    for (const ci of cities) if (yearStarting(cl.filter((e) => e.citySlug === ci.slug), y).length >= YEAR_MIN) yearPages.push({ ci, c, y, url: `/ville/${ci.slug}/${c.slug}/${y}/` });
    if (!itCatsIT.includes(c)) continue;
    const icl = cl.filter(IT_ONLY);
    if (yearStarting(icl, y).length >= YEAR_MIN) itYearPages.push({ ci: null, c, y, url: `/it/${cs}/${y}/` });
    for (const ci of intlCitiesIT) if (itCityCatSetIT.has(`${ci.slug}/${c.slug}`) && yearStarting(icl.filter((e) => e.citySlug === ci.slug), y).length >= YEAR_MIN) itYearPages.push({ ci, c, y, url: `/it/citta/${ci.slug}/${cs}/${y}/` });
  }
}
for (const x of itYearPages) {
  const fr = yearPages.find((p) => p.ci === x.ci && p.c === x.c && p.y === x.y);
  if (fr) setAlt({ fr: fr.url, it: x.url });
}
const yearChips = (ci, c) => yearPages.filter((x) => x.ci === ci && x.c === c).map((x) => ({ url: x.url, label: `${esc(c.name)} ${x.y}` }));
const itYearChips = (ci, c) => itYearPages.filter((x) => x.ci === ci && x.c === c).map((x) => ({ url: x.url, label: `${esc(UI.it.cats[c.slug])} ${x.y}` }));
// Salles × année (« Concerts à l'Accor Arena en 2027 »), tournées de l'année, concerts dans les stades, festivals d'été.
const VY_MIN = 8;
const VY_CATS = ['concerts', 'festivals', 'sport'];
const venueYearPages = [];
const itVenueYears = [];
{
  const byV = new Map();
  for (const e of upcoming) {
    if (e.demo || e.tbc) continue;
    const v = venueOf(e);
    if (!v) continue;
    if (!byV.has(v.slug)) byV.set(v.slug, { v, city: e.city, citySlug: e.citySlug, list: [] });
    byV.get(v.slug).list.push(e);
  }
  for (const y of YEARS) {
    for (const [slug, x] of byV) {
      const inY = yearStarting(x.list, y);
      if (inY.filter((e) => VY_CATS.includes(e.category)).length >= VY_MIN) venueYearPages.push({ slug, name: x.v.name, city: x.city, citySlug: x.citySlug, y, list: inY, url: `/lieu/${slug}/${y}/` });
      const itY = inY.filter(IT_ONLY);
      if (intlVenuesIT.has(slug) && itY.filter((e) => VY_CATS.includes(e.category)).length >= VY_MIN) itVenueYears.push({ slug, name: x.v.name, city: x.city, citySlug: x.citySlug, y, list: itY, url: `/it/luogo/${slug}/${y}/` });
    }
  }
  for (const x of itVenueYears) { const fr = venueYearPages.find((p) => p.slug === x.slug && p.y === x.y); if (fr) setAlt({ fr: fr.url, it: x.url }); }
}
// Titre d'une page « salle × année » : unique (ville ajoutée quand deux salles portent le même nom, « Teatro Verdi »)
// et différent entre français et italien même pour un nom très long (sinon Google voit deux pages au même titre).
function vyTitle(x, lang) {
  const IT = lang === 'it';
  const same = (IT ? itVenueYears : venueYearPages).filter((o) => o.y === x.y && o.name === x.name).length > 1;
  const base = same ? `${x.name} (${IT ? cityName({ slug: x.citySlug, name: x.city }, 'it') : x.city})` : x.name;
  const tails = IT ? [': concerti, calendario e biglietti', ': programma e biglietti', ': biglietti'] : [' : concerts, programme et billets', ' : programme et billets', ' : billets'];
  for (const t of tails) { const c = pageTitle(`${base} ${x.y}${t}`); if (c.length <= 65) return c; }
  const t = `${x.y}${tails[tails.length - 1]}`;
  return `${clipText(base, 64 - t.length)} ${t}`;
}
// Tournées : artistes avec au moins deux dates dans l'année (concerts, spectacles, festivals).
const TOUR_CATS = ['concerts', 'spectacles', 'festivals'];
const toursOfYear = (list, y, keep) => {
  const m = new Map();
  for (const e of yearStarting(list, y)) {
    if (e.demo || !TOUR_CATS.includes(e.category)) continue;
    for (const n of performersOf(e).slice(0, 1)) { if (!keep(n)) continue; if (!m.has(n)) m.set(n, []); m.get(n).push(e); }
  }
  return [...m].filter(([, l]) => l.length >= 2).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
};
const tourPages = [];
for (const y of YEARS) {
  const fr = toursOfYear(upcoming, y, () => true);
  const it = toursOfYear(itEventsIT, y, (n) => intlArtistsIT.has(n) && !TEAMS_IT.has(n));
  const pf = fr.length >= 10 && { y, list: fr, url: `/tournees-${y}/` };
  const pi = it.length >= 10 && { y, list: it, url: `/it/tour-${y}/`, it: true };
  if (pf) tourPages.push(pf);
  if (pi) tourPages.push(pi);
  if (pf && pi) setAlt({ fr: pf.url, it: pi.url });
}
// Concerts dans les stades (et grands espaces : ippodromi, Circo Massimo, Campovolo…).
const STADIUM_RE = /\b(stade|stadium|stadio|estadio|ippodromo|hippodrome|circo massimo|campovolo|visarno|parc des princes|v[ée]lodrome|matmut atlantique|allianz riviera|la beaujoire|decathlon arena)\b/i;
const stadiumPages = [];
for (const y of YEARS) {
  const isSt = (e) => e.category === 'concerts' && STADIUM_RE.test(e.venue || '');
  const fr = yearStarting(upcoming.filter((e) => isSt(e) && !e.demo), y).sort((a, b) => a.startDate - b.startDate);
  const it = fr.filter(IT_ONLY);
  const pf = fr.length >= 6 && { y, list: [...fr].sort((a, b) => (a.countryCode !== 'FR') - (b.countryCode !== 'FR')), url: `/concerts-stades-${y}/` };
  const pi = it.length >= 6 && { y, list: it, url: `/it/concerti-stadi-${y}/`, it: true };
  if (pf) stadiumPages.push(pf);
  if (pi) stadiumPages.push(pi);
  if (pf && pi) setAlt({ fr: pf.url, it: pi.url });
}
// Festivals d'été (1er juin – 15 septembre).
const summerFestPages = [];
for (const y of YEARS) {
  const isF = (e) => !e.demo && (e.category === 'festivals' || (e.category === 'concerts' && /festival/i.test(e.title)));
  const fr = upcoming.filter((e) => isF(e) && !e.tbc && startDay(e) >= `${y}-06-01` && startDay(e) <= `${y}-09-15`).sort((a, b) => a.startDate - b.startDate);
  const it = fr.filter(IT_ONLY);
  const pf = fr.length >= 6 && { y, list: [...fr].sort((a, b) => (a.countryCode !== 'FR') - (b.countryCode !== 'FR')), url: `/festivals-ete-${y}/` };
  const pi = it.length >= 6 && { y, list: it, url: `/it/festival-estate-${y}/`, it: true };
  if (pf) summerFestPages.push(pf);
  if (pi) summerFestPages.push(pi);
  if (pf && pi) setAlt({ fr: pf.url, it: pi.url });
}
// Liens « année » nationaux complémentaires sur les pages catégorie.
const specialChips = (c, it) => [
  ...(['concerts', 'spectacles'].includes(c.slug) ? tourPages.filter((p) => !!p.it === it).map((p) => ({ url: p.url, label: it ? `🎤 Tour ${p.y}` : `🎤 Tournées ${p.y}` })) : []),
  ...(c.slug === 'concerts' ? stadiumPages.filter((p) => !!p.it === it).map((p) => ({ url: p.url, label: it ? `🏟️ Concerti negli stadi ${p.y}` : `🏟️ Concerts dans les stades ${p.y}` })) : []),
  ...(['festivals', 'concerts'].includes(c.slug) ? summerFestPages.filter((p) => !!p.it === it).map((p) => ({ url: p.url, label: it ? `☀️ Festival estate ${p.y}` : `☀️ Festivals été ${p.y}` })) : []),
];
// Liens « Quand ? » affichés sur l'accueil et les pages ville.
function datesNav(ci) {
  const items = ci
    ? [...(dayCities.includes(ci) ? [{ url: `/ville/${ci.slug}/ce-soir/`, label: `🌙 Ce soir` }, { url: `/ville/${ci.slug}/demain/`, label: 'Demain' }] : []),
      ...(wkCities.includes(ci) ? [{ url: `/ville/${ci.slug}/ce-week-end/`, label: `📅 Ce week-end à ${esc(ci.name)}` }] : []),
      ...(freeOf(upcoming.filter((e) => e.citySlug === ci.slug)).length >= 3 ? [{ url: `/ville/${ci.slug}/gratuit/`, label: `🎁 Gratuit à ${esc(ci.name)}` }] : []),
      ...(famOK(ci) ? [{ url: `/ville/${ci.slug}/en-famille/`, label: '👨‍👩‍👧 Avec des enfants' }] : []),
      ...(cheapOK(ci) ? [{ url: `/ville/${ci.slug}/petits-prix/`, label: '💶 Petits prix' }] : []),
      ...(upcoming.some((e) => e.citySlug === ci.slug && e.lat) ? [{ url: `/carte/?ville=${ci.slug}`, label: `🗺️ Carte de ${esc(ci.name)}` }] : []),
      ...frGuidesOf(ci).map((g) => ({ url: GUIDE_CITY_URL(g, ci), label: `✨ ${esc(g.name)} à ${esc(ci.name)}` })),
      ...cityMonths(ci.slug).map((m) => ({ url: `/ville/${ci.slug}/${m.slug}/`, label: `${esc(ci.name)} en ${esc(m.label)}` }))]
    : [{ url: '/ce-soir/', label: '🌙 Ce soir' }, { url: '/demain/', label: 'Demain' }, { url: '/ce-week-end/', label: '📅 Ce week-end' }, { url: '/gratuit/', label: '🎁 Gratuit' }, ...(famOK(null) ? [{ url: '/en-famille/', label: '👨‍👩‍👧 En famille' }] : []), ...(cheapOK(null) ? [{ url: '/petits-prix/', label: '💶 Petits prix' }] : []), { url: '/carte/', label: '🗺️ Carte' }, ...guides.slice(0, 3).map((g) => ({ url: g.url, label: `✨ ${esc(g.name)}` })), ...tourPages.filter((p) => !p.it).map((p) => ({ url: p.url, label: `🎤 Tournées ${p.y}` })), ...monthPages.map((m) => ({ url: `/agenda/${m.slug}/`, label: esc(m.label) }))];
  return items.length ? chips(items) : '';
}

// ---------- Éléments de l'accueil ----------
// Bonjour dans la langue des villes de l'agenda (affiché au hasard dans le bandeau d'accueil).
const GREETINGS = [
  ['Bonjour', 'en français · Paris'], ['Ciao', 'bonjour en italien · Rome'], ['Hola', 'bonjour en espagnol · Madrid'],
  ['Hello', 'bonjour en anglais · Londres'], ['Hallo', 'bonjour en allemand · Berlin'], ['Olá', 'bonjour en portugais · Lisbonne'],
  ['Hoi', 'bonjour en néerlandais · Amsterdam'], ['Servus', 'bonjour à Vienne · Autriche'], ['Hey', 'bonjour à New York · États-Unis'],
];
const GREETINGS_IT = [
  ['Ciao', 'in italiano · Roma'], ['Bonjour', 'ciao in francese · Parigi'], ['Hola', 'ciao in spagnolo · Madrid'],
  ['Hello', 'ciao in inglese · Londra'], ['Hallo', 'ciao in tedesco · Berlino'], ['Olá', 'ciao in portoghese · Lisbona'],
  ['Hoi', 'ciao in olandese · Amsterdam'], ['Servus', 'ciao a Vienna · Austria'], ['Hey', 'ciao a New York · Stati Uniti'],
];
const GREETINGS_EN = [
  ['Hello', 'in English · London'], ['Bonjour', 'hello in French · Paris'], ['Ciao', 'hello in Italian · Rome'],
  ['Hola', 'hello in Spanish · Madrid'], ['Hallo', 'hello in German · Berlin'], ['Olá', 'hello in Portuguese · Lisbon'],
  ['Hoi', 'hello in Dutch · Amsterdam'], ['Servus', 'hello in Vienna · Austria'], ['Hey', 'hello in New York · United States'],
];
const cutText = (t, max) => (t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')}…`);
// L'événement du jour : choisi parmi les prochains événements illustrés, différent chaque jour.
const dayPick = (() => {
  const pool = upcoming.filter((e) => e.image && !e.demo && e.description && ['FR', 'BE', 'CH', 'LU', 'MC'].includes(e.countryCode)).slice(0, 60);
  if (!pool.length) return upcoming[0] || null;
  const n = Math.floor(Date.parse(`${parisDay}T00:00:00Z`) / 864e5);
  return pool[(n * 7) % pool.length];
})();
// Bandeau d'annonce en haut des pages (il revient chaque semaine avec le nouveau week-end).
const announce = (() => {
  const n = weekendOf(upcoming).length;
  return n ? { key: wkFri, url: '/ce-week-end/', text: `que faire ce week-end&nbsp;? ${n} sorties ${esc(wkRange.replace(/ \d{4}$/, ''))}` } : null;
})();
// Module « Vols / Hôtels » (recherche sur escale.live, site partenaire).
const HOTEL_T = {
  fr: { title: (v) => `Dormir près de ${v}`, text: (d) => `Comparez les hôtels autour du lieu${d ? `, dès le ${d}` : ''}&nbsp;: prix en direct sur une carte, pour rentrer à pied ou en quelques minutes après l'événement. Les dates se modifient en un clic.`, cityTitle: (c) => `Où dormir à ${c}&nbsp;?`, cityText: (c) => `Comparez les hôtels de ${c} par quartier, avec les prix en direct, pour loger au plus près des salles et des lieux d'événements.`, kick: 'Venir et dormir sur place', kick2: 'Dormir sur place', see: (n) => `Voir les hôtels sur ${n}`, plane: 'Venir en avion', fly: 'Chercher un vol', note: 'Liens partenaires : ils peuvent nous valoir une commission, sans surcoût pour vous.', loc: 'fr-FR' },
  it: { title: (v) => `Dormire vicino a ${v}`, text: (d) => `Confronta gli hotel intorno al luogo${d ? `, dal ${d}` : ''}: prezzi in tempo reale su una mappa, per tornare a piedi o in pochi minuti dopo l'evento. Le date si cambiano con un clic.`, cityTitle: (c) => `Dove dormire a ${c}?`, cityText: (c) => `Confronta gli hotel di ${c} per quartiere, con i prezzi in tempo reale, per alloggiare vicino ai locali e ai luoghi degli eventi.`, kick: 'Arrivare e dormire sul posto', kick2: 'Dormire sul posto', see: (n) => `Vedi gli hotel su ${n}`, plane: 'Arrivare in aereo', fly: 'Cerca un volo', note: 'Link partner: possono farci guadagnare una commissione, senza costi aggiuntivi per te.', loc: 'it-IT' },
  en: { title: (v) => `Stay near ${v}`, text: (d) => `Compare hotels around the venue${d ? ` from ${d}` : ''}: live prices on a map, so you can walk back or be home in minutes after the show. Dates change in one click.`, cityTitle: (c) => `Where to stay in ${c}?`, cityText: (c) => `Compare hotels in ${c} by neighbourhood, with live prices, to stay close to the venues.`, kick: 'Getting there and staying', kick2: 'Where to stay', see: (n) => `See hotels on ${n}`, plane: 'Flying in', fly: 'Search flights', note: 'Partner links: we may earn a commission, at no extra cost to you.', loc: 'en-GB' },
};
const FLIGHT_T = {
  fr: { pick: 'Choisissez votre ville de départ et vos dates : prix en direct', auto: (d) => `Votre ville de départ est trouvée automatiquement${d ? ', aux dates de l\'événement' : ''} ; dates et villes modifiables, prix en direct` },
  it: { pick: 'Scegli città di partenza e date: prezzi in tempo reale', auto: (d) => `La città di partenza viene trovata automaticamente${d ? ', alle date dell\'evento' : ''}; date e città modificabili, prezzi in tempo reale` },
  en: { pick: 'Choose your departure city and dates: live prices', auto: (d) => `Your departure airport is found automatically${d ? ', on the event dates' : ''}; dates and cities can be changed, live prices` },
};
const BOOK_T = {
  fr: { eyebrow: 'Réserver', h: (n) => n ? `à ${n}` : 'près de l\'événement', vols: 'Vols', hotels: 'Hôtels', dep: 'Départ', depPh: 'Ville ou aéroport de départ', to: 'Destination', toPh: 'Où allez-vous ?', go: 'Aller', ret: 'Retour', seeF: 'Voir les vols', where: 'Ville ou salle', arr: 'Arrivée', out: 'Départ', seeH: 'Voir les hôtels', title: 'Venir et dormir', note: (a) => `Recherche sur ${a}, notre comparateur partenaire&nbsp;: prix en direct, sans surcoût. Tapez une ville ou un aéroport, partout dans le monde.`, home: 'Londres', homeCity: 'Paris' },
  it: { eyebrow: 'Prenota', h: (n) => n ? `${/^[aeiouAEIOU]/.test(n) ? 'ad' : 'a'} ${n}` : 'vicino all\'evento', vols: 'Voli', hotels: 'Hotel', dep: 'Partenza', depPh: 'Città o aeroporto di partenza', to: 'Destinazione', toPh: 'Dove vai?', go: 'Andata', ret: 'Ritorno', seeF: 'Vedi i voli', where: 'Città o locale', arr: 'Arrivo', out: 'Partenza', seeH: 'Vedi gli hotel', title: 'Arrivare e dormire', note: (a) => `Ricerca su ${a}, il nostro comparatore partner: prezzi in tempo reale, senza costi aggiuntivi. Digita una città o un aeroporto, ovunque nel mondo.`, home: 'Londra', homeCity: 'Milano' },
  en: { eyebrow: 'Book', h: (n) => n ? `in ${n}` : 'near the event', vols: 'Flights', hotels: 'Hotels', dep: 'From', depPh: 'Departure city or airport', to: 'To', toPh: 'Where to?', go: 'Depart', ret: 'Return', seeF: 'Search flights', where: 'City or venue', arr: 'Check-in', out: 'Check-out', seeH: 'Search hotels', title: 'Getting there and staying', note: (a) => `Search on ${a}, our partner comparison site: live prices, no extra fees. Type any city or airport worldwide.`, home: 'London', homeCity: 'London' },
};
function bookingModule(ci, lang = 'fr') {
  const B = BOOK_T[lang] || BOOK_T.fr;
  const f = config.flights;
  const h = config.hotels;
  if (!f || !h) return '';
  const extra = { paris: 'PAR', lyon: 'LYS', marseille: 'MRS', bruxelles: 'BRU' };
  const toCode = ci ? f.iata[ci.slug] || extra[ci.slug] : 'LON';
  const toName = ci ? ci.name : B.home;
  const fromCode = lang === 'fr' ? (toCode === 'PAR' ? '' : 'PAR') : '';
  const fromName = fromCode ? 'Paris' : '';
  const d1 = addDays(parisDay, 21);
  const d2 = addDays(parisDay, 24);
  const place = (name, label, code, text, ph) => `<label class="ac">${label}<input type="text" name="${name}-q" value="${esc(text ? `${text}${code ? ` (${code})` : ''}` : '')}" placeholder="${ph}" autocomplete="off" required role="combobox" aria-autocomplete="list" aria-expanded="false"><input type="hidden" name="${name}" value="${code}"><ul class="ac-list" role="listbox" hidden></ul></label>`;
  return `<section class="book" id="reserver">
  <div class="book-in">
    <p class="eyebrow">${B.eyebrow}</p>
    <h2>${B.title} <em>${esc(B.h(ci && ci.name))}</em></h2>
    <div class="book-tabs" role="tablist">
      <button type="button" role="tab" aria-selected="true" data-tab="vols">✈️ ${B.vols}</button>
      <button type="button" role="tab" aria-selected="false" data-tab="hotels">🛏️ ${B.hotels}</button>
    </div>
    <form class="book-form" data-pane="vols" data-site="${esc(h.site)}" data-search="${esc(f.search)}" target="_blank">
      ${place('from', B.dep, fromCode, fromName, B.depPh)}
      ${place('to', B.to, toCode || '', toCode ? toName : '', B.toPh)}
      <label>${B.go}<input type="date" name="dep" value="${d1}" min="${parisDay}" required></label>
      <label>${B.ret}<input type="date" name="ret" value="${d2}" min="${parisDay}"></label>
      <button class="btn" type="submit">${B.seeF}</button>
    </form>
    <form class="book-form" data-pane="hotels" data-lang="${lang}" data-site="${esc(h.site)}" data-search="${esc(h.search)}" target="_blank" hidden>
      <label class="wide">${B.where}<input type="text" name="ville" value="${esc(ci ? ci.name : B.homeCity)}" required></label>
      <label>${B.arr}<input type="date" name="arrivee" value="${d1}" min="${parisDay}" required></label>
      <label>${B.out}<input type="date" name="depart" value="${d2}" min="${parisDay}" required></label>
      <button class="btn" type="submit">${B.seeH}</button>
    </form>
    <p class="book-note">${B.note(`<a href="${esc(h.site)}/" target="_blank" rel="noopener">${esc(h.name)}</a>`)}</p>
  </div>
</section>`;
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(path.join(DIST, 'assets'), { recursive: true });
fs.cpSync(path.join(ROOT, 'src'), path.join(DIST, 'assets'), { recursive: true });

// ---------- Données de l'accueil ----------
const homeImg = (list) => list.filter((e) => e.image && !e.demo);
// only : un pays ('IT') ou une liste de pays.
const inOnly = (e, only) => !only || (Array.isArray(only) ? only.includes(e.countryCode) : e.countryCode === only);
// À l'affiche : les 30 prochains jours, en alternant les villes pour varier.
const picksOf = (cc) => {
  const soon = homeImg(upcoming).filter((e) => !e.tbc && e.startDate - NOW < 30 * 864e5 && inOnly(e, cc));
  const byCity = new Map();
  soon.forEach((e) => { if (!byCity.has(e.citySlug)) byCity.set(e.citySlug, []); byCity.get(e.citySlug).push(e); });
  const out = [];
  // Jamais deux fois la même image.
  for (let i = 0; out.length < 14 && i < 40; i++) for (const l of byCity.values()) if (l[i] && out.length < 14 && !out.some((e) => e.image === l[i].image)) out.push(l[i]);
  return out;
};
const homePicks = picksOf('');
const homeBig = homeImg(upcoming).filter((e) => !e.source && !homePicks.includes(e)).slice(0, 8);
const homeReel = homeImg(upcoming).filter((e) => !e.source).slice(0, 14);
// Accueil français : seulement la France et les pays francophones voisins (pas l'Italie, qui a son accueil).
const FR_HOME_CC = ['FR', 'BE', 'CH', 'LU', 'MC'];
const homePicksFr = picksOf(FR_HOME_CC);
// Une image n'apparaît qu'une fois par bloc.
const uniqImg = (list) => { const s = new Set(); return list.filter((e) => !s.has(e.image) && s.add(e.image)); };

// « Billets en vente » (accueil) : grandes tournées et concerts des billetteries partenaires (Fnac Spectacles, TicketOne).
const tixPool = upcoming.filter((e) => !e.demo && fnacUrl(e) && e.image && ['concerts', 'spectacles', 'festivals', 'sport'].includes(e.category));
// Tournées : artistes qui ont le plus de dates en vente (au moins 3), avec une photo.
// only : pays retenu (accueil italien : Italie seulement).
const toursOf = (prefer, only, keep = () => true, pool = tixPool) => {
  const m = new Map();
  for (const e of pool.filter((x) => inOnly(x, only) && keep(x))) for (const n of performersOf(e).slice(0, 1)) {
    if (/^(divers|various|artistes? divers)/i.test(n) || n.length < 2) continue;
    if (!m.has(n)) m.set(n, []);
    m.get(n).push(e);
  }
  // Les vraies tournées d'abord : sans hommages ni groupes de reprises, classées par villes × prix médian (les têtes d'affiche coûtent plus cher).
  const med = (l) => { const v = l.filter((e) => e.price > 0).map((e) => e.price).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 20; };
  return [...m].filter(([n, l]) => l.length >= 3 && !/tribute|tributo|omaggio|hommage|reload|cover|a night of|una notte per|celebrat|plays the music|the music of|legacy|experience\b|abba ?dream|dreams? of/i.test(`${n} ${l[0].title} ${l[0].genre || ''}`))
    .map(([name, l]) => ({ name, list: l, n: l.length, local: prefer ? l.filter((e) => e.countryCode === prefer).length : 0, img: (l.find((e) => !e.source) || l[0]).image, min: Math.min(...l.filter((e) => e.price >= med(l) * 0.35).map((e) => e.price)), cities: uniq(l.map((e) => e.citySlug)).length }))
    .sort((a, b) => (b.local > 0) - (a.local > 0) || b.cities * med(b.list) - a.cities * med(a.list))
    .slice(0, 8);
};
// Concerts en vente dans les 60 prochains jours, en alternant les villes.
const tixRailOf = (prefer, only) => {
  const soon = tixPool.filter((e) => inOnly(e, only) && !e.tbc && e.category === 'concerts' && e.startDate - NOW < 60 * 864e5)
    .sort((a, b) => (prefer ? (b.countryCode === prefer) - (a.countryCode === prefer) : 0) || a.startDate - b.startDate);
  const byCity = new Map();
  soon.forEach((e) => { if (!byCity.has(e.citySlug)) byCity.set(e.citySlug, []); byCity.get(e.citySlug).push(e); });
  const out = [];
  for (let i = 0; out.length < 14 && i < 30; i++) for (const l of byCity.values()) if (l[i] && out.length < 14) out.push(l[i]);
  return out;
};
// Top 10 Allonsy : les grands rendez-vous à venir, classés sur des critères mesurables (taille de la salle, nombre de dates
// de la tournée, prix des billets, grands événements suivis à la main). Pas de chiffres de ventes : on ne parle pas de « plus vendus ».
const BIG_HALL = /\b(stade|stadio|stadium|estadio|arena|ar[eè]ne|dome|palazzo dello sport|palasport|pala[a-z]+|z[eé]nith|accor|d[eé]fense|olimpico|san siro|meazza|v[eé]lodrome|parc des princes|ippodromo|autodromo|forum|o2|uber|ziggo|movistar|madison square)\b/i;
const NOT_TOP = /tribute|tributo|omaggio|hommage|reload|cover|a night of|una notte per|celebrat|plays the music|the music of|legacy|experience\b|immersion|candlelight|dream|show case/i;
// Week-ends concert en Italie (pages /week-end-concert/, liées depuis les fiches) : grands concerts en stade ou aréna.
const WEEKEND = [];
{
  const f = config.flights;
  const cand = upcoming.filter((e) => !e.demo && !e.tbc && e.countryCode === 'IT' && ['concerts', 'festivals'].includes(e.category)
    && BIG_HALL.test(e.venue || '') && !/teatr|th[ée][âa]tre|auditorium/i.test(e.venue || '') && performersOf(e).length && (fnacUrl(e) || e.ticketUrl) && e.startDate - NOW > 7 * 864e5
    && !NOT_TOP.test(`${e.title} ${performersOf(e)[0]}`) && f && f.iata[e.citySlug]);
  const dates = cand.reduce((m, e) => m.set(performersOf(e)[0], (m.get(performersOf(e)[0]) || 0) + 1), new Map());
  const score = (e) => (/\b(stadio|san siro|meazza|olimpico|ippodromo|autodromo|circo massimo)\b/i.test(e.venue) ? 6 : 0) + (e.image ? 2 : 0) + (!e.source ? 3 : 0) + Math.min(3, (dates.get(performersOf(e)[0]) || 1) / 2) + Math.min(3, (e.price || 0) / 30);
  const seen = new Set();
  for (const e of cand.sort((a, b) => score(b) - score(a))) {
    const k = `${slugify(performersOf(e)[0])}|${e.citySlug}`;
    if (seen.has(k)) continue;
    seen.add(k); WEEKEND.push(e);
    if (WEEKEND.length >= 40) break;
  }
}
const WEEKEND_SET = new Set(WEEKEND.map((e) => e.slug));
// Événements prioritaires pour Google (sitemap, liens depuis l'accueil et les pages ville) : grands événements à venir
// (stades, arénas, festivals, matchs, grandes tournées, fiches de la rédaction) ou expositions qui durent.
// Grande tournée : un même artiste dans au moins trois villes (une pièce jouée tous les soirs au même endroit ne compte pas).
const TOUR_N = (() => {
  const c = new Map();
  for (const e of upcoming) for (const n of performersOf(e)) { if (!c.has(n)) c.set(n, new Set()); c.get(n).add(e.citySlug); }
  return new Map([...c].map(([n, x]) => [n, x.size]));
})();
const DAY_MS = 864e5;
const bigEv = (e) => !e.source || BIG_HALL.test(e.venue || '') || ['festivals', 'sport'].includes(e.category) || WEEKEND_SET.has(e.slug)
  || (!NOT_TOP.test(`${e.title} ${performersOf(e)[0] || ''}`) && performersOf(e).some((n) => (TOUR_N.get(n) || 0) >= 3));
const keepEv = (e) => !e.past && !e.tbc && (bigEv(e) ? (e.until || e.startDate) - NOW > 2 * DAY_MS || !e.source
  : e.category === 'expositions' && e.endDate && e.endDate - NOW > 21 * DAY_MS);
const PRIO = upcoming.filter((e) => !e.demo && bigEv(e) && keepEv(e) && e.startDate >= NOW).sort((a, b) => a.startDate - b.startDate);
// Accueil : les vrais grands rendez-vous (grandes salles, grandes tournées, sélection de la rédaction), une date par artiste.
const STAR_HALL = /\b(z[eé]nith|arena|ar[eè]nes?|stade|stadium|accor|la d[eé]fense|dome|olympia|parc des princes|v[eé]lodrome|ldlc|u arena|halle tony garnier|palais des sports|palais nikaïa)\b/i;
const HOME_PRIO_FR = (() => {
  const seen = new Set();
  return PRIO.filter((e) => FR_HOME_CC.includes(e.countryCode) && e.category !== 'sport' && ['concerts', 'festivals', 'spectacles'].includes(e.category)
    && !NOT_TOP.test(`${e.title} ${performersOf(e)[0] || ''}`) && !/one night of|so floyd|k-?pop forever|ciné-concert|cine-concert/i.test(e.title)
    && (!e.source || WEEKEND_SET.has(e.slug) || STAR_HALL.test(e.venue || '') || (e.category === 'concerts' && performersOf(e).some((n) => (TOUR_N.get(n) || 0) >= 5))))
    .filter((e) => { const k = [slugify(performersOf(e)[0] || e.title), slugify(e.title.split(' — ')[0]), slugify(e.title.split(/ [—–-] | : /)[0])]; if (k.some((x) => seen.has(x))) return false; k.forEach((x) => seen.add(x)); return true; });
})();
// Liste compacte de liens (légère) vers les grands événements.
const prioList = (list, title, foot = '') => (list.length >= 3 ? `<section class="prio"><h2>${title}</h2>
  <ul class="prio-l">${list.map((e) => `<li><a href="${e.url}">${esc(e.title)}</a> <small>${esc(e.city)} · ${esc(fmtDate(e, DAY))}</small></li>`).join('')}</ul>${foot}
</section>` : '');
const top10Of = (countries) => {
  const pool = upcoming.filter((e) => !e.demo && !e.tbc && !e.past && e.image && (!countries || countries.includes(e.countryCode))
    && ['concerts', 'spectacles', 'festivals'].includes(e.category) && (fnacUrl(e) || !e.source)
    && e.startDate - NOW < 240 * 864e5 && !NOT_TOP.test(`${e.title} ${performersOf(e)[0] || ''}`));
  const dates = new Map();
  for (const e of pool) { const n = performersOf(e)[0]; if (n) dates.set(n, (dates.get(n) || 0) + 1); }
  const score = (e) => (BIG_HALL.test(e.venue || '') ? 5 : 0) + (/\b(stade|stadio|stadium|estadio|san siro|olimpico|meazza|v[eé]lodrome|parc des princes|ippodromo)\b/i.test(e.venue || '') ? 3 : 0)
    + Math.min(4, (dates.get(performersOf(e)[0]) || 1) / 3) + Math.min(4, (e.price || 0) / 25) + (!e.source ? 3 : 0) + (performersOf(e).length ? 1 : 0)
    - Math.max(0, (e.startDate - NOW) / (60 * 864e5) - 1);
  const seen = new Set();
  const out = [];
  for (const e of pool.sort((x, y) => score(y) - score(x))) {
    const k = slugify(performersOf(e)[0] || e.title.split(/ [—–-] | : /)[0]);
    if (seen.has(k) || out.some((x) => x.image === e.image) || out.filter((x) => x.citySlug === e.citySlug).length >= 4) continue;
    seen.add(k); out.push(e);
    if (out.length === 10) break;
  }
  return out.length >= 5 ? out : [];
};
// Nom court à l'affichage : « Stray Kids World Tour [ Run It Paris ] » → « Stray Kids », « Céline Dion Paris 2027 » → « Céline Dion ».
const shortName = (n) => n.replace(/\s+(- (stadi|tour|live|world)\b|world tour|paris 20\d\d|20\d\d$).*$/i, '').trim() || n;
const starName = (e) => shortName(performersOf(e)[0] || e.title.split(' — ')[0]);
const top10Html = (list, o) => (list.length ? `<section class="rub top10" id="top10" aria-labelledby="top10-h">
  <header class="rh"><span class="rh-n" aria-hidden="true">🏆</span><div><p class="eyebrow">${o.eyebrow}</p><h2 id="top10-h">${o.title}</h2></div></header>
  <ol class="t10-row">${list.map((e, i) => `<li class="t10"><a href="${o.url(e)}"><span class="t10-n" aria-hidden="true">${i + 1}</span><span class="t10-img"><img src="${esc(e.image)}" alt="${esc(e.title)}" width="300" height="300" loading="lazy" decoding="async"></span><span class="t10-t"><strong>${esc(starName(e))}</strong><small>${esc(o.city(e))} · ${esc(o.date(e))}</small>${fnacUrl(e) ? '' : `<b>${o.btn}</b>`}</span></a>${fnacUrl(e) ? `<a class="btn btn-fnac btn-small t10-buy" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored" aria-label="${esc(`${o.btn} : ${starName(e)}`)}">🎟️ ${o.btn}${e.price > 0 ? ` · ${o.from[0]} ${esc(NF(o.from[1], { style: 'currency', currency: e.currency || 'EUR', maximumFractionDigits: Number.isInteger(e.price) ? 0 : 2 }).format(e.price))}` : ''}</a>` : ''}</li>`).join('')}</ol>
  <p class="muted t10-note">${o.note} ${o.from[2]}</p>
</section>` : '');
// Accueil français : France, Belgique, Suisse, Luxembourg et Monaco seulement (l'Italie a son propre accueil).
const FR_HOME = ['FR', 'BE', 'CH', 'LU', 'MC'];
const REPRISE = /story of|^(forever|i gotta feeling|so floyd|covertramp|goldmen|robot rock|star academy)|one night of|\bvoix pour\b|g[eé]n[eé]ration|l[eé]gende|abba|the u2|de michel [aà]|nouvel an|orchestre|vivaldi|mozart|beethoven|sandwich|candlelight|gospel/i;
// Top 10 français : la taille réelle de la salle d'abord (stade, Paris La Défense Arena, Accor Arena, LDLC Arena), puis le nombre
// de villes de la tournée, le prix des billets et les séries de plusieurs soirs. Les tournées dont le catalogue ne donne pas
// le jour exact comptent aussi : le lien mène alors à la page de l'artiste.
const hallSize = (v = '') => (/th[ée][âa]tre|teatro|parcheggio/i.test(v) ? 0
  : /stade|stadio|stadium|v[eé]lodrome|parc des princes|san siro|meazza|ippodromo|circo massimo|campovolo/i.test(v) ? 9 : /plenitude|la d[eé]fense arena|u arena/i.test(v) ? 7.5
  : /\baccor\b|unipol|palazzo dello sport|inalpi|arena di verona|modigliani|mediolanum/i.test(v) ? 5.5 : /\bldlc\b|ing arena|forest national|mandela forum|choruslife/i.test(v) ? 4.5
  : /\barena\b|z[eé]nith|dome de paris|d[oô]me de paris|halle tony|\bpala(?!zz|cong|cult|mostre)[a-z]+/i.test(v) ? 2.5 : 0);
// withTour : accepter les tournées sans jour exact (seulement si la page d'artiste existe dans la langue).
const top10Big = (cc, withTour) => {
  const key = (e) => slugify(performersOf(e)[0] || e.title.split(/ [—–-] | : /)[0]);
  const pool = events.filter((e) => !e.past && !e.stale && !e.demo && e.image && (!cc || cc.includes(e.countryCode)) && ['concerts', 'spectacles', 'festivals'].includes(e.category)
    && (fnacUrl(e) || !e.source) && (!e.tbc || (withTour && performersOf(e).length)) && e.startDate - NOW < 270 * 864e5
    && !NOT_TOP.test(`${e.title} ${performersOf(e)[0] || ''}`) && !REPRISE.test(performersOf(e)[0] || e.title) && !/k-?pop forever|pink floyd show/i.test(e.title));
  const towns = new Map();
  for (const e of pool) { const k = key(e); if (!towns.has(k)) towns.set(k, new Set()); towns.get(k).add(e.citySlug); }
  const nights = (e) => (Date.parse(e.tourEnd || (e.end || e.start).slice(0, 10)) - Date.parse(e.start.slice(0, 10))) / 864e5;
  const score = (e) => hallSize(e.venue) + Math.min(3, towns.get(key(e)).size / 6) + Math.min(4, (e.price || e.partnerPrice || 0) / 25)
    + (e.category === 'concerts' && towns.get(key(e)).size === 1 && nights(e) <= 31 ? Math.min(4, nights(e) / 5) : 0) + (!e.source ? 0.5 : 0) - (e.tbc ? 0.5 : 0);
  const out = [];
  const seen = new Set();
  for (const e of pool.filter((x) => hallSize(x.venue)).sort((a, b) => score(b) - score(a) || a.startDate - b.startDate)) {
    if (seen.has(key(e)) || out.some((x) => x.image === e.image)) continue;
    // Même artiste, même taille de salle : la fiche avec le jour exact plutôt que la page de la tournée.
    const exact = e.tbc && pool.find((x) => !x.tbc && key(x) === key(e) && hallSize(x.venue) >= hallSize(e.venue) && !out.some((y) => y.image === x.image));
    seen.add(key(e)); out.push(exact || e);
    if (out.length === 10) break;
  }
  return out.length >= 5 ? out : top10Of(cc);
};
const top10Fr = top10Big(FR_HOME, true);
// « Les plus attendus » : 12 artistes hors Top 10, classés comme lui (salle, tournée, prix des billets), puis montrés par date.
const attendusFr = (() => {
  const top = new Set(top10Fr.map((e) => slugify(performersOf(e)[0] || e.title.split(/ [—–-] | : /)[0])));
  const score = (e) => (STAR_HALL.test(e.venue || '') ? 5 : 0) + (/\b(stade|v[eé]lodrome|parc des princes|la d[eé]fense)\b/i.test(e.venue || '') ? 3 : 0) + (/\b(accor|ldlc|u arena|arena)\b/i.test(e.venue || '') ? 2 : 0)
    + Math.min(4, (TOUR_N.get(performersOf(e)[0]) || 1) / 3) + Math.min(4, (e.price || 0) / 25) + (!e.source ? 2 : 0) + (e.image ? 2 : 0) + (e.category === 'spectacles' ? -3 : 0);
  const imgs = new Set(top10Fr.map((e) => e.image));
  return HOME_PRIO_FR.filter((e) => performersOf(e).length && !top.has(slugify(performersOf(e)[0])))
    .sort((a, b) => score(b) - score(a) || a.startDate - b.startDate)
    .filter((e) => !e.image || (!imgs.has(e.image) && imgs.add(e.image)))
    .slice(0, 12).sort((a, b) => a.startDate - b.startDate);
})();
const shownFr = new Set([...top10Fr, ...attendusFr].flatMap((e) => [e.slug, e.image]).filter(Boolean));
const shownArt = new Set([...top10Fr, ...attendusFr].map((e) => slugify(performersOf(e)[0] || '')).filter(Boolean));
const homeBigFr = uniqImg(homeImg(upcoming).filter((e) => !e.source && FR_HOME_CC.includes(e.countryCode) && !homePicksFr.includes(e) && !shownFr.has(e.slug) && !shownFr.has(e.image))).slice(0, 8);
const homeReelFr = uniqImg([...homeImg(upcoming).filter((e) => !e.source && FR_HOME_CC.includes(e.countryCode)), ...top10Fr, ...attendusFr.filter((e) => e.image)]).slice(0, 14);
// Tournées françaises : aussi les dates « à confirmer » (elles sont listées sur la page de l'artiste), sans hommages ni spectacles de reprises.
const toursFr = toursOf('', FR_HOME, (e) => !shownArt.has(slugify(performersOf(e)[0] || '')) && !REPRISE.test(performersOf(e)[0] || ''),
  events.filter((e) => !e.past && !e.stale && !e.demo && e.category === 'concerts' && e.image && fnacUrl(e))).filter((t) => t.cities >= 4);
// Billets : les concerts des 90 prochains jours dans les grandes salles d'abord, une date par artiste.
const tixRailFr = (() => {
  const seen = new Set([...shownArt]);
  const l = tixPool.filter((e) => inOnly(e, FR_HOME) && !e.tbc && e.category === 'concerts' && STAR_HALL.test(e.venue || '') && e.startDate > NOW && e.startDate - NOW < 90 * 864e5 && !NOT_TOP.test(e.title))
    .sort((a, b) => a.startDate - b.startDate).filter((e) => { const k = slugify(performersOf(e)[0] || e.title.split(' — ')[0]); return !seen.has(k) && seen.add(k); }).slice(0, 14);
  return l.length >= 6 ? l : tixRailOf('', FR_HOME);
})();
const TA_LISTS = {};
// Nom court (« Céline Dion ») d'un artiste du catalogue (« Céline Dion Paris 2027 ») : ses dates comptent aussi pour les alertes du nom court.
const addShort = (all) => {
  for (const { name, events: evs } of Object.values(all)) {
    const n = shortName(name);
    if (slugify(n) === slugify(name)) continue;
    const cur = all[slugify(n)] || { name: n, events: [] };
    all[slugify(n)] = { name: cur.name, events: [...cur.events, ...evs.filter((e) => !cur.events.some((x) => x.u === e.u))] };
  }
};
// Artistes proposés dans « Alertes billets » : ceux du Top 10, des plus attendus et des grandes tournées.
const taOf = (evs, tours) => [...evs.filter((e) => performersOf(e)[0]).map((e) => ({ name: starName(e), img: e.image })), ...tours.map((t) => ({ name: shortName(t.name), img: t.img }))];
const taFr = taOf([...top10Fr, ...attendusFr], toursFr);
const attendusHtml = (list) => (list.length >= 4 ? `<section class="rub" id="attendus">
  ${rubric('🎤', 'Les plus attendus', 'Les concerts <em>à réserver tôt</em>', { url: '/concerts/', label: 'Tous les concerts' })}
  <div class="tours tours-sm">${list.map((e) => `<a class="tour cat-${e.category}" data-cc="${e.countryCode || ''}" href="${e.url}">${e.image ? `<img src="${esc(e.image)}" alt="" loading="lazy" decoding="async" width="400" height="500">` : `<span class="emoji" aria-hidden="true">${catBySlug[e.category].emoji}</span>`}<span class="tour-in"><strong>${esc(starName(e))}</strong><small>${esc(e.city)} · ${esc(fmtDate(e, { day: 'numeric', month: 'short', year: 'numeric' }))}</small></span></a>`).join('')}</div>
  <p class="more-links"><a href="/festival/">Tous les festivals →</a>${(() => { const w = homeCities.filter((c) => c.country === 'France' && wkCities.some((x) => x.slug === c.slug)).slice(0, 8); return w.length ? ` · 📅 Ce week-end à ${w.map((c) => `<a href="/ville/${c.slug}/ce-week-end/">${esc(c.name)}</a>`).join(' · ')}` : ''; })()}</p>
</section>` : '');
const ccMain = (l) => Object.entries(l.reduce((m, e) => ({ ...m, [e.countryCode]: (m[e.countryCode] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1])[0][0];
const toursHtml = (tours, o) => `<div class="tours">${tours.map((t) => `<a class="tour" data-cc="${ccMain(t.list)}" href="${o.url(t)}"><img src="${esc(t.img)}" alt="" loading="lazy" decoding="async" width="400" height="500"><span class="tour-in"><strong>${esc(t.name)}</strong><small>${o.dates(t)}</small></span></a>`).join('')}</div>`;
// Villes regroupées par pays (le plus fourni d'abord), avec le drapeau tiré du code pays.
const countryCodeOf = Object.fromEntries(events.map((e) => [e.country, e.countryCode]));
const flagOf = (cc) => (/^[A-Z]{2}$/.test(cc || '') ? String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '🌍');
const cityGroups = (list) => Object.values(list.reduce((m, c) => {
  (m[c.country] = m[c.country] || { country: c.country, flag: flagOf(countryCodeOf[c.country]), cities: [], n: 0 }).cities.push(c);
  m[c.country].n += c.n;
  return m;
}, {})).sort((a, b) => b.n - a.n);
const homeCities = cities.map((ci) => {
  const list = upcoming.filter((e) => e.citySlug === ci.slug && !e.demo);
  const pic = (PHOTOS.tiles || {})[ci.slug]; // vraie photo de la ville (Wikimedia Commons), sinon visuel neutre
  return { ...ci, n: list.length, pic, img: pic && `/assets/img/villes/${pic.file}` };
}).filter((c) => c.n).sort((x, y) => y.n - x.n);
// Grandes tuiles de l'accueil français : des villes françaises seulement, une image différente par tuile.
const tileCredits = (list, label) => {
  const l = list.filter((c) => c.pic);
  return l.length ? `<details class="tile-credit"><summary>${label}</summary><p>${l.map((c) => `<a href="${esc(c.pic.page)}" target="_blank" rel="noopener nofollow">${esc(c.name)}</a> : ${esc(c.pic.artist)}, ${esc(c.pic.license)}`).join(' · ')}</p></details>` : '';
};
// Chiffres de l'accueil français : seulement les pays de cet accueil (France, Belgique, Suisse, Luxembourg, Monaco),
// pas l'agenda italien, qui a son propre accueil.
const frHomeCount = upcoming.filter((e) => FR_HOME.includes(e.countryCode)).length;
const frHomeCities = new Set(upcoming.filter((e) => FR_HOME.includes(e.countryCode)).map((e) => e.citySlug)).size;
const homeTilesFr = homeCities.filter((c) => c.country === 'France').slice(0, 9);
// « Près de chez vous » : coordonnées de chaque ville (médiane des événements géolocalisés) et prochaines sorties.
const median = (xs) => { const v = [...xs].sort((x, y) => x - y); return v[Math.floor(v.length / 2)]; };
const nearEvents = new Map();
const nearData = cities.map((ci) => {
  const list = upcoming.filter((e) => e.citySlug === ci.slug && !e.demo);
  const geo = list.filter((e) => e.lat && e.lon);
  if (list.length < 3 || geo.length < 2) return null;
  const dated = list.filter((e) => !e.tbc);
  const soon = dated.filter((e) => e.startDate >= NOW && e.startDate - NOW < 21 * 864e5);
  const score = (e) => (e.image ? 2 : 0) + (['concerts', 'spectacles', 'sport', 'festivals'].includes(e.category) ? 2 : 0) + ((e.performers || []).length ? 1 : 0);
  const pick = [...(soon.length >= 4 ? soon : dated.length >= 4 ? dated : list)].sort((x, y) => score(y) - score(x) || x.startDate - y.startDate).slice(0, 4)
    .sort((x, y) => x.startDate - y.startDate);
  nearEvents.set(ci.slug, pick);
  return {
    s: ci.slug, n: ci.name, c: list.length, la: +median(geo.map((e) => e.lat)).toFixed(3), lo: +median(geo.map((e) => e.lon)).toFixed(3),
    w: weekendOf(list).length,
    e: pick.map((e) => ({ t: e.title, u: e.url, i: e.image || '', d: when(e), v: e.venue, k: catBySlug[e.category].emoji })),
  };
}).filter(Boolean);
// Volets par pays de l'accueil : 12 villes au plus par pays, le reste sur la page « Toutes les villes ».
const CG_CAP = 12;
const CG_SHOW = 6;
const ccId = (country) => (countryCodeOf[country] || 'xx').toLowerCase();
// o.first : pays présenté en tête et déjà ouvert.
const cgroupsHtml = (list, o) => `<div class="cgroups"${o.first ? ` data-first="${countryCodeOf[o.first] || ''}"` : ''}>${cityGroups(list).sort((a, b) => (b.country === o.first) - (a.country === o.first)).map((g, gi) => {
  const top = g.cities.slice(0, CG_CAP);
  const rest = g.cities.length - top.length;
  return `<details class="cgroup${gi >= CG_SHOW ? ' cg-extra' : ''}" data-cc="${countryCodeOf[g.country] || ''}"${g.country === o.first ? ' open' : ''}><summary><span class="cg-flag" aria-hidden="true">${g.flag}</span> ${esc(o.ctry(g.country))} <small>${o.gN(g.cities.length)} · ${o.ev(g.n)}</small></summary>
  ${chips(top.map((c) => ({ url: o.url(c.slug), label: `${esc(o.name(c))} <small>${c.n}</small>` })))}${rest ? `<p class="cg-more"><a href="${o.hub}#${ccId(g.country)}">${o.more(rest, o.ctry(g.country))} <span aria-hidden="true">→</span></a></p>` : ''}</details>`;
}).join('\n')}</div>
<p class="cg-all"><a class="btn btn-ghost" href="${o.hub}">${o.all} <span aria-hidden="true">→</span></a></p>`;
// Page « Toutes les villes » : chaque pays, toutes ses villes.
const cityHubBody = (list, o) => {
  const groups = cityGroups(list);
  return `<h1>${o.h1}</h1>
<p class="lead">${o.lead(list.length, groups.length)}</p>
${chips(groups.map((g) => ({ url: `#${ccId(g.country)}`, label: `${g.flag} ${esc(o.ctry(g.country))}` })))}
${groups.map((g) => `<section class="hub-c" id="${ccId(g.country)}"><h2><span aria-hidden="true">${g.flag}</span> ${esc(o.ctry(g.country))} <small>${o.gN(g.cities.length)} · ${o.ev(g.n)}</small></h2>
${chips(g.cities.map((c) => ({ url: o.url(c.slug), label: `${esc(o.name(c))} <small>${c.n}</small>` })))}</section>`).join('\n')}`;
};
// Sommaire des rubriques de l'accueil.
const rubNav = (items, label) => `<nav class="rnav" aria-label="${label}"><ul>${items.filter(Boolean).map(([id, t]) => `<li><a href="#${id}">${t}</a></li>`).join('')}</ul></nav>`;
const rubric = (n, eyebrow, title, more) => `<header class="rh"><span class="rh-n" aria-hidden="true">${n}</span><div><p class="eyebrow">${eyebrow}</p><h2>${title}</h2></div>${more ? `<a class="rh-more" href="${more.url}">${more.label} <span aria-hidden="true">→</span></a>` : ''}</header>`;

// ---------- Actualités ----------
// Articles écrits automatiquement à partir de l'agenda, sans aucune information inventée :
//  - « À ne pas manquer à {ville} en {mois} » : grandes villes, mois en cours et mois suivant ;
//  - « Nouvelles dates de la semaine » : événements apparus dans l'agenda cette semaine-là ;
//  - « {Artiste} : nouvelles dates » : au moins trois dates apparues en 14 jours pour un même artiste.
// Mémoire (assets/news.json, récupérée par fetch-archive.js) : premier jour où chaque événement a été vu,
// date de première publication de chaque article, anciennes adresses (renvoyées vers la rubrique).
const news = [];
const newsIt = [];
const newsRedirects = [];
var newsMemOut = {};
{
  const mem = (() => { try { const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/news.live.json'), 'utf8')); return m && m.seen ? m : null; } catch { return null; } })();
  const firstRun = !mem;
  const seen0 = (mem && mem.seen) || {};
  const arts0 = (mem && mem.articles) || {};
  const evKey = (e) => crypto.createHash('sha1').update(e.source ? `${e.source}|${e.sourceId}` : `c|${e.slug}`).digest('base64').slice(0, 10);
  const pool = upcoming.filter((e) => !e.demo && hasEventPage(e));
  // Actualités en français : France et pays francophones voisins ; l'Italie a ses propres articles en italien (/it/notizie/).
  const poolFr = pool.filter((e) => FR_HOME_CC.includes(e.countryCode));
  const poolIt = pool.filter((e) => e.countryCode === 'IT');
  // Premier jour vu : '' = déjà là avant la création de la rubrique (jamais présenté comme une nouveauté).
  const seen = {};
  for (const e of events.filter((x) => !x.demo && !x.past)) { const k = evKey(e); seen[k] = k in seen0 ? seen0[k] : (firstRun ? '' : parisDay); }
  const seenOf = (e) => seen[evKey(e)] || '';
  globalThis.SEEN_OF = seenOf;
  const dateFr = (day, opts = DAY) => DTF('fr-FR', { timeZone: 'UTC', ...opts }).format(new Date(`${day}T12:00:00Z`));
  // Les têtes d'affiche d'abord : artistes en tournée (plusieurs dates dans l'agenda), grands rendez-vous, billetterie officielle.
  const tourSize = new Map();
  for (const e of pool) { const n = performersOf(e)[0]; if (n) tourSize.set(n, (tourSize.get(n) || 0) + 1); }
  const venueSize = new Map();
  for (const e of pool) venueSize.set(e.venue, (venueSize.get(e.venue) || 0) + 1);
  const score = (e) => headline(e) + (fnacUrl(e) ? 2 : 0) + Math.min(5, (tourSize.get(performersOf(e)[0]) || 0) - 1)
    + (['festivals', 'sport'].includes(e.category) ? 2 : 0) - (venueSize.get(e.venue) > 40 && !(tourSize.get(performersOf(e)[0]) > 1) ? 2 : 0);
  // Sélection variée : un artiste une fois, deux dates au plus par salle, pas plus de la moitié dans une même rubrique.
  const pickVaried = (list, n) => {
    const out = []; const perf = new Set(); const venues = new Map(); const cats = new Map();
    for (const e of [...list].sort((a, b) => score(b) - score(a) || a.startDate - b.startDate)) {
      const p = performersOf(e)[0] || e.title;
      if (perf.has(p) || (venues.get(e.venue) || 0) >= 1 || (cats.get(e.category) || 0) >= Math.ceil(n / 2)) continue;
      out.push(e); perf.add(p); venues.set(e.venue, (venues.get(e.venue) || 0) + 1); cats.set(e.category, (cats.get(e.category) || 0) + 1);
      if (out.length >= n) break;
    }
    return out.sort((a, b) => a.startDate - b.startDate);
  };
  const catCount = (list) => Object.entries(list.reduce((m, e) => ({ ...m, [e.category]: (m[e.category] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
  const catTxt = (list) => joinFr(catCount(list).slice(0, 4).map(([c, n]) => `${n} ${lower(catBySlug[c].name)}`));

  // 1. Les incontournables du mois, par ville.
  const bigCities = [...new Map(poolFr.map((e) => [e.citySlug, e])).values()].map((e) => ({ slug: e.citySlug, name: e.city, n: poolFr.filter((x) => x.citySlug === e.citySlug).length }))
    .sort((a, b) => b.n - a.n).slice(0, 12);
  for (const m of months.slice(0, 2)) {
    for (const ci of bigCities) {
      const list = monthStarting(poolFr.filter((e) => e.citySlug === ci.slug), m);
      if (list.length < 10) continue;
      const picks = pickVaried(list, 10);
      if (picks.length < 6) continue;
      const free = list.filter((e) => e.price === 0).length;
      const slug = `incontournables-${ci.slug}-${m.slug}`;
      news.push({
        kind: 'mois', slug, url: `/actualites/${slug}/`, picks, more: list.filter((e) => !picks.includes(e)).sort((a, b) => score(b) - score(a)).slice(0, 12).sort((a, b) => a.startDate - b.startDate),
        title: `Que faire à ${ci.name} en ${m.label} ? ${picks.length} sorties à ne pas manquer`,
        tag: ci.name,
        lead: `${capF(m.label)} à ${esc(ci.name)} : ${plural(list.length, 'événement')} au programme (${catTxt(list)})${free ? `, dont ${free} sortie${free > 1 ? 's' : ''} gratuite${free > 1 ? 's' : ''}` : ''}. Voici notre sélection de ${picks.length} rendez-vous à ne pas manquer, avec notamment ${esc(joinFr([...picks].sort((a, b) => score(b) - score(a)).slice(0, 3).map((e) => performersOf(e)[0] || e.title.split(' — ')[0])))}, et pour chacun la date, le lieu et les billets officiels.`,
        desc: `${capF(m.label)} à ${ci.name} : ${[...picks].sort((a, b) => score(b) - score(a)).slice(0, 3).map((e) => performersOf(e)[0] || e.title.split(' — ')[0]).join(', ')}… ${picks.length} sorties à ne pas manquer parmi ${list.length} événements, avec dates, lieux et billets.`,
        links: [{ url: `/ville/${ci.slug}/${m.slug}/`, label: `Tout l'agenda de ${esc(ci.name)} en ${esc(m.name)}` }, { url: `/ville/${ci.slug}/`, label: `Sortir à ${esc(ci.name)}` }, { url: '/ce-week-end/', label: 'Ce week-end' }],
        city: ci,
      });
    }
  }
  // 2. Nouvelles dates de la semaine (semaine du lundi au dimanche, heure de Paris).
  const mondayOf = (day) => { const d = new Date(`${day}T12:00:00Z`); return addDays(day, -((d.getUTCDay() + 6) % 7)); };
  const weeks = [0, 1, 2, 3].map((i) => addDays(mondayOf(parisDay), -7 * i));
  for (const w of weeks) {
    const end = addDays(w, 6);
    const list = poolFr.filter((e) => { const s = seenOf(e); return s && s >= w && s <= end; });
    if (list.length < 6) continue;
    const picks = pickVaried(list, 16);
    const slug = `nouvelles-dates-semaine-${w}`;
    const nCities = uniq(list.map((e) => e.city)).length;
    news.push({
      kind: 'semaine', slug, url: `/actualites/${slug}/`, picks, more: list.filter((e) => !picks.includes(e)).sort((a, b) => score(b) - score(a)).slice(0, 30).sort((a, b) => a.startDate - b.startDate),
      title: `Nouvelles dates annoncées : la semaine du ${dateFr(w, { day: 'numeric', month: 'long', year: 'numeric' })}`,
      tag: 'Nouveautés',
      lead: `${list.length} ${list.length > 1 ? 'nouveaux événements sont arrivés' : 'nouvel événement est arrivé'} dans l'agenda entre le ${dateFr(w, { day: 'numeric', month: 'long' })} et le ${dateFr(end, { day: 'numeric', month: 'long' })}, dans ${plural(nCities, 'ville')} : ${catTxt(list)}. Les annonces les plus attendues, avec leurs billets.`,
      desc: `Nouvelles dates annoncées la semaine du ${dateFr(w, { day: 'numeric', month: 'long' })} : ${picks.slice(0, 3).map((e) => e.title).join(', ')}… ${list.length} nouveaux événements dans l'agenda.`,
      links: [{ url: '/alertes/', label: '🔔 Être prévenu des nouvelles dates' }, { url: '/agenda/', label: 'Agenda par mois' }],
      since: w,
    });
  }
  // 3. Un artiste annonce de nouvelles dates (au moins trois en 14 jours).
  const recent = addDays(parisDay, -13);
  const byArtist = new Map();
  for (const e of poolFr) { const n = performersOf(e)[0]; if (!n || !['concerts', 'spectacles', 'festivals'].includes(e.category)) continue; if (!byArtist.has(n)) byArtist.set(n, []); byArtist.get(n).push(e); }
  const tours = [];
  const nDates = (n) => `${n} nouvelle${n > 1 ? 's' : ''} date${n > 1 ? 's' : ''}`;
  for (const [name, list] of byArtist) {
    const fresh = list.filter((e) => { const s = seenOf(e); return s && s >= recent; });
    if (fresh.length < 3) continue;
    const first = fresh.map(seenOf).sort()[0];
    // Adresse fixée au premier article sur ce lot de dates (gardée en mémoire tant qu'il est récent).
    const prev = Object.keys(arts0).find((s) => s.startsWith(`${slugify(name)}-nouvelles-dates-`) && arts0[s].p >= addDays(parisDay, -60));
    const slug = prev || `${slugify(name)}-nouvelles-dates-${first.slice(0, 7)}`;
    const cs = uniq(fresh.map((e) => e.city));
    tours.push({
      kind: 'artiste', slug, url: `/actualites/${slug}/`, picks: [...list].sort((a, b) => a.startDate - b.startDate), fresh: new Set(fresh), n: fresh.length,
      title: `${name} : ${nDates(fresh.length)} ${fresh.length > 1 ? 'annoncées' : 'annoncée'}${cs.length > 1 ? ` (${joinFr(cs.slice(0, 3))}${cs.length > 3 ? '…' : ''})` : ` à ${cs[0]}`}`,
      tag: name,
      lead: `${esc(name)} ajoute ${plural(fresh.length, 'date')} à son calendrier : ${esc(joinFr(fresh.slice(0, 5).map((e) => `${e.city} (${fmtDate(e, { day: 'numeric', month: 'long', year: 'numeric' })})`)))}${fresh.length > 5 ? '…' : '.'} Au total, ${plural(list.length, 'date')} à venir. Toutes les dates et les billets officiels ci-dessous.`,
      desc: `${name} annonce ${nDates(fresh.length)} : ${cs.slice(0, 4).join(', ')}. Calendrier complet, salles et billets officiels.`,
      links: [{ url: artistUrl(name), label: `Toutes les dates de ${esc(name)}` }, { url: '/alertes/', label: `🔔 Alerte nouvelles dates` }],
    });
  }
  news.push(...tours.sort((a, b) => b.n - a.n).slice(0, 12));
  // ---- Notizie in italiano : les mêmes trois types d'articles, avec les événements en Italie seulement.
  {
    const itM = (m) => DTF('it-IT', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${m.first}T12:00:00Z`));
    const itD = (day, opts = { day: 'numeric', month: 'long', year: 'numeric' }) => DTF('it-IT', { timeZone: 'UTC', ...opts }).format(new Date(`${day}T12:00:00Z`));
    const itE = (e, opts) => DTF('it-IT', { timeZone: e.start.length === 10 ? 'UTC' : e.timezone || 'UTC', ...opts }).format(e.startDate);
    const cnI = (e) => cityName({ slug: e.citySlug, name: e.city }, 'it');
    const catI = (c) => (UI.it.cats[c] || c).toLowerCase();
    const joinIt = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}`);
    const catTxtI = (list) => joinIt(catCount(list).slice(0, 4).map(([c, n]) => `${n} ${catI(c)}`));
    const aCity = (n) => (/^[AEIOU]/i.test(n) ? `ad ${n}` : `a ${n}`);
    const bigI = [...new Map(poolIt.map((e) => [e.citySlug, e])).values()].map((e) => ({ slug: e.citySlug, name: cnI(e), n: poolIt.filter((x) => x.citySlug === e.citySlug).length }))
      .sort((x, y) => y.n - x.n).slice(0, 8);
    for (const m of months.slice(0, 2)) {
      for (const ci of bigI) {
        const list = monthStarting(poolIt.filter((e) => e.citySlug === ci.slug), m);
        if (list.length < 10) continue;
        const picks = pickVaried(list, 10);
        if (picks.length < 6) continue;
        const mm = itM(m);
        const slug = `cosa-fare-${slugify(ci.name)}-${slugify(mm)}`;
        newsIt.push({
          kind: 'mois', slug, url: `/it/notizie/${slug}/`, picks, more: list.filter((e) => !picks.includes(e)).sort((x, y) => score(y) - score(x)).slice(0, 12).sort((x, y) => x.startDate - y.startDate),
          title: `Cosa fare ${aCity(ci.name)} a ${mm}: ${picks.length} eventi da non perdere`,
          tag: ci.name,
          lead: `${capF(mm)} ${aCity(esc(ci.name))}: ${list.length} eventi in programma (${catTxtI(list)}). Ecco la nostra selezione di ${picks.length} appuntamenti da non perdere, con date, luoghi e biglietti.`,
          desc: `${capF(mm)} ${aCity(ci.name)}: ${[...picks].sort((x, y) => score(y) - score(x)).slice(0, 3).map((e) => performersOf(e)[0] || e.title.split(' — ')[0]).join(', ')}… ${picks.length} eventi da non perdere tra ${list.length}, con date, luoghi e biglietti.`,
          links: [{ url: UI.it.cityUrl(ci.slug), label: `Uscire ${aCity(esc(ci.name))}` }, { url: '/it/questo-weekend/', label: 'Questo weekend' }],
          city: ci,
        });
      }
    }
    const mondayOf = (day) => { const d = new Date(`${day}T12:00:00Z`); return addDays(day, -((d.getUTCDay() + 6) % 7)); };
    for (const w of [0, 1, 2, 3].map((i) => addDays(mondayOf(parisDay), -7 * i))) {
      const end = addDays(w, 6);
      const list = poolIt.filter((e) => { const x = seenOf(e); return x && x >= w && x <= end; });
      if (list.length < 6) continue;
      const picks = pickVaried(list, 16);
      const slug = `nuove-date-settimana-${w}`;
      newsIt.push({
        kind: 'semaine', slug, url: `/it/notizie/${slug}/`, picks, more: list.filter((e) => !picks.includes(e)).sort((x, y) => score(y) - score(x)).slice(0, 30).sort((x, y) => x.startDate - y.startDate),
        title: `Nuove date annunciate: la settimana del ${itD(w)}`,
        tag: 'Novità',
        lead: `${list.length} ${list.length > 1 ? 'nuovi eventi sono arrivati' : 'nuovo evento è arrivato'} in agenda tra il ${itD(w, { day: 'numeric', month: 'long' })} e il ${itD(end, { day: 'numeric', month: 'long' })}, in ${uniq(list.map((e) => e.city)).length} città: ${catTxtI(list)}.`,
        desc: `Nuove date annunciate la settimana del ${itD(w, { day: 'numeric', month: 'long' })}: ${picks.slice(0, 3).map((e) => e.title).join(', ')}… ${list.length} nuovi eventi in Italia.`,
        links: [{ url: '/it/avvisi/', label: '🔔 Ricevi le nuove date' }],
        since: w,
      });
    }
    const recentI = addDays(parisDay, -13);
    const byA = new Map();
    for (const e of poolIt) { const n = performersOf(e)[0]; if (!n || !['concerts', 'spectacles', 'festivals'].includes(e.category)) continue; if (!byA.has(n)) byA.set(n, []); byA.get(n).push(e); }
    const toursI = [];
    for (const [name, list] of byA) {
      const fresh = list.filter((e) => { const x = seenOf(e); return x && x >= recentI; });
      if (fresh.length < 3) continue;
      const first = fresh.map(seenOf).sort()[0];
      const prev = Object.keys((mem && mem.articlesIt) || {}).find((k) => k.startsWith(`${slugify(name)}-nuove-date-`) && mem.articlesIt[k].p >= addDays(parisDay, -60));
      const slug = prev || `${slugify(name)}-nuove-date-${first.slice(0, 7)}`;
      const cs = uniq(fresh.map(cnI));
      const nd = (k) => `${k} ${k > 1 ? 'nuove date' : 'nuova data'}`;
      toursI.push({
        kind: 'artiste', slug, url: `/it/notizie/${slug}/`, picks: [...list].sort((x, y) => x.startDate - y.startDate), fresh: new Set(fresh), n: fresh.length,
        title: `${name}: ${nd(fresh.length)} ${fresh.length > 1 ? 'annunciate' : 'annunciata'}${cs.length > 1 ? ` (${joinIt(cs.slice(0, 3))}${cs.length > 3 ? '…' : ''})` : ` ${aCity(cs[0])}`}`,
        tag: name,
        lead: `${esc(name)} aggiunge ${fresh.length} ${fresh.length > 1 ? 'date' : 'data'} al calendario: ${esc(joinIt(fresh.slice(0, 5).map((e) => `${cnI(e)} (${itE(e, { day: 'numeric', month: 'long', year: 'numeric' })})`)))}${fresh.length > 5 ? '…' : '.'} In tutto, ${list.length} ${list.length > 1 ? 'date' : 'data'} in programma in Italia.`,
        desc: `${name} annuncia ${nd(fresh.length)}: ${cs.slice(0, 4).join(', ')}. Calendario completo, luoghi e biglietti ufficiali.`,
        links: [...(artL('it', name) ? [{ url: artL('it', name), label: `Tutte le date di ${esc(name)}` }] : []), { url: '/it/avvisi/', label: '🔔 Avviso nuove date' }],
      });
    }
    newsIt.push(...toursI.sort((x, y) => y.n - x.n).slice(0, 12));
    const artsI0 = (mem && mem.articlesIt) || {};
    const artsI = {};
    for (const x of newsIt) {
      const h = crypto.createHash('sha1').update(`${x.title}|${x.picks.map((e) => e.slug).join(',')}`).digest('base64').slice(0, 10);
      const o = artsI0[x.slug];
      x.published = (o && o.p) || parisDay;
      x.updated = o && o.h === h ? o.u : parisDay;
      x.image = (x.picks.find((e) => e.image) || {}).image;
      artsI[x.slug] = { p: x.published, u: x.updated, h };
    }
    newsIt.sort((x, y) => y.published.localeCompare(x.published) || y.updated.localeCompare(x.updated) || (x.kind === 'mois') - (y.kind === 'mois'));
    const goneI = {};
    for (const [k, o] of Object.entries({ ...((mem && mem.goneIt) || {}), ...artsI0 })) if (!artsI[k] && (o.g || parisDay) >= addDays(parisDay, -365)) goneI[k] = { g: o.g || parisDay };
    for (const k of Object.keys(goneI)) newsRedirects.push(`/it/notizie/${k}/ /it/notizie/ 301`);
    globalThis.NEWS_IT_MEM = { articlesIt: artsI, goneIt: goneI };
    console.log(`Notizie (IT) : ${newsIt.length} articoli.`);
  }
  // Dates de publication et de mise à jour : la première publication est gardée ; la mise à jour change avec le contenu.
  const arts = {};
  for (const a of news) {
    const h = crypto.createHash('sha1').update(`${a.title}|${a.picks.map((e) => e.slug).join(',')}`).digest('base64').slice(0, 10);
    const o = arts0[a.slug];
    a.published = (o && o.p) || parisDay;
    a.updated = o && o.h === h ? o.u : parisDay;
    a.image = (a.picks.find((e) => e.image) || {}).image;
    arts[a.slug] = { p: a.published, u: a.updated, h };
  }
  news.sort((a, b) => b.published.localeCompare(a.published) || b.updated.localeCompare(a.updated) || (a.kind === 'mois') - (b.kind === 'mois'));
  // Anciens articles (mois passé, semaine trop ancienne) : redirigés vers la rubrique pendant un an.
  const gone = {};
  for (const [s, o] of Object.entries({ ...((mem && mem.gone) || {}), ...arts0 })) if (!arts[s] && (o.g || parisDay) >= addDays(parisDay, -365)) gone[s] = { g: o.g || parisDay };
  for (const s of Object.keys(gone)) newsRedirects.push(`/actualites/${s}/ /actualites/ 301`);
  newsMemOut = { seen, articles: arts, gone, ...globalThis.NEWS_IT_MEM };
  HAS_NEWS = news.length > 0;
  console.log(`Actualités : ${news.length} articles (${news.filter((a) => a.kind === 'mois').length} villes × mois, ${news.filter((a) => a.kind === 'semaine').length} semaines, ${news.filter((a) => a.kind === 'artiste').length} artistes)${firstRun ? ' — première construction : les nouveautés seront repérées à partir de demain' : ''}.`);
}
const NEWS_KIND = { mois: 'Que faire ce mois-ci', semaine: 'Nouvelles dates', artiste: 'Annonce' };
const newsCard = (a) => `<article class="nw-card"><a href="${a.url}">${a.image ? `<img src="${esc(a.image)}" alt="" loading="lazy" decoding="async" width="640" height="360">` : '<span class="nw-ph" aria-hidden="true">📰</span>'}<p class="eyebrow">${esc(NEWS_KIND[a.kind])} · ${esc(a.tag)}</p><h3>${esc(a.title)}</h3><p class="nw-date"><time datetime="${a.published}">${esc(DTF('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${a.published}T12:00:00Z`)))}</time></p></a></article>`;
for (const a of news) {
  const dFr = (day) => DTF('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${day}T12:00:00Z`));
  const items = a.picks.map((e, i) => `<article class="nw-item">
  <h2><span class="nw-n">${i + 1}.</span> <a href="${e.url}">${esc(e.title)}</a>${a.fresh && a.fresh.has(e) ? ' <span class="nw-new">Nouveau</span>' : ''}</h2>
  <p class="nw-meta">📅 <time datetime="${esc(e.start)}">${esc(when(e))}</time> · 📍 ${esc(e.venue)}, ${esc(e.city)}${e.price === 0 ? ' · Gratuit' : e.price > 0 ? ` · ${esc(priceOf(e))}` : ''}</p>
  ${e.image && a.kind !== 'artiste' ? `<a href="${e.url}" class="nw-img"><img src="${esc(e.image)}" alt="${esc(e.title)}" loading="lazy" decoding="async" width="640" height="360"></a>` : ''}
  ${e.description && a.kind !== 'artiste' ? `<p>${esc(cutText(e.description.replace(/\s+/g, ' '), 260))}</p>` : ''}
  <div class="nw-acts"><a class="btn btn-ghost btn-small" href="${e.url}">Voir la fiche</a>${fnacUrl(e) ? `<a class="btn btn-fnac btn-small" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Billets${e.price > 0 ? ` · dès ${esc(euro(e.price))}` : ''}</a>` : e.ticketUrl ? `<a class="btn btn-small" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow">Réserver</a>` : ''}</div>
</article>`).join('\n');
  const more = a.more && a.more.length ? `<section><h2>Aussi au programme</h2><ol class="mini">${a.more.map((e) => `<li><span>${esc(multiDay(e) ? `Dès le ${fmtDate(e, { day: 'numeric', month: 'short' })}` : fmtDate(e, { weekday: 'short', day: 'numeric', month: 'short' }))}</span> <a href="${e.url}">${esc(e.title)}</a> <small>${esc(e.venue)}${a.kind === 'semaine' ? `, ${esc(e.city)}` : ''}</small></li>`).join('')}</ol></section>` : '';
  const others = news.filter((o) => o !== a).sort((x, y) => (y.kind === a.kind) - (x.kind === a.kind) || ((y.city && a.city && y.city.slug === a.city.slug) - (x.city && a.city && x.city.slug === a.city.slug))).slice(0, 4);
  write(a.url, layout({
    title: pageTitle(a.title),
    description: a.desc,
    pathname: a.url,
    image: a.image,
    breadcrumbs: [{ name: 'Actualités', url: '/actualites/' }, { name: a.title, url: a.url }],
    jsonLd: [{
      '@context': 'https://schema.org', '@type': 'NewsArticle', headline: a.title.slice(0, 110), description: a.desc,
      datePublished: `${a.published}T06:00:00+01:00`, dateModified: `${a.updated}T06:00:00+01:00`,
      ...(a.image && { image: [a.image.startsWith('/') ? abs(a.image) : a.image] }),
      author: { '@type': 'Organization', name: `La rédaction ${config.name}`, url: abs('/a-propos/') },
      publisher: { '@type': 'Organization', name: config.name, logo: { '@type': 'ImageObject', url: abs('/assets/logo-512.png') } },
      mainEntityOfPage: abs(a.url), inLanguage: 'fr',
    }, itemList(a.picks)],
    body: `<p class="eyebrow"><a href="/actualites/">Actualités</a> · ${esc(NEWS_KIND[a.kind])}</p>
<h1>${esc(a.title)}</h1>
<p class="nw-by">Par la rédaction ${esc(config.name)} · publié le <time datetime="${a.published}">${dFr(a.published)}</time>${a.updated !== a.published ? ` · mis à jour le <time datetime="${a.updated}">${dFr(a.updated)}</time>` : ''}</p>
<p class="lead">${a.lead}</p>
<div class="nw-list">${items}</div>
${more}
<section><h2>Pour aller plus loin</h2>${chips(a.links)}</section>
${others.length ? `<section><h2>Autres actualités</h2><div class="nw-grid">${others.map(newsCard).join('')}</div></section>` : ''}
<p class="muted"><small>Sélection établie automatiquement à partir de l'agenda ${esc(config.name)} et des billetteries officielles. Les dates et les prix peuvent changer : vérifiez-les sur la fiche de chaque événement avant d'acheter.</small></p>`,
  }));
}
if (news.length) {
  write('/actualites/', layout({
    title: pageTitle('Actualités des sorties : nouvelles dates, tournées, incontournables'),
    description: `Les actualités de l'agenda ${config.name} : nouvelles dates annoncées, tournées, et les sorties à ne pas manquer ce mois-ci à ${joinFr(uniq(news.filter((a) => a.city).map((a) => a.city.name)).slice(0, 4))}.`,
    pathname: '/actualites/',
    breadcrumbs: [{ name: 'Actualités', url: '/actualites/' }],
    head: `<link rel="alternate" type="application/rss+xml" title="Actualités ${esc(config.name)}" href="${abs('/actualites/rss.xml')}">`,
    jsonLd: [{ '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: news.slice(0, 100).map((a, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(a.url), name: a.title })) }],
    body: `<p class="eyebrow">Actualités</p>
<h1>L'actualité <em>des sorties</em></h1>
<p class="lead">Nouvelles dates annoncées, tournées et sélections du mois, mises à jour chaque jour à partir de l'agenda et des billetteries officielles.</p>
${['artiste', 'semaine', 'mois'].map((k) => { const l = news.filter((a) => a.kind === k); return l.length ? `<section><h2>${{ artiste: '🎤 Annonces de dates', semaine: '🆕 Nouvelles dates de la semaine', mois: '📅 Que faire ce mois-ci' }[k]}</h2><div class="nw-grid">${l.map(newsCard).join('')}</div></section>` : ''; }).join('\n')}
<p><a href="/actualites/rss.xml">Flux RSS des actualités</a> · <a href="/alertes/">Recevoir les nouvelles dates par e-mail</a></p>`,
  }));
  const rssDate = (day) => new Date(`${day}T06:00:00+01:00`).toUTCString();
  fs.writeFileSync(path.join(DIST, 'actualites/rss.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
<title>${esc(`Actualités ${config.name}`)}</title><link>${abs('/actualites/')}</link><description>Nouvelles dates, tournées et sorties à ne pas manquer.</description><language>fr</language>
<atom:link href="${abs('/actualites/rss.xml')}" rel="self" type="application/rss+xml"/>
${news.slice(0, 50).map((a) => `<item><title>${esc(a.title)}</title><link>${abs(a.url)}</link><guid isPermaLink="true">${abs(a.url)}</guid><pubDate>${rssDate(a.published)}</pubDate><description>${esc(a.desc)}</description></item>`).join('\n')}
</channel></rss>
`);
}
// Notizie in italiano : articles /it/notizie/…, page de rubrique et flux RSS.
const NEWS_KIND_IT = { mois: 'Cosa fare questo mese', semaine: 'Nuove date', artiste: 'Annuncio' };
const itDayLong = (day) => DTF('it-IT', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${day}T12:00:00Z`));
const newsCardIt = (a) => `<article class="nw-card"><a href="${a.url}">${a.image ? `<img src="${esc(a.image)}" alt="" loading="lazy" decoding="async" width="640" height="360">` : '<span class="nw-ph" aria-hidden="true">📰</span>'}<p class="eyebrow">${esc(NEWS_KIND_IT[a.kind])} · ${esc(a.tag)}</p><h3>${esc(a.title)}</h3><p class="nw-date"><time datetime="${a.published}">${esc(itDayLong(a.published))}</time></p></a></article>`;
{
  const evIt = (e) => `/it/evento/${e.slug}/`;
  const whenIt = (e) => {
    const f = (d, iso, opts) => DTF('it-IT', { timeZone: iso.length === 10 ? 'UTC' : e.timezone || 'UTC', ...opts }).format(d);
    if (multiDay(e)) return `${f(e.startDate, e.start, { day: 'numeric', month: 'short' })} – ${f(e.endDate, e.end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const d = f(e.startDate, e.start, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    return e.allDay || e.start.length === 10 ? d : `${d} · ${f(e.startDate, e.start, { hour: '2-digit', minute: '2-digit' })}`;
  };
  const eurIt = (n) => NF('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
  const cnI = (e) => cityName({ slug: e.citySlug, name: e.city }, 'it');
  for (const a of newsIt) {
    const items = a.picks.map((e, i) => `<article class="nw-item">
  <h2><span class="nw-n">${i + 1}.</span> <a href="${evIt(e)}">${esc(e.title)}</a>${a.fresh && a.fresh.has(e) ? ' <span class="nw-new">Novità</span>' : ''}</h2>
  <p class="nw-meta">📅 <time datetime="${esc(e.start)}">${esc(whenIt(e))}</time> · 📍 ${esc(e.venue)}, ${esc(cnI(e))}${e.price === 0 ? ' · Gratis' : e.price > 0 ? ` · da ${esc(eurIt(e.price))}` : ''}</p>
  ${e.image && a.kind !== 'artiste' ? `<a href="${evIt(e)}" class="nw-img"><img src="${esc(e.image)}" alt="${esc(e.title)}" loading="lazy" decoding="async" width="640" height="360"></a>` : ''}
  <div class="nw-acts"><a class="btn btn-ghost btn-small" href="${evIt(e)}">Vedi la scheda</a>${fnacUrl(e) ? `<a class="btn btn-fnac btn-small" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Biglietti${e.price > 0 ? ` · da ${esc(eurIt(e.price))}` : ''}</a>` : e.ticketUrl ? `<a class="btn btn-small" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow">Prenota</a>` : ''}</div>
</article>`).join('\n');
    const more = a.more && a.more.length ? `<section><h2>Anche in programma</h2><ol class="mini">${a.more.map((e) => `<li><span>${esc(whenIt(e).split(' · ')[0])}</span> <a href="${evIt(e)}">${esc(e.title)}</a> <small>${esc(e.venue)}${a.kind === 'semaine' ? `, ${esc(cnI(e))}` : ''}</small></li>`).join('')}</ol></section>` : '';
    const others = newsIt.filter((o) => o !== a).sort((x, y) => (y.kind === a.kind) - (x.kind === a.kind)).slice(0, 4);
    write(a.url, layout({
      lang: 'it',
      title: pageTitle(a.title),
      description: a.desc,
      pathname: a.url,
      image: a.image,
      breadcrumbs: [],
      jsonLd: [{
        '@context': 'https://schema.org', '@type': 'NewsArticle', headline: a.title.slice(0, 110), description: a.desc,
        datePublished: `${a.published}T06:00:00+01:00`, dateModified: `${a.updated}T06:00:00+01:00`,
        ...(a.image && { image: [a.image.startsWith('/') ? abs(a.image) : a.image] }),
        author: { '@type': 'Organization', name: `La redazione ${config.name}`, url: abs('/a-propos/') },
        publisher: { '@type': 'Organization', name: config.name, logo: { '@type': 'ImageObject', url: abs('/assets/logo-512.png') } },
        mainEntityOfPage: abs(a.url), inLanguage: 'it',
      }],
      body: `<p class="eyebrow"><a href="/it/notizie/">Notizie</a> · ${esc(NEWS_KIND_IT[a.kind])}</p>
<h1>${esc(a.title)}</h1>
<p class="nw-by">A cura della redazione ${esc(config.name)} · pubblicato il <time datetime="${a.published}">${itDayLong(a.published)}</time>${a.updated !== a.published ? ` · aggiornato il <time datetime="${a.updated}">${itDayLong(a.updated)}</time>` : ''}</p>
<p class="lead">${a.lead}</p>
<div class="nw-list">${items}</div>
${more}
<section><h2>Per saperne di più</h2>${chips(a.links)}</section>
${others.length ? `<section><h2>Altre notizie</h2><div class="nw-grid">${others.map(newsCardIt).join('')}</div></section>` : ''}
<p class="muted"><small>Selezione stabilita automaticamente a partire dall'agenda ${esc(config.name)} e dalle biglietterie ufficiali. Date e prezzi possono cambiare: verificali sulla scheda di ogni evento.</small></p>`,
    }));
  }
  if (newsIt.length) {
    write('/it/notizie/', layout({
      lang: 'it',
      title: pageTitle('Notizie: nuove date, tour e eventi da non perdere in Italia'),
      description: `Le notizie di ${config.name}: nuove date annunciate, tour e gli eventi da non perdere questo mese in Italia${(() => { const l = uniq(newsIt.filter((a) => a.city).map((a) => a.city.name)).slice(0, 4); return l.length ? ` (${l.join(', ')})` : ''; })()}.`,
      pathname: '/it/notizie/',
      breadcrumbs: [],
      head: `<link rel="alternate" type="application/rss+xml" title="Notizie ${esc(config.name)}" href="${abs('/it/notizie/rss.xml')}">`,
      jsonLd: [{ '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: newsIt.slice(0, 100).map((a, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(a.url), name: a.title })) }],
      body: `<p class="eyebrow">Notizie</p>
<h1>Le notizie <em>degli eventi</em></h1>
<p class="lead">Nuove date annunciate, tour e selezioni del mese in Italia, aggiornate ogni giorno a partire dall'agenda e dalle biglietterie ufficiali.</p>
${['artiste', 'semaine', 'mois'].map((k) => { const l = newsIt.filter((a) => a.kind === k); return l.length ? `<section><h2>${{ artiste: '🎤 Annunci di date', semaine: '🆕 Nuove date della settimana', mois: '📅 Cosa fare questo mese' }[k]}</h2><div class="nw-grid">${l.map(newsCardIt).join('')}</div></section>` : ''; }).join('\n')}
<p><a href="/it/notizie/rss.xml">Feed RSS delle notizie</a> · <a href="/it/avvisi/">Ricevi le nuove date via e-mail</a></p>`,
    }));
    const rssDate = (day) => new Date(`${day}T06:00:00+01:00`).toUTCString();
    fs.writeFileSync(path.join(DIST, 'it/notizie/rss.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
<title>${esc(`Notizie ${config.name}`)}</title><link>${abs('/it/notizie/')}</link><description>Nuove date, tour ed eventi da non perdere in Italia.</description><language>it</language>
<atom:link href="${abs('/it/notizie/rss.xml')}" rel="self" type="application/rss+xml"/>
${newsIt.slice(0, 50).map((a) => `<item><title>${esc(a.title)}</title><link>${abs(a.url)}</link><guid isPermaLink="true">${abs(a.url)}</guid><pubDate>${rssDate(a.published)}</pubDate><description>${esc(a.desc)}</description></item>`).join('\n')}
</channel></rss>
`);
  }
}
fs.mkdirSync(path.join(DIST, 'assets'), { recursive: true });
fs.writeFileSync(path.join(DIST, 'assets/news.json'), JSON.stringify(newsMemOut));

// Marque : « Allonsy » se confond avec l'expression « allons-y ». Les moteurs reçoivent le nom, ses variantes
// (« Allonsy.live »), une description et, dès qu'ils existent, les profils officiels (site.config.json → sameAs).
const BRAND_ALT = ['Allonsy.live', 'allonsy live', 'Allonsy Live'];
const BRAND_DESC = 'Allonsy.live est un agenda en ligne des concerts, spectacles, festivals, expositions et matchs, en France d\'abord et en Italie, mis à jour chaque nuit.';
const BRAND_SAME = (config.sameAs || []).filter((u) => /^https:\/\//.test(u));
const ORG_LD = {
  '@context': 'https://schema.org', '@type': 'Organization', '@id': abs('/#organization'), name: config.name, alternateName: BRAND_ALT,
  url: abs('/'), logo: abs('/assets/logo-512.png'), email: 'contact@allonsy.live', description: BRAND_DESC, foundingDate: '2026-11',
  ...(BRAND_SAME.length && { sameAs: BRAND_SAME }),
};
const SITE_LD = (lang, url) => ({ '@context': 'https://schema.org', '@type': 'WebSite', '@id': abs(`${url}#website`), name: config.name, alternateName: BRAND_ALT, url: abs(url), inLanguage: lang, publisher: { '@id': abs('/#organization') } });

// Accueil
// Saison des cadeaux (Noël, Saint-Valentin, fête des mères, fête des pères) : page /idees-cadeaux/ et bandeau d'accueil.
const GIFT_SEASON = (() => {
  const md = parisDay.slice(5);
  return md >= '11-10' && md <= '12-24' ? { fr: 'pour Noël', it: 'per Natale', key: 'noel' }
    : md >= '12-26' || md <= '02-14' ? { fr: 'pour la Saint-Valentin', it: 'per San Valentino', key: 'valentin' }
      : md >= '04-15' && md <= '05-31' ? { fr: 'pour la fête des mères', it: 'per la festa della mamma', key: 'meres' }
        : md >= '06-01' && md <= '06-21' ? { fr: 'pour la fête des pères', it: 'per la festa del papà', key: 'peres' } : { fr: '', it: '', key: '' };
})();
const giftPool = (countries) => upcoming.filter((e) => !e.demo && !e.tbc && fnacUrl(e) && countries.includes(e.countryCode)
  && ['concerts', 'spectacles', 'festivals', 'expositions'].includes(e.category) && e.startDate - NOW > 5 * 864e5
  && !NOT_TOP.test(`${e.title} ${performersOf(e)[0] || ''}`));
const giftBand = (lang) => {
  if (!GIFT_SEASON.key || !['fr', 'it'].includes(lang)) return '';
  // Pas de bandeau si la page cadeaux n'est pas publiée (moins de 20 billets disponibles).
  if (giftPool(lang === 'it' ? ['IT'] : ['FR', 'BE', 'CH', 'LU', 'MC']).length < 20) return '';
  const it = lang === 'it';
  return `<p class="hx-gift"><a href="${it ? '/it/idee-regalo/' : '/idees-cadeaux/'}">🎁 <span>${it ? `Regala un concerto ${GIFT_SEASON.it}` : `Offrir un concert ${GIFT_SEASON.fr}`}</span> <small>${it ? 'idee regalo e biglietti' : 'idées cadeaux et billets'} →</small></a></p>`;
};
write('/', layout({
  title: 'Allonsy.live — Agenda des concerts, spectacles et sorties en France',
  description: 'Agenda des concerts, spectacles, festivals, expositions et matchs en France : que faire ce soir ou ce week-end à Paris, Lyon, Toulouse… Dates, lieux, billets.',
  pathname: '/',
  jsonLd: [
    SITE_LD('fr', '/'),
    ORG_LD,
    faqLd(content.home.faq),
  ],
  body: `<section class="hx" data-spot>
  <div class="hx-bg" aria-hidden="true"><div class="aurora"><i></i><i></i><i></i></div><div class="hx-grid"></div><div class="hx-noise"></div></div>
  <div class="hx-in">
    <div class="hx-text">
      ${giftBand('fr')}
      <p class="eyebrow hx-live"><span class="dot" aria-hidden="true"></span>${frHomeCount} sorties à l'affiche · ${frHomeCities} villes</p>
      <h1 class="hx-title"><span class="ln"><span>L'agenda</span></span> <span class="ln"><span>de vos sorties</span></span> <span class="ln"><span class="hx-rot" data-rotate='${esc(JSON.stringify(['en France', 'à Paris', 'ce soir', 'à Toulouse', 'ce week-end', 'à Lyon', 'à Bordeaux', 'en famille', 'à Lille', 'gratuites', 'à Marseille']))}'><b>en France</b></span></span></h1>
      <p class="hx-sub">Concerts, spectacles, expos, festivals et matchs&nbsp;: les dates, les lieux et les billets officiels.</p>
      <form class="search" role="search" action="/recherche/" method="get" data-suggest>
        <label class="sr" for="q">Rechercher un événement, une ville, un lieu</label>
        <div class="search-main"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input id="q" name="q" type="search" placeholder="Ex. : jazz à Nantes ce week-end" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="q-suggest" aria-autocomplete="list"></div>
        <label class="sr" for="f-city">Ville</label>
        <select id="f-city" name="ville"><option value="">Toutes les villes</option>${cities.map((c) => `<option value="${c.slug}">${esc(c.name)}</option>`).join('')}</select>
        <button type="submit" class="btn search-go">Rechercher</button>
        <div class="suggest" id="q-suggest" role="listbox" hidden></div>
      </form>
      ${chips([{ url: '/ce-soir/', label: '🌙 Ce soir' }, { url: '/ce-week-end/', label: '📅 Ce week-end' }, { url: '/gratuit/', label: '🎁 Gratuit' }, { url: '/carte/', label: '🗺️ Carte' }])}
      <p class="hx-org"><span>🎤 Organisateurs&nbsp;:</span> <a href="/publier/">Publier gratuitement</a> ${PROMO_ON ? `<a href="${PROMO_URLS.fr}" class="hx-org-star">⭐ Mettre à la une</a>` : ''} <a href="/organisateurs/">Mon espace</a></p>
    </div>
    <div class="hx-reel" aria-hidden="true">${[0, 1].map((col) => `<div class="reel-col${col ? ' rev' : ''}"><div class="reel-track">${[0, 1].map(() => homeReelFr.filter((_, i) => i % 2 === col).map((e) => `<div class="reel-card cat-${e.category}"><img src="${esc(e.image)}" alt="" loading="lazy" decoding="async" width="300" height="380"><span>${esc(catBySlug[e.category].name)} · ${esc(e.city)}</span></div>`).join('')).join('')}</div></div>`).join('')}</div>
  </div>
</section>

${rubNav([['top10', '🏆 Top 10'], attendusFr.length >= 4 && ['attendus', '🎤 Les plus attendus'], ['alertes-billets', TA_T.fr.nav], ['quand', '📅 Quand sortir'], ['envies', '🎭 Par envie'], ['villes', '🏙️ Par ville'], news.length && ['actualites', '📰 Actualités'], ['faq', '❓ Questions']], 'Rubriques de l\'accueil')}

<section class="rub near" data-near hidden>
  <header class="rh"><span class="rh-n" aria-hidden="true">📍</span><div><p class="eyebrow">Près de chez vous</p><h2>Sortir à <em data-near-city></em></h2></div><a class="rh-more" data-near-link href="/">Tout le programme <span aria-hidden="true">→</span></a></header>
  <div class="near-grid" data-near-list></div>
  <p class="near-foot"><span data-near-chips></span> <button type="button" class="linklike" data-near-precise>Pas votre ville&nbsp;? Utiliser ma position</button></p>
  <script type="application/json" id="near-data" data-src="${nearFile('fr', nearData)}"></script>
</section>

${top10Html(top10Fr, { from: ['dès', 'fr-FR', 'Boutons Billets : liens partenaires.'], eyebrow: 'Top 10 Allonsy', title: 'Les grands rendez-vous <em>à ne pas manquer</em>', url: (e) => (e.tbc ? artistUrl(performersOf(e)[0]) : e.url), city: (e) => e.city, date: (e) => (e.tbc ? `d'ici ${DTF('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(e.tourEnd))}` : startDay(e) < parisDay && e.end ? `jusqu'au ${fmtDate(e, { day: 'numeric', month: 'short', year: 'numeric' }, e.endDate, e.end)}` : fmtDate(e, { day: 'numeric', month: 'short', year: 'numeric' })), btn: 'Billets', note: 'Classement Allonsy : taille de la salle, nombre de villes de la tournée, prix des billets et nombre de soirs, sur les neuf prochains mois, en France, en Belgique, en Suisse et au Luxembourg. Mis à jour chaque nuit.' })}

${attendusHtml(attendusFr)}

${toursFr.length ? `<section class="rub tix-home" id="billets">
  ${rubric('🎟️', 'Billets en vente', `Les grandes tournées <em>en vente</em>`, { url: '/concerts/', label: 'Tous les concerts' })}
  ${toursFr.length ? toursHtml(toursFr, { url: (t) => artistUrl(t.name), dates: (t) => `${plural(t.n, 'date')} · ${plural(t.cities, 'ville')}${Number.isFinite(t.min) ? ` · dès ${esc(euro(t.min))}` : ''}` }) : ''}
  <p class="muted tix-note">🎟️ Billets vendus par Fnac Spectacles et TicketOne, billetteries officielles (liens partenaires, sans surcoût).</p>
</section>` : ''}
${ticketAlertHtml(taFr)}
${promoBox(promosIn(), (l) => `<div class="grid">${l.map((e) => card(e)).join('')}</div>`)}
<section class="rub" id="quand">
  ${rubric('01', 'Quand sortir', `Ce soir, ce week-end <em>ou plus tard</em>`, { url: '/agenda/', label: 'Tout l\'agenda' })}
  ${datesNav()}
  <div class="rail" data-rail>
    <button class="rail-btn prev" type="button" aria-label="Précédent">←</button>
    <div class="rail-track">${homePicksFr.map((e) => card(e)).join('\n')}</div>
    <button class="rail-btn next" type="button" aria-label="Suivant">→</button>
  </div>
</section>

<section class="rub" id="envies">
  ${rubric('02', 'Par envie', `${config.categories.length} univers, <em>une sortie pour chacun</em>`)}
  <div class="bento">${config.categories.map((c, i) => {
    const n = upcoming.filter((e) => e.category === c.slug).length;
    return `<a class="tile cat-${c.slug}" href="/${c.slug}/"><span class="tile-n">${String(i + 1).padStart(2, '0')}</span><span class="tile-emoji" aria-hidden="true">${c.emoji}</span><strong>${esc(c.name)}</strong><small>${plural(n, 'événement')}</small><span class="tile-go" aria-hidden="true">→</span></a>`;
  }).join('')}</div>
</section>

<section class="rub" id="villes">
  ${rubric('03', 'Par ville', `Où sortir <em>cette saison&nbsp;?</em>`, { url: '/lieux/', label: 'Salles et lieux' })}
  <div class="ctiles">${homeTilesFr.map((c, i) => `<a class="ctile${i === 0 ? ' big' : ''}" data-cc="${countryCodeOf[c.country] || ''}" href="/ville/${c.slug}/">${c.img ? `<img src="${esc(c.img)}" alt="" loading="lazy" decoding="async" width="600" height="400">` : ''}<span class="ctile-in"><small>${esc(c.country)}</small><strong>${esc(c.name)}</strong><span>${plural(c.n, 'sortie')} <b aria-hidden="true">→</b></span></span></a>`).join('')}</div>
  ${tileCredits(homeTilesFr, 'Crédits photos (Wikimedia Commons, images recadrées)')}
  ${cgroupsHtml(homeCities.filter((c) => c.country === 'France' && !homeTilesFr.includes(c)), { first: 'France', ctry: (c) => c, gN: (n) => plural(n, 'ville'), ev: (n) => plural(n, 'sortie'), url: (s) => `/ville/${s}/`, name: (c) => c.name, hub: '/villes/', more: (n) => (n > 1 ? `Voir les ${n} autres villes` : 'Voir l\'autre ville'), all: `Toutes les villes, tous pays (${homeCities.length})` })}
</section>

${homeBigFr.length ? `<section class="rub" id="grands-rendez-vous">
  ${rubric('04', 'Les grands rendez-vous', `Stades, arènes <em>et festivals</em>`, { url: '/concerts/', label: 'Tous les concerts' })}
  <div class="rail" data-rail>
    <button class="rail-btn prev" type="button" aria-label="Précédent">←</button>
    <div class="rail-track">${homeBigFr.map((e) => card(e)).join('\n')}</div>
    <button class="rail-btn next" type="button" aria-label="Suivant">→</button>
  </div>
</section>` : ''}
${news.length ? `<section class="rub" id="actualites">
  ${rubric('05', 'Actualités', `Nouvelles dates <em>et sélections du mois</em>`, { url: '/actualites/', label: 'Toutes les actualités' })}
  <div class="nw-grid">${news.slice(0, 3).map(newsCard).join('')}</div>
</section>` : ''}
${bookingModule()}
<section class="prose">
  <h2>${esc(config.name)}, l'agenda de toutes vos sorties</h2>
  ${paras(content.home.about)}
  <p>En ce moment, ${esc(config.name)} référence ${plural(frHomeCount, 'événement')} à venir dans ${plural(frHomeCities, 'ville')} de France, de Belgique, de Suisse et du Luxembourg. <a href="/a-propos/">En savoir plus sur ${esc(config.name)}</a>.</p>
</section>
<section id="faq">
  <h2>Questions fréquentes</h2>
  ${faqHtml(content.home.faq)}
</section>`,
}));

// Toutes les villes
write('/villes/', layout({
  title: pageTitle('Toutes les villes : agenda des sorties par ville'),
  description: `Les ${homeCities.length} villes suivies par ${config.name} dans ${cityGroups(homeCities).length} pays : concerts, spectacles, expos, festivals et matchs, avec les dates et les billets officiels.`,
  pathname: '/villes/',
  body: cityHubBody(homeCities, { ctry: (c) => c, gN: (n) => plural(n, 'ville'), ev: (n) => plural(n, 'sortie'), url: (s) => `/ville/${s}/`, name: (c) => c.name, h1: 'Toutes les villes', lead: (n, c) => `${config.name} suit les sorties de ${plural(n, 'ville')} dans ${c} pays. Choisissez une ville pour voir ses concerts, spectacles, expositions et matchs à venir.` }),
}));

// Pages catégorie
const CAT_CAP = 60;
for (const c of config.categories) {
  const list = upcoming.filter((e) => e.category === c.slug);
  const inCities = cities.filter((ci) => list.some((e) => e.citySlug === ci.slug));
  const cc = content.categories[c.slug];
  // Page légère (Core Web Vitals) : les prochaines dates seulement ; le reste par ville et par mois.
  const shown = list.filter((e) => !e.tbc).slice(0, CAT_CAP);
  const topCities = inCities.map((ci) => [ci, list.filter((e) => e.citySlug === ci.slug).length]).sort((a, b) => b[1] - a[1]);
  write(`/${c.slug}/`, layout({
    title: [`${c.name} : agenda ${months[0].label}, prochaines dates et billets`, `${c.name} : agenda ${months[0].label} et billets`, `${c.name} : agenda et prochaines dates`].map(pageTitle).find((t) => t.length <= 65) || `${c.name} : agenda`,
    description: `${c.intro} Dates, lieux et prix des prochains événements sur ${config.name}.`,
    pathname: `/${c.slug}/`,
    breadcrumbs: [{ name: c.name, url: `/${c.slug}/` }],
    jsonLd: [...(shown.length ? [itemList(shown)] : []), ...(cc ? [faqLd(cc.faq)] : [])],
    body: `<h1>${c.emoji} ${esc(c.name)}</h1>
<p class="lead">${esc(c.intro)}${list.length ? ` ${plural(list.length, 'événement')} à venir dans ${plural(inCities.length, 'ville')}${topCities.length > 1 ? `, surtout à ${esc(joinFr(topCities.slice(0, 3).map(([ci, n]) => `${ci.name} (${n})`)))}` : ''}.` : ''}</p>
${list.length ? `<h2>Les prochaines dates</h2>` : ''}
${grid(shown.length ? shown : list.slice(0, CAT_CAP), `Aucun événement « ${esc(c.name)} » à venir pour le moment.`)}
${list.length > shown.length ? `<p class="muted">Et ${plural(list.length - shown.length, 'autre date')}&nbsp;: choisissez une ville ou un mois ci-dessous pour tout voir.</p>` : ''}
${c.slug === 'festivals' && HAS_FEST_HUB ? `<section>
  <h2>🎪 Les fiches des festivals</h2>
  <p>Une page par festival, qui reste la même d'une édition à l'autre&nbsp;: dates, lieu, billets et hôtels.</p>
  ${chips([...[...festivals.values()].sort((a, b) => a.next[0].startDate - b.next[0].startDate).slice(0, 24).map((f) => ({ url: `/festival/${f.slug}/`, label: esc(f.name) })), { url: '/festival/', label: 'Tous les festivals →' }])}
</section>` : ''}
${inCities.length || TONIGHT_CATS.includes(c.slug) ? `<section>
  <h2>${esc(c.name)} par ville</h2>
  ${inCities.length || TONIGHT_CATS.includes(c.slug) ? chips([...(TONIGHT_CATS.includes(c.slug) && tonightCat(null, c.slug) ? [{ url: tonightCatUrl(null, c.slug), label: `🌙 ${esc(c.name)} ce soir` }] : []), ...inCities.map((ci) => ({ url: `/ville/${ci.slug}/${c.slug}/`, label: `${esc(c.name)} à ${esc(ci.name)}` }))]) : ''}
</section>` : ''}
${cc ? `<section class="prose">
  <h2>${esc(c.name)} : bien préparer sa sortie</h2>
  ${paras(cc.guide)}
  <h3>Nos conseils</h3>
  ${tipsHtml(cc.tips)}
</section>
<section>
  <h2>Questions fréquentes</h2>
  ${faqHtml(cc.faq)}
</section>` : ''}
${catMonthChips(null, c).length || yearChips(null, c).length || specialChips(c, false).length ? `<section><h2>${esc(c.name)} mois par mois</h2>${chips([...yearChips(null, c), ...specialChips(c, false), ...catMonthChips(null, c)])}</section>` : ''}
<section>
  <h2>Autres catégories</h2>
  ${chips(config.categories.filter((o) => o.slug !== c.slug).map((o) => ({ url: `/${o.slug}/`, label: `${o.emoji} ${esc(o.name)}` })))}
</section>`,
  }));
}

// Agendas auxquels on s'abonne (artiste, ville, salle) : fichier .ics relu par le téléphone ou Google Agenda
// toutes les 12 heures ; les nouvelles dates s'y ajoutent toutes seules.
const icsDate = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsDay = (iso, plus = 0) => new Date(Date.parse(iso.slice(0, 10)) + plus * 864e5).toISOString().slice(0, 10).replace(/-/g, '');
const icsText = (t) => String(t).replace(/([\\;,])/g, '\\$1').replace(/\n/g, '\\n');
// Lignes de plus de 75 octets repliées (RFC 5545).
const icsFold = (l) => { const out = []; let cur = ''; for (const ch of l) { if (Buffer.byteLength(cur + ch) > 73) { out.push(cur); cur = ' '; } cur += ch; } out.push(cur); return out.join('\r\n'); };
const icsEvent = (e) => ['BEGIN:VEVENT', `UID:${e.slug}@allonsy.live`, `DTSTAMP:${icsDate(NOW)}`,
  e.allDay ? `DTSTART;VALUE=DATE:${icsDay(e.start)}` : `DTSTART:${icsDate(e.startDate)}`,
  e.allDay ? `DTEND;VALUE=DATE:${icsDay(e.end || e.start, 1)}` : (e.endDate ? `DTEND:${icsDate(e.endDate)}` : null),
  `SUMMARY:${icsText(e.title)}`, `LOCATION:${icsText(`${e.venue}, ${e.address || e.city}`)}`,
  `DESCRIPTION:${icsText(`${e.description || ''} ${abs(e.url)}`)}`, `URL:${abs(e.url)}`, 'END:VEVENT'].filter(Boolean).map(icsFold);
const icsCal = (name, list) => [`BEGIN:VCALENDAR`, 'VERSION:2.0', `PRODID:-//${config.name}//FR`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
  icsFold(`X-WR-CALNAME:${icsText(name)}`), 'X-WR-TIMEZONE:Europe/Paris', 'REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H',
  ...list.filter((e) => !e.tbc && !e.demo && !e.past && !(e.endDate && e.endDate - e.startDate > 4 * 864e5)).slice(0, 300).flatMap(icsEvent), 'END:VCALENDAR'].join('\r\n') + '\r\n';
const SUB_T = {
  fr: { h: 'Suivre dans mon agenda', p: (n) => `Ajoutez l'agenda ${n} à votre téléphone : les nouvelles dates apparaissent toutes seules, sans rien faire.`, apple: '📱 iPhone, Mac, Outlook', google: 'Google Agenda', file: 'Fichier .ics' },
  it: { h: 'Segui nel mio calendario', p: (n) => `Aggiungi il calendario ${n} al telefono: le nuove date compaiono da sole.`, apple: '📱 iPhone, Mac, Outlook', google: 'Google Calendar', file: 'File .ics' },
  en: { h: 'Follow in my calendar', p: (n) => `Add the ${n} calendar to your phone: new dates appear on their own.`, apple: '📱 iPhone, Mac, Outlook', google: 'Google Calendar', file: '.ics file' },
};
// Écrit le fichier et renvoie l'encart d'abonnement (vide si aucune date).
function icsFeed(pathname, name, list, label, lang = 'fr') {
  const real = list.filter((e) => !e.tbc && !e.demo && !e.past);
  if (!real.length) return '';
  const file = `${pathname}agenda.ics`;
  fs.mkdirSync(path.join(DIST, pathname), { recursive: true });
  fs.writeFileSync(path.join(DIST, file), icsCal(name, real));
  const host = new URL(abs('/')).host;
  const T = SUB_T[lang];
  return `<aside class="subcal"><p class="subcal-h">📅 ${T.h}</p><p>${esc(T.p(label))}</p><p class="actions"><a class="btn btn-ghost btn-small" href="webcal://${host}${file}" rel="nofollow">${T.apple}</a><a class="btn btn-ghost btn-small" href="https://calendar.google.com/calendar/r?cid=${encodeURIComponent(`webcal://${host}${file}`)}" target="_blank" rel="noopener nofollow">${T.google}</a><a class="btn btn-ghost btn-small" href="${file}" rel="nofollow" download>${T.file}</a></p></aside>`;
}

// ---------- Pages ville : parler de la ville, pas seulement de son agenda ----------
// Présentation tirée de Wikipédia (data/cities-wiki.json, licence CC BY-SA, source affichée), chiffres de l'agenda,
// arrondissements (Paris, Lyon, Marseille, d'après le code postal des salles), l'année en un coup d'œil, lieux
// incontournables avec itinéraire en transports, et questions fréquentes. Rien d'inventé : tout vient des données.
const CITY_WIKI = fs.existsSync(path.join(ROOT, 'data/cities-wiki.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities-wiki.json'), 'utf8')) : {};
const ARR = { paris: /\b75(?:0(\d\d)|116)\b/, lyon: /\b6900(\d)\b/, marseille: /\b130(\d\d)\b/ };
const arrOf = (ci, e) => {
  const re = ARR[ci.slug];
  const m = re && (e.address || '').match(re);
  if (!m) return null;
  const n = m[1] ? Number(m[1]) : 16;
  return n >= 1 && n <= 20 ? n : null;
};
const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const INDOOR = ['spectacles', 'expositions', 'cinema', 'concerts', 'conferences'];
// Grandes salles d'une ville comparées : places et accès (data/salles.json).
const l2 = (big, name) => (big.length < 2 ? '' : `<h3>Les grandes salles de ${name} comparées</h3>
  <ul class="must-list">${big.map(({ v, n }) => {
    const s = SALLES.salles[v.slug];
    const i = v.info || {};
    return `<li><a class="must-name" href="/lieu/${v.slug}/">${esc(v.name)}</a> <small>${plural(n, 'événement')} à venir</small><span>👥 ${esc(i.capacity || s.capacite)}</span>${i.transit || s.acces ? `<span>🚇 ${esc(i.transit || s.acces)}</span>` : ''}</li>`;
  }).join('')}</ul>`);
function cityMore(ci, list) {
  const real = list.filter((e) => !e.demo);
  if (real.length < 5) return { html: '', faq: [] };
  const name = esc(ci.name);
  const out = [];
  const faq = [];
  const catN = config.categories.map((c) => [c, real.filter((e) => e.category === c.slug).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
  const vMap = new Map();
  for (const e of real) { const v = venueOf(e); if (!v) continue; const k = v.slug; if (!vMap.has(k)) vMap.set(k, { v, e, n: 0 }); vMap.get(k).n++; }
  const topV = [...vMap.values()].sort((a, b) => b.n - a.n);
  const dated = real.filter((e) => !e.tbc && !multiDay(e) && e.startDate - NOW < 90 * 864e5);
  const wd = WEEKDAYS.map((d, i) => [d, dated.filter((e) => new Date(`${startDay(e)}T12:00:00Z`).getUTCDay() === i).length]).sort((a, b) => b[1] - a[1]);
  const prices = real.filter((e) => e.price > 0).map((e) => e.price).sort((a, b) => a - b);
  const median = prices.length >= 5 ? prices[Math.floor(prices.length / 2)] : null;
  const free = freeOf(real);
  // 1. La ville en bref
  const w = CITY_WIKI[ci.slug];
  const stats = `À l'affiche à ${name}&nbsp;: ${plural(real.length, 'événement')}${vMap.size ? ` dans ${vMap.size} ${vMap.size > 1 ? 'lieux suivis' : 'lieu suivi'} par ${esc(config.name)}` : ''}, surtout ${esc(joinFr(catN.slice(0, 3).map(([c, n]) => `${lower(c.name)} (${n})`)))}.`
    + (dated.length >= 20 && wd[0][1] > wd[6][1] ? ` Le jour le plus animé est le ${wd[0][0]}.` : '')
    + (median ? ` Prix médian d'un billet&nbsp;: ${esc(euro(median))}.` : '')
    + (free.length ? ` ${free.length > 1 ? `${free.length} sorties sont gratuites` : 'Une sortie est gratuite'}.` : '');
  out.push(`<section class="prose city-about">
  <h2>${name} en bref</h2>
  ${w ? `<blockquote class="city-wiki"><p>${esc(w.x)}</p><footer>Source&nbsp;: <a href="${esc(w.u)}" target="_blank" rel="noopener">Wikipédia, article «&nbsp;${esc(w.t)}&nbsp;»</a>, texte sous licence CC BY-SA 4.0.</footer></blockquote>` : ''}
  <p>${stats}</p>
</section>`);
  // 1 bis. Conseils pratiques des grandes villes : quartiers avec leurs salles, grandes salles comparées, retour et aéroport.
  const vp = VILLES_P.villes[ci.slug];
  const big = topV.filter((x) => SALLES.salles[x.v.slug] && (SALLES.salles[x.v.slug].capacite || (x.v.info || {}).capacity));
  if (vp) {
    out.push(`<section id="quartiers">
  <h2>Où sortir à ${name}, quartier par quartier</h2>
  <ul class="arr-list">${vp.quartiers.map(([q, t, vs]) => {
    const l = vs.map((s) => (Array.isArray(s) ? { v: { slug: s[0], name: s[1] } } : vMap.get(s))).filter(Boolean);
    return `<li><strong>${esc(q)}</strong><span>${esc(t)}</span>${l.length ? `<span>${l.map(({ v, n }) => `<a href="/lieu/${v.slug}/">${esc(v.name)}</a>${n ? ` <small>(${n})</small>` : ''}`).join(' · ')}</span>` : ''}</li>`;
  }).join('')}</ul>
  ${l2(big, name)}
  <h3>Rentrer le soir${vp.aeroport ? ', arriver en avion' : ''}</h3>
  <dl class="facts">
    <div><dt>🌙 Le retour</dt><dd>${esc(vp.retour)}</dd></div>
    ${vp.aeroport ? `<div><dt>✈️ Depuis l'aéroport</dt><dd>${esc(vp.aeroport)}</dd></div>` : ''}
    ${vp.astuce ? `<div><dt>💡 À savoir</dt><dd>${esc(vp.astuce)}</dd></div>` : ''}
  </dl>
  <p class="muted"><small>Vérifié le ${esc(fmtDate({ start: VILLES_P.controle, startDate: new Date(`${VILLES_P.controle}T12:00:00Z`) }, DAY).replace(/^1 /, '1er '))}. Les horaires peuvent changer&nbsp;: regardez le site du réseau de transport le jour même. Sources&nbsp;: ${vp.sources.map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener nofollow">${esc(n)}</a>`).join(', ')}.</small></p>
</section>`);
  }
  // 2. Arrondissements
  if (ARR[ci.slug]) {
    const by = new Map();
    for (const e of real) { const a = arrOf(ci, e); if (!a) continue; if (!by.has(a)) by.set(a, []); by.get(a).push(e); }
    const arr = [...by].filter(([, l]) => l.length >= 3).sort((a, b) => b[1].length - a[1].length).slice(0, 10);
    if (arr.length >= 3) {
      out.push(`<section class="city-arr">
  <h2>Sortir par arrondissement</h2>
  <p>Les arrondissements de ${name} qui accueillent le plus d'événements en ce moment, avec leurs salles.</p>
  <ul class="arr-list">${arr.map(([a, l]) => {
    const vs = uniq(l.map((e) => venueOf(e)).filter(Boolean).map((v) => JSON.stringify([v.slug, v.name]))).map((x) => JSON.parse(x)).slice(0, 4);
    return `<li><strong>${a === 1 ? '1er' : `${a}e`} arrondissement</strong> <small>${plural(l.length, 'événement')}</small>${vs.length ? `<span>${vs.map(([sl, n]) => `<a href="/lieu/${sl}/">${esc(n)}</a>`).join(' · ')}</span>` : ''}</li>`;
  }).join('')}</ul>
</section>`);
    }
  }
  // 3. L'année à … : mois par mois et grands rendez-vous récurrents
  const ms = months.map((m) => [m, monthStarting(real, m).length]).filter(([, n]) => n);
  const fests = [...festivals.values()].filter((f) => f.next.some((e) => e.citySlug === ci.slug)).sort((a, b) => a.next[0].startDate - b.next[0].startDate).slice(0, 12);
  const okMonth = new Set(cityMonths(ci.slug).map((m) => m.slug));
  if (ms.length >= 3 || fests.length) {
    const max = Math.max(...ms.map(([, n]) => n));
    out.push(`<section class="city-year">
  <h2>L'année à ${name}</h2>
  ${ms.length >= 3 ? `<p>Le nombre d'événements annoncés à ${name}, mois par mois${ms.length > 1 ? ` (le plus chargé&nbsp;: ${esc(ms.slice().sort((a, b) => b[1] - a[1])[0][0].label)})` : ''}.</p>
  <ol class="year-bars">${ms.map(([m, n]) => `<li>${okMonth.has(m.slug) ? `<a href="/ville/${ci.slug}/${m.slug}/">` : '<span>'}<b>${esc(capF(m.label))}</b><i style="--w:${Math.max(4, Math.round((n / max) * 100))}%"></i><small>${n}</small>${okMonth.has(m.slug) ? '</a>' : '</span>'}</li>`).join('')}</ol>` : ''}
  ${fests.length ? `<h3>Les grands rendez-vous</h3>
  ${chips(fests.map((f) => ({ url: `/festival/${f.slug}/`, label: `🎪 ${esc(f.name)} <small>${esc(fmtDate(f.next[0], { month: 'long', year: 'numeric' }))}</small>` })))}` : ''}
</section>`);
  }
  // 4 et 5. Lieux incontournables, avec l'itinéraire en transports en commun
  const must = topV.filter((x) => x.e.address).slice(0, 6);
  if (must.length >= 2) {
    out.push(`<section class="city-must">
  <h2>Les lieux les plus actifs de ${name}</h2>
  <p>Les salles et lieux qui programment le plus d'événements à ${name}, et comment y aller en transports en commun.</p>
  <ul class="must-list">${must.map(({ v, e, n }) => `<li><a class="must-name" href="/lieu/${v.slug}/">${esc(v.name)}</a> <small>${plural(n, 'événement')} à venir</small><span>${esc(e.address)}</span><a class="must-go" href="https://www.google.com/maps/dir/?api=1&amp;destination=${encodeURIComponent(`${v.name}, ${e.address}`)}&amp;travelmode=transit" target="_blank" rel="noopener nofollow">🚇 Itinéraire en transports</a></li>`).join('')}</ul>
</section>`);
  }
  // 7. Questions fréquentes (réponses tirées de l'agenda)
  const link = (u, t) => `<a href="${u}">${t}</a>`;
  const indoor = catN.filter(([c]) => INDOOR.includes(c.slug) && hasCityCat({ citySlug: ci.slug, category: c.slug }));
  if (indoor.length) faq.push([`Que faire à ${ci.name} quand il pleut ?`, `Les sorties en intérieur ne manquent pas&nbsp;: ${joinFr(indoor.slice(0, 4).map(([c, n]) => `${link(`/ville/${ci.slug}/${c.slug}/`, lower(c.name))} (${n})`))}. Toutes les dates sont dans l'agenda de ${name}.`]);
  const wk = weekendOf(real).filter((e) => !e.tbc);
  if (wk.length) faq.push([`Que faire à ${ci.name} ce week-end ?`, `${plural(wk.length, 'événement')} ce week-end, dont ${joinFr(wk.slice(0, 3).map((e) => link(e.url, esc(e.title))))}. ${wkCities.includes(ci) ? link(`/ville/${ci.slug}/ce-week-end/`, `Tout le programme du week-end à ${name}`) + '.' : ''}`]);
  const sun = dated.filter((e) => new Date(`${startDay(e)}T12:00:00Z`).getUTCDay() === 0);
  if (sun.length >= 2) faq.push([`Où sortir le dimanche à ${ci.name} ?`, `${plural(sun.length, 'événement')} un dimanche dans les trois prochains mois, par exemple ${joinFr(sun.slice(0, 3).map((e) => `${link(e.url, esc(e.title))} (${esc(fmtDate(e, { day: 'numeric', month: 'long' }))})`))}.`]);
  if (free.length) faq.push([`Y a-t-il des sorties gratuites à ${ci.name} ?`, `Oui&nbsp;: ${free.length > 1 ? `${free.length} sorties gratuites` : 'une sortie gratuite'} en ce moment${free.length >= 3 ? `, à retrouver sur la page ${link(`/ville/${ci.slug}/gratuit/`, `sorties gratuites à ${name}`)}` : `, dont ${link(free[0].url, esc(free[0].title))}`}.`]);
  if (topV.length >= 3) faq.push([`Quelles salles programment le plus à ${ci.name} ?`, `En ce moment&nbsp;: ${joinFr(topV.slice(0, 5).map(({ v, n }) => `${link(`/lieu/${v.slug}/`, esc(v.name))} (${n})`))}.`]);
  if (median) faq.push([`Combien coûte une sortie à ${ci.name} ?`, `La moitié des billets annoncés coûtent moins de ${esc(euro(median))}${prices.length >= 10 ? `&nbsp;; les moins chers démarrent à ${esc(euro(prices[0]))}` : ''}.${cheapOK(ci) ? ` Voir les ${link(`/ville/${ci.slug}/petits-prix/`, `sorties à petits prix à ${name}`)}.` : ''}`]);
  if (vp) {
    faq.push([`Dans quel quartier sortir à ${ci.name} ?`, `${vp.quartiers.slice(0, 3).map(([q, t]) => `<strong>${esc(q)}</strong>&nbsp;: ${esc(lower(t))}`).join(' ')}`]);
    faq.push([`Comment rentrer le soir après un concert à ${ci.name} ?`, esc(vp.retour)]);
    if (vp.aeroport) faq.push([`Comment aller de l'aéroport au centre de ${ci.name} ?`, esc(vp.aeroport)]);
  }
  if (faq.length >= 2) out.push(`<section class="city-faq">
  <h2>Questions fréquentes sur ${name}</h2>
  <div class="faq">${faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${a}</p></details>`).join('')}</div>
</section>`);
  // Données structurées : texte seul, sans balises ni entités.
  const plain = (h) => h.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  return { html: out.join('\n'), faq: faq.length >= 2 ? faq.map(([q, a]) => [q, plain(a)]) : [] };
}
// Pages ville, et ville + catégorie
const CITY_CAT_MIN = 3;
// Pages ville plus légères (Paris dépassait 320 Ko et 1 200 liens) : la page principale renvoie vers
// les rubriques et les mois pour le reste du programme.
const CITY_MINI_CAP = 150; // 48 cartes + 102 lignes « Et aussi »
const CITY_VENUES_CAP = 40;
const CITY_OTHERS_CAP = 30;
const cityCount = upcoming.reduce((m, e) => m.set(e.citySlug, (m.get(e.citySlug) || 0) + 1), new Map());
for (const ci of cities) {
  const list = upcoming.filter((e) => e.citySlug === ci.slug);
  const cats = config.categories.filter((c) => list.some((e) => e.category === c.slug));
  const cg = content.cities[ci.slug];
  const venues = uniq(list.map((e) => e.venue));
  // « Prochain rendez-vous » : le premier qui commence à partir d'aujourd'hui (pas une exposition déjà ouverte).
  const next = list.find((e) => !e.tbc && e.startDate >= NOW) || list[0];
  const sameCountryAll = cities.filter((o) => o.country === ci.country && o.slug !== ci.slug);
  const sameCountry = [...sameCountryAll].sort((a, b) => (cityCount.get(b.slug) || 0) - (cityCount.get(a.slug) || 0)).slice(0, CITY_OTHERS_CAP).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const more = cityMore(ci, list);
  write(`/ville/${ci.slug}/`, layout({
    title: ((top) => [
      `Que faire à ${ci.name} ? Agenda ${months[0].label} : ${joinFr(top)}`,
      `Que faire à ${ci.name} ? Agenda ${months[0].label}`,
      `Que faire à ${ci.name} ? Agenda des sorties`,
    ].map(pageTitle).find((t) => t.length <= 65) || `Que faire à ${ci.name} ? Agenda`)(cats.map((c) => [c, list.filter((e) => e.category === c.slug).length]).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c]) => lower(c.name))),
    description: clipText(`Que faire à ${ci.name} : ${plural(list.length, 'sortie')} à venir — ${cats.map((c) => [c, list.filter((e) => e.category === c.slug).length]).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, n]) => `${lower(c.name)} (${n})`).join(', ')}.${weekendOf(list).length ? ` Ce week-end : ${plural(weekendOf(list).length, 'date')}.` : ''} Dates, lieux, prix et billets, mis à jour chaque jour.`, 160),
    pathname: `/ville/${ci.slug}/`,
    noindex: !hasReal(list),
    breadcrumbs: [{ name: ci.name, url: `/ville/${ci.slug}/` }],
    jsonLd: [...(list.length ? [itemList(list.slice(0, 100))] : []), ...(more.faq.length ? [faqLd(more.faq)] : [])],
    body: `<h1>Que faire à ${esc(ci.name)}&nbsp;?</h1>
<p class="lead">${list.length
    ? `${plural(list.length, 'événement')} à venir à ${esc(ci.name)}, ${esc(ci.country)}. Prochain rendez-vous&nbsp;: <a href="${next.url}">${esc(next.title)}</a>, ${esc(lower(when(next, true)))}.`
    : `Tous les événements et sorties à venir à ${esc(ci.name)}, ${esc(ci.country)}.`}</p>
${(() => {
  const r = tixCityTop(ci.slug);
  return r.length >= 3 ? `<section class="tix-city">
  <h2>🎟️ Billets en vente à ${esc(ci.name)}</h2>
  <div class="rail" data-rail>
    <button class="rail-btn prev" type="button" aria-label="Précédent">←</button>
    <div class="rail-track">${r.map((e) => card(e)).join('\n')}</div>
    <button class="rail-btn next" type="button" aria-label="Suivant">→</button>
  </div>
  <p class="muted tix-note">Billets vendus par ${esc(joinFr(uniq(r.map((e) => partnerName(e)))))}, billetterie officielle (lien partenaire, sans surcoût).</p>
</section>` : '';
})()}
${canAlertCity(ci.slug) ? alertForm({ city: ci.slug, compact: true, title: `📬 Le programme du week-end à ${esc(ci.name)}, chaque jeudi`, text: `Les meilleures sorties du week-end à ${esc(ci.name)} dans votre boîte mail. Gratuit.` }) : ''}
${icsFeed(`/ville/${ci.slug}/`, `Sorties à ${ci.name} (${config.name})`, list.filter((e) => ['concerts', 'spectacles', 'festivals', 'sport', 'expositions'].includes(e.category)), `des sorties à ${ci.name}`)}
${promoBox(promosIn(ci.slug), (l) => `<div class="grid">${l.map((e) => card(e)).join('')}</div>`)}
${prioList(PRIO.filter((e) => e.citySlug === ci.slug && !list.slice(0, GRID_CAP).includes(e)).slice(0, 20), `Les grands rendez-vous à venir à ${esc(ci.name)}`)}
${gridMore(list, `Aucun événement à venir à ${esc(ci.name)} pour le moment.`, `voir les rubriques et l'agenda par mois ci-dessous`, GRID_CAP, CITY_MINI_CAP)}
<section>
  <h2>Explorer ${esc(ci.name)} par envie ou par date</h2>
  ${chips(cats.map((c) => ({ url: `/ville/${ci.slug}/${c.slug}/`, label: `${c.emoji} ${esc(c.name)}` })))}
  ${datesNav(ci)}
</section>
${more.html}
${cg ? `<section class="prose">
  <h2>Sortir à ${esc(ci.name)}</h2>
  <p>${esc(cg.guide)}</p>
  <h3>Les grandes salles et lieux de ${esc(ci.name)}</h3>
  ${tipsHtml(cg.venues)}
  <h3>Se déplacer</h3>
  <p>${esc(cg.transport)}</p>
</section>` : ''}
${venues.length ? `<section class="prose">
  <h2>Où ont lieu les prochains événements&nbsp;?</h2>
  <p>Les événements actuellement à l'affiche à ${esc(ci.name)} se tiennent ${venues.length > 1 ? 'dans les lieux suivants' : 'au lieu suivant'}&nbsp;: ${joinFr([...venues].sort((a, b) => list.filter((e) => e.venue === b).length - list.filter((e) => e.venue === a).length).slice(0, CITY_VENUES_CAP).map((name) => {
    const ev = list.find((e) => e.venue === name);
    return venueUrl(ev) ? `<a href="${venueUrl(ev)}">${esc(name)}</a>` : esc(name);
  }))}${venues.length > CITY_VENUES_CAP ? `, et ${venues.length - CITY_VENUES_CAP} autres lieux (<a href="/lieux/">tous les lieux</a>)` : ''}. L'adresse exacte et le plan d'accès figurent sur chaque fiche.</p>
</section>` : ''}
${bookingModule(ci) || hotelBlock(null, ci)}
${tiqetsBlock(ci.slug, ci.name)}
${sameCountry.length ? `<section>
  <h2>Autres villes&nbsp;: ${esc(ci.country)}</h2>
  ${chips(sameCountry.map((o) => ({ url: `/ville/${o.slug}/`, label: esc(o.name) })))}
  ${sameCountryAll.length > sameCountry.length ? `<p><a href="/villes/">Toutes les villes →</a></p>` : ''}
</section>` : ''}`,
  }), { index: hasReal(list) });

  for (const c of cats) {
    const sub = list.filter((e) => e.category === c.slug);
    const real = sub.filter((e) => !e.demo);
    const lc = c.name.toLowerCase();
    // Données propres à la page : salles, prix, week-end, prochain rendez-vous.
    const byVenue = [...real.reduce((m, e) => m.set(e.venue, [...(m.get(e.venue) || []), e]), new Map())].sort((a, b) => b[1].length - a[1].length);
    const priced = real.filter((e) => e.price > 0);
    const pMin = priced.length ? Math.min(...priced.map((e) => e.price)) : null;
    const pMax = priced.length ? Math.max(...priced.map((e) => e.price)) : null;
    const eur = (n) => NF('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
    const freeN = real.filter((e) => e.price === 0).length;
    const wkN = weekendOf(real);
    const nextUp = real.find((e) => !e.tbc && e.startDate >= NOW);
    const partners = uniq(real.filter((e) => fnacUrl(e)).map((e) => partnerName(e)));
    const ccFaq = real.length ? [
      ...(nextUp ? [[`Quel est le prochain rendez-vous « ${c.name} » à ${ci.name} ?`, `${nextUp.title}, ${lower(when(nextUp, true))}, à ${nextUp.venue}.`]] : []),
      [`Que voir à ${ci.name} ce week-end (${lc}) ?`, wkN.length ? `${wkN.slice(0, 4).map((e) => e.title).join(', ')}${wkN.length > 4 ? ` et ${wkN.length - 4} autres` : ''}.` : `Rien d'annoncé ce week-end dans cette rubrique. Prochaine date : ${nextUp ? `${nextUp.title}, ${lower(when(nextUp, true))}` : 'voir la liste ci-dessus'}.`],
      [`Où voir des ${lc} à ${ci.name} ?`, `${byVenue.slice(0, 5).map(([v, l]) => `${v} (${plural(l.length, 'date')})`).join(', ')}${byVenue.length > 5 ? `, et ${byVenue.length - 5} autres lieux` : ''}.`],
      ...(pMin != null ? [[`Combien coûte une place ?`, `${pMin === pMax ? `Le prix relevé est de ${eur(pMin)}` : `Les prix relevés vont de ${eur(pMin)} à ${eur(pMax)} selon l'événement`}${freeN ? ` ; ${freeN} rendez-vous ${freeN > 1 ? 'sont gratuits' : 'est gratuit'}` : ''}.`]] : []),
      ...(partners.length ? [[`Où acheter les billets ?`, `Sur la billetterie officielle de chaque événement ; pour ${plural(real.filter((e) => fnacUrl(e)).length, 'date')}, directement sur ${joinFr(partners)} via le bouton « Billets » (lien partenaire, sans surcoût).`]] : []),
    ] : [];
    write(`/ville/${ci.slug}/${c.slug}/`, layout({
      title: [`${c.name} à ${ci.name} en ${months[0].name} et ${months[1].name} : agenda, billets`, `${c.name} à ${ci.name} : agenda ${months[0].label}, billets`, `${c.name} à ${ci.name} : prochaines dates`].map(pageTitle).find((t) => t.length <= 65) || `${c.name} à ${ci.name} : prochaines dates`,
      description: `${c.name} à ${ci.name} : ${sub.length} événement${sub.length > 1 ? 's' : ''} à venir (${sub.slice(0, 3).map((e) => e.title).join(', ')}). Dates, lieux, accès et billetterie officielle.`,
      pathname: `/ville/${ci.slug}/${c.slug}/`,
      // Une ou deux dates seulement : page utile pour naviguer, mais trop mince pour Google.
      noindex: real.length < CITY_CAT_MIN,
      breadcrumbs: [{ name: ci.name, url: `/ville/${ci.slug}/` }, { name: c.name, url: `/ville/${ci.slug}/${c.slug}/` }],
      jsonLd: [itemList(sub.slice(0, 100)), ...(ccFaq.length ? [faqLd(ccFaq)] : [])],
      body: `<h1>${c.emoji} ${esc(c.name)} à ${esc(ci.name)}</h1>
<p class="lead">${plural(sub.length, 'événement')} à venir à ${esc(ci.name)} dans la catégorie ${esc(c.name)}, ${((ds) => (ds.length > 1 ? `du ${esc(fmtDate(ds[0], DAY))} au ${esc(fmtDate(ds[ds.length - 1], DAY))}` : ds.length ? `le ${esc(fmtDate(ds[0], DAY))}` : 'dates à confirmer sur la billetterie'))(sub.filter((x) => !x.tbc))}. </p>
${gridMore(sub, '', `voir l'agenda par mois de ${esc(ci.name)}`)}
<section class="prose">
  <h2>Où voir des ${esc(lc)} à ${esc(ci.name)}&nbsp;?</h2>
  <p>${byVenue.length > 1 ? `${byVenue.length} lieux accueillent les prochaines dates. Les plus actifs&nbsp;: ` : 'Lieu&nbsp;: '}${byVenue.slice(0, 8).map(([v, l]) => `${venueOf(l[0]) ? `<a href="${venueUrl(l[0])}">${esc(v)}</a>` : esc(v)} (${plural(l.length, 'date')})`).join(', ')}${byVenue.length > 8 ? `, et ${byVenue.length - 8} autres` : ''}.</p>
  ${pMin != null ? `<p>Prix des places&nbsp;: ${pMin === pMax ? esc(eur(pMin)) : `de ${esc(eur(pMin))} à ${esc(eur(pMax))} selon l'événement`}${freeN ? `, et ${plural(freeN, 'rendez-vous gratuit')}` : ''}. ${wkN.length ? `Ce week-end, ${plural(wkN.length, 'date')} au programme.` : ''}</p>` : wkN.length ? `<p>Ce week-end, ${plural(wkN.length, 'date')} au programme.</p>` : ''}
</section>
${ccFaq.length ? `<section class="prose"><h2>Questions fréquentes</h2>${faqHtml(ccFaq)}</section>` : ''}
${content.categories[c.slug] ? `<section class="prose">
  <h2>${esc(c.name)} à ${esc(ci.name)}&nbsp;: nos conseils</h2>
  ${tipsHtml(content.categories[c.slug].tips)}
  ${cg ? `<p>${esc(cg.transport)}</p>` : ''}
</section>` : ''}
${catMonthChips(ci, c).length || yearChips(ci, c).length ? `<section><h2>${esc(c.name)} à ${esc(ci.name)} mois par mois</h2>${chips([...yearChips(ci, c), ...catMonthChips(ci, c)])}</section>` : ''}
<section>
  <h2>Voir aussi</h2>
  ${chips([...(TONIGHT_CATS.includes(c.slug) && tonightCat(ci, c.slug) ? [{ url: tonightCatUrl(ci, c.slug), label: `🌙 ${esc(c.name)} ce soir à ${esc(ci.name)}` }] : []), { url: `/ville/${ci.slug}/`, label: `Tous les événements à ${esc(ci.name)}` }, { url: `/${c.slug}/`, label: `${c.emoji} ${esc(c.name)} dans toutes les villes` }])}
</section>`,
    }), { index: real.length >= CITY_CAT_MIN });
  }
}

// Bloc « À faire sur place » : liens partenaires (spécifiques à la ville si renseignés dans site.config.json).
// Lien partenaire pour une ville : page de la ville via le lien de suivi (deeplink), sinon lien général.
function partnerUrl(key, citySlug) {
  const a = (config.affiliates || {})[key];
  if (!a || !a.default) return null;
  const page = a.cities[citySlug];
  if (!page) return { url: a.default, local: false };
  return { url: a.deeplink && !page.includes('tpm.lv') ? a.deeplink + encodeURIComponent(page) : page, local: true };
}
function tiqetsBlock(citySlug, cityName) {
  const aff = config.affiliates || {};
  const links = PARTNERS.filter(([key]) => aff[key] && aff[key].default)
    .map(([key, label]) => ({ label, ...partnerUrl(key, citySlug) }));
  if (!links.length) return '';
  const inCity = links.some((l) => l.local) ? ` à ${esc(cityName)}` : '';
  const transfer = partnerUrl('kiwitaxi', citySlug);
  return `<aside class="partner">
  <div>
    <p class="partner-kicker">À faire sur place</p>
    <h2>Musées, visites et attractions${inCity}</h2>
    <p>Profitez de votre venue${inCity} pour réserver un musée, une visite guidée ou une attraction, avec billets coupe-file et annulation souvent gratuite.</p>
  </div>
  <div class="partner-links">${links.map((l, n) => `<a class="btn${n ? ' btn-ghost' : ''}" href="${esc(l.url)}" target="_blank" rel="sponsored nofollow noopener">Voir sur ${l.label}</a>`).join('')}</div>
  ${transfer ? `<div class="partner-transfer">
    <p><strong>Arriver ${transfer.local ? `à ${esc(cityName)}` : 'sur place'} sans stress&nbsp;:</strong> ${transfer.local ? 'transfert avec chauffeur de l\'aéroport jusqu\'en ville' : 'transfert avec chauffeur depuis l\'aéroport ou la gare'}, à prix fixe réservé à l'avance.</p>
    <a class="btn btn-ghost" href="${esc(transfer.url)}" target="_blank" rel="sponsored nofollow noopener">Réserver un transfert</a>
  </div>` : ''}
  <p class="partner-note">Liens partenaires : ils peuvent nous valoir une commission, sans surcoût pour vous.</p>
</aside>`;
}

// Bloc « Dormir sur place » : hôtels sur escale.live (site partenaire), pré-remplis avec le lieu et les dates.
function hotelUrl({ place, citySlug, from, to, lang = 'fr' }) {
  const h = config.hotels;
  if (!h) return null;
  if (citySlug && h.cities[citySlug] && lang === 'fr') return h.site + h.cities[citySlug];
  const q = new URLSearchParams({ ville: place });
  if (from) {
    q.set('arrivee', from);
    q.set('depart', to);
  }
  q.set('adultes', '2');
  q.set('vue', 'carte'); // ouvre directement l'onglet Carte d'Escale
  q.set('lang', lang);
  return `${h.site}${h.search}?${q}`;
}
// Lien hôtel d'un événement, placé à côté des boutons d'achat : hôtels autour du lieu, arrivée le jour J,
// départ le lendemain (ou à la fin d'un festival ou d'une compétition de quelques jours).
const HOTEL_BTN = {
  fr: { btn: '🏨 Hôtels à proximité', small: 'Hôtel', night: (d) => `nuit du ${d}`, title: (v) => `Hôtels près de ${v}` },
  it: { btn: '🏨 Hotel vicini', small: 'Hotel', night: (d) => `notte del ${d}`, title: (v) => `Hotel vicino a ${v}` },
  en: { btn: '🏨 Hotels nearby', small: 'Hotel', night: (d) => `night of ${d}`, title: (v) => `Hotels near ${v}` },
};
function stayOf(e) {
  const start = (e.start || '').slice(0, 10);
  if (!start || e.tbc || start < isoDay(NOW)) return { from: null, to: null };
  const end = (e.end || '').slice(0, 10);
  const next = isoDay(new Date(Date.parse(`${start}T12:00:00Z`) + 864e5));
  const stay = ['festivals', 'sport'].includes(e.category) && end > start && Date.parse(end) - Date.parse(start) <= 4 * 864e5;
  return { from: start, to: stay ? isoDay(new Date(Date.parse(`${end}T12:00:00Z`) + 864e5)) : next };
}
const hotelOf = (e, lang = 'fr') => (!config.hotels || e.past || e.demo ? null : hotelUrl({ place: `${e.venue}, ${e.city}`, ...stayOf(e), lang }));
// Lien sous le bouton « Acheter » de l'encart Billets.
const tixHotel = (e, lang = 'fr') => {
  const u = hotelOf(e, lang);
  if (!u) return '';
  const { from } = stayOf(e);
  const T = HOTEL_BTN[lang];
  const loc = { fr: 'fr-FR', it: 'it-IT', en: 'en-GB' }[lang];
  return `<a class="tix-hotel" href="${esc(u)}" target="_blank" rel="noopener">${T.btn}${from ? ` <small>${esc(T.night(DTF(loc, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${from}T12:00:00Z`))))}</small>` : ''}</a>`;
};
// Petit bouton « Hôtel » d'une ligne de dates (pages artiste et salle).
const rowHotel = (e, lang = 'fr') => {
  const u = !e.tbc && hotelOf(e, lang);
  return u ? `<a class="btn btn-ghost btn-small tix-h" href="${esc(u)}" target="_blank" rel="noopener" title="${esc(HOTEL_BTN[lang].title(e.venue))}">🏨<span> ${HOTEL_BTN[lang].small}</span></a>` : '';
};
// Lien « Venir en avion » vers la recherche de vols d'Escale (départ de Paris par défaut).
function ddmm(day) { return day.slice(8, 10) + day.slice(5, 7); }
// Codes des villes françaises et belges absentes de la liste des vols internationaux.
const EXTRA_IATA = { paris: 'PAR', lyon: 'LYS', marseille: 'MRS', bruxelles: 'BRU', nantes: 'NTE', toulouse: 'TLS', bordeaux: 'BOD', nice: 'NCE', strasbourg: 'SXB', lille: 'LIL', montpellier: 'MPL', rennes: 'RNS' };
function flightLink(citySlug, from, to, cityName, lang = 'fr') {
  const FT = FLIGHT_T[lang] || FLIGHT_T.fr;
  const f = config.flights;
  if (!f || !config.hotels || f.skip.includes(citySlug)) return null;
  const site = config.hotels.site;
  const iata = f.iata[citySlug] || EXTRA_IATA[citySlug];
  const tomorrow = addDays(parisDay, 1);
  const dep = from && from >= tomorrow ? from : (from ? tomorrow : addDays(parisDay, 30));
  const ret = to && to > dep ? to : addDays(dep, 3);
  // Données de la fenêtre « Trouver un vol » (départ localisé dans le navigateur, dates modifiables).
  const box = iata ? { to: iata, toName: cityName || '', dep, ret, base: site + f.search } : null;
  if (citySlug === 'paris' || (!from && f.pages[citySlug])) {
    return f.pages[citySlug] ? { url: site + f.pages[citySlug], box, label: FT.pick } : null;
  }
  if (!iata) return null;
  return { url: `${site}${f.search}${f.origin}${ddmm(dep)}${iata}${ddmm(ret)}1`, box, label: FT.auto(!!from) };
}
function hotelBlock(e, ci, lang = 'fr') {
  const h = config.hotels;
  if (!h) return '';
  const HT = HOTEL_T[lang] || HOTEL_T.fr;
  let url;
  let title;
  let text;
  let flight = null;
  if (e) {
    // Arrivée le jour de l'événement, départ le lendemain (ou à la fin d'un événement de quelques jours).
    const start = (e.start || '').slice(0, 10);
    let from = null;
    let to = null;
    if (start >= isoDay(NOW) && !e.tbc) {
      from = start;
      const end = (e.end || '').slice(0, 10);
      const next = isoDay(new Date(Date.parse(`${start}T12:00:00Z`) + 864e5));
      // Festival ou compétition de quelques jours : séjour jusqu'au dernier jour ; sinon une nuit.
      const stay = ['festivals', 'sport'].includes(e.category) && end > start && Date.parse(end) - Date.parse(start) <= 4 * 864e5;
      to = stay ? isoDay(new Date(Date.parse(`${end}T12:00:00Z`) + 864e5)) : next;
    }
    const cName = lang === 'fr' ? e.city : cityName({ slug: e.citySlug, name: e.city }, lang);
    url = hotelUrl({ place: `${e.venue}, ${e.city}`, from, to, lang });
    // Avion : mêmes dates que l'hôtel (sauf événement de longue durée : dates libres).
    const longEvent = Date.parse((e.end || e.start).slice(0, 10)) - Date.parse(e.start.slice(0, 10)) > 4 * 864e5;
    flight = flightLink(e.citySlug, longEvent ? null : from, longEvent ? null : to, cName, lang);
    title = HT.title(esc(e.venue));
    text = HT.text(from ? esc(DTF(HT.loc, { ...DAY, timeZone: 'UTC' }).format(new Date(`${from}T12:00:00Z`))) : '');
  } else {
    url = hotelUrl({ citySlug: ci.slug, place: `${ci.name}, ${ci.country}`, lang });
    flight = flightLink(ci.slug, null, null, ci.name, lang);
    title = HT.cityTitle(esc(ci.name));
    text = HT.cityText(esc(ci.name));
  }
  return `<aside class="partner partner-hotel">
  <div>
    <p class="partner-kicker">${flight ? HT.kick : HT.kick2}</p>
    <h2>${title}</h2>
    <p>${text}</p>
  </div>
  <div class="partner-links"><a class="btn" href="${esc(url)}" target="_blank" rel="noopener">${HT.see(esc(h.name))}</a></div>
  ${flight ? `<div class="partner-transfer">
    <p><strong>${HT.plane}&nbsp;:</strong> ${esc(flight.label)}.</p>
    <a class="btn btn-ghost" href="${esc(flight.url)}" target="_blank" rel="noopener"${flight.box ? ` data-flight='${esc(JSON.stringify({ ...flight.box, what: e ? e.title : '' }))}'` : ''}>✈️ ${HT.fly}</a>
  </div>` : ''}
  ${lang === 'fr' ? '' : `<p class="partner-note">${HT.note}</p>`}
</aside>`;
}

// Contenu commun aux pages par date.
function datePage({ pathname, title, description, h1, lead, crumbs, starting, ongoing, startLabel, ongoingLabel, empty, nav, extra = '', cap = 48, minIndex = 1, before = '', ld = [], summary = true }) {
  const all = [...starting, ...ongoing];
  const indexable = hasReal(all) && all.filter((e) => !e.demo).length >= minIndex;
  const free = all.filter((e) => e.price === 0).length;
  const catsIn = config.categories.filter((c) => all.some((e) => e.category === c.slug));
  const shownOngoing = ongoing.slice(0, cap);
  // Au plus 120 événements qui commencent : au-delà, la page devient trop lourde (Core Web Vitals).
  const shownStarting = starting.slice(0, 120);
  write(pathname, layout({
    title, description, pathname,
    noindex: !indexable,
    breadcrumbs: crumbs,
    jsonLd: all.length ? [itemList([...shownStarting, ...shownOngoing]), ...ld] : [],
    body: `<h1>${h1}</h1>
<p class="lead">${lead}</p>
${nav}
${before}
${starting.length ? `<section><h2>${startLabel}</h2>${grid(shownStarting, '')}${starting.length > shownStarting.length ? `<p class="muted">Et ${plural(starting.length - shownStarting.length, 'autre événement')}&nbsp;: choisissez une ville ci-dessus pour tout voir.</p>` : ''}</section>` : ''}
${shownOngoing.length ? `<section><h2>${ongoingLabel}</h2>${shownOngoing.length > 36 ? gridMore(shownOngoing, '', '', 24) : grid(shownOngoing, '')}${ongoing.length > shownOngoing.length ? `<p class="muted">Et ${plural(ongoing.length - shownOngoing.length, 'autre événement')} toujours à l'affiche, à retrouver dans les rubriques.</p>` : ''}</section>` : ''}
${all.length ? '' : `<p class="empty">${empty}</p>`}
${all.length && summary ? `<section class="prose">
  <h2>En résumé</h2>
  <p>${plural(all.length, 'événement')} au programme${catsIn.length ? `, dans ${plural(catsIn.length, 'catégorie')}&nbsp;: ${esc(joinFr(catsIn.map((c) => lower(c.name))))}` : ''}.${free ? ` Dont ${plural(free, 'sortie')} ${free > 1 ? 'gratuites' : 'gratuite'}.` : ''} Les horaires, tarifs et conditions d'accès figurent sur chaque fiche, avec le lien vers la billetterie officielle.</p>
  <p>Bon à savoir&nbsp;: les places des grands concerts et des matchs partent souvent plusieurs semaines à l'avance, alors que les expositions et les spectacles à l'affiche longtemps se réservent plus facilement à la dernière minute. Vérifiez toujours les horaires sur le site de l'organisateur avant de vous déplacer.</p>
</section>` : ''}
${extra}`,
  }), { index: indexable });
}

// Ce week-end : toutes les villes, puis chaque ville.
{
  const list = weekendOf(upcoming);
  const starting = list.filter((e) => startDay(e) >= wkFri);
  const ongoing = list.filter((e) => startDay(e) < wkFri);
  datePage({
    pathname: '/ce-week-end/',
    title: pageTitle(`Que faire ce week-end ? Sorties et événements (${wkShort})`),
    description: `Que faire ce week-end (${wkShort}) ? ${plural(list.length, 'événement')} : ${[...starting, ...ongoing].slice(0, 3).map((e) => e.title).join(', ')}… Concerts, spectacles, expos et sorties, avec dates, lieux et prix.`,
    h1: 'Que faire ce week-end&nbsp;?',
    lead: `Les sorties ${esc(wkRange)}&nbsp;: ${plural(list.length, 'événement')} dans ${plural(uniq(list.map((e) => e.citySlug)).length, 'ville')}, des concerts aux expositions.`,
    crumbs: [{ name: 'Ce week-end', url: '/ce-week-end/' }],
    starting, ongoing,
    startLabel: 'Ça commence ce week-end', ongoingLabel: 'Toujours à l\'affiche',
    empty: 'Aucun événement référencé pour ce week-end pour le moment.',
    nav: wkCities.length ? `<section><h2>Ce week-end, par ville</h2>${chips(wkCities.map((ci) => ({ url: `/ville/${ci.slug}/ce-week-end/`, label: esc(ci.name) })))}</section>` : '',
    extra: monthPages.length ? `<section><h2>Plus tard</h2>${datesNav()}</section>` : '',
  });
}
for (const ci of wkCities) {
  const list = weekendOf(upcoming.filter((e) => e.citySlug === ci.slug));
  const starting = list.filter((e) => startDay(e) >= wkFri);
  const ongoing = list.filter((e) => startDay(e) < wkFri);
  const venues = uniq([...starting, ...ongoing].map((e) => e.venue)).filter((v) => !/plusieurs lieux|divers lieux/i.test(v));
  datePage({
    pathname: `/ville/${ci.slug}/ce-week-end/`,
    title: pageTitle(`Que faire à ${ci.name} ce week-end ? (${wkShort})`),
    description: `Que faire à ${ci.name} ce week-end (${wkShort}) ? ${plural(list.length, 'sortie')} : ${[...starting, ...ongoing].slice(0, 3).map((e) => e.title).join(', ')}. Dates, horaires, lieux et prix.`,
    h1: `Que faire à ${esc(ci.name)} ce week-end&nbsp;?`,
    lead: `${plural(list.length, 'événement')} à ${esc(ci.name)} ${esc(wkRange)}${venues.length ? `, notamment ${venues.length > 1 ? 'à' : 'au lieu'} ${esc(joinFr(venues.slice(0, 4)))}` : ''}.`,
    crumbs: [{ name: ci.name, url: `/ville/${ci.slug}/` }, { name: 'Ce week-end', url: `/ville/${ci.slug}/ce-week-end/` }],
    starting, ongoing,
    startLabel: 'Ça commence ce week-end', ongoingLabel: 'Toujours à l\'affiche',
    empty: '',
    nav: '',
    extra: `${prioList(PRIO.filter((e) => e.citySlug === ci.slug && !list.includes(e)).slice(0, 12), `Et plus tard à ${esc(ci.name)} : les grands rendez-vous`)}${canAlertCity(ci.slug) ? cityAlert(ci) : ''}${hotelBlock(null, ci)}<section><h2>Voir aussi</h2>${chips([{ url: `/ville/${ci.slug}/`, label: `Tout l'agenda de ${esc(ci.name)}` }, { url: '/ce-week-end/', label: 'Ce week-end, toutes les villes' }, ...cityMonths(ci.slug).map((m) => ({ url: `/ville/${ci.slug}/${m.slug}/`, label: `${esc(ci.name)} en ${esc(m.label)}` }))])}</section>`,
  });
}

// Ce soir et demain : toutes les villes, puis chaque ville bien fournie.
{
  const todayTxt = dayFmt(parisDay, { weekday: 'long', day: 'numeric', month: 'long' });
  const tmTxt = dayFmt(tmDay, { weekday: 'long', day: 'numeric', month: 'long' });
  const tonight = (e) => hourOf(e) !== null && hourOf(e) >= 17 && startDay(e) === parisDay;
  const split = (list, day) => {
    const starting = list.filter((e) => startDay(e) === day).sort((a, b) => (hourOf(b) >= 17) - (hourOf(a) >= 17) || a.startDate - b.startDate);
    const ongoing = list.filter((e) => startDay(e) < day);
    return { starting, ongoing };
  };
  const dayPages = (ci) => {
    const base = ci ? upcoming.filter((e) => e.citySlug === ci.slug) : upcoming;
    const at = ci ? ` à ${ci.name}` : '';
    const atH = ci ? ` à ${esc(ci.name)}` : '';
    const pre = ci ? `/ville/${ci.slug}` : '';
    const crumb0 = ci ? [{ name: ci.name, url: `/ville/${ci.slug}/` }] : [];
    const other = (here) => `<section><h2>Voir aussi</h2>${chips([
      here === 'soir' ? { url: `${pre}/demain/`, label: `Demain${atH}` } : { url: `${pre}/ce-soir/`, label: `🌙 Ce soir${atH}` },
      ...(ci ? (wkCities.includes(ci) ? [{ url: `${pre}/ce-week-end/`, label: `📅 Ce week-end${atH}` }] : []) : [{ url: '/ce-week-end/', label: '📅 Ce week-end' }]),
      ...(here === 'soir' ? TONIGHT_CATS.filter((c) => tonightCat(ci, c)).map((c) => ({ url: tonightCatUrl(ci, c), label: `${catBySlug[c].emoji} ${esc(catBySlug[c].name)} ce soir${atH}` })) : []),
      ...(ci ? [{ url: `/ville/${ci.slug}/`, label: `Tout l'agenda de ${esc(ci.name)}` }] : [{ url: '/agenda/', label: 'Agenda par mois' }]),
      ...(!ci ? dayCities.map((c) => ({ url: `/ville/${c.slug}${here === 'soir' ? '/ce-soir/' : '/demain/'}`, label: `${here === 'soir' ? 'Ce soir' : 'Demain'} à ${esc(c.name)}` })) : []),
    ])}</section>${ci ? hotelBlock(null, ci) : ''}`;
    // Ce soir
    {
      const list = todayOf(base);
      const { starting, ongoing } = split(list, parisDay);
      const night = starting.filter(tonight);
      datePage({
        pathname: `${pre}/ce-soir/`,
        title: pageTitle(`Que faire ce soir${at} ? Sorties du ${todayTxt}`),
        description: `Que faire ce soir${at} (${todayTxt}) ? ${plural(list.length, 'sortie')} : ${headlines(starting.length ? starting : ongoing).join(', ')}. Horaires, lieux et prix, mis à jour chaque jour.`,
        h1: `Que faire ce soir${atH}&nbsp;?`,
        lead: `Le programme du ${esc(todayTxt)}${atH}&nbsp;: ${night.length ? `${plural(night.length, 'événement')} en soirée, ` : ''}${plural(list.length, 'sortie')} au total, concerts, spectacles, expositions et rendez-vous du jour. Page mise à jour chaque nuit.`,
        crumbs: [...crumb0, { name: 'Ce soir', url: `${pre}/ce-soir/` }],
        starting, ongoing, minIndex: 3,
        startLabel: night.length ? 'Ce soir et aujourd\'hui' : 'Aujourd\'hui', ongoingLabel: 'Toujours à l\'affiche aujourd\'hui',
        empty: `Aucun événement référencé ce soir${atH} pour le moment. Voyez plutôt <a href="${pre}/demain/">demain</a> ou <a href="${ci ? `/ville/${ci.slug}/` : '/agenda/'}">l'agenda complet</a>.`,
        nav: '', extra: other('soir'),
      });
    }
    // Concerts ce soir, spectacles ce soir
    for (const cat of TONIGHT_CATS) {
      if (!tonightCat(ci, cat)) continue;
      const c = catBySlug[cat];
      const lc = lower(c.name);
      const list = todayOf(base.filter((e) => e.category === cat));
      const { starting, ongoing } = split(list, parisDay);
      const night = starting.filter(tonight);
      const upcomingCat = base.filter((e) => !e.tbc && e.category === cat && startDay(e) > parisDay).slice(0, 12);
      const pathname = tonightCatUrl(ci, cat);
      datePage({
        pathname,
        title: pageTitle(`${c.name} ce soir${at} : programme du ${todayTxt}`),
        description: list.length
          ? `${c.name} ce soir${at} (${todayTxt}) : ${headlines(starting.length ? starting : ongoing).join(', ')}. ${plural(list.length, 'date')}, horaires, salles et billets.`
          : `${c.name}${at} : pas de date ce soir (${todayTxt}). Les prochaines : ${headlines(upcomingCat).join(', ')}. Horaires, salles et billets.`,
        h1: `${esc(c.name)} ce soir${atH}`,
        lead: list.length
          ? `${night.length ? `${plural(night.length, 'rendez-vous')} en soirée le ${esc(todayTxt)}${atH}` : `Le programme du ${esc(todayTxt)}${atH}`}&nbsp;: ${esc(lc)}, salles, horaires et prix. Page mise à jour chaque nuit.`
          : `Pas de ${esc(lc)} référencés ce soir${atH}. Voici les prochaines dates, mises à jour chaque nuit.`,
        crumbs: [...crumb0, { name: c.name, url: ci ? `/ville/${ci.slug}/${cat}/` : `/${cat}/` }, { name: 'Ce soir', url: pathname }],
        starting: list.length ? starting : upcomingCat, ongoing: list.length ? ongoing : [], minIndex: 1,
        startLabel: list.length ? (night.length ? 'Ce soir' : 'Aujourd\'hui') : 'Prochaines dates', ongoingLabel: 'Toujours à l\'affiche aujourd\'hui',
        empty: `Aucune date pour le moment. Voyez <a href="${ci ? `/ville/${ci.slug}/${cat}/` : `/${cat}/`}">tout le programme</a>.`,
        nav: '', extra: `<section><h2>Voir aussi</h2>${chips([
          { url: `${pre}/ce-soir/`, label: `🌙 Toutes les sorties ce soir${atH}` },
          { url: `${pre}/demain/`, label: `Demain${atH}` },
          { url: ci ? `/ville/${ci.slug}/${cat}/` : `/${cat}/`, label: `Tous les ${esc(lc)}${atH}` },
          ...TONIGHT_CATS.filter((o) => o !== cat && tonightCat(ci, o)).map((o) => ({ url: tonightCatUrl(ci, o), label: `${catBySlug[o].emoji} ${esc(catBySlug[o].name)} ce soir${atH}` })),
          ...(!ci ? dayCities.filter((x) => tonightCat(x, cat)).map((x) => ({ url: tonightCatUrl(x, cat), label: `${esc(c.name)} ce soir à ${esc(x.name)}` })) : []),
        ])}</section>`,
      });
    }
    // Demain
    {
      const list = tomorrowOf(base);
      const { starting, ongoing } = split(list, tmDay);
      datePage({
        pathname: `${pre}/demain/`,
        title: pageTitle(`Que faire demain${at} ? Sorties du ${tmTxt}`),
        description: `Que faire demain${at} (${tmTxt}) ? ${plural(list.length, 'sortie')} : ${headlines(starting.length ? starting : ongoing).join(', ')}. Horaires, lieux et prix.`,
        h1: `Que faire demain${atH}&nbsp;?`,
        lead: `Le programme du ${esc(tmTxt)}${atH}&nbsp;: ${plural(list.length, 'sortie')}, dont ${plural(starting.length, 'événement')} qui ${starting.length > 1 ? 'ont' : 'a'} lieu ce jour-là. Page mise à jour chaque nuit.`,
        crumbs: [...crumb0, { name: 'Demain', url: `${pre}/demain/` }],
        starting, ongoing, minIndex: 3,
        startLabel: 'Demain', ongoingLabel: 'Toujours à l\'affiche demain',
        empty: `Aucun événement référencé demain${atH} pour le moment. Voyez <a href="${pre}/ce-soir/">ce soir</a> ou <a href="${ci ? `/ville/${ci.slug}/` : '/agenda/'}">l'agenda complet</a>.`,
        nav: '', extra: other('demain'),
      });
    }
  };
  dayPages(null);
  dayCities.forEach(dayPages);
}

// Agenda par mois : toutes les villes, puis chaque ville.
for (const m of monthPages) {
  const starting = monthStarting(upcoming, m);
  const ongoing = monthOngoing(upcoming, m);
  const inCities = cities.filter((ci) => cityMonths(ci.slug).includes(m));
  datePage({
    pathname: `/agenda/${m.slug}/`,
    title: pageTitle(`Agenda ${m.label} : concerts, spectacles, sorties`),
    description: `Que faire en ${m.label} ? ${plural(starting.length, 'événement')} au programme (${starting.slice(0, 3).map((e) => e.title).join(', ')}…), plus ${ongoing.length} toujours à l'affiche.`,
    h1: `Agenda de ${esc(m.label)}`,
    lead: `${plural(starting.length, 'événement')} ${starting.length > 1 ? 'commencent' : 'commence'} en ${esc(m.label)}${ongoing.length ? `, et ${plural(ongoing.length, 'autre')} ${ongoing.length > 1 ? 'se poursuivent' : 'se poursuit'}` : ''}&nbsp;: concerts, sport, spectacles, expositions et festivals.`,
    crumbs: [{ name: 'Agenda', url: '/agenda/' }, { name: m.label.charAt(0).toUpperCase() + m.label.slice(1), url: `/agenda/${m.slug}/` }],
    starting, ongoing,
    startLabel: `Ça commence en ${esc(m.name)}`, ongoingLabel: `Se poursuit en ${esc(m.name)}`,
    empty: '',
    nav: inCities.length ? chips(inCities.map((ci) => ({ url: `/ville/${ci.slug}/${m.slug}/`, label: `${esc(ci.name)} en ${esc(m.name)}` }))) : '',
    extra: `<section><h2>Autres périodes</h2>${datesNav()}</section>`,
  });
}
for (const ci of cities) {
  const cl = upcoming.filter((e) => e.citySlug === ci.slug);
  for (const m of cityMonths(ci.slug)) {
    const starting = monthStarting(cl, m);
    const ongoing = monthOngoing(cl, m);
    const cats = config.categories.filter((c) => starting.some((e) => e.category === c.slug));
    datePage({
      pathname: `/ville/${ci.slug}/${m.slug}/`,
      title: pageTitle(`Que faire à ${ci.name} en ${m.label} ? Agenda des sorties`),
      description: `${ci.name} en ${m.label} : ${plural(starting.length, 'événement')} (${starting.slice(0, 3).map((e) => e.title).join(', ')}…). Dates, lieux, prix et billetterie officielle.`,
      h1: `Que faire à ${esc(ci.name)} en ${esc(m.label)}&nbsp;?`,
      lead: `${plural(starting.length, 'événement')} à ${esc(ci.name)} en ${esc(m.label)}${cats.length ? ` (${esc(joinFr(cats.map((c) => lower(c.name))))})` : ''}${ongoing.length ? `, plus ${plural(ongoing.length, 'événement')} déjà à l'affiche` : ''}.`,
      crumbs: [{ name: ci.name, url: `/ville/${ci.slug}/` }, { name: m.label.charAt(0).toUpperCase() + m.label.slice(1), url: `/ville/${ci.slug}/${m.slug}/` }],
      starting, ongoing,
      startLabel: `Ça commence en ${esc(m.name)}`, ongoingLabel: `Se poursuit en ${esc(m.name)}`,
      empty: '',
      nav: '',
      extra: `<section><h2>Voir aussi</h2>${datesNav(ci)}${chips([{ url: `/ville/${ci.slug}/`, label: `Tout l'agenda de ${esc(ci.name)}` }, { url: `/agenda/${m.slug}/`, label: `Toutes les villes en ${esc(m.label)}` }])}</section>`,
    });
  }
}
// Catégorie × mois : « Concerts en janvier 2027 » (toutes villes) et « Concerts à Paris en janvier 2027 ».
for (const { ci, c, m, url } of catMonthPages) {
  const cl = upcoming.filter((e) => e.category === c.slug && !e.demo && (!ci || e.citySlug === ci.slug));
  const starting = monthStarting(cl, m);
  const ongoing = monthOngoing(cl, m);
  const at = ci ? ` à ${ci.name}` : '';
  const cityList = uniq(starting.map((e) => e.city)).sort((x, y) => starting.filter((e) => e.city === y).length - starting.filter((e) => e.city === x).length);
  const venuesN = uniq(starting.map((e) => e.venue)).length;
  const Mon = m.label.charAt(0).toUpperCase() + m.label.slice(1);
  datePage({
    pathname: url,
    title: pageTitle(`${c.name}${at} en ${m.label} : ${starting.length} dates et billets`),
    description: `${c.name}${at} en ${m.label} : ${plural(starting.length, 'date')} (${starting.slice(0, 3).map((e) => e.title).join(', ')}…). Salles, horaires, prix et billets.`,
    h1: `${c.emoji} ${esc(c.name)}${esc(at)} en ${esc(m.label)}`,
    lead: `${plural(starting.length, 'date')} en ${esc(m.label)}${ci ? '' : ` dans ${plural(cityList.length, 'ville')} (${esc(joinFr(cityList.slice(0, 5)))}${cityList.length > 5 ? '…' : ''})`}, dans ${plural(venuesN, 'salle')}${ongoing.length ? `, plus ${plural(ongoing.length, 'événement')} déjà à l'affiche` : ''}. Page mise à jour chaque nuit.`,
    crumbs: ci
      ? [{ name: ci.name, url: `/ville/${ci.slug}/` }, { name: c.name, url: `/ville/${ci.slug}/${c.slug}/` }, { name: Mon, url }]
      : [{ name: c.name, url: `/${c.slug}/` }, { name: Mon, url }],
    starting, ongoing,
    startLabel: `${esc(c.name)} en ${esc(m.name)}`, ongoingLabel: `Déjà à l'affiche et jusqu'en ${esc(m.name)}`,
    empty: '',
    nav: '',
    extra: `<section><h2>Voir aussi</h2>${chips([
      ...catMonthChips(ci, c).filter((x) => x.url !== url),
      ...(ci ? [{ url: `/ville/${ci.slug}/${c.slug}/`, label: `Tous les ${esc(lower(c.name))} à ${esc(ci.name)}` }, { url: `/ville/${ci.slug}/${m.slug}/`, label: `${esc(ci.name)} en ${esc(m.label)}` }]
        : [{ url: `/${c.slug}/`, label: `Tous les ${esc(lower(c.name))}` }, { url: `/agenda/${m.slug}/`, label: `Agenda de ${esc(m.label)}` }]),
      ...(ci ? [] : catMonthPages.filter((x) => x.ci && x.c === c && x.m === m).map((x) => ({ url: x.url, label: `${esc(c.name)} à ${esc(x.ci.name)}` }))),
    ])}</section>`,
  });
}

// Sorties gratuites : toutes les villes, puis chaque ville qui en compte au moins trois.
const freeCities = cities.filter((ci) => freeOf(upcoming.filter((e) => e.citySlug === ci.slug)).length >= 3);
function freePage(ci) {
  const list = freeOf(ci ? upcoming.filter((e) => e.citySlug === ci.slug) : upcoming);
  const wk = weekendOf(list);
  const rest = list.filter((e) => !wk.includes(e));
  const where = ci ? `à ${ci.name}` : '';
  const cats = config.categories.filter((c) => list.some((e) => e.category === c.slug));
  datePage({
    pathname: ci ? `/ville/${ci.slug}/gratuit/` : '/gratuit/',
    title: pageTitle(`Sorties gratuites${where ? ` ${where}` : ''} : ${list.length} idées à venir`),
    description: `Que faire gratuitement${where ? ` ${where}` : ''} ? ${plural(list.length, 'sortie gratuite')} : ${list.slice(0, 3).map((e) => e.title).join(', ')}… Expositions, concerts, spectacles et festivals à entrée libre.`,
    h1: `Sorties gratuites${where ? ` ${esc(where)}` : ''}`,
    lead: `${plural(list.length, 'événement')} à entrée libre${where ? ` ${esc(where)}` : ''}${cats.length ? `&nbsp;: ${esc(joinFr(cats.map((c) => lower(c.name))))}` : ''}. ${wk.length ? `Dont ${wk.length} ce week-end.` : ''} Certains demandent une réservation gratuite&nbsp;: le détail figure sur chaque fiche.`,
    crumbs: ci ? [{ name: ci.name, url: `/ville/${ci.slug}/` }, { name: 'Gratuit', url: `/ville/${ci.slug}/gratuit/` }] : [{ name: 'Sorties gratuites', url: '/gratuit/' }],
    starting: wk, ongoing: rest,
    startLabel: 'Gratuit ce week-end', ongoingLabel: wk.length ? 'Et aussi, prochainement' : 'Toutes les sorties gratuites à venir',
    empty: 'Aucune sortie gratuite référencée pour le moment.',
    nav: chips(config.categories.filter((c) => freeCatOK(ci, c)).map((c) => ({ url: ci ? `/ville/${ci.slug}/gratuit/${c.slug}/` : `/gratuit/${c.slug}/`, label: `${c.emoji} ${esc(FREE_CAT[c.slug])}` })))
      + (!ci && freeCities.length ? chips(freeCities.map((c) => ({ url: `/ville/${c.slug}/gratuit/`, label: `Gratuit à ${esc(c.name)}` }))) : ''),
    cap: 200,
    extra: `<section class="prose"><h2>Sortir sans dépenser&nbsp;: nos conseils</h2>${tipsHtml([
      'Réservez quand c\'est demandé : beaucoup d\'événements gratuits ont un nombre de places limité.',
      'Arrivez tôt pour les concerts et les festivals gratuits, souvent pris d\'assaut.',
      'Pensez aux premiers dimanches du mois et aux nocturnes : de nombreux musées sont alors gratuits ou moins chers.',
      'Vérifiez l\'horaire sur le site de l\'organisateur avant de vous déplacer.',
    ])}</section><section><h2>Voir aussi</h2>${chips([{ url: ci ? `/ville/${ci.slug}/ce-week-end/` : '/ce-week-end/', label: '📅 Ce week-end' }, { url: ci ? `/ville/${ci.slug}/` : '/agenda/', label: ci ? `Tout l'agenda de ${esc(ci.name)}` : 'Agenda par mois' }])}</section>`,
  });
}
freePage(null);
freeCities.forEach(freePage);

// ---------- Pages « intention de recherche » ----------
// « Que faire à Lyon avec des enfants », « sorties pas chères à Lille », « concerts gratuits à Paris » :
// uniquement à partir des événements réellement au programme, créées seulement quand il y en a assez.
// Titre entre guillemets, sans doubler ceux qu'il contient déjà.
const qt = (t) => (/^\s*[«"“]/.test(t) ? t.trim().replace(/^"(.*)"$/, '« $1 »').replace(/^“(.*)”$/, '« $1 »') : `« ${t} »`);
const eurFr = (n) => `${String(n).replace('.', ',')} €`;
const topVenues = (list, n = 4) => Object.entries(list.reduce((m, e) => ((m[e.venue] = (m[e.venue] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]).slice(0, n).map(([v]) => v);
const intentPages = [];
const intentQueue = [];
const intentUrls = new Set();
// Deux temps : on recense d'abord toutes les pages, pour que les liens « Voir aussi » pointent vers des pages qui existent.
function intentPage(def) { intentQueue.push(def); intentUrls.add(def.url); }
function renderIntent({ kind, ci, c, list, url, crumb, title, description, h1, lead, startLabel, ongoingLabel, faq, tips, see, nav = '' }) {
  const starting = list.filter((e) => !LONG_RUN(e));
  const ongoing = list.filter(LONG_RUN);
  intentPages.push({ kind, ci, c, url, n: list.length });
  datePage({
    pathname: url, title: pageTitle(title), description: description.slice(0, 300), h1, lead,
    crumbs: ci ? [{ name: ci.name, url: `/ville/${ci.slug}/` }, { name: crumb, url }] : [{ name: crumb, url }],
    starting, ongoing, startLabel, ongoingLabel, empty: '', nav, cap: ci ? 36 : 60, summary: false,
    ld: [faqLd(faq)],
    extra: `${tips ? `<section class="prose"><h2>${tips[0]}</h2>${tipsHtml(tips[1])}</section>` : ''}
<section><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>
<section><h2>Voir aussi</h2>${chips(see.filter((x) => x && (pages.includes(x.url) || intentUrls.has(x.url)) && x.url !== url))}</section>`,
  });
}
const whereOf = (ci) => (ci ? ` à ${ci.name}` : '');
const nextOf = (list) => list.filter((e) => !LONG_RUN(e))[0] || list[0];
// En famille
for (const ci of [null, ...cities]) {
  if (!famOK(ci)) continue;
  const list = famList(ci);
  const at = whereOf(ci);
  const wk = weekendOf(list).length;
  const free = freeOf(list).length;
  const cats = config.categories.filter((c) => list.some((e) => e.category === c.slug));
  const venues = topVenues(list);
  const nx = nextOf(list);
  const url = ci ? `/ville/${ci.slug}/en-famille/` : '/en-famille/';
  intentPage({
    kind: 'famille', ci, list, url, crumb: 'En famille',
    title: `Que faire${at} avec des enfants ? ${list.length} sorties en famille`,
    description: `Que faire${at} avec des enfants ? ${plural(list.length, 'sortie')} en famille${wk ? `, dont ${wk} ce week-end` : ''} : ${list.slice(0, 3).map((e) => e.title).join(', ')}… Spectacles jeune public, contes, cirque et expositions.`,
    h1: `Que faire${esc(at)} avec des enfants&nbsp;?`,
    lead: `${plural(list.length, 'sortie')} à partager en famille${esc(at)}&nbsp;: ${esc(joinFr(cats.map((c) => lower(c.name))))}.${wk ? ` ${wk} ont lieu ce week-end.` : ''}${free ? ` ${plural(free, 'sortie')} ${free > 1 ? 'sont gratuites' : 'est gratuite'}.` : ''} Sélection mise à jour chaque nuit à partir des fiches qui mentionnent le jeune public, les enfants ou les familles.`,
    startLabel: 'Les prochaines sorties en famille', ongoingLabel: 'Expositions et spectacles à l\'affiche',
    tips: ['Sortir avec des enfants : nos conseils', [
      'Regardez l\'âge conseillé sur chaque fiche : « dès 3 ans » ou « à partir de 6 ans » change tout pour un spectacle.',
      'Les séances jeune public du mercredi et du week-end partent vite pendant les vacances scolaires : réservez tôt.',
      'Pour les tout-petits, privilégiez les formats courts (moins d\'une heure) et les séances du matin ou du début d\'après-midi.',
      'Beaucoup de lieux accueillent les poussettes, mais pas tous : vérifiez l\'accès sur le site de l\'organisateur.',
    ]],
    faq: [
      [`Que faire${at} avec des enfants en ce moment ?`, `${config.name} recense ${plural(list.length, 'sortie')} adaptées aux familles${at}, par exemple ${list.slice(0, 3).map((e) => qt(e.title)).join(', ')}.`],
      ...(nx ? [[`Quelle est la prochaine sortie en famille${at} ?`, `${qt(nx.title)} ${whenSentence(nx)} (${nx.venue}${ci ? '' : `, ${nx.city}`}).`]] : []),
      ...(venues.length > 1 ? [[`Où emmener les enfants${at} ?`, `Les lieux les plus actifs pour le jeune public en ce moment : ${joinFr(venues)}.`]] : []),
      [`Y a-t-il des sorties gratuites pour les enfants${at} ?`, free ? `Oui : ${plural(free, 'sortie')} en famille ${free > 1 ? 'sont gratuites' : 'est gratuite'}, comme ${qt(freeOf(list)[0].title)}.` : `Pas pour le moment parmi les sorties en famille référencées${at}. Consultez aussi nos sorties gratuites, mises à jour chaque nuit.`],
    ],
    see: [ci ? { url: `/ville/${ci.slug}/`, label: `Tout l'agenda de ${esc(ci.name)}` } : null, { url: ci ? `/ville/${ci.slug}/gratuit/` : '/gratuit/', label: '🎁 Sorties gratuites' }, { url: ci ? `/ville/${ci.slug}/petits-prix/` : '/petits-prix/', label: '💶 Petits prix' }, { url: ci ? `/ville/${ci.slug}/ce-week-end/` : '/ce-week-end/', label: '📅 Ce week-end' }, { url: ci ? `/ville/${ci.slug}/spectacles/` : '/spectacles/', label: '🎭 Spectacles' }, ci ? null : null],
  });
}
// Petits prix (15 € ou moins)
for (const ci of [null, ...cities]) {
  if (!cheapOK(ci)) continue;
  const list = cheapList(ci);
  const at = whereOf(ci);
  const cats = config.categories.filter((c) => list.some((e) => e.category === c.slug)).sort((x, y) => list.filter((e) => e.category === y.slug).length - list.filter((e) => e.category === x.slug).length);
  const cheapest = [...list].sort((a, b) => a.price - b.price)[0];
  const under10 = list.filter((e) => e.price <= 10).length;
  const wk = weekendOf(list).length;
  const url = ci ? `/ville/${ci.slug}/petits-prix/` : '/petits-prix/';
  intentPage({
    kind: 'petits-prix', ci, list, url, crumb: 'Petits prix',
    title: `Sorties pas chères${at} : ${list.length} idées à ${CHEAP_MAX} € ou moins`,
    description: `Sortir${at} sans se ruiner : ${plural(list.length, 'événement')} à ${CHEAP_MAX} € ou moins (${list.slice(0, 3).map((e) => e.title).join(', ')}…). ${cats.slice(0, 3).map((c) => lower(c.name)).join(', ')}, avec les prix et les billets officiels.`,
    h1: `Sorties pas chères${esc(at)}&nbsp;: <em>${CHEAP_MAX}&nbsp;€ ou moins</em>`,
    lead: `${plural(list.length, 'événement')}${esc(at)} avec des billets à ${CHEAP_MAX}&nbsp;€ ou moins${under10 ? `, dont ${under10} à 10&nbsp;€ ou moins` : ''}&nbsp;: ${esc(joinFr(cats.map((c) => lower(c.name))))}.${wk ? ` ${wk} ce week-end.` : ''} Le prix indiqué est le tarif d'entrée le plus bas connu&nbsp;; il peut changer selon la catégorie de place.`,
    startLabel: 'Les prochaines sorties à petit prix', ongoingLabel: 'À l\'affiche pour plusieurs semaines',
    tips: ['Payer moins cher : nos conseils', [
      'Le prix affiché est le tarif de base : les tarifs réduits (étudiants, moins de 26 ans, demandeurs d\'emploi) sont souvent encore plus bas.',
      'Pour les concerts et les spectacles, les premières catégories de places partent en premier : achetez tôt pour avoir le meilleur prix.',
      'Comparez avec les sorties gratuites : expositions, concerts en plein air et festivals ont souvent une entrée libre.',
    ]],
    faq: [
      [`Que faire${at} pour pas cher ?`, `${config.name} recense ${plural(list.length, 'événement')}${at} à ${CHEAP_MAX} € ou moins, surtout : ${joinFr(cats.slice(0, 3).map((c) => lower(c.name)))}.`],
      [`Quelle est la sortie la moins chère${at} ?`, `${qt(cheapest.title)} ${whenSentence(cheapest)} (${cheapest.venue}${ci ? '' : `, ${cheapest.city}`}), avec des billets à partir de ${eurFr(cheapest.price)}.`],
      [`Les prix sont-ils à jour ?`, 'Ils proviennent des billetteries officielles et sont mis à jour chaque nuit. Le prix final dépend de la catégorie de place et des frais de la billetterie.'],
    ],
    see: [ci ? { url: `/ville/${ci.slug}/`, label: `Tout l'agenda de ${esc(ci.name)}` } : null, { url: ci ? `/ville/${ci.slug}/gratuit/` : '/gratuit/', label: '🎁 Sorties gratuites' }, { url: ci ? `/ville/${ci.slug}/en-famille/` : '/en-famille/', label: '👨‍👩‍👧 En famille' }, { url: ci ? `/ville/${ci.slug}/ce-week-end/` : '/ce-week-end/', label: '📅 Ce week-end' }],
  });
}
// Gratuit par catégorie : « Concerts gratuits à Paris », « Expositions gratuites ».
for (const ci of [null, ...cities]) {
  for (const c of config.categories) {
    if (!freeCatOK(ci, c)) continue;
    const list = freeCatList(ci, c);
    const at = whereOf(ci);
    const name = FREE_CAT[c.slug] || `${c.name} gratuits`;
    const venues = topVenues(list);
    const wk = weekendOf(list).length;
    const nx = nextOf(list);
    const url = ci ? `/ville/${ci.slug}/gratuit/${c.slug}/` : `/gratuit/${c.slug}/`;
    intentPage({
      kind: 'gratuit', ci, c, list, url, crumb: name,
      title: `${name}${at} : ${list.length} dates à venir`,
      description: `${name}${at} : ${plural(list.length, 'événement')} à entrée libre${wk ? `, dont ${wk} ce week-end` : ''}. ${list.slice(0, 3).map((e) => e.title).join(', ')}… Dates, lieux et conditions d'accès.`,
      h1: `${c.emoji} ${esc(name)}${esc(at)}`,
      lead: `${plural(list.length, 'événement')} gratuit${list.length > 1 ? 's' : ''}${esc(at)}${venues.length ? ` (${esc(joinFr(venues.slice(0, 3)))}…)` : ''}.${wk ? ` ${wk} ce week-end.` : ''} Certains demandent une réservation (gratuite)&nbsp;: le détail figure sur chaque fiche.`,
      startLabel: `Prochaines dates`, ongoingLabel: 'À l\'affiche pour plusieurs semaines',
      faq: [
        [`Où trouver des ${lower(name)}${at} ?`, `${config.name} en recense ${list.length}${at}${venues.length ? `, en particulier dans ces lieux : ${joinFr(venues)}` : ''}. La liste est mise à jour chaque nuit.`],
        ...(nx ? [[`Quel est le prochain rendez-vous gratuit ?`, `${qt(nx.title)} ${whenSentence(nx)} (${nx.venue}${ci ? '' : `, ${nx.city}`}).`]] : []),
        ['Faut-il réserver ?', 'Souvent non, mais certains événements gratuits ont des places limitées et demandent une inscription : vérifiez sur la fiche et sur le site de l\'organisateur.'],
      ],
      see: [{ url: ci ? `/ville/${ci.slug}/gratuit/` : '/gratuit/', label: `🎁 Toutes les sorties gratuites${esc(at)}` }, { url: ci ? `/ville/${ci.slug}/${c.slug}/` : `/${c.slug}/`, label: `${c.emoji} Tous les ${esc(lower(c.name))}${esc(at)}` }, ci ? { url: `/gratuit/${c.slug}/`, label: `${esc(name)} partout` } : null,
        ...(ci ? [] : cities.filter((x) => freeCatOK(x, c)).map((x) => ({ url: `/ville/${x.slug}/gratuit/${c.slug}/`, label: `${esc(name)} à ${esc(x.name)}` })))],
    });
  }
}
intentQueue.forEach(renderIntent);
console.log(`Pages d'intention : ${intentPages.filter((p) => p.kind === 'famille').length} « en famille », ${intentPages.filter((p) => p.kind === 'petits-prix').length} « petits prix », ${intentPages.filter((p) => p.kind === 'gratuit').length} « gratuit par catégorie ».`);

// Sommaire de l'agenda.
write('/agenda/', layout({
  title: pageTitle('Agenda des sorties : ce week-end et mois par mois'),
  description: `L'agenda ${config.name} mois par mois : ${monthPages.map((m) => m.label).join(', ')}. Concerts, sport, spectacles, expositions et festivals.`,
  pathname: '/agenda/',
  breadcrumbs: [{ name: 'Agenda', url: '/agenda/' }],
  body: `<h1>Agenda des sorties</h1>
<p class="lead">Choisissez une période pour voir tous les événements à venir, ou une ville pour un agenda plus précis.</p>
${datesNav()}
<section><h2>Par ville</h2>${chips(cities.map((ci) => ({ url: `/ville/${ci.slug}/`, label: esc(ci.name) })))}</section>`,
}));

// Partage : WhatsApp, menu de partage du téléphone (Instagram, Messenger, SMS…) ou copie du lien.
const shareBar = (e, link, lang = 'fr') => {
  const L = lang === 'it' ? { t: 'Condividi', wa: 'WhatsApp', copy: 'Copia il link', done: 'Link copiato', msg: `${e.title} – ${link}` }
    : lang === 'en' ? { t: 'Share', wa: 'WhatsApp', copy: 'Copy link', done: 'Link copied', msg: `${e.title} – ${link}` }
    : { t: 'Partager', wa: 'WhatsApp', copy: 'Copier le lien', done: 'Lien copié', msg: `${e.title} — ${link}` };
  return `<div class="share" aria-label="${L.t}"><span class="share-k">${L.t}</span><a class="share-b share-wa" href="https://wa.me/?text=${encodeURIComponent(L.msg)}" target="_blank" rel="noopener nofollow">${L.wa}</a><button type="button" class="share-b" data-share="${esc(link)}" data-share-title="${esc(e.title)}" data-done="${L.done}">${L.t}…</button><button type="button" class="share-b" data-copy="${esc(link)}" data-done="${L.done}">${L.copy}</button></div>`;
};

// Bloc « Billets » : une ligne par date (jour, salle, prix) avec le bouton d'achat de la billetterie partenaire,
// sinon le lien de la billetterie officielle, sinon la fiche de l'événement.
const ticketRows = (list, { max = 40, showCity = true, showVenue = true } = {}) => `<ol class="tix-list">${list.slice(0, max).map((e) => {
  const buy = fnacUrl(e);
  const where = [showVenue ? e.venue : '', showCity ? e.city : ''].filter(Boolean).join(' · ');
  const price = e.price === 0 ? 'Gratuit' : e.price > 0 ? priceOf(e) : '';
  return `<li class="tix-row">
  ${e.tbc ? `<span class="tix-date"><b>?</b><small>à confirmer</small></span>` : `<time class="tix-date" datetime="${esc(e.start)}"><b>${esc(fmtDate(e, { day: 'numeric' }))}</b><small>${esc(fmtDate(e, { month: 'short' }).replace('.', ''))} ${esc(fmtDate(e, { year: 'numeric' }))}</small></time>`}
  <div class="tix-info">${e.tbc ? `<span class="tix-t">${esc(e.title)}</span>` : `<a href="${e.url}">${esc(e.title)}</a>`}<small>${esc(when(e))}${where ? ` · ${esc(where)}` : ''}${price ? ` · <b>${esc(price)}</b>` : ''}${e.soldOut || /complet/i.test(e.booking || '') ? ' · <b class="tix-out">Complet</b>' : ''}</small></div>
  ${rowHotel(e)}${buy ? `<a class="btn btn-fnac btn-small" href="${esc(buy)}" target="_blank" rel="noopener nofollow sponsored" title="Lien partenaire ${esc(partnerName(e))}">🎟️ Acheter</a>`
    : e.ticketUrl && !e.past ? `<a class="btn btn-ghost btn-small" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">Billetterie</a>`
      : e.tbc ? '' : `<a class="btn btn-ghost btn-small" href="${e.url}">Infos</a>`}
</li>`;
}).join('\n')}</ol>${list.some((e) => fnacUrl(e)) ? '<p class="muted tix-note">🎟️ Acheter&nbsp;: lien partenaire (Fnac Spectacles ou TicketOne). Le prix ne change pas pour vous.</p>' : ''}`;

// ---------- Fiches festivals ----------
{
  const dayFr = (iso) => DTF('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
  const monthFr = (iso) => DTF('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
  const info = (f) => {
    const nx = f.next;
    const from = nx[0].start.slice(0, 10);
    const to = nx.map((e) => (e.end || e.start).slice(0, 10)).sort().pop();
    const range = from === to ? `le ${dayFr(from)}` : `du ${dayFr(from).replace(from.slice(0, 4) === to.slice(0, 4) ? ` ${from.slice(0, 4)}` : '', '')} au ${dayFr(to)}`;
    const cs = uniq(nx.map((e) => e.city));
    const vs = uniq(nx.map((e) => e.venue).filter((v) => v && v !== 'Multi-lieux'));
    const place = cs.length > 1 ? `dans ${cs.length} villes (${joinFr(cs.slice(0, 5))}${cs.length > 5 ? '…' : ''})`
      : vs.length === 1 ? `à ${vs[0]}, ${cs[0]}` : vs.length > 1 ? `dans ${vs.length} lieux ${festDe(cs[0])}` : `à ${cs[0]}`;
    const prices = nx.map((e) => e.price).filter((x) => x > 0);
    const min = prices.length ? Math.min(...prices) : null;
    const year = from.slice(0, 4) === to.slice(0, 4) ? from.slice(0, 4) : `${from.slice(0, 4)}-${to.slice(2, 4)}`;
    return { from, to, range, place, cs, vs, min, year, buy: nx.find((e) => fnacUrl(e)), free: nx.every((e) => e.price === 0) };
  };
  const all = [...festivals.values()].sort((a, b) => a.next[0].startDate - b.next[0].startDate);
  for (const f of all) {
    const I = info(f);
    const first = f.next[0];
    const url = `/festival/${f.slug}/`;
    const name = esc(f.name);
    const others = all.filter((o) => o !== f && o.next.some((e) => I.cs.includes(e.city))).slice(0, 8);
    const sameMonth = all.filter((o) => o !== f && !others.includes(o) && info(o).from.slice(0, 7) === I.from.slice(0, 7)).slice(0, 8 - others.length);
    const pastYears = uniq(f.last.map((e) => e.start.slice(0, 4))).filter((y) => y !== I.from.slice(0, 4));
    const faq = [
      f.partial ? [`Quels concerts de ${f.name} ${I.year} sont annoncés ?`, `${joinFr(f.next.map((e) => e.title.replace(/\s(?:aux|à|au)\s.*$/, '')).slice(0, 6))} (${I.range}). Le programme complet est publié sur le site officiel du festival.`] : [`Quand a lieu ${f.name} ${I.year} ?`, `${f.name} ${I.year} a lieu ${I.range}${f.next.length > 1 ? `, avec ${f.next.length} dates au programme` : ''}.`],
      [`Où se déroule ${f.name} ?`, `${f.name} se déroule ${I.place}.`],
      ...(I.min ? [[`Combien coûtent les billets pour ${f.name} ?`, `Les billets sont à partir de ${euro(I.min)} selon la date et la formule choisies, d'après la billetterie officielle.`]] : I.free ? [[`${f.name} est-il gratuit ?`, `Oui, l'entrée est annoncée gratuite.`]] : []),
      ...(I.buy ? [[`Où acheter les billets pour ${f.name} ?`, `Sur ${partnerName(I.buy)}, billetterie officielle, avec le bouton « Billets » de cette page (lien partenaire, sans surcoût).`]] : []),
      ...(config.hotels ? [[`Où dormir près de ${f.name} ?`, `Le bouton « Hôtels à proximité » affiche les hôtels autour ${I.vs.length === 1 ? `de ${I.vs[0]}` : `du festival`}, pour la nuit ${I.from === I.to ? 'du festival' : 'de votre choix'}.`]] : []),
    ];
    write(url, layout({
      title: [`${f.name} ${I.year} : dates, lieu et billets`, `${f.name} ${I.year} : dates et billets`, `${f.name} ${I.year}`].map(pageTitle).find((t) => t.length <= 65) || `${f.name} ${I.year}`,
      description: cutText(`${f.name} ${I.year} ${I.range} ${I.place}. ${f.next.length > 1 ? `${f.next.length} dates, ` : ''}${I.min ? `billets dès ${euro(I.min)}, ` : ''}programme, accès et hôtels à proximité.`, 158),
      pathname: url,
      image: (f.next.find((e) => e.image) || {}).image,
      breadcrumbs: [{ name: 'Festivals', url: '/festival/' }, { name: f.name, url }],
      jsonLd: [itemList(f.next.filter(hasEventPage)), faqLd(faq)],
      body: `<p class="eyebrow">Festival · ${esc(joinFr(I.cs.slice(0, 3)))}</p>
<h1>${name} <em>${esc(I.year)}</em></h1>
<p class="lead">${f.partial ? `${f.next.length > 1 ? `${f.next.length} concerts` : 'Un concert'} de ${name} ${esc(I.year)} à l'agenda, <strong>${esc(I.range)}</strong> ${esc(I.place)}. Le programme complet est sur le site officiel du festival.` : `${name} ${esc(I.year)} a lieu <strong>${esc(I.range)}</strong> ${esc(I.place)}.${f.next.length > 1 ? ` ${f.next.length} dates au programme.` : ''}`}</p>
${I.buy || hotelOf(first) ? `<div class="tixbox">
  <div><p class="tix-k">Billets</p><p class="tix-v">${esc(I.min ? `Dès ${euro(I.min)}` : I.free ? 'Gratuit' : 'Tarifs en ligne')}</p><p class="tix-s">${esc(I.range.replace(/^le |^du /, ''))}</p></div>
  <div class="tix-buy">${I.buy ? `<a class="btn btn-fnac" href="${esc(fnacUrl(I.buy))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Billets <small>${esc(partnerName(I.buy))} · lien partenaire</small></a>` : first.ticketUrl ? `<a class="btn" href="${esc(first.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">Billetterie officielle</a>` : ''}${tixHotel(first)}</div>
</div>` : ''}
<section>
  <h2>${f.next.length > 1 ? `Les ${f.next.length} dates de ${name} ${esc(I.year)}` : `${name} ${esc(I.year)} : la date`}</h2>
  ${ticketRows(f.next, { showCity: I.cs.length > 1 })}
</section>
${pastYears.length ? `<section>
  <h2>Éditions précédentes</h2>
  <p>${name} a déjà figuré à l'agenda en ${joinFr(pastYears)}. Cette page reste la même d'une année sur l'autre&nbsp;: gardez-la pour retrouver les dates de la prochaine édition.</p>
</section>` : ''}
${others.length || sameMonth.length ? `<section>
  <h2>${others.length ? `Autres festivals ${I.cs.length === 1 ? `à ${esc(I.cs[0])}` : 'dans ces villes'}` : `Autres festivals en ${monthFr(I.from)}`}</h2>
  ${chips([...others, ...sameMonth].map((o) => ({ url: `/festival/${o.slug}/`, label: `🎪 ${esc(o.name)} <small>${esc(info(o).range.replace(/^le |^du /, ''))}</small>` })))}
</section>` : ''}
<section>
  <h2>Questions fréquentes</h2>
  ${faqHtml(faq)}
</section>
<p>${chips([{ url: '/festival/', label: '🎪 Tous les festivals' }, { url: '/festivals/', label: '📅 Agenda des festivals' }, ...I.cs.slice(0, 2).map((c) => { const ci = cities.find((x) => x.name === c); return ci ? { url: `/ville/${ci.slug}/`, label: `📍 Sortir à ${esc(c)}` } : null; }).filter(Boolean)])}</p>`,
    }));
  }
  // Fiches en attente de la prochaine édition.
  for (const r of festDormant) {
    const url = `/festival/${r.slug}/`;
    const name = esc(r.name);
    const last = `${r.range} ${r.place}`;
    const nextYear = String(Math.max(+r.to.slice(0, 4) + 1, NOW.getUTCFullYear()));
    const sameCity = all.filter((o) => o.next.some((e) => (r.cities || []).includes(e.citySlug))).slice(0, 8);
    const sameMonth = all.filter((o) => !sameCity.includes(o) && info(o).from.slice(5, 7) === r.from.slice(5, 7)).slice(0, 8 - sameCity.length);
    const ci = cities.find((x) => (r.cities || [])[0] === x.slug);
    const faq = [
      [`Quand aura lieu ${r.name} ${nextYear} ?`, `Les dates de la prochaine édition de ${r.name} ne sont pas encore annoncées. La dernière édition connue a eu lieu ${last}. Cette page sera mise à jour dès l'annonce des nouvelles dates.`],
      [`Où se déroule ${r.name} ?`, `La dernière édition s'est tenue ${r.place}.`],
    ];
    write(url, layout({
      title: [`${r.name} ${nextYear} : dates de la prochaine édition`, `${r.name} : prochaine édition`].map(pageTitle).find((t) => t.length <= 65) || r.name,
      description: cutText(`${r.name} : les dates de la prochaine édition ne sont pas encore annoncées. Dernière édition ${last}. Retrouvez ici les dates, le lieu et les billets dès leur annonce.`, 158),
      pathname: url,
      image: r.img || undefined,
      breadcrumbs: [{ name: 'Festivals', url: '/festival/' }, { name: r.name, url }],
      jsonLd: [faqLd(faq)],
      body: `<p class="eyebrow">Festival${ci ? ` · ${esc(ci.name)}` : ''}</p>
<h1>${name} <em>${esc(nextYear)}</em></h1>
<p class="notice">📅 <strong>Prochaine édition à annoncer.</strong> Les dates de ${name} ${esc(nextYear)} ne sont pas encore connues&nbsp;: cette page sera mise à jour dès leur annonce.</p>
<p class="lead">La dernière édition connue de ${name} a eu lieu <strong>${esc(r.range)}</strong> ${esc(r.place)}.</p>
${ci && canAlertCity(ci.slug) ? alertForm({ city: ci.slug, compact: true, title: `📬 Le programme du week-end à ${esc(ci.name)}, chaque jeudi`, text: `Les meilleures sorties du week-end à ${esc(ci.name)} dans votre boîte mail. Gratuit.` }) : ''}
${sameCity.length || sameMonth.length ? `<section>
  <h2>${sameCity.length && ci ? `Les prochains festivals à ${esc(ci.name)}` : 'Les prochains festivals à la même période'}</h2>
  ${chips([...sameCity, ...sameMonth].map((o) => ({ url: `/festival/${o.slug}/`, label: `🎪 ${esc(o.name)} <small>${esc(info(o).range.replace(/^le |^du /, ''))}</small>` })))}
</section>` : ''}
<section>
  <h2>Questions fréquentes</h2>
  ${faqHtml(faq)}
</section>
<p>${chips([{ url: '/festival/', label: '🎪 Tous les festivals' }, { url: '/festivals/', label: '📅 Agenda des festivals' }, ...(ci && pages.includes(`/ville/${ci.slug}/`) ? [{ url: `/ville/${ci.slug}/`, label: `📍 Sortir à ${esc(ci.name)}` }] : [])])}</p>`,
    }));
  }
  // Mémoire des festivals pour la prochaine construction.
  festMemoryOut = [
    ...all.map((f) => { const I = info(f); return { slug: f.slug, name: f.name, from: I.from, to: I.to, range: I.range, place: I.place, cities: uniq(f.next.map((e) => e.citySlug)), img: (f.next.find((e) => e.image) || {}).image || '' }; }),
    ...festDormant.map((r) => ({ slug: r.slug, name: r.name, from: r.from, to: r.to, range: r.range, place: r.place, cities: r.cities || [], img: r.img || '' })),
  ];
  if (HAS_FEST_HUB) {
    const byMonth = new Map();
    for (const f of all) { const k = f.next[0].start.slice(0, 7); if (!byMonth.has(k)) byMonth.set(k, []); byMonth.get(k).push(f); }
    write('/festival/', layout({
      title: pageTitle('Festivals : fiches et prochaines éditions'),
      description: `${all.length + festDormant.length} festivals suivis par ${config.name} : dates de la prochaine édition, lieu, programme, billets et hôtels. ${all.slice(0, 4).map((f) => f.name).join(', ')}…`,
      pathname: '/festival/',
      breadcrumbs: [{ name: 'Festivals', url: '/festival/' }],
      body: `${hubTabs('/festival/')}<h1>Les festivals <em>et leurs prochaines éditions</em></h1>
<p class="lead">Une fiche par festival, qui reste la même d'une année sur l'autre&nbsp;: dates de la prochaine édition, lieu, programme, billets et hôtels. Pour toutes les dates au jour le jour, voyez <a href="/festivals/">l'agenda des festivals</a>.</p>
${[...byMonth].map(([k, list]) => `<section>
  <h2>${esc(monthFr(`${k}-01`).replace(/^./, (c) => c.toUpperCase()))}</h2>
  <ul class="fest-hub">${list.map((f) => { const I = info(f); return `<li><a href="/festival/${f.slug}/">${esc(f.name)}</a><small>${esc(I.range.replace(/^le |^du /, ''))} · ${esc(I.cs.length > 1 ? `${I.cs.length} villes` : I.cs[0])}${f.next.length > 1 ? ` · ${f.next.length} dates` : ''}</small></li>`; }).join('')}</ul>
</section>`).join('\n')}
${festDormant.length ? `<section>
  <h2>Prochaine édition à annoncer</h2>
  <ul class="fest-hub">${festDormant.map((r) => `<li><a href="/festival/${r.slug}/">${esc(r.name)}</a><small>Dernière édition&nbsp;: ${esc(r.range.replace(/^le |^du /, ''))}</small></li>`).join('')}</ul>
</section>` : ''}`,
    }));
  }
}

// France ↔ Italie : un même artiste en tournée des deux côtés des Alpes (souvent moins cher ou moins complet de l'autre côté).
const minPrice = (l) => { const p = l.filter((e) => e.price > 0).map((e) => e.price); return p.length ? Math.min(...p) : null; };
function abroadSplit(list) {
  const ok = list.filter((e) => !e.past && !e.tbc && !e.demo && !e.stale);
  return { fr: ok.filter((e) => e.countryCode === 'FR'), it: ok.filter((e) => e.countryCode === 'IT') };
}
function abroadHtml(name, next) {
  const { fr, it } = abroadSplit(next);
  if (!fr.length || !it.length) return '';
  const pf = minPrice(fr);
  const pi = minPrice(it);
  return `<section class="abroad"><h2>🇫🇷 🇮🇹 ${esc(name)} en France et en Italie</h2>
  <p>${esc(name)} a ${plural(fr.length, 'date')} en France et ${plural(it.length, 'date')} en Italie.${pf && pi ? ` Places dès ${esc(euro(pf))} en France, dès ${esc(euro(pi))} en Italie${pi < pf ? ' : l\'Italie est moins chère' : pf < pi ? ' : la France est moins chère' : ''}.` : ''} Date complète ou trop loin de chez vous&nbsp;? Voyez de l'autre côté des Alpes.</p>
  <ul class="abroad-l">${it.slice(0, 6).map((e) => `<li><a href="${e.url}">${esc(e.city)}, ${esc(fmtDate(e, DAY))}</a> — ${esc(e.venue)}${e.price > 0 ? ` · dès ${esc(euro(e.price))}` : ''}</li>`).join('')}</ul>
  <p><a href="/concerts-en-italie/">Tous les artistes en tournée en France et en Italie →</a></p></section>`;
}
// Ligne « Aussi en Italie » d'une fiche en France.
function abroadLine(e) {
  if (e.countryCode !== 'FR' || e.past || e.demo) return '';
  const name = performersOf(e)[0];
  if (!name || !artists.has(name)) return '';
  const { it } = abroadSplit(artists.get(name));
  if (!it.length) return '';
  const pi = minPrice(it);
  return `<p class="abroad-line">🇮🇹 <strong>${esc(name)} joue aussi en Italie</strong>&nbsp;: ${it.slice(0, 3).map((x) => `<a href="${x.url}">${esc(x.city)} le ${esc(fmtDate(x, DAY))}</a>`).join(', ')}${pi ? ` — places dès ${esc(euro(pi))}` : ''}. <a href="${artistUrl(name)}">Toutes les dates →</a></p>`;
}

// Pages artistes : toutes les dates, lieux et prix d'un artiste.
const artists = new Map();
for (const e of events.filter((x) => !x.stale)) {
  for (const name of performersOf(e)) {
    if (!artists.has(name)) artists.set(name, []);
    artists.get(name).push(e);
  }
}
// Calendrier d'une liste : « janvier 2027 (3 dates) » (dates connues seulement).
const monthsOf = (list) => [...list.filter((e) => !e.tbc).reduce((m, e) => {
  const k = e.start.slice(0, 7);
  return m.set(k, { label: fmtDate(e, { month: 'long', year: 'numeric' }), n: ((m.get(k) || {}).n || 0) + 1 });
}, new Map())].sort((a, b) => a[0].localeCompare(b[0])).map(([, v]) => v);
// « de » devant un nom : d'Oasis, du Tripostal, des Vieilles Charrues, de la Cigale.
const deFr = (n) => (/^Le /.test(n) ? `du ${n.slice(3)}` : /^Les /.test(n) ? `des ${n.slice(4)}` : /^La /.test(n) ? `de la ${n.slice(3)}` : /^L['’]/.test(n) ? `de l'${n.slice(2)}` : /^[AEIOUYÀÂÉÈÊÎÔÛaeiouyéè]/.test(n) ? `d'${n}` : `de ${n}`);
const ARTIST_VERB = { concerts: 'en concert', spectacles: 'en spectacle', festivals: 'en festival' };
const ARTIST_H1 = { concerts: 'concerts et dates', spectacles: 'spectacles et dates', festivals: 'festivals et dates', sport: 'calendrier et billets' };
for (const [name, list] of artists) {
  const next = list.filter((e) => !e.past);
  const past = list.filter((e) => e.past);
  const placeOf = (e) => `${e.venue} (${e.city})`;
  const prices = next.filter((e) => e.priceText || e.price != null);
  // Rubrique dominante : un humoriste est « en spectacle », pas « en concert ».
  const dom = Object.entries(list.reduce((m, e) => ({ ...m, [e.category]: (m[e.category] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1])[0][0];
  const verb = ARTIST_VERB[dom] || '';
  const vb = verb ? ` ${verb}` : '';
  const dated = next.filter((e) => !e.tbc);
  const nCities = uniq(next.map((e) => e.city));
  const nCountries = uniq(next.map((e) => e.country));
  const cal = monthsOf(next);
  const priced = next.filter((e) => e.price > 0).map((e) => e.price);
  const venuesBig = uniq(next.map((e) => e.venue)).slice(0, 6);
  const tourText = next.length >= 2 ? [
    `${name} a ${plural(next.length, 'date')} à venir dans ${plural(nCities.length, 'ville')}${nCountries.length > 1 ? ` et ${nCountries.length} pays (${joinFr(nCountries)})` : ''}${dated.length >= 2 ? `, du ${fmtDate(dated[0], DAY)} au ${fmtDate(dated[dated.length - 1], DAY)}` : ''}.`,
    `${venuesBig.length > 1 ? 'Salles annoncées' : 'Salle annoncée'} : ${joinFr(venuesBig)}${uniq(next.map((e) => e.venue)).length > 6 ? ', entre autres' : ''}.`,
    ...(cal.length > 1 ? [`Le mois le plus chargé : ${cal.reduce((a, b) => (b.n > a.n ? b : a)).label} (${plural(cal.reduce((a, b) => (b.n > a.n ? b : a)).n, 'date')}).`] : []),
    ...(priced.length ? [Math.min(...priced) === Math.max(...priced) ? `Les places sont annoncées à ${euro(Math.min(...priced))}.` : `Les places vont de ${euro(Math.min(...priced))} à ${euro(Math.max(...priced))} selon la ville et la catégorie.`] : []),
    ...(next.some((e) => e.tbc) ? [`Pour ${plural(next.filter((e) => e.tbc).length, 'date')}, le jour exact reste à confirmer sur la billetterie.`] : []),
  ] : [];
  const faq = [
    [`Quand voir ${name}${vb} ?`, next.length
      ? `${name} a ${plural(next.length, 'date')} à venir : ${next.map((e) => `${lower(when(e, true))} à ${placeOf(e)}`).join(' ; ')}.`
      : `Aucune date à venir n'est référencée pour le moment. Revenez bientôt : la page est mise à jour chaque jour.`],
    ...(next.length ? [[`Où voir ${name}${vb} ?`, `${name} se produira ${joinFr(uniq(next.map(placeOf)).map((x) => `à ${x}`))}.`]] : []),
    ...(next.some((e) => fnacUrl(e)) ? [[`Comment acheter des billets pour ${name} ?`, `Les billets sont en vente sur ${joinFr(uniq(next.filter((e) => fnacUrl(e)).map((e) => partnerName(e))))} : touchez « Acheter » à côté de la date choisie. Pour les autres dates, le lien mène à la billetterie officielle.`]] : []),
    ...(prices.length ? [[`Combien coûtent les places pour ${name} ?`, prices.map((e) => `${e.city} : ${e.priceText || priceOf(e)}`).join(' ; ') + '. Les prix peuvent évoluer : vérifiez-les sur la billetterie officielle.']] : []),
  ];
  write(artistUrl(name), layout({
    title: pageTitle(next.length ? `${name}${vb} ${tourYears(next)} : dates et billets` : `${name} : ${ARTIST_H1[dom] || 'dates'}`),
    description: next.length
      ? `${name}${vb} : ${next.length > 3 ? `${plural(next.length, 'date')} dont ` : ''}${next.slice(0, 3).map((e) => (e.tbc ? `${e.city} (date à confirmer)` : `${e.city} le ${fmtDate(e, DAY)}`)).join(', ')}.${priced.length ? ` Billets dès ${euro(Math.min(...priced))}.` : ''} Salles, horaires et billetterie officielle.`
      : `${name} : les dernières dates de concert et les prochaines annonces.`,
    pathname: artistUrl(name),
    // Une seule date : la fiche événement suffit (page artiste trop proche, hors index).
    noindex: !next.length || (next.length < 2 && !GSC_KEEP.has(artistUrl(name)) && !next.some((e) => bigEv(e))),
    breadcrumbs: [{ name: 'Artistes', url: '/artistes/' }, { name, url: artistUrl(name) }],
    jsonLd: [
      { '@context': 'https://schema.org', '@type': globalThis.PERSON_NAMES.has(name) ? 'Person' : 'PerformingGroup', name, url: abs(artistUrl(name)), ...(next.length && { [globalThis.PERSON_NAMES.has(name) ? 'performerIn' : 'event']: next.map((e) => eventLd(e, { context: false })).filter(Boolean) }) },
      ...(next.length ? [itemList(next)] : []),
      faqLd(faq),
    ],
    body: `<p class="eyebrow">Artiste</p>
<h1>${esc(name)}&nbsp;: <em>${ARTIST_H1[dom] || 'dates'}</em></h1>
<p class="lead">${next.length ? `${plural(next.length, 'date')} à venir pour ${esc(name)}, ${esc(joinFr(uniq(next.map((e) => e.city))))}. Prochain rendez-vous&nbsp;: ${next[0].tbc ? esc(next[0].title) : `<a href="${next[0].url}">${esc(next[0].title)}</a>`}, ${esc(lower(when(next[0], true)))}.` : `Aucune date à venir pour ${esc(name)} pour le moment.`}</p>
<p class="art-acts">${artistBuy(next, 'fr', ['Billets', 'dès', 'lien partenaire', 'dates en vente'])}<a class="btn btn-alert" href="#alerte">🔔 M'alerter des nouvelles dates</a></p>
${next.length ? `<section id="dates"><h2>${esc(name)}&nbsp;: toutes les dates et les billets</h2>${ticketRows(next)}</section>
${tourText.length ? `<section class="prose"><h2>${dom === 'sport' ? `Les prochains matchs ${esc(deFr(name))}` : `La tournée ${esc(deFr(name))} en bref`}</h2><p>${tourText.map(esc).join(' ')}</p>${cal.length > 1 ? `<p><strong>Calendrier&nbsp;:</strong> ${cal.map((m) => `${esc(m.label)} (${plural(m.n, 'date')})`).join(' · ')}</p>` : ''}</section>` : ''}
${alertForm({ artist: name, title: `🔔 Nouvelles dates ${esc(deFr(name))}`, text: `Recevez un e-mail dès qu'une nouvelle date ${esc(deFr(name))} est annoncée.` })}
${icsFeed(artistUrl(name), `${name} — dates (${config.name})`, next, deFr(name))}
${abroadHtml(name, next)}
<h2>En bref</h2>
<dl class="facts">
  <div><dt>Dates à venir</dt><dd>${next.length}</dd></div>
  <div><dt>Villes</dt><dd>${esc(joinFr(uniq(next.map((e) => e.city)).slice(0, 6)))}${uniq(next.map((e) => e.city)).length > 6 ? '…' : ''}</dd></div>
  ${next.some((e) => e.price > 0) ? `<div><dt>Billets</dt><dd>Dès ${esc(String(Math.min(...next.filter((e) => e.price > 0).map((e) => e.price))).replace('.', ','))}&nbsp;€</dd></div>` : ''}
  <div><dt>Prochaine date</dt><dd>${next[0].tbc ? 'Date à confirmer' : `<a href="${next[0].url}">${esc(fmtDate(next[0], DAY))}</a>`}<br><small>${esc(next[0].venue)}, ${esc(next[0].city)}</small></dd></div>
</dl>
${next.some((e) => e.image && !e.tbc) ? `<section><h2>En images</h2>${grid(next.filter((e) => e.image && !e.tbc).slice(0, 6), '')}</section>` : ''}` : ''}
${!next.length ? alertForm({ artist: name, title: `🔔 Être prévenu des prochaines dates de ${esc(name)}`, text: `Aucune date à venir pour le moment. Laissez votre e-mail&nbsp;: nous vous prévenons dès qu'une date est annoncée.` }) : ''}
${past.length ? `<section class="prose"><h2>Dates passées</h2>${tipsHtml(past.map((e) => `${when(e, true)} — ${placeOf(e)}`))}</section>` : ''}
<section><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>
${((rel) => (rel.length ? `<section><h2>Autres artistes à l'affiche ${next.length && uniq(next.map((e) => e.city)).length === 1 ? `à ${esc(next[0].city)}` : 'dans les mêmes villes'}</h2>${chips(rel.map((n) => ({ url: artistUrl(n), label: esc(n) })))}</section>` : ''))(
  [...artists.entries()].filter(([n, l]) => n !== name && l.some((e) => !e.past && next.some((x) => x.citySlug === e.citySlug && x.category === e.category)))
    .sort((x, y) => y[1].filter((e) => !e.past).length - x[1].filter((e) => !e.past).length).slice(0, 12).map(([n]) => n))}
<section><h2>Voir aussi</h2>${chips([...uniq(next.filter((e) => cityCatSet.has(`${e.citySlug}/${dom}`)).map((e) => e.citySlug)).slice(0, 10).map((slug) => ({ url: `/ville/${slug}/${dom}/`, label: `${esc(catBySlug[dom].name)} à ${esc(cities.find((c) => c.slug === slug).name)}` })), { url: '/artistes/', label: 'Tous les artistes' }])}</section>`,
  }), { index: next.length >= 2 });
}
if (artists.size) {
  const sorted = [...artists.keys()].sort((a, b) => a.localeCompare(b, 'fr'));
  write('/artistes/', layout({
    title: pageTitle('Artistes en concert : toutes les dates à venir'),
    description: `Les artistes en tournée sur ${config.name} : ${sorted.slice(0, 8).join(', ')}… Dates, salles et billets.`,
    pathname: '/artistes/',
    breadcrumbs: [{ name: 'Artistes', url: '/artistes/' }],
    body: `${hubTabs('/artistes/')}<h1>Artistes <em>en concert</em></h1>
<p class="lead">${plural(sorted.length, 'artiste')} avec des dates à l'agenda. Choisissez un nom pour voir toutes ses dates, salles et prix.</p>
${chips(sorted.map((n) => ({ url: artistUrl(n), label: `${esc(n)} <small>${artists.get(n).filter((e) => !e.past).length} date${artists.get(n).filter((e) => !e.past).length > 1 ? 's' : ''}</small>` })))}`,
  }));
}

// Pages lieu : présentation, accès et programme.
const venuePages = new Map();
for (const e of events.filter((x) => !x.stale)) {
  const v = venueOf(e);
  if (!v) continue;
  if (!venuePages.has(v.slug)) venuePages.set(v.slug, { ...v, city: e.city, citySlug: e.citySlug, country: e.country, countryCode: e.countryCode, address: e.address, list: [] });
  if (!e.past) venuePages.get(v.slug).list.push(e);
}
for (const v of venuePages.values()) {
  const url = `/lieu/${v.slug}/`;
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${v.name}, ${v.address}`)}`;
  const cg = content.cities[v.citySlug];
  const fs0 = SALLES.salles[v.slug];
  const info = { ...(fs0 && fs0.acces && { transit: fs0.acces }), ...(fs0 && fs0.capacite && { capacity: fs0.capacite }), ...(v.info || {}) };
  const real = v.list.filter((e) => !e.demo);
  const geo = v.list.find((e) => e.lat);
  const nextUp = v.list.find((e) => !e.tbc && e.startDate >= NOW) || v.list[0];
  const catMix = Object.entries(v.list.reduce((m, e) => ({ ...m, [e.category]: (m[e.category] || 0) + 1 }), {}))
    .sort((x, y) => y[1] - x[1]).map(([c]) => catBySlug[c]).filter(Boolean);
  const label = `${v.name}${v.name.includes(v.city) ? '' : ` (${v.city})`}`;
  // Présentation : celle de data/details.json, sinon un résumé tiré du programme.
  const about = info.about || `${v.name} est un lieu de sortie à ${v.city} (${v.country}) qui accueille ${catMix.length
    ? joinFr(catMix.slice(0, 3).map((c) => lower(c.name))) : 'des événements'}. ${v.list.length
    ? `${plural(v.list.length, 'événement')} y ${v.list.length > 1 ? 'sont' : 'est'} au programme prochainement.` : ''}`.trim();
  const photo = PHOTOS.venues[`${v.city}|${v.name}`];
  const priced = v.list.filter((e) => e.price > 0);
  // Le programme en chiffres : période, mois, têtes d'affiche, prix, week-end.
  const vDated = v.list.filter((e) => !e.tbc);
  const vCal = monthsOf(v.list);
  const vHeads = uniq(v.list.flatMap((e) => performersOf(e))).slice(0, 5);
  const vWk = weekendOf(v.list);
  const vFree = v.list.filter((e) => e.price === 0).length;
  const vPrices = priced.map((e) => e.price);
  const vText = v.list.length >= 2 ? [
    `${v.name} a ${plural(v.list.length, 'événement')} au programme${vDated.length >= 2 ? `, du ${fmtDate(vDated[0], DAY)} au ${fmtDate(vDated[vDated.length - 1], DAY)}` : ''}${catMix.length > 1 ? ` : ${joinFr(Object.entries(v.list.reduce((m, e) => ({ ...m, [e.category]: (m[e.category] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n} ${lower(catBySlug[c].name)}`))}` : ''}.`,
    ...(vHeads.length ? [`À l'affiche notamment : ${joinFr(vHeads)}.`] : []),
    ...(vPrices.length ? [Math.min(...vPrices) === Math.max(...vPrices) ? `Prix relevé : ${euro(Math.min(...vPrices))}.` : `Les prix relevés vont de ${euro(Math.min(...vPrices))} à ${euro(Math.max(...vPrices))}${vFree ? `, et ${vFree} rendez-vous ${vFree > 1 ? 'sont gratuits' : 'est gratuit'}` : ''}.`] : vFree ? [`${vFree} rendez-vous ${vFree > 1 ? 'sont gratuits' : 'est gratuit'}.`] : []),
    ...(vWk.length ? [`Ce week-end : ${joinFr(vWk.slice(0, 3).map((e) => e.title))}${vWk.length > 3 ? ` et ${vWk.length - 3} autres` : ''}.`] : []),
  ] : [];
  // Heure de début la plus fréquente au programme (au moins 5 dates avec une heure, et une sur deux à cette heure).
  const vHours = v.list.filter((e) => !e.tbc && /T\d\d:\d\d/.test(e.start || '') && !/T00:00/.test(e.start)).map((e) => e.start.slice(11, 16));
  const vTop = Object.entries(vHours.reduce((m, h) => ({ ...m, [h]: (m[h] || 0) + 1 }), {})).sort((x, y) => y[1] - x[1])[0];
  const vStart = fs0 && vHours.length >= 5 && vTop[1] * 2 >= vHours.length ? vTop[0].replace(/^0/, '').replace(':00', ' h').replace(':', ' h ') : '';
  const vfaq = [
    ...(v.list.length ? [[`Que voir prochainement à ${v.name} ?`, `${plural(v.list.length, 'événement')} à venir : ${v.list.slice(0, 5).map((e) => `${e.title} (${lower(when(e, true))})`).join(' ; ')}${v.list.length > 5 ? '…' : '.'}`]] : []),
    [`Où se trouve ${v.name} ?`, `${v.name} se trouve ${v.address ? `à l'adresse suivante : ${v.address}` : `à ${v.city}`} (${v.country}).`],
    ...(info.transit || cg ? [[`Comment venir à ${v.name} ?`, info.transit || cg.transport]] : []),
    ...(fs0 && fs0.retour ? [[`Comment rentrer après un spectacle ? (${v.name})`, fs0.retour]] : []),
    ...(fs0 && fs0.voiture ? [[`Où se garer près de ${v.name} ?`, `${fs0.voiture}.`]] : []),
    ...(fs0 && info.capacity ? [[`Combien de places compte ${v.name} ?`, `${info.capacity}.`]] : []),
    ...(priced.length ? [[`Combien coûtent les billets à ${v.name} ?`, `Les places sont annoncées à partir de ${String(Math.min(...priced.map((e) => e.price))).replace('.', ',')} € selon les événements. Les prix exacts figurent sur chaque fiche et sur la billetterie.`]] : []),
    ...(v.list.some((e) => e.price === 0) ? [[`Y a-t-il des événements gratuits à ${v.name} ?`, `Oui : ${joinFr(v.list.filter((e) => e.price === 0).slice(0, 3).map((e) => e.title))}.`]] : []),
  ];
  write(url, layout({
    title: [
      `${v.name}${v.name.includes(v.city) ? '' : ` ${v.city}`} : programme ${venueYears(v.list)}${catMix[0] && v.list.some((e) => e.price > 0) ? ', billets' : ''}`,
      `${label} : programme${info.transit ? ' et accès' : ' et agenda'}`,
    ].map(pageTitle).find((t) => t.length <= 65) || pageTitle(label),
    description: clipText(`${v.name} à ${v.city} : ${v.list.length ? `${plural(v.list.length, 'événement')} à venir${catMix.length ? ` (${joinFr(catMix.slice(0, 3).map((c) => lower(c.name)))})` : ''}. ` : ''}${nextUp && !nextUp.tbc ? `Prochain : ${nextUp.title}, le ${fmtDate(nextUp, DAY)}. ` : ''}${vPrices.length ? `Billets dès ${euro(Math.min(...vPrices))}. ` : ''}Programme, adresse${info.transit ? ' et accès' : ' et plan'}.`, 160),
    pathname: url,
    noindex: !real.length,
    image: (photo && `/assets/img/photos/${photo.file}`) || (v.list.find((e) => e.image) || {}).image,
    breadcrumbs: [{ name: v.city, url: `/ville/${v.citySlug}/` }, { name: v.name, url }],
    jsonLd: [{
      '@context': 'https://schema.org', '@type': 'EventVenue', name: v.name, url: abs(url), description: about,
      address: { '@type': 'PostalAddress', streetAddress: v.address, addressLocality: v.city, addressCountry: v.countryCode },
      ...(geo && { geo: { '@type': 'GeoCoordinates', latitude: geo.lat, longitude: geo.lon } }),
    }, ...(v.list.length ? [itemList(v.list)] : []), faqLd(vfaq)],
    body: `<h1>${esc(v.name)}${v.name.includes(v.city) ? '' : ` <small>${esc(v.city)}</small>`}</h1>
<p class="lead">${esc(about)}${nextUp ? ` Prochain rendez-vous&nbsp;: ${hasEventPage(nextUp) ? `<a href="${nextUp.url}">${esc(nextUp.title)}</a>` : esc(nextUp.title)}, ${esc(lower(when(nextUp, true)))}.` : ''}</p>
<dl class="facts">
  <div><dt>Adresse</dt><dd>${esc(v.address)}<br><a href="${mapUrl}" target="_blank" rel="noopener nofollow">Voir sur la carte</a></dd></div>
  ${info.transit ? `<div><dt>Accès</dt><dd>${esc(info.transit)}</dd></div>` : ''}
  ${info.capacity ? `<div><dt>Capacité</dt><dd>${esc(info.capacity)}</dd></div>` : ''}
  ${info.opened ? `<div><dt>Ouverture</dt><dd>${esc(info.opened)}</dd></div>` : ''}
  <div><dt>À l'affiche</dt><dd>${plural(v.list.length, 'événement')}</dd></div>
</dl>
${ACCESS[v.slug] ? `<p><a class="btn" href="/y-aller/${v.slug}/">🚇 Comment y aller : transports, retour après le concert, hôtels →</a></p>` : ''}
${icsFeed(url, `${v.name} — programme (${config.name})`, v.list, deFr(v.name))}
${vText.length ? `<section class="prose"><h2>Le programme ${esc(deFr(v.name))} en bref</h2><p>${vText.map(esc).join(' ')}</p>${vCal.length > 1 ? `<p><strong>Mois par mois&nbsp;:</strong> ${vCal.map((m) => `${esc(m.label)} (${plural(m.n, 'date')})`).join(' · ')}</p>` : ''}</section>` : ''}
${venueYearPages.filter((x) => x.slug === v.slug).map((x) => `<p><a href="${x.url}">📅 ${esc(v.name)} en ${x.y}&nbsp;: les ${x.list.length} dates de l'année →</a></p>`).join('')}
<section>
  <h2>${esc(v.name)}&nbsp;: programme et prochains événements</h2>
  ${v.list.length ? ticketRows(v.list, { showVenue: false, showCity: false }) : `<p class="empty">Aucun événement à venir pour le moment à ${esc(v.name)}.</p>`}
</section>
${v.list.filter((e) => e.image).length >= 3 ? `<section><h2>À l'affiche</h2>${grid(v.list.filter((e) => e.image).slice(0, 6), '')}</section>` : ''}
${fs0 ? `<section id="pratique"><h2>Avant et après le spectacle</h2>
<dl class="facts">
  ${fs0.voiture ? `<div><dt>🚗 En voiture</dt><dd>${esc(fs0.voiture)}</dd></div>` : ''}
  ${vStart ? `<div><dt>🕗 Heure habituelle</dt><dd>${esc(vStart)}<br><small>${vTop[1]} dates sur ${vHours.length} à l'affiche</small></dd></div>` : ''}
  ${fs0.retour ? `<div><dt>🌙 Le retour</dt><dd>${esc(fs0.retour)}</dd></div>` : ''}
  ${fs0.conseil ? `<div><dt>💡 À savoir</dt><dd>${esc(fs0.conseil)}</dd></div>` : ''}
</dl>
<p class="muted"><small>Vérifié le ${esc(fmtDate({ start: SALLES.controle, startDate: new Date(`${SALLES.controle}T12:00:00Z`) }, DAY))}. Les horaires peuvent changer&nbsp;: regardez le site du réseau de transport le jour même. Sources&nbsp;: ${fs0.sources.map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener nofollow">${esc(n)}</a>`).join(', ')}.</small></p></section>` : ''}
${cg ? `<section class="prose">
  <h2>Venir à ${esc(v.city)}</h2>
  <p>${esc(cg.transport)}</p>
</section>` : ''}
<section>
  <h2>Autres lieux à ${esc(v.city)}</h2>
  ${chips([...venuePages.values()].filter((o) => o.citySlug === v.citySlug && o.slug !== v.slug && o.list.length)
    .sort((x, y) => y.list.length - x.list.length).slice(0, 12)
    .map((o) => ({ url: `/lieu/${o.slug}/`, label: esc(o.name) })))}
  <p><a href="/ville/${v.citySlug}/">Tous les événements à ${esc(v.city)} →</a> · <a href="/lieux/">Toutes les salles et lieux →</a></p>
</section>
<section><h2>Questions fréquentes</h2>${faqHtml(vfaq)}</section>`,
  }), { index: real.length > 0 });
}

// Index des salles et lieux, par ville.
{
  const byCity = cities.map((ci) => ({ ci, list: [...venuePages.values()].filter((v) => v.citySlug === ci.slug && v.list.length).sort((x, y) => y.list.length - x.list.length) }))
    .filter((x) => x.list.length);
  const total = byCity.reduce((n, x) => n + x.list.length, 0);
  write('/lieux/', layout({
    title: pageTitle('Salles de concert, théâtres et lieux de sortie : programmes'),
    description: `${total} salles, théâtres, stades et lieux culturels dans ${byCity.length} villes, avec leur programme à venir, leur adresse et leurs prochaines dates.`,
    pathname: '/lieux/',
    breadcrumbs: [{ name: 'Salles et lieux', url: '/lieux/' }],
    body: `${hubTabs('/lieux/')}<h1>Salles et lieux de sortie</h1>
<p class="lead">${total} salles de concert, théâtres, stades, musées et lieux culturels, classés par ville, avec leur programme à venir.</p>
${byCity.map(({ ci, list }) => `<section>
  <h2><a class="plain" href="/ville/${ci.slug}/">${esc(ci.name)}</a></h2>
  ${chips(list.map((v) => ({ url: `/lieu/${v.slug}/`, label: `${esc(v.name)} <small>${v.list.length}</small>` })))}
</section>`).join('\n')}`,
  }), { index: total > 0 });
}

// Événements terminés : page gardée 120 jours (non indexée, avec lien vers la suite), puis supprimée.
const stem = (t) => slugify(t).replace(/-?(19|20)\d\d-?/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
function nextEditionOf(e) {
  const later = upcoming.filter((o) => o.slug !== e.slug && !o.demo);
  const perf = performersOf(e);
  return later.find((o) => stem(o.title) === stem(e.title))
    || (perf.length && later.find((o) => performersOf(o).some((n) => perf.includes(n))))
    || later.find((o) => o.venue === e.venue && o.city === e.city && o.category === e.category)
    || null;
}
// « Autour de l'événement » : texte propre au site, tiré de nos données (tournée, salle, même soir, rubrique).
const aroundIdx = { day: new Map(), venue: new Map() };
for (const o of upcoming) {
  if (o.demo) continue;
  for (const [m, k] of [[o.tbc ? new Map() : aroundIdx.day, `${o.citySlug}|${o.start.slice(0, 10)}`], [aroundIdx.venue, venueKey(o)]]) {
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(o);
  }
}
const cityCatCount = new Map();
for (const o of upcoming) if (!o.demo) cityCatCount.set(`${o.citySlug}/${o.category}`, (cityCatCount.get(`${o.citySlug}/${o.category}`) || 0) + 1);
const aroundOf = (e) => {
  if (e.demo || e.past) return null;
  const tour = performersOf(e).slice(0, 2).map((name) => ({ name, list: (artists.get(name) || []).filter((o) => o !== e && !o.past && !o.stale && !o.demo && o.slug !== e.slug) })).filter((t) => t.list.length);
  const v = venueOf(e);
  const atVenue = v ? (aroundIdx.venue.get(venueKey(e)) || []).filter((o) => o.slug !== e.slug && !performersOf(e).some((n) => performersOf(o).includes(n))) : [];
  const sameDay = multiDay(e) || e.tbc ? [] : (aroundIdx.day.get(`${e.citySlug}|${e.start.slice(0, 10)}`) || []).filter((o) => o.slug !== e.slug && o.venue !== e.venue).slice(0, 3);
  const inCat = (cityCatCount.get(`${e.citySlug}/${e.category}`) || 0) - 1;
  return { tour, v, atVenue, sameDay, inCat };
};
const AROUND_T = {
  fr: {
    h: 'Autour de l\'événement', loc: 'fr-FR', tbc: 'date à confirmer',
    tour: (a, n, l) => `${a} ${n > 1 ? `a ${n} autres dates à venir` : 'a une autre date à venir'}&nbsp;: ${l}.`,
    allDates: (n) => `Toutes les dates de ${n} →`,
    venue: (v, l, more) => `Également au programme ${v}&nbsp;: ${l}${more ? ` et ${more} autre${more > 1 ? 's' : ''} événement${more > 1 ? 's' : ''}` : ''}.`,
    venueAll: 'Programme complet du lieu →',
    day: (c, l) => `Le même jour à ${c}&nbsp;: ${l}.`,
    cat: (n, cat, c, link) => `${n > 1 ? `${n} autres rendez-vous` : 'Un autre rendez-vous'} de la rubrique «&nbsp;${cat}&nbsp;» ${n > 1 ? 'sont' : 'est'} annoncé${n > 1 ? 's' : ''} à ${c}&nbsp;: ${link}.`,
    seeSel: 'voir la sélection',
  },
  it: {
    h: 'Intorno all\'evento', loc: 'it-IT', tbc: 'data da confermare',
    tour: (a, n, l) => `${a} ha ${n > 1 ? `altre ${n} date in programma` : 'un\'altra data in programma'}: ${l}.`,
    venue: (v, l, more) => `In programma anche a ${v}: ${l}${more ? ` e altri ${more} eventi` : ''}.`,
    day: (c, l) => `Lo stesso giorno a ${c}: ${l}.`,
    cat: (n, cat, c, link) => `${n > 1 ? `Altri ${n} eventi` : 'Un altro evento'} della categoria «${cat}» ${n > 1 ? 'sono in programma' : 'è in programma'} a ${c}: ${link}.`,
    seeSel: 'vedi la selezione',
  },
  en: {
    h: 'Around this event', loc: 'en-GB', tbc: 'date TBC',
    tour: (a, n, l) => `${a} has ${n > 1 ? `${n} other upcoming dates` : 'one other upcoming date'}: ${l}.`,
    venue: (v, l, more) => `Also on at ${v}: ${l}${more ? ` and ${more} more event${more > 1 ? 's' : ''}` : ''}.`,
    day: (c, l) => `The same day in ${c}: ${l}.`,
    cat: (n, cat, c, link) => `${n > 1 ? `${n} other events` : 'One other event'} in “${cat}” ${n > 1 ? 'are' : 'is'} coming up in ${c}: ${link}.`,
    seeSel: 'see the selection',
  },
};
// lang : fr, it ou en ; o.url / city / cat / venue fournis par la langue de la page.
function aroundHtml(e, lang, L) {
  const a = aroundOf(e);
  if (!a) return '';
  const T = AROUND_T[lang];
  const sd = (o) => o.tbc ? T.tbc : DTF(T.loc, { day: 'numeric', month: 'long', ...(o.startDate.getFullYear() !== NOW.getFullYear() && { year: 'numeric' }), timeZone: o.allDay ? 'UTC' : o.timezone || 'UTC' }).format(o.startDate);
  const ev = (o, extra) => `${o.tbc ? esc(o.title) : `<a href="${L.url(o)}">${esc(o.title)}</a>`} (${esc(extra)})`;
  const out = [];
  for (const t0 of a.tour) {
    // L.keep : dates retenues (partie italienne : Italie seulement).
    const t = L.keep ? { ...t0, list: t0.list.filter(L.keep) } : t0;
    if (!t.list.length) continue;
    const items = t.list.slice(0, 5).map((o) => `${o.tbc ? esc(L.city(o)) : `<a href="${L.url(o)}">${esc(L.city(o))}</a>`} (${esc(sd(o))}, ${esc(o.venue)})`);
    out.push(`<p>${T.tour(lang === 'fr' ? `<a href="${artistUrl(t.name)}">${esc(t.name)}</a>` : artL(lang, t.name) ? `<a href="${artL(lang, t.name)}">${esc(t.name)}</a>` : `<strong>${esc(t.name)}</strong>`, t.list.length, items.join(', ') + (t.list.length > 5 ? '…' : ''))}</p>`);
  }
  if (a.atVenue.length) {
    const vn = lang === 'fr' ? (a.v ? ((core) => `${esc(deFr(e.venue).slice(0, deFr(e.venue).length - core.length))}<a href="${venueUrl(e)}">${esc(core)}</a>`)(e.venue.replace(/^(Le|Les|La) |^L['’]/, '')) : esc(deFr(e.venue))) : esc(e.venue);
    out.push(`<p>${T.venue(vn, a.atVenue.slice(0, 3).map((o) => ev(o, sd(o))).join(', '), a.atVenue.length - Math.min(3, a.atVenue.length))}</p>`);
  }
  if (a.sameDay.length) out.push(`<p>${T.day(esc(L.city(e)), a.sameDay.map((o) => ev(o, o.venue)).join(', '))}</p>`);
  const catHref = L.catHref && L.catHref(e);
  if (a.inCat > 0 && catHref) out.push(`<p>${T.cat(a.inCat, esc(L.cat(e)), esc(L.city(e)), `<a href="${catHref}">${T.seeSel}</a>`)}</p>`);
  return out.length ? `<h2>${T.h}</h2>\n  ${out.join('\n  ')}` : '';
}

// Titres en double (même spectacle annoncé plusieurs fois, titres raccourcis) : on ajoute la salle ou la date.
const titleFor = (() => {
  const count = new Map();
  for (const e of events) if (hasEventPage(e)) count.set(eventTitle(e), (count.get(eventTitle(e)) || 0) + 1);
  const used = new Set();
  const memo = new Map();
  for (const e of events) {
    if (!hasEventPage(e)) continue;
    const t = eventTitle(e);
    if (count.get(t) <= 1) { memo.set(e, t); continue; }
    const d = dayFmt(startDay(e), { day: 'numeric', month: 'short', year: 'numeric' });
    const core = coreTitle(e);
    const opts = [` — ${e.venue}, ${d}`, ` — ${e.city}, ${d}`, ` (${d})`].map((s) => `${clipText(core, Math.max(20, 65 - s.length))}${s}`);
    const pick = opts.find((x) => !used.has(x) && !count.has(x)) || t;
    used.add(pick);
    memo.set(e, pick);
  }
  return (e) => memo.get(e) || eventTitle(e);
})();
// Pages événement
for (const e of events) {
  if (!hasEventPage(e)) continue;
  const nextEd = e.past ? nextEditionOf(e) : null;
  // Alerte e-mail bien visible : nouvelles dates de l'artiste, sinon programme du week-end de la ville.
  const alertArtist = !e.demo && ALERT_PERF_CATS.includes(e.category) && performersOf(e)[0];
  const alertWho = alertArtist
    ? { artist: alertArtist, title: `🔔 Nouvelles dates ${esc(deFr(alertArtist))}`, text: `Un e-mail dès qu'une nouvelle date ${esc(deFr(alertArtist))} est annoncée. Gratuit.` }
    : !e.demo && canAlertCity(e.citySlug) ? { city: e.citySlug, title: `📬 Le programme du week-end à ${esc(e.city)}`, text: 'Chaque jeudi, les meilleures sorties du week-end dans votre boîte mail. Gratuit.' } : null;
  const c = catBySlug[e.category];
  const inCity = upcoming.filter((o) => o.slug !== e.slug && o.citySlug === e.citySlug).slice(0, 3);
  const sameCat = upcoming.filter((o) => o.slug !== e.slug && o.category === e.category && !inCity.includes(o)).slice(0, 3);
  const ec = content.categories[e.category];
  const eg = content.cities[e.citySlug];
  const price = priceOf(e);
  const d = details.events[e.title] || {};
  const v = venueOf(e);
  const sheet = [
    ['Catégorie', `<a href="/${c.slug}/">${esc(c.name)}</a>`],
    ...(performersOf(e).length ? [[performersOf(e).length > 1 ? 'Artistes' : 'Artiste', performersOf(e).map((n) => (artists.has(n) ? `<a href="${artistUrl(n)}">${esc(n)}</a>` : esc(n))).join(', ')]] : []),
    ['Date', esc(when(e, true))],
    ...(e.allDay || e.tbc ? [] : [['Horaire', `${esc(timeOf(e))} (heure de ${esc(e.city)})`]]),
    ['Lieu', v ? `<a href="${venueUrl(e)}">${esc(e.venue)}</a>` : esc(e.venue)],
    ['Adresse', esc(e.address)],
    ['Ville', `<a href="/ville/${e.citySlug}/">${esc(e.city)}</a>, ${esc(e.country)}`],
    ['Tarif', esc(e.price === 0 ? 'Gratuit' : e.priceText || price) || 'Communiqué par la billetterie officielle'],
    ...(e.soldOut ? [['Disponibilité', 'Complet aux dernières nouvelles — revente uniquement via la bourse d\'échange officielle']] : []),
    ...(e.priceSource ? [['Prix relevé le', `${esc(DTF('fr-FR', { ...DAY, timeZone: 'UTC' }).format(new Date(e.priceDate)))} (<a href="${esc(e.priceSource)}" target="_blank" rel="noopener nofollow">source</a>) — à confirmer sur la billetterie officielle`]] : []),
    ...(e.booking ? [['Réservation', esc(e.booking.replace(/^Réservation /, '').replace(/^./, (ch) => ch.toUpperCase()))]] : []),
    ...(e.audience ? [['Public', esc(e.audience)]] : []),
    ...(e.accessibility ? [['Accessibilité', esc(e.accessibility.join(' · '))]] : []),
    ...(e.organizer ? [['Organisateur', esc(e.organizer)]] : []),
    ...(d.facts || []).map(([k, val]) => [esc(k), esc(val)]),
    ...(e.fnacUrl ? [['Billetterie', `<a href="${esc(e.fnacUrl)}" target="_blank" rel="noopener nofollow sponsored">${esc(e.partnerName || 'Fnac Spectacles')}</a>`]] : []),
    ...(e.ticketUrl && !e.fnacUrl ? [['Site officiel', `<a href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">${esc(e.officialHost || new URL(e.ticketUrl).hostname.replace(/^www\./, ''))}</a>`]] : []),
  ];
  // Fichier d'agenda (.ics) à télécharger.
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//${config.name}//FR`, 'BEGIN:VEVENT',
    `UID:${e.slug}@allonsy.live`, `DTSTAMP:${icsDate(NOW)}`,
    e.allDay ? `DTSTART;VALUE=DATE:${icsDay(e.start)}` : `DTSTART:${icsDate(e.startDate)}`,
    e.allDay ? `DTEND;VALUE=DATE:${icsDay(e.end || e.start, 1)}` : (e.endDate ? `DTEND:${icsDate(e.endDate)}` : null),
    `SUMMARY:${icsText(e.title)}`, `LOCATION:${icsText(`${e.venue}, ${e.address}`)}`,
    `DESCRIPTION:${icsText(`${e.description} ${abs(e.url)}`)}`, `URL:${abs(e.url)}`, 'END:VEVENT', 'END:VCALENDAR']
    .filter(Boolean).join('\r\n');
  fs.mkdirSync(path.join(DIST, e.url), { recursive: true });
  if (!e.tbc) fs.writeFileSync(path.join(DIST, e.url, 'agenda.ics'), ics + '\r\n');
  const shareText = encodeURIComponent(`${e.title} — ${abs(e.url)}`);
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${e.venue}, ${e.address}`)}`;
  write(e.url, layout({
    title: titleFor(e),
    description: `${e.title}${e.title.includes(` à ${e.city}`) ? '' : ` à ${e.city}`}${e.title.includes(e.venue) ? '' : ` (${e.venue})`}. ${when(e, true).replace(/^./, (x) => x.toUpperCase())}. ${(e.description || '').length >= 40 ? e.description : (e.body || [])[0] || e.description || ''}`,
    pathname: e.url,
    noindex: !!e.demo || e.past || e.stale || SECONDARY.has(e.url),
    breadcrumbs: [{ name: e.city, url: `/ville/${e.citySlug}/` }, ...(hasCityCat(e) ? [{ name: c.name, url: `/ville/${e.citySlug}/${c.slug}/` }] : []), { name: e.title, url: e.url }],
    jsonLd: e.demo ? [] : [eventLd(e)].filter(Boolean),
    image: e.image,
    body: `<article class="event">
  <div class="event-banner cat-${e.category}${sqImg(e)}" style="view-transition-name:ev-${e.slug}${sqImg(e) && `;--im:url('${esc(e.image)}')`}">${e.image ? `<img src="${esc(e.image)}" alt="${esc(e.title)}" width="640" height="360" fetchpriority="high">` : `<span class="emoji" aria-hidden="true">${c.emoji}</span>`}</div>
  ${e.imageCredit ? `<p class="credit">${e.imageSource ? `<a href="${esc(e.imageSource)}" target="_blank" rel="noopener nofollow">${esc(e.imageCredit)}</a>` : esc(e.imageCredit)}</p>` : ''}
  ${e.stale ? `<p class="notice">Cet événement n'apparaît plus dans l'agenda de sa source&nbsp;: il a pu être annulé, reporté ou complet. Vérifiez auprès de l'organisateur avant de vous déplacer, ou voyez <a href="${cityCatHref(e)}">les prochains événements à ${esc(e.city)}</a>.</p>` : ''}
  ${e.demo ? '<p class="notice">Ceci est un événement d\'exemple, affiché pour montrer le site. Il n\'existe pas réellement.</p>' : ''}
  ${e.past ? `<div class="ended" role="status"><p class="ended-t"><span class="ended-badge">Terminé</span> Cet événement ${esc(whenSentence(e))}.</p>
  ${nextEd ? `<p>Prochaine édition ou date à venir&nbsp;: <a class="btn" href="${nextEd.url}">${esc(nextEd.title)} — ${esc(lower(when(nextEd)))}</a></p>` : `<p>Voir les prochains événements&nbsp;: ${hasCityCat(e) ? `<a href="${cityCatHref(e)}">${esc(catBySlug[e.category].name)} à ${esc(e.city)}</a> · ` : ''}<a href="/ville/${e.citySlug}/">tout l'agenda de ${esc(e.city)}</a></p>`}
  </div>` : ''}
  <p class="card-meta"><a href="/${c.slug}/">${esc(c.name)}</a> · <a href="/ville/${e.citySlug}/">${esc(e.city)}</a></p>
  <h1>${esc(e.title)}</h1>
  ${e.past || e.stale || e.soldOut ? altTix(e) : ''}
  ${e.past || e.tbc ? '' : `<p class="countdown" data-countdown="${esc(e.start)}" hidden></p>`}
  ${e.tbc && !e.past ? `<p class="notice">📅 <strong>Date à confirmer.</strong> Le catalogue de ${esc(partnerName(e))} indique la période de la tournée (jusqu'au ${esc(fmtDate(e, DAY, tourEndDate(e), e.tourEnd))}) mais pas le jour du spectacle à ${esc(e.city)}&nbsp;: la date exacte et l'horaire figurent sur la page de réservation.</p>` : ''}
  ${fnacUrl(e) ? `<div class="tixbox" data-tixbox>
    <div><p class="tix-k">Billets</p><p class="tix-v">${esc(e.price > 0 ? priceOf(e) : 'Places et tarifs en ligne')}</p><p class="tix-s">${esc(when(e))} · ${esc(e.venue)}</p></div>
    <div class="tix-buy"><a class="btn btn-fnac" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">🎟️ ${e.tbc ? 'Voir les dates et billets' : 'Acheter les billets'} <small>${esc(partnerName(e))} · lien partenaire</small></a>${e.past ? '' : tixHotel(e)}</div>
  </div>
  <div class="buybar" data-buybar hidden><span><strong>${esc(cutText(e.title, 40))}</strong><small>${esc(e.price > 0 ? priceOf(e) : when(e))}</small></span>${hotelOf(e) ? `<a class="btn btn-ghost bb-hotel" href="${esc(hotelOf(e))}" target="_blank" rel="noopener" aria-label="${esc(HOTEL_BTN.fr.title(e.venue))}">🏨</a>` : ''}<a class="btn btn-fnac" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Billets</a></div>` : ''}
  ${festOf.has(e.slug) ? `<p class="fest-link">🎪 <a href="/festival/${festOf.get(e.slug).slug}/">${esc(festOf.get(e.slug).name)}&nbsp;: toutes les dates, le lieu et les billets</a></p>` : ''}
  ${offersHtml(e)}
  ${abroadLine(e)}
  ${WEEKEND_SET.has(e.slug) ? `<p class="abroad-line">✈️ <a href="/week-end-concert/${e.slug}/"><strong>Organiser le week-end</strong>&nbsp;: billets, vol depuis la France, hôtel près de la salle</a></p>` : ''}
  <dl class="facts">
    <div><dt>Date</dt><dd><time datetime="${esc(e.start)}">${esc(when(e, true))}</time></dd></div>
    <div><dt>Lieu</dt><dd>${v ? `<a class="plain" href="${venueUrl(e)}">${esc(e.venue)}</a>` : esc(e.venue)}<br><small>${esc(e.address)}</small><br><a href="${mapUrl}" target="_blank" rel="noopener nofollow">Voir sur la carte</a>${v && ACCESS[v.slug] ? ` · <a href="/y-aller/${v.slug}/">🚇 Comment y aller</a>` : ''}</dd></div>
    <div><dt>Prix</dt><dd>${esc(e.price !== 0 && e.priceText ? e.priceText : priceOf(e)) || 'Non communiqué'}${e.soldOut ? '<br><small>Complet aux dernières nouvelles</small>' : ''}</dd></div>
    ${e.organizer ? `<div><dt>Organisateur</dt><dd>${esc(e.organizer)}</dd></div>` : ''}
  </dl>
  <p class="actions">${!fnacUrl(e) && hotelOf(e) ? `<a class="btn btn-ghost" href="${esc(hotelOf(e))}" target="_blank" rel="noopener">${HOTEL_BTN.fr.btn}</a>` : ''}${fnacUrl(e) ? `<a class="btn btn-fnac" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Réserver sur ${esc(partnerName(e))} <small>lien partenaire</small></a>` : ''}${e.ticketUrl && !e.past && e.ticketUrl !== fnacUrl(e) ? `<a class="btn${fnacUrl(e) ? ' btn-ghost' : ''}" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">${fnacUrl(e) ? 'Site officiel de l\'événement' : 'Billetterie et infos officielles'}</a>` : ''}${e.past ? '' : `${e.tbc ? '' : `<a class="btn btn-ghost" href="${e.url}agenda.ics" download="${e.slug}.ics">Ajouter à mon agenda</a><a class="btn btn-ghost" href="/favoris/#rappel" data-remind rel="nofollow">📧 Me le rappeler la veille</a>`}${favBtn(e, true)}`}${alertWho ? `<a class="btn btn-alert" href="#alerte">🔔 ${alertWho.artist ? 'M\'alerter des nouvelles dates' : `Le programme du week-end à ${esc(e.city)}`}</a>` : ''}</p>
  ${shareBar(e, abs(e.url), 'fr')}
  ${e.past || e.stale || e.soldOut ? '' : altTix(e)}
  ${tixAlert(e)}
  ${alertWho ? alertForm({ ...alertWho, compact: true }) : ''}
  <h2>À propos de l'événement</h2>
  <p>${esc(e.description)}</p>
  ${d.about ? paras(d.about) : ''}
  ${e.body ? paras(e.body) : ''}
  <h2>En bref</h2>
  <p>${esc(e.title)} ${esc(whenSentence(e))}${e.allDay || e.tbc || multiDay(e) ? '' : ' (heure locale)'} à <a href="/ville/${e.citySlug}/">${esc(e.city)}</a> (${esc(e.country)}). Lieu&nbsp;: ${esc(e.venue)}, ${esc(e.address)}. ${price === 'Gratuit' ? 'L\'entrée est gratuite.' : e.priceText ? `Tarif : ${esc(e.priceText.replace(/\.$/, ''))}.` : price ? `Les places sont proposées à partir de ${esc(price)}.` : 'Les tarifs sont communiqués par l\'organisateur sur la billetterie officielle.'}${e.organizer ? ` Organisation : ${esc(e.organizer)}.` : ''}</p>
  ${e.schedule ? `<h2>Dates et horaires</h2>
  ${tipsHtml(e.schedule)}` : ''}
  ${aroundHtml(e, 'fr', { url: (o) => o.url, city: (o) => o.city, cat: (o) => catBySlug[o.category].name, catHref: (o) => (hasCityCat(o) ? cityCatHref(o) : null) })}
  <h2>Fiche détaillée</h2>
  <table class="sheet"><tbody>${sheet.map(([k, val]) => `<tr><th scope="row">${k}</th><td>${val}</td></tr>`).join('')}</tbody></table>
  ${v && v.info ? `<h2>Le lieu&nbsp;: ${esc(e.venue)}</h2>
  <p>${esc(v.info.about)}</p>
  ${tipsHtml([...(v.info.capacity ? [`Capacité : ${lower(v.info.capacity)}`] : []), ...(v.info.opened ? [`Ouverture : ${v.info.opened}`] : []), `Accès : ${lower(v.info.transit)}`])}
  <p><a href="${venueUrl(e)}">Fiche et programme du lieu →</a> · <a href="${mapUrl}" target="_blank" rel="noopener nofollow">Itinéraire</a></p>` : ''}
  ${e.transport ? `<h2>Accès</h2>
  ${tipsHtml(e.transport)}
  <p><a href="${mapUrl}" target="_blank" rel="noopener nofollow">Itinéraire vers ${esc(e.venue)}</a></p>` : ''}
  ${ec ? `<h2>Infos pratiques</h2>
  ${tipsHtml(ec.tips)}
  ${eg ? `<p><strong>Se déplacer à ${esc(e.city)}&nbsp;:</strong> ${esc(lower(eg.transport))}</p>` : ''}
  <p class="muted">Les dates, horaires et tarifs peuvent évoluer&nbsp;: vérifiez-les sur le site officiel avant d'acheter vos billets ou de vous déplacer.</p>` : ''}
  ${e.source === 'paris' ? `<p class="muted">Source&nbsp;: <a href="${esc(e.sourceUrl)}" target="_blank" rel="noopener nofollow">Que faire à Paris&nbsp;?</a> — Ville de Paris, données ouvertes sous licence ODbL.</p>` : ''}
  ${e.source === 'madrid' ? `<p class="muted">Source&nbsp;: <a href="${esc(e.sourceUrl)}" target="_blank" rel="noopener nofollow">agenda culturel de la mairie de Madrid</a> — Ayuntamiento de Madrid, portail de données ouvertes datos.madrid.es. Présentation rédigée par ${esc(config.name)} à partir de ces données.</p>` : ''}
  ${e.source === 'nantes' ? `<p class="muted">Source&nbsp;: <a href="${esc(e.sourceUrl)}" target="_blank" rel="noopener nofollow">agenda des événements de Nantes Métropole</a> — Nantes Métropole, données ouvertes sous Licence Ouverte (Etalab).</p>` : ''}
  ${promoCta(e)}
  ${e.source === 'publie' ? `<p class="muted">Événement proposé par l'organisateur${e.organizer ? ` (${esc(e.organizer)})` : ''} et relu par ${esc(config.name)}. <a href="/publier/">Publier le vôtre gratuitement</a></p>` : ''}
  ${e.source === 'fnac' || e.source === 'ticketone' ? `<p class="muted">Source&nbsp;: catalogue ${esc(e.sourceName || 'Fnac Spectacles')} (programme partenaire Awin). Dates, salles et prix peuvent évoluer&nbsp;: vérifiez-les sur la page de réservation.</p>` : ''}
  ${e.source === 'openagenda' ? `<p class="muted">Source&nbsp;: <a href="${esc(e.sourceUrl)}" target="_blank" rel="noopener nofollow">agenda «&nbsp;${esc(e.sourceName || e.city)}&nbsp;» sur OpenAgenda</a> — données ouvertes${e.sourceLicense ? ` sous ${esc(e.sourceLicense)}` : ''}.</p>` : ''}
  ${e.source === 'bologna' ? `<p class="muted">Source&nbsp;: <a href="${esc(e.sourceUrl)}" target="_blank" rel="noopener nofollow">agenda culturel de la commune de Bologne</a> — Comune di Bologna, données ouvertes sous licence CC BY 4.0. Présentation rédigée par ${esc(config.name)} à partir de ces données.</p>` : ''}
  ${e.past ? '' : hotelBlock(e)}
  ${tiqetsBlock(e.citySlug, e.city)}
  <p class="share">Partager&nbsp;: <a href="https://wa.me/?text=${shareText}" target="_blank" rel="noopener nofollow">WhatsApp</a> · <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(abs(e.url))}" target="_blank" rel="noopener nofollow">Facebook</a> · <a href="https://twitter.com/intent/tweet?text=${shareText}" target="_blank" rel="noopener nofollow">X</a></p>
</article>
${inCity.length ? `<section><h2>Autres événements à ${esc(e.city)}</h2>${grid(inCity, '')}<p><a href="/ville/${e.citySlug}/">Tout l'agenda de ${esc(e.city)} →</a></p></section>` : ''}
${sameCat.length ? `<section><h2>${esc(c.name)}&nbsp;: à voir aussi</h2>${grid(sameCat, '')}<p><a href="/${c.slug}/">Toute la rubrique ${esc(c.name)} →</a></p></section>` : ''}`,
  }), { index: !e.demo && !e.past && !e.stale });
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
  ${field('Catégorie', `<select name="categorie" required>${config.categories.map((c) => `<option value="${c.slug}">${c.emoji} ${esc(c.name)}</option>`).join('')}</select>`)}
  <div class="row">
    ${field('Ville', '<input name="ville" required>')}
    ${field('Pays', `<select name="pays" required>${['France', 'Belgique', 'Suisse', 'Luxembourg', 'Italie', 'Espagne', 'Portugal', 'Allemagne', 'Pays-Bas', 'Autriche', 'Royaume-Uni', 'Canada', 'États-Unis'].map((c) => `<option>${c}</option>`).join('')}</select>`)}
  </div>
  ${field('Lieu', '<input name="lieu" required placeholder="Nom de la salle, du stade…">')}
  ${field('Adresse', '<input name="adresse" required>')}
  <div class="row">
    ${field('Début', '<input name="debut" type="datetime-local" required>')}
    ${field('Fin', '<input name="fin" type="datetime-local">', '(facultatif)')}
  </div>
  <div class="row">
    ${field('Prix', '<input name="prix" placeholder="0 si gratuit">')}
    ${field('Devise', '<input name="devise" placeholder="EUR" maxlength="3">')}
  </div>
  ${field('Lien de billetterie', '<input name="billetterie" type="url" placeholder="https://">', '(facultatif)')}
  ${field('Image', '<input name="image" type="url" placeholder="https://… (affiche ou photo, lien direct)">', '(facultatif)')}
  ${field('Description', '<textarea name="description" rows="5" required maxlength="2000"></textarea>')}
  ${field('Organisateur', '<input name="organisateur" required>')}
  ${field('Votre e-mail', '<input name="email" type="email" required>', '(non publié, pour vous recontacter)')}
  <p class="muted">Chaque événement est relu avant sa mise en ligne (en général sous 48&nbsp;h). Votre e-mail sert uniquement à vous recontacter&nbsp;: il n'est jamais publié. <a href="/confidentialite/">Confidentialité</a></p>
  <button class="btn" type="submit">Envoyer mon événement</button>
</form>
<section class="prose">
  <h2>Pourquoi publier sur ${esc(config.name)}&nbsp;?</h2>
  ${tipsHtml(['Gratuit, sans inscription ni abonnement.', 'Votre événement a sa propre page, avec la date, le lieu, le plan et le lien de billetterie.', 'Il apparaît dans l\'agenda de la ville, de sa catégorie et du mois, et dans la recherche du site.', 'Les fiches sont faites pour être bien comprises par Google (données structurées « Event »).'])}
</section>`,
}));

write('/publier/merci/', layout({
  title: `Merci ! | ${config.name}`, description: 'Votre événement a bien été envoyé.', pathname: '/publier/merci/', noindex: true,
  body: `<h1>Merci&nbsp;!</h1><p class="lead">Votre événement a bien été reçu. Il sera mis en ligne après vérification.</p><p>Suivez sa validation dans votre <a href="/organisateurs/">espace organisateur</a>, avec la même adresse e-mail.</p><p><a class="btn" href="/">Retour à l'accueil</a></p>`,
}), { index: false });
}

// Espace organisateur : page publique (présentation + connexion par lien e-mail) ; le tableau de bord est servi par le Worker (/api/orga).
{
  const offers = PROMO_OFFERS.map((o) => `${o.days} jours : ${euro(o.price)}`).join(' · ');
  const faq = [
    ['Publier un événement sur Allonsy, c\'est payant ?', 'Non. La publication dans l\'agenda est gratuite : remplissez le formulaire « Publier un événement », nous le relisons puis il apparaît sur le site, dans sa ville et sa catégorie.'],
    ['Combien de temps pour la validation ?', 'En général moins de 48 heures. Vous recevez un e-mail dès que l\'événement est validé, avec l\'adresse de sa fiche ; il est en ligne le lendemain matin.'],
    ['Comment me connecter à mon espace ?', 'Saisissez l\'adresse e-mail utilisée pour proposer vos événements : vous recevez un lien de connexion valable 30 minutes. Pas de mot de passe à retenir ; vous restez connecté 30 jours sur cet appareil.'],
    ['Que puis-je faire dans mon espace ?', 'Suivre vos événements (en attente, en ligne, non retenus), annuler une proposition ou retirer un événement de l\'agenda.'],
    ...(PROMO_ON ? [['Comment fonctionne la mise à la une ?', `Votre événement passe en tête de la page de sa ville et de sa catégorie, avec la mention « Sponsorisé ». Tarifs : ${offers}. La mise à la une démarre dès réception du paiement.`]] : []),
    ['Comment modifier un événement déjà publié ?', 'Écrivez à contact@allonsy.live avec le lien de sa fiche et les changements (horaire, prix, image, description) : nous mettons la fiche à jour.'],
  ];
  write('/organisateurs/', layout({
    title: pageTitle('Espace organisateur : publiez et suivez vos événements'),
    description: `Organisateurs : publiez gratuitement vos concerts, spectacles et sorties sur ${config.name}, suivez leur validation et gérez-les au même endroit${PROMO_ON ? `, ou mettez-les à la une (${offers})` : ''}.`,
    pathname: '/organisateurs/',
    breadcrumbs: [{ name: 'Espace organisateur', url: '/organisateurs/' }],
    jsonLd: [faqLd(faq)],
    body: `<p class="eyebrow">Organisateurs</p>
<h1>Votre <em>espace organisateur</em></h1>
<p class="lead">Publiez gratuitement vos événements, suivez leur validation et gérez-les au même endroit.</p>
<section class="rem-box org-login">
  <h2>Se connecter</h2>
  <p>Saisissez l'adresse e-mail utilisée pour proposer vos événements : vous recevez un <strong>lien de connexion</strong> (valable 30 minutes). Pas de mot de passe.</p>
  <form method="post" action="/api/orga/lien">
    <label for="org-email">Votre adresse e-mail</label>
    <input id="org-email" name="email" type="email" autocomplete="email" required placeholder="vous@exemple.fr">
    <p hidden><label>Site web <input name="site-web" tabindex="-1" autocomplete="off"></label></p>
    <button class="btn" type="submit">Recevoir mon lien de connexion</button>
  </form>
  <p class="muted"><small>Déjà connecté sur cet appareil ? <a href="/api/orga" rel="nofollow">Ouvrir mon espace</a>. Lien expiré ? Demandez-en simplement un nouveau.</small></p>
</section>
<section>
  <h2>Ce que vous pouvez faire</h2>
  <div class="cat-hub">
    <a class="cat-card" href="/publier/"><span aria-hidden="true">➕</span><strong>Publier un événement</strong><small>Gratuit, relu sous 48 h, visible dans sa ville et sa catégorie.</small></a>
    ${PROMO_ON ? `<a class="cat-card" href="${PROMO_URLS.fr}"><span aria-hidden="true">⭐</span><strong>Mettre à la une</strong><small>En tête de la ville et de la catégorie. ${esc(offers)}.</small></a>` : ''}
    <a class="cat-card" href="/api/orga" rel="nofollow"><span aria-hidden="true">📋</span><strong>Suivre mes demandes</strong><small>Validation, mise en ligne, retrait de l'agenda.</small></a>
  </div>
</section>
<section>
  <h2>Comment ça marche&nbsp;?</h2>
  <ol class="steps"><li><strong>Proposez</strong><span>Remplissez le formulaire avec la date, le lieu, l'adresse et une description.</span></li><li><strong>Nous relisons</strong><span>Vous recevez un e-mail dès la validation, avec l'adresse de la fiche.</span></li><li><strong>C'est en ligne</strong><span>Votre événement apparaît dans l'agenda, la recherche et les pages de sa ville.</span></li>${PROMO_ON ? '<li><strong>Boostez</strong><span>Mettez-le à la une pour le placer en tête de sa ville et de sa catégorie.</span></li>' : ''}</ol>
</section>
<section id="faq"><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>`,
  }));
  write('/organisateurs/envoye/', layout({
    title: `Lien envoyé | ${config.name}`, description: 'Votre lien de connexion à l\'espace organisateur a été envoyé.', pathname: '/organisateurs/envoye/', noindex: true,
    body: `<h1>Vérifiez votre boîte e-mail 📬</h1><p class="lead">Si l'adresse est correcte, vous allez recevoir un lien de connexion à votre espace organisateur dans une minute. Il est valable 30 minutes.</p><p>Rien reçu&nbsp;? Regardez dans les courriers indésirables, ou <a href="/organisateurs/">demandez un nouveau lien</a>.</p>`,
  }), { index: false });
}

// Alertes e-mail : page d'inscription, pages de retour, et données du programme du jeudi (lues par le Worker).
{
  write('/alertes/', layout({
    title: pageTitle('Alertes e-mail : le programme du week-end dans votre ville'),
    description: `Recevez chaque jeudi les meilleures sorties du week-end dans votre ville, et les nouvelles dates de vos artistes. Gratuit, désabonnement en un clic.`,
    pathname: '/alertes/',
    breadcrumbs: [{ name: 'Alertes e-mail', url: '/alertes/' }],
    body: `<h1>Alertes <em>e-mail</em></h1>
<p class="lead">Chaque jeudi, les meilleures sorties du week-end dans votre ville. Et un e-mail dès qu'un artiste que vous suivez annonce une nouvelle date (bouton «&nbsp;M'alerter&nbsp;» sur chaque page artiste).</p>
<section class="alert-box">
  <h2>📬 Le programme du week-end</h2>
  <form class="alert-form" method="POST" action="/api/alerte">
    ${alertFields('fr')}
    <select name="ville" required aria-label="Votre ville">${alertCities.map((ci) => `<option value="${ci.slug}">${esc(ci.name)}</option>`).join('')}</select>
    <input type="email" name="email" required placeholder="Votre adresse e-mail" autocomplete="email" aria-label="Votre adresse e-mail">
    <button class="btn" type="submit">Je m'inscris</button>
  </form>
  <p class="alert-legal">Gratuit. Un e-mail de confirmation vous est envoyé. Désabonnement en un clic. <a href="/confidentialite/">Confidentialité</a></p>
</section>
${ticketAlertHtml(taFr, 'fr', true)}`,
  }));
  const simple = (url, h1, lead) => write(url, layout({ title: `${h1} | ${config.name}`, description: lead, pathname: url, noindex: true,
    body: `<h1>${h1}</h1><p class="lead">${lead}</p><p><a class="btn" href="/">Retour à l'accueil</a> <a class="btn btn-ghost" href="/ce-week-end/">Que faire ce week-end&nbsp;?</a></p>` }), { index: false });
  simple('/alertes/merci/', 'Presque fini&nbsp;!', 'Nous venons de vous envoyer un e-mail&nbsp;: touchez le lien qu\'il contient pour confirmer votre inscription. Pensez à regarder dans les courriers indésirables.');
  simple('/alertes/confirme/', 'C\'est confirmé&nbsp;!', 'Votre inscription est active. Programme du week-end : chaque jeudi. Nouvelles dates de vos artistes : dès qu\'elles apparaissent.');
  simple('/alertes/desabonne/', 'Vous êtes désabonné', 'Votre adresse a été effacée&nbsp;: vous ne recevrez plus d\'e-mails de notre part.');
  const nlScore = (e) => (e.image ? 2 : 0) + (['concerts', 'spectacles', 'sport', 'festivals'].includes(e.category) ? 2 : 0) + ((e.performers || []).length ? 1 : 0) + (e.price === 0 ? 1 : 0);
  const nl = { weekend: wkShort, cities: {}, artists: {} };
  for (const ci of alertCities) {
    const wk = weekendOf(upcoming.filter((e) => e.citySlug === ci.slug && !e.demo));
    const picked = [...wk].sort((x, y) => nlScore(y) - nlScore(x) || x.startDate - y.startDate).slice(0, 8);
    NL_PICK.cities.set(ci.slug, picked);
    nl.cities[ci.slug] = { name: ci.name, url: wkCities.includes(ci) ? `/ville/${ci.slug}/ce-week-end/` : `/ville/${ci.slug}/`,
      events: picked.map((e) => ({ t: e.title, u: e.url, d: when(e), v: e.venue, p: e.price === 0 ? 'Gratuit' : e.price > 0 ? priceOf(e) : '' })) };
  }
  for (const [name, list] of artists) {
    const next = list.filter((e) => !e.past);
    if (next.length) NL_PICK.artists.set(name, next);
    if (next.length) nl.artists[slugify(name)] = { name, events: next.map((e) => ({ u: e.url, t: e.title, d: when(e), c: e.city })) };
  }
  fs.mkdirSync(path.join(DIST, 'assets'), { recursive: true });
  addShort(nl.artists);
  fs.writeFileSync(path.join(DIST, 'assets/newsletter.json'), JSON.stringify(nl));
}

// Pages d'information
{
  const NFR = NF('fr-FR');
  const real = upcoming.filter((e) => !e.demo);
  const nCountries = uniq(real.map((e) => e.countryCode)).length;
  const nVenues = uniq(real.map((e) => (venueOf(e) || {}).slug).filter(Boolean)).length;
  const nArtists = [...artists.keys()].length;
  const topCities = cities.map((ci) => [ci, real.filter((e) => e.citySlug === ci.slug).length]).sort((a, b) => b[1] - a[1]).slice(0, 15);
  const bySrc = (s) => real.filter((e) => e.source === s).length;
  write('/a-propos/', layout({
  title: 'À propos d\'Allonsy.live, l\'agenda des concerts et spectacles',
  description: `Allonsy.live (prononcez « allons-y ») : agenda en ligne de ${NFR.format(real.length)} concerts, spectacles, festivals et expositions dans ${homeCities.length} villes, en France et en Italie. Qui sommes-nous, d'où viennent les données.`,
  pathname: '/a-propos/',
  breadcrumbs: [{ name: 'À propos', url: '/a-propos/' }],
  jsonLd: [{ '@context': 'https://schema.org', '@type': 'AboutPage', name: 'À propos d\'Allonsy.live', url: abs('/a-propos/'), inLanguage: 'fr', about: { '@id': abs('/#organization') } }, ORG_LD],
  body: `<div class="prose"><h1>À propos d'Allonsy.live</h1>
<p class="lead"><strong>Allonsy.live</strong> (on prononce «&nbsp;allons-y&nbsp;») est un agenda en ligne des sorties&nbsp;: concerts, spectacles, humour, festivals, expositions et matchs. Il est pensé d'abord pour la France, avec une version italienne pour l'Italie et une version anglaise pour les visiteurs étrangers.</p>
<p>Le site a été lancé en novembre 2026. Son but est simple&nbsp;: trouver en une recherche quoi faire ce soir, ce week-end ou pendant un voyage, sans passer d'une billetterie à l'autre.</p>
<h2>Allonsy.live en chiffres</h2>
<ul class="tips">
<li>${NFR.format(real.length)} événements à venir</li>
<li>${homeCities.length} villes dans ${nCountries} pays</li>
<li>${NFR.format(nVenues)} salles et lieux avec leur programme</li>
<li>${NFR.format(nArtists)} artistes avec leurs prochaines dates</li>
<li>Mise à jour automatique chaque nuit</li>
</ul>
<p>Les villes les plus suivies&nbsp;: ${joinFr(topCities.map(([ci]) => `<a href="/ville/${ci.slug}/">${esc(ci.name)}</a>`))}. <a href="/villes/">Toutes les villes</a>.</p>
<h2>D'où viennent les informations&nbsp;?</h2>
<ul class="tips">
${bySrc('fnac') + bySrc('ticketone') ? `<li><strong>Billetteries partenaires</strong>&nbsp;: catalogues de Fnac Spectacles (France, Belgique, Suisse, Luxembourg) et de TicketOne (Italie), via le programme d'affiliation Awin. Quand vous achetez un billet par nos liens, la billetterie nous verse une commission, sans surcoût pour vous.</li>` : ''}
<li><strong>Données ouvertes</strong>&nbsp;: agendas publics de la Ville de Paris («&nbsp;Que faire à Paris&nbsp;?&nbsp;», licence ODbL), de Nantes, de Madrid et de Bologne, et agendas publiés sur OpenAgenda. Chaque fiche indique sa source et sa licence.</li>
<li><strong>Organisateurs</strong>&nbsp;: les salles et organisateurs peuvent <a href="/publier/">publier leurs événements</a> gratuitement. Chaque proposition est relue avant publication.</li>
<li><strong>Rédaction</strong>&nbsp;: les grands rendez-vous (stades, grandes salles, festivals) sont ajoutés et vérifiés à la main.</li>
</ul>
<p>Allonsy.live ne vend pas de billets. Chaque fiche renvoie vers la billetterie ou le site officiel, seuls à même de confirmer les horaires, les prix et les places disponibles. Un événement peut être reporté, déplacé ou annulé&nbsp;: vérifiez toujours avant d'acheter ou de vous déplacer.</p>
<h2>Les photos</h2>
<p>Les visuels viennent des organisateurs et des billetteries, ou de Wikimedia Commons sous licence libre. Pour ces dernières, l'auteur et la licence sont indiqués sous chaque image.</p>
<h2>Ce que vous trouverez sur Allonsy.live</h2>
${tipsHtml(config.categories.map((c) => `${c.name} : ${c.intro}`))}
<h2>Une erreur, une suggestion&nbsp;?</h2>
<p>Écrivez-nous à <a href="mailto:contact@allonsy.live">contact@allonsy.live</a>. Si vous signalez une erreur, indiquez l'adresse de la page concernée.</p></div>`,
  }));
}

write('/contact/', layout({
  title: `Contacter ${config.name} : questions, partenariats, événements`,
  description: `Contacter ${config.name} : signaler une erreur sur une fiche, suggérer un événement ou une ville, demander le retrait d'une photo.`,
  pathname: '/contact/',
  breadcrumbs: [{ name: 'Contact', url: '/contact/' }],
  body: `<div class="prose"><h1>Contact</h1>
<p class="lead">Une question, une erreur à signaler, un événement à suggérer&nbsp;? Écrivez-nous.</p>
<p><a class="btn" href="mailto:contact@allonsy.live">contact@allonsy.live</a></p>
<h2>Pour nous aider à vous répondre vite</h2>
${tipsHtml([
    'Erreur sur une fiche : indiquez l\'adresse de la page et l\'information à corriger.',
    'Suggestion d\'événement : précisez le nom, la date, le lieu et le lien vers le site officiel.',
    'Photo : si vous êtes l\'auteur d\'une image et souhaitez une modification du crédit ou son retrait, indiquez la page concernée.',
  ])}
<p>${esc(config.name)} ne vend pas de billets&nbsp;: pour une réservation, un remboursement ou un échange, adressez-vous à la billetterie où vous avez acheté vos places.</p></div>`,
}));

// Mentions légales : seules les informations renseignées dans site.config.json ("legal") sont affichées.
const L = config.legal || {};
write('/mentions-legales/', layout({
  title: `Mentions légales | ${config.name}`,
  description: `Mentions légales du site ${config.name} : éditeur, contact, hébergeur, propriété intellectuelle et responsabilité.`,
  pathname: '/mentions-legales/',
  breadcrumbs: [{ name: 'Mentions légales', url: '/mentions-legales/' }],
  body: `<div class="prose"><h1>Mentions légales</h1>
<h2>Éditeur du site</h2>
<table class="sheet"><tbody>
${[
    [L.form ? 'Société' : 'Éditeur', L.company],
    ['Statut', L.status],
    ['Forme juridique', L.form],
    ['Pays', L.country],
    ['Siège social', L.address],
    ['Numéro de TVA (Partita IVA)', L.vat],
    ['Immatriculation (registre des entreprises / REA)', L.registration],
    ['Directeur de la publication', L.director],
    ['Contact', L.email ? `<a href="mailto:${esc(L.email)}">${esc(L.email)}</a>` : ''],
    ['Site', `<a href="/">${esc(SITE_URL.replace(/^https?:\/\//, ''))}</a>`],
  ].filter(([, v]) => v).map(([k, v]) => `<tr><th scope="row">${k}</th><td>${/^<a /.test(v) ? v : esc(v)}</td></tr>`).join('')}
</tbody></table>
<h2>Hébergeur</h2>
<p>Le site est hébergé par Cloudflare, Inc., 101 Townsend Street, San Francisco, CA 94107, États-Unis — <a href="https://www.cloudflare.com/" target="_blank" rel="noopener nofollow">cloudflare.com</a>.</p>
<h2>Propriété intellectuelle</h2>
<p>La présentation du site, son logo et ses textes éditoriaux sont la propriété de ${esc(L.company || config.name)}. Les noms, marques et logos des événements, artistes, salles et organisateurs cités appartiennent à leurs propriétaires respectifs et ne sont mentionnés qu'à titre d'information.</p>
<p>Les photographies sont publiées avec l'indication de leur auteur et de leur licence, ou de leur source, sous chaque image. Les informations de l'agenda parisien proviennent en partie des données ouvertes de la Ville de Paris («&nbsp;Que faire à Paris&nbsp;?&nbsp;»), réutilisées sous licence ODbL. Les événements de Madrid proviennent du portail de données ouvertes de la mairie de Madrid (datos.madrid.es, Ayuntamiento de Madrid). Ceux de Bologne proviennent du portail de données ouvertes de la commune de Bologne (opendata.comune.bologna.it, licence CC BY 4.0). Ceux de Nantes proviennent de l'agenda des événements de Nantes Métropole (data.nantesmetropole.fr, Licence Ouverte Etalab). Ceux de Toulouse, Bordeaux, Lille, Rennes, Marseille et Dijon proviennent d'agendas officiels publiés sur OpenAgenda (villes, office de tourisme, bibliothèques, métropoles) (openagenda.com), réutilisés sous Licence Ouverte (Etalab) ; l'agenda d'origine est cité sur chaque fiche.</p>
<p>Une partie des concerts et spectacles provient des catalogues de Fnac Spectacles et de TicketOne, diffusés à leurs partenaires via le réseau d'affiliation Awin ; les visuels de ces fiches sont ceux fournis par ces billetteries.</p>
<h2>Financement du site</h2>
<p>${esc(config.name)} est financé ${PROMO_ON ? 'de deux façons' : 'par ses liens partenaires'}&nbsp;:</p>
<ul><li><strong>Des liens partenaires rémunérés</strong>&nbsp;: billetteries (Fnac Spectacles et TicketOne via Awin), hôtels, activités et transports. Si vous réservez après avoir suivi l'un de ces liens, ${esc(config.name)} peut recevoir une commission, sans surcoût pour vous. Le détail figure sur la page <a href="/confidentialite/">Confidentialité</a>.</li>
${PROMO_ON ? `<li><strong>Des mises en avant payantes</strong>, proposées aux organisateurs dans l'<a href="/organisateurs/">Espace organisateur</a>. Elles portent toujours la mention «&nbsp;Sponsorisé&nbsp;».</li>` : ''}</ul>
<h2>Responsabilité</h2>
<p>${esc(config.name)} est un agenda d'information et ne vend pas lui-même de billets. Les dates, horaires, lieux et tarifs sont donnés à titre indicatif, d'après les informations publiées par les organisateurs, et peuvent être modifiés sans préavis. Avant tout achat ou déplacement, vérifiez-les auprès de l'organisateur ou de la billetterie officielle.</p>
<p>Le site contient des liens vers des sites tiers, dont le contenu et les conditions de vente relèvent de la seule responsabilité de leurs éditeurs.</p>
<h2>Signaler un contenu</h2>
<p>Pour signaler une erreur, demander la modification d'une fiche ou le retrait d'une image, écrivez à <a href="mailto:${esc(L.email || 'contact@allonsy.live')}">${esc(L.email || 'contact@allonsy.live')}</a>.</p>
<p>Voir aussi la page <a href="/confidentialite/">Confidentialité</a>.</p></div>`,
}));

write('/confidentialite/', layout({
  title: `Confidentialité | ${config.name}`,
  description: `Quelles données sont traitées lorsque vous consultez ${config.name}, et comment exercer vos droits.`,
  pathname: '/confidentialite/',
  breadcrumbs: [{ name: 'Confidentialité', url: '/confidentialite/' }],
  body: `<div class="prose"><h1>Confidentialité</h1>
<p class="lead">${esc(config.name)} se consulte librement, sans compte ni inscription.</p>
<h2>Données collectées</h2>
<p>Le site ne vous demande aucune information personnelle. La recherche d'événements fonctionne entièrement dans votre navigateur&nbsp;: ce que vous tapez n'est pas transmis. Vos dernières recherches et votre dernière ville de départ sont gardées dans ce navigateur pour vous les reproposer.</p>
<p>Quand vous cherchez un vol, le site vous propose l'aéroport de départ le plus proche. Il est déduit de la ville approximative de votre connexion internet, telle que la fournit notre hébergeur Cloudflare&nbsp;: cette indication sert uniquement à ce choix et n'est pas enregistrée. Si vous touchez le bouton 📍, votre navigateur vous demande l'autorisation d'utiliser votre position précise, qui reste dans votre navigateur. Vous pouvez toujours taper vous-même votre ville de départ.</p>
<p>Comme tout site web, ${esc(config.name)} est diffusé par un hébergeur (Cloudflare), qui traite des données techniques de connexion, telles que l'adresse IP, pour acheminer les pages et protéger le site.</p>
<h2>Alertes e-mail et événements proposés</h2>
<p>Si vous vous inscrivez aux alertes (programme du week-end d'une ville, nouvelles dates d'un artiste), nous conservons votre adresse e-mail et vos choix, uniquement pour vous envoyer ces e-mails. L'inscription est confirmée par un e-mail, et chaque envoi contient un lien de désabonnement qui efface immédiatement vos données. Les e-mails sont envoyés par notre prestataire Resend.</p>
<p>Si vous demandez un rappel la veille (page « Mon calendrier »), nous conservons votre adresse e-mail et la liste des événements concernés (titre, date, adresse de la fiche), uniquement pour vous envoyer ces rappels. L'inscription est confirmée par un e-mail ; chaque date est effacée une fois passée, et le lien « Se désabonner » de chaque rappel efface tout.</p>
<p>Si vous proposez un événement, l'adresse e-mail indiquée sert uniquement à vous recontacter à son sujet&nbsp;: elle n'est jamais publiée. Les autres informations du formulaire sont publiées après relecture. Pour toute demande de suppression, écrivez-nous via la page <a href="/contact/">Contact</a>.</p>
<h2>Liens d'affiliation</h2>
<p>${esc(config.name)} participe aux programmes d'affiliation de Fnac Spectacles et de TicketOne via la plateforme Awin&nbsp;: sur certaines fiches d'événements (France, Belgique, Suisse et Luxembourg pour Fnac Spectacles, Italie pour TicketOne), le bouton «&nbsp;Billets sur Fnac Spectacles&nbsp;» ou «&nbsp;Billets sur TicketOne&nbsp;» est un lien partenaire. Si vous achetez des billets après l'avoir suivi, ${esc(config.name)} peut recevoir une commission, sans aucun surcoût pour vous&nbsp;; Awin et la billetterie concernée utilisent alors leurs propres cookies pour attribuer la vente.</p>
<p>${esc(config.name)} participe au programme d'affiliation Travelpayouts. Si vous l'acceptez dans le bandeau «&nbsp;Cookies partenaires&nbsp;», un script de ce partenaire est chargé sur les pages afin d'identifier les réservations faites après un clic sur un lien partenaire (par exemple Tiqets ou Klook pour les activités, Kiwitaxi pour les transferts). Il peut à ce titre déposer des cookies ou utiliser des identifiants techniques. Si vous refusez, ce script n'est pas chargé et le site fonctionne de la même façon. Ces liens peuvent nous valoir une commission, sans surcoût pour vous.</p>
<h2>Cookies et choix</h2>
<p>${esc(config.name)} ne dépose aucun cookie publicitaire sans votre accord. Votre choix est enregistré dans votre navigateur pendant 6 mois, puis la question vous est reposée. Vous pouvez le modifier à tout moment&nbsp;: <button type="button" class="linklike" data-consent-open>gérer les cookies</button>. Pour effacer les cookies déjà déposés, utilisez les réglages de votre navigateur.</p>
<p>La mesure d'audience, lorsqu'elle est active, utilise Cloudflare Web Analytics&nbsp;: elle ne dépose aucun cookie, ne suit pas les visiteurs d'un site à l'autre et ne produit que des statistiques globales (pages vues, provenance, performances).</p>
<p>La page «&nbsp;Carte des sorties&nbsp;» affiche des fonds de carte chargés depuis les serveurs d'OpenStreetMap (OpenStreetMap Foundation)&nbsp;: votre navigateur leur transmet votre adresse IP pour recevoir les images, comme pour tout site consulté. Aucun cookie n'est déposé par cette carte.</p>
<p>Les liens «&nbsp;Voir les hôtels&nbsp;» mènent vers ${config.hotels ? `<a href="${esc(config.hotels.site)}/">${esc(config.hotels.name)}</a>, un comparateur d'hôtels et de vols partenaire, qui applique sa propre politique de confidentialité` : 'des sites partenaires'}. Aucune donnée personnelle ne lui est transmise par ${esc(config.name)}&nbsp;: seuls le lieu et les dates de l'événement figurent dans le lien.</p>
<h2>Liens vers d'autres sites</h2>
<p>Les fiches renvoient vers les sites des organisateurs, des billetteries, vers Google Maps et vers des réseaux sociaux pour le partage. Ces sites appliquent leur propre politique de confidentialité dès que vous cliquez sur un lien.</p>
<h2>Si vous nous écrivez</h2>
<p>Lorsque vous nous envoyez un e-mail, votre adresse et votre message servent uniquement à vous répondre.</p>
<h2>Vos droits</h2>
<p>Pour toute question ou pour demander l'accès, la rectification ou la suppression de données vous concernant, écrivez à <a href="mailto:contact@allonsy.live">contact@allonsy.live</a>.</p></div>`,
}));

fs.writeFileSync(path.join(DIST, '404.html'), layout({
  title: `Page introuvable | ${config.name}`, description: 'Cette page n\'existe pas.', pathname: '/404.html', noindex: true,
  body: `<h1>Page introuvable</h1><p class="lead">Cette page n'existe pas ou plus.</p><p><a class="btn" href="/">Voir tous les événements</a></p>`,
}));

// Pages des guides de saison et page d'index /guides/.
const periodFr = (g) => (g.from === g.to ? `le ${dayFmt(g.from, { day: 'numeric', month: 'long', year: 'numeric' })}` : `du ${dayFmt(g.from, { day: 'numeric', month: 'long' })} au ${dayFmt(g.to, { day: 'numeric', month: 'long', year: 'numeric' })}`);
for (const g of guides) {
  const byCity = [...new Map(g.list.map((e) => [e.citySlug, e.city])).entries()]
    .map(([slug, name]) => ({ slug, name, list: g.list.filter((e) => e.citySlug === slug) }))
    .sort((a, b) => (b.slug === 'paris') - (a.slug === 'paris') || IT_CITY_SLUGS.has(a.slug) - IT_CITY_SLUGS.has(b.slug) || b.list.length - a.list.length); // Paris, puis la France d'abord (public francophone)
  const free = g.list.filter((e) => e.price === 0);
  const catsIn = config.categories.filter((c) => g.list.some((e) => e.category === c.slug));
  const faq = [
    [`Que faire pour ${g.name} ?`, `${config.name} recense ${plural(g.list.length, 'événement')} ${periodFr(g)} : ${joinFr(catsIn.map((c) => lower(c.name)))}. Par exemple : ${g.list.slice(0, 3).map((e) => `${e.title} (${e.city})`).join(', ')}.`],
    [`Dans quelles villes ?`, joinFr(byCity.map((c) => `${c.name} (${plural(c.list.length, 'événement')})`)) + '.'],
    ...(free.length ? [[`Y a-t-il des sorties gratuites ?`, `Oui, ${plural(free.length, 'événement')} ${free.length > 1 ? 'sont gratuits' : 'est gratuit'}, dont ${free.slice(0, 3).map((e) => `${e.title} (${e.city})`).join(', ')}.`]] : []),
  ];
  write(g.url, layout({
    title: pageTitle(g.title),
    description: `${g.name} : ${plural(g.list.length, 'idée')} de sorties ${periodFr(g)} à ${joinFr(byCity.slice(0, 3).map((c) => c.name))}. ${g.list.slice(0, 2).map((e) => e.title).join(', ')}… Dates, lieux et prix.`.slice(0, 300),
    pathname: g.url,
    breadcrumbs: [{ name: 'Guides de saison', url: '/guides/' }, { name: g.name, url: g.url }],
    jsonLd: [itemList(g.list), faqLd(faq)],
    image: (g.list.find((e) => e.image && e.image.startsWith('/')) || {}).image,
    body: `<p class="eyebrow">Guide de saison</p>
<h1>${g.h1}</h1>
<p class="lead">${g.lead(g.list.length)}</p>
${byCity.length > 1 ? chips(byCity.map((c) => ({ url: ((x) => (x ? GUIDE_CITY_URL(g, x.ci) : `#${c.slug}`))(g.byCity.find((x) => x.ci.slug === c.slug)), label: `${esc(c.name)} <small>${c.list.length}</small>` }))) : ''}
${byCity.map((c, i) => `<section id="${c.slug}"><h2>${esc(g.name)} à ${esc(c.name)}</h2>${byCity.length > 10 && i >= 12 ? miniOnly(c.list.slice(0, 24)) : gridMore(c.list.slice(0, 24), '', '', byCity.length > 10 ? 6 : 9)}${g.byCity.some((x) => x.ci.slug === c.slug) ? `<p><a href="${g.url}${c.slug}/">${esc(g.name)} à ${esc(c.name)} : les ${c.list.length} idées →</a></p>` : c.list.length > 24 ? `<p class="muted">Et ${plural(c.list.length - 24, 'autre événement')} dans <a href="/ville/${c.slug}/">l'agenda de ${esc(c.name)}</a>.</p>` : ''}</section>`).join('\n')}
<section class="prose">
  <h2>Nos conseils</h2>
  ${tipsHtml(g.tips)}
  <p class="muted">Sélection mise à jour chaque jour à partir de l'agenda. Les dates, horaires et tarifs peuvent évoluer&nbsp;: vérifiez-les sur le site officiel de chaque événement.</p>
</section>
<section><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>
<section><h2>Autres idées</h2>${datesNav()}</section>`,
  }));
  // Une page par ville.
  for (const { ci, list } of g.byCity) {
    const url = GUIDE_CITY_URL(g, ci);
    const at = ` à ${ci.name}`;
    const cFree = list.filter((e) => e.price === 0);
    const venuesIn = uniq(list.map((e) => e.venue));
    const cfaq = [
      [`Que faire pour ${g.name}${at} ?`, `${plural(list.length, 'événement')} ${periodFr(g)}${at}, dont ${list.slice(0, 4).map((e) => `${e.title} (${fmtDate(e, DAY)})`).join(' ; ')}.`],
      ['Où ont lieu ces événements ?', `${joinFr(venuesIn.slice(0, 8))}${venuesIn.length > 8 ? ' et d\'autres lieux' : ''}.`],
      ...(cFree.length ? [[`Y a-t-il des sorties gratuites${at} ?`, `Oui : ${cFree.slice(0, 4).map((e) => e.title).join(', ')}.`]] : []),
    ];
    write(url, layout({
      title: pageTitle(g.cityTitle(at)),
      description: clipText(`${g.name}${at} : ${plural(list.length, 'idée')} de sorties ${periodFr(g)}. ${list.slice(0, 3).map((e) => e.title).join(', ')}… Dates, horaires, prix et billets.`, 300),
      pathname: url,
      breadcrumbs: [{ name: 'Guides de saison', url: '/guides/' }, { name: g.name, url: g.url }, { name: ci.name, url }],
      jsonLd: [itemList(list), faqLd(cfaq)],
      image: (list.find((e) => e.image && e.image.startsWith('/')) || {}).image,
      body: `<p class="eyebrow">${esc(g.name)}</p>
<h1>${/&nbsp;/.test(g.h1) ? g.h1.replace(/&nbsp;\?$/, `${esc(at)}&nbsp;?`).replace(/&nbsp;:/, `${esc(at)}&nbsp;:`) : `${g.h1}${esc(at)}`}</h1>
<p class="lead">${g.lead(list.length).replace(/&nbsp;:/, `${esc(at)}&nbsp;:`)}</p>
${grid(list, '')}
<section class="prose"><h2>Nos conseils</h2>${tipsHtml(g.tips)}</section>
<section><h2>Questions fréquentes</h2>${faqHtml(cfaq)}</section>
<section><h2>Voir aussi</h2>${chips([
  ...frGuidesOf(ci).filter((x) => x !== g).map((x) => ({ url: GUIDE_CITY_URL(x, ci), label: `✨ ${esc(x.name)}${esc(at)}` })),
  ...g.byCity.filter((c) => c.ci !== ci).slice(0, 8).map((c) => ({ url: GUIDE_CITY_URL(g, c.ci), label: `${esc(g.name)} à ${esc(c.ci.name)}` })),
  { url: `/ville/${ci.slug}/`, label: `Tout l'agenda de ${esc(ci.name)}` },
  { url: g.url, label: `${esc(g.name)} : toutes les villes` },
])}</section>`,
    }));
  }
}
if (guides.length) {
  write('/guides/', layout({
    title: pageTitle('Guides de saison : Noël, réveillon, vacances et fêtes'),
    description: `Nos guides de saison : ${guides.map((g) => g.name).join(', ')}. Les meilleures sorties de chaque période, mises à jour chaque jour.`,
    pathname: '/guides/',
    breadcrumbs: [{ name: 'Guides de saison', url: '/guides/' }],
    body: `<p class="eyebrow">Guides</p>
<h1>Les guides <em>de saison</em></h1>
<p class="lead">Les sorties des grands moments de l'année, sélectionnées automatiquement dans l'agenda et mises à jour chaque jour.</p>
<ul class="tips">${guides.map((g) => `<li><a href="${g.url}"><strong>${esc(g.name)}</strong></a> — ${plural(g.list.length, 'événement')}, ${esc(periodFr(g))}</li>`).join('')}</ul>`,
  }));
}

// Pages en anglais et en italien : accueil, ce week-end, villes. Les fiches événement restent en français.
{
  const fmtL = (lang, e, d, iso, opts) => DTF(UI[lang].tag, { timeZone: iso.length === 10 ? 'UTC' : e.timezone || 'UTC', ...opts }).format(d);
  const whenL = (e, lang) => {
    if (e.tbc) return `${lang === 'it' ? 'Data da confermare · tour fino al' : 'Date TBC · tour until'} ${fmtL(lang, e, new Date(`${e.tourEnd}T12:00:00Z`), e.tourEnd, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    if (multiDay(e)) return `${fmtL(lang, e, e.startDate, e.start, { day: 'numeric', month: 'short' })} – ${fmtL(lang, e, e.endDate, e.end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const d = fmtL(lang, e, e.startDate, e.start, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    return e.allDay ? d : `${d} · ${fmtL(lang, e, e.startDate, e.start, { hour: '2-digit', minute: '2-digit' })}`;
  };
  const priceL = (e, lang) => {
    if (e.price === 0) return UI[lang].free;
    if (e.price == null) return '';
    const amount = NF(UI[lang].tag, { style: 'currency', currency: e.currency || 'EUR', minimumFractionDigits: Number.isInteger(e.price) ? 0 : 2, maximumFractionDigits: 2 }).format(e.price);
    return e.priceText ? `${UI[lang].from} ${amount}` : amount;
  };
  // Encart « Billets » en haut des fiches partenaires (Fnac, TicketOne) et barre fixe quand il sort de l'écran.
  const TIX_T = { it: { k: 'Biglietti', none: 'Posti e prezzi online', buy: 'Acquista i biglietti', tbc: 'Vedi date e biglietti', short: 'Biglietti', partner: 'link partner' }, en: { k: 'Tickets', none: 'Seats and prices online', buy: 'Buy tickets', tbc: 'See dates and tickets', short: 'Tickets', partner: 'partner link' } };
  const tixL = (e, lang, venue) => {
    const link = fnacUrl(e);
    if (!link || e.past) return '';
    const T = TIX_T[lang];
    const price = e.price > 0 ? priceL(e, lang) : '';
    return `<div class="tixbox" data-tixbox>
    <div><p class="tix-k">${T.k}</p><p class="tix-v">${esc(price || T.none)}</p><p class="tix-s">${esc(whenL(e, lang))} · ${esc(venue)}</p></div>
    <div class="tix-buy"><a class="btn btn-fnac" href="${esc(link)}" target="_blank" rel="noopener nofollow sponsored">🎟️ ${e.tbc ? T.tbc : T.buy} <small>${esc(partnerName(e))} · ${T.partner}</small></a>${tixHotel(e, lang)}</div>
  </div>
  <div class="buybar" data-buybar hidden><span><strong>${esc(cutText(e.title, 40))}</strong><small>${esc(price || whenL(e, lang))}</small></span>${hotelOf(e, lang) ? `<a class="btn btn-ghost bb-hotel" href="${esc(hotelOf(e, lang))}" target="_blank" rel="noopener" aria-label="${esc(HOTEL_BTN[lang].title(venue))}">🏨</a>` : ''}<a class="btn btn-fnac" href="${esc(link)}" target="_blank" rel="noopener nofollow sponsored">🎟️ ${T.short}</a></div>`;
  };
  const cardL = (e, lang) => `<article class="card" data-until="${e.until}" data-cc="${e.countryCode || ''}">
  <a href="${UI[lang].eventUrl ? UI[lang].eventUrl(e.slug) : e.url}" class="card-link">
    <div class="card-top cat-${e.category}${sqImg(e)}">${e.image ? `<img src="${esc(e.image)}" alt="${esc(e.title)}" loading="lazy" decoding="async" width="640" height="360">` : `<span class="emoji" aria-hidden="true">${catBySlug[e.category].emoji}</span>`}</div>
    <div class="card-body">
      <p class="card-meta">${esc(UI[lang].cats[e.category])} · ${esc(cityName({ slug: e.citySlug, name: e.city }, lang))}</p>
      <h3>${esc(e.title)}</h3>
      <p class="card-date"><time datetime="${esc(e.start)}">${esc(whenL(e, lang))}</time></p>
      <p class="card-foot"><span>${esc(e.venue === 'Multi-lieux' ? (lang === 'it' ? 'Più luoghi' : 'Various venues') : e.venue)}</span><strong>${esc(priceL(e, lang))}</strong></p>
    </div>
  </a>
  ${cardTix(e, lang)}
</article>`;
  const gridL = (list, lang) => {
    if (list.length <= GRID_CAP + 12) return `<div class="grid">${list.map((e) => cardL(e, lang)).join('\n')}</div>`;
    const rest = restOf(list, GRID_CAP, MINI_CAP);
    const d = (e) => (e.tbc ? (lang === 'it' ? 'Da confermare' : 'TBC') : multiDay(e) ? `${lang === 'it' ? 'Fino al' : 'Until'} ${fmtL(lang, e, e.endDate, e.end, { day: 'numeric', month: 'short' })}` : fmtL(lang, e, e.startDate, e.start, { weekday: 'short', day: 'numeric', month: 'short' }));
    return `<div class="grid">${list.slice(0, GRID_CAP).map((e) => cardL(e, lang)).join('\n')}</div>
<h3 class="mini-h">${lang === 'it' ? 'E inoltre' : 'Also on'}</h3>
<ol class="mini">${rest.map((e) => `<li><span>${esc(d(e))}</span> <a href="${UI[lang].eventUrl(e.slug)}">${esc(e.title)}</a> <small>${esc(e.venue)}</small></li>`).join('')}</ol>${list.length > MINI_CAP ? `<p class="muted">${lang === 'it' ? `E altri ${list.length - MINI_CAP} eventi.` : `And ${list.length - MINI_CAP} more events.`}</p>` : ''}`;
  };
  const joinL = (list, lang) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} ${UI[lang].and} ${list[list.length - 1]}` : list[0] || '');
  const catSummary = (list, lang) => config.categories.map((c) => [c, list.filter((e) => e.category === c.slug).length]).filter(([, n]) => n)
    .sort((a, b) => b[1] - a[1]).map(([c, n]) => `${UI[lang].cats[c.slug].toLowerCase()} (${n})`);
  // Ce qui commence bientôt d'abord, les longues programmations ensuite.
  const real = upcoming.filter((e) => !e.demo)
    .sort((a, b) => (!b.tbc && startDay(b) >= todayIso) - (!a.tbc && startDay(a) >= todayIso) || sortKey(a) - sortKey(b));
  const wk = weekendOf(real);
  // Italien : Italie seulement.
  const realAll = real;
  const wkAll = wk;
  const realIT = real.filter(IT_ONLY);
  const wkIT = weekendOf(realIT);
  const homeBigAll = homeBig;
  const homeReelAll = homeReel;
  const monthYear = (lang) => DTF(UI[lang].tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(NOW);
  const L = {
    en: {
      homeTitle: `What's on: concerts, shows, exhibitions & things to do | ${config.name}`,
      homeDesc: `${real.length} upcoming events in ${uniq(real.map((e) => e.citySlug)).length} cities, from Paris and Madrid to London and New York: concerts, shows, exhibitions, festivals and free things to do. Updated daily.`,
      homeH1: 'What\'s on: <em>concerts, shows</em> &amp; things to do',
      homeLead: `${real.length} upcoming events in ${uniq(real.map((e) => e.citySlug)).length} cities, updated every day. Dates, venues, prices and official ticket links.`,
      wkH: 'This weekend', allWk: 'All events this weekend →', citiesH: 'Cities', catsH: 'What you will find',
      catsP: (l) => `The agenda currently lists ${l}.`,
      aboutH: `About ${config.name}`, aboutP: `${config.name} is a free events guide: concerts, sport, cinema, shows, festivals and exhibitions. Listings come from organisers and official open-data portals (City of Paris, City of Madrid) and are refreshed automatically every night.`,
      frLink: 'Version française du site', faqH: 'Frequently asked questions',
      faqHome: (free) => [
        [`Is ${config.name} free?`, `Yes. ${config.name} is free and needs no account. Tickets are sold by the official box offices linked on each event page.`],
        ['How often is the agenda updated?', 'Every day: new events are added and past ones removed automatically.'],
        ...(free ? [['Are there free events?', `Yes, ${free} upcoming events are free to attend, mostly in Paris and Madrid.`]] : []),
      ],
      wkTitle: `What's on this weekend (${wkShortL('en')}) | ${config.name}`,
      wkDesc: (n) => `Things to do this weekend: ${n} events — concerts, shows, exhibitions and free activities, with dates, venues and prices.`,
      wkH1: 'What\'s on <em>this weekend</em>', wkLead: (n, c) => `${n} events from Friday to Sunday in ${c} cities.`,
      cityTitle: (c) => `Events in ${c} this weekend & ${monthYear('en')}: what's on`,
      cityDesc: (c, n, l) => `Things to do in ${c}: ${n} upcoming events — ${l}. Dates, venues, prices and official tickets, updated daily.`,
      cityH1: (c) => `What's on in <em>${c}</em>`,
      cityLead: (c, n, free) => `${n} upcoming events in ${c}${free ? `, including ${free} free` : ''}. Updated every day.`,
      upcomingH: 'Upcoming events', mapLink: (c) => `See events in ${c} on the map →`,
      cityFaq: (c, wkl, free, first) => [
        [`What's on in ${c} this weekend?`, wkl.length ? `This weekend in ${c}: ${wkl.slice(0, 4).map((e) => e.title).join(', ')}${wkl.length > 4 ? ` and ${wkl.length - 4} more` : ''}.` : `No events listed for this weekend yet. Next up: ${first.title}.`],
        ...(free.length ? [[`Are there free things to do in ${c}?`, `Yes: ${free.slice(0, 4).map((e) => e.title).join(', ')}${free.length > 4 ? ` and ${free.length - 4} more` : ''}.`]] : []),
      ],
      otherCities: 'Other cities',
    },
    it: {
      homeTitle: `Cosa fare in Italia: concerti, spettacoli, mostre | ${config.name}`,
      homeDesc: `${realIT.length} eventi in arrivo in ${uniq(realIT.map((e) => e.citySlug)).length} città italiane, da Milano e Roma a Bologna, Torino e Napoli: concerti, spettacoli, mostre, festival ed eventi gratuiti. Aggiornato ogni giorno.`,
      homeH1: 'Cosa fare: <em>concerti, spettacoli</em> ed eventi',
      homeLead: `${realIT.length} eventi in arrivo in ${uniq(realIT.map((e) => e.citySlug)).length} città italiane, aggiornati ogni giorno. Date, luoghi, prezzi e link alle biglietterie ufficiali.`,
      wkH: 'Questo weekend', allWk: 'Tutti gli eventi del weekend →', citiesH: 'Città', catsH: 'Cosa trovi',
      catsP: (l) => `L'agenda propone al momento ${l}.`,
      aboutH: `Chi siamo`, aboutP: `${config.name} è una guida gratuita agli eventi: concerti, sport, cinema, spettacoli, festival e mostre. Gli eventi provengono dagli organizzatori e dalle biglietterie ufficiali (TicketOne) e dai portali open data (Comune di Bologna) e vengono aggiornati automaticamente ogni notte.`,
      frLink: 'Versione francese del sito', faqH: 'Domande frequenti',
      faqHome: (free) => [
        [`${config.name} è gratuito?`, `Sì. ${config.name} è gratuito e non richiede alcun account. I biglietti sono venduti dalle biglietterie ufficiali indicate in ogni scheda.`],
        ['Ogni quanto viene aggiornata l\'agenda?', 'Ogni giorno: i nuovi eventi vengono aggiunti e quelli passati rimossi automaticamente.'],
        ...(free ? [['Ci sono eventi gratuiti?', `Sì, ${free} eventi in programma sono gratuiti.`]] : []),
      ],
      wkTitle: `Cosa fare questo weekend (${wkShortL('it')}) | ${config.name}`,
      wkDesc: (n) => `Cosa fare questo weekend: ${n} eventi — concerti, spettacoli, mostre e attività gratuite, con date, luoghi e prezzi.`,
      wkH1: 'Cosa fare <em>questo weekend</em>', wkLead: (n, c) => `${n} eventi da venerdì a domenica in ${c} città.`,
      cityTitle: (c) => `Cosa fare a ${c}: eventi, concerti e spettacoli (${monthYear('it')})`,
      cityDesc: (c, n, l) => `Cosa fare a ${c}: ${n} eventi in arrivo — ${l}. Date, luoghi, prezzi e biglietti ufficiali, aggiornati ogni giorno.`,
      cityH1: (c) => `Cosa fare a <em>${c}</em>`,
      cityLead: (c, n, free) => `${n} eventi in arrivo a ${c}${free ? `, di cui ${free} gratuiti` : ''}. Aggiornato ogni giorno.`,
      upcomingH: 'Prossimi eventi', mapLink: (c) => `Vedi gli eventi di ${c} sulla mappa →`,
      cityFaq: (c, wkl, free, first) => [
        [`Cosa fare a ${c} questo weekend?`, wkl.length ? `Questo weekend a ${c}: ${wkl.slice(0, 4).map((e) => e.title).join(', ')}${wkl.length > 4 ? ` e altri ${wkl.length - 4}` : ''}.` : `Nessun evento in programma questo weekend. Il prossimo: ${first.title}.`],
        ...(free.length ? [[`Ci sono eventi gratuiti a ${c}?`, `Sì: ${free.slice(0, 4).map((e) => e.title).join(', ')}${free.length > 4 ? ` e altri ${free.length - 4}` : ''}.`]] : []),
      ],
      otherCities: 'Altre città',
    },
  };
  function wkShortL(lang) {
    const f = (d, o) => DTF(UI[lang].tag, { timeZone: 'UTC', ...o }).format(new Date(`${d}T12:00:00Z`));
    return `${f(wkFri, { day: 'numeric', month: 'short' })} – ${f(wkSun, { day: 'numeric', month: 'short' })}`;
  }
  const faqHtmlL = faqHtml;
  // Pages italiennes de villes et de catégories : texte écrit à partir des données réelles (luoghi, prezzi, mesi, grandi date),
  // et, pour les cinq grandes villes, une présentation rédigée (data/citta-it.json).
  const CITTA_IT = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/citta-it.json'), 'utf8'));
  const eurIt = (n) => NF('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
  const nIt = (n, a, b) => `${n} ${n === 1 ? a : b}`;
  // « a Milano » mais « ad Ancona » : seulement devant un a.
  const aIt = (c) => `${/^a/i.test(c) ? 'ad' : 'a'} ${c}`;
  const capIt = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  const factsIt = (list, { city, cat } = {}) => {
    const ev = list.filter((e) => !e.tbc);
    if (ev.length < 3) return '';
    const where = city ? aIt(city) : 'in Italia';
    const what = cat ? cat.toLowerCase() : 'eventi';
    const link = (e) => `<a href="${UI.it.eventUrl(e.slug)}">${esc(!e.source && performersOf(e)[0] ? shortName(performersOf(e)[0]) : e.title.split(' — ')[0])}</a>`; // fiches de la rédaction : titres en français, on affiche l'artiste
    const dIt = (e) => fmtL('it', e, e.startDate, e.start, { day: 'numeric', month: 'long', year: 'numeric' });
    const group = (f) => [...ev.reduce((m, e) => { const k = f(e); return k ? m.set(k, [...(m.get(k) || []), e]) : m; }, new Map())].sort((a, b) => b[1].length - a[1].length);
    const out = [];
    // Dove
    if (city) {
      const v = group((e) => (e.venue === 'Multi-lieux' ? '' : e.venue));
      const vl = venuesOf('it');
      const vUrl = (l) => { const x = [...vl.values()].find((y) => y.list.includes(l[0])); return x ? VEN_L.it(x.slug) : ''; };
      if (v.length > 1) out.push(['Dove', `<p>${esc(capIt(where))} gli appuntamenti in programma si tengono in ${v.length} luoghi. I più attivi sono ${joinL(v.slice(0, 5).map(([n, l]) => `${vUrl(l) ? `<a href="${vUrl(l)}">${esc(n)}</a>` : esc(n)} (${nIt(l.length, 'data', 'date')})`), 'it')}.</p>`]);
      else if (v.length) out.push(['Dove', `<p>Tutti gli appuntamenti in programma ${esc(where)} si tengono presso ${esc(v[0][0])}.</p>`]);
    } else {
      const c = group((e) => e.citySlug);
      out.push(['Dove', `<p>Le città con più date sono ${joinL(c.slice(0, 6).map(([k, l]) => `<a href="${UI.it.cityUrl(k)}">${esc(cityName({ slug: k, name: l[0].city }, 'it'))}</a> (${l.length})`), 'it')}. In totale l'agenda copre ${c.length} città.</p>`]);
    }
    // Quanto costa
    const pr = ev.filter((e) => e.price > 0 && (!e.currency || e.currency === 'EUR')).map((e) => e.price).sort((a, b) => a - b);
    const free = ev.filter((e) => e.price === 0).length;
    if (pr.length >= 3) {
      const med = pr[Math.floor(pr.length / 2)];
      out.push(['Quanto costano i biglietti', `<p>${pr[0] === pr[pr.length - 1] ? `Il prezzo di partenza rilevato è di ${eurIt(pr[0])}.` : `I prezzi di partenza vanno da ${eurIt(pr[0])} a ${eurIt(pr[pr.length - 1])}; per metà degli eventi con prezzo indicato si parte da ${eurIt(med)} o meno.`}${free ? ` ${free === 1 ? 'Un appuntamento è gratuito' : `${free} appuntamenti sono gratuiti`}.` : ''} Sono i prezzi comunicati dalle biglietterie ufficiali e possono cambiare.</p>`]);
    } else if (free) out.push(['Quanto costano i biglietti', `<p>${free === 1 ? 'Un appuntamento è gratuito' : `${free} appuntamenti sono gratuiti`}: controlla nella scheda se serve la prenotazione.</p>`]);
    // Quando
    const mo = group((e) => (e.startDate >= NOW ? e.start.slice(0, 7) : ''));
    const wkN = weekendOf(ev).length;
    if (mo.length > 1 && ev.some((e) => e.category !== 'expositions')) out.push(['Quando', `<p>${mo[0][1].length === mo[1][1].length ? 'I mesi più ricchi sono' : 'Il mese più ricco è'} ${mo[0][1].length === mo[1][1].length ? `${[mo[0], mo[1]].map(([k]) => DTF('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${k}-15T12:00:00Z`))).join(' e ')} (${mo[0][1].length} date ciascuno)` : `${DTF('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${mo[0][0]}-15T12:00:00Z`))} (${nIt(mo[0][1].length, 'data', 'date')})`}. ${wkN ? `Questo weekend ${wkN === 1 ? 'c\'è un appuntamento' : `ci sono ${wkN} appuntamenti`} ${esc(where)}.` : `Per questo weekend non ci sono ancora appuntamenti ${esc(where)}.`}</p>`]);
    // Le grandi date
    const seen = new Set();
    const big = ev.filter((e) => e.startDate >= NOW && e.category !== 'sport' && hallSize(e.venue)).sort((a, b) => hallSize(b.venue) - hallSize(a.venue) || (b.price || 0) - (a.price || 0))
      .filter((e) => { const k = slugify(performersOf(e)[0] || e.title.split(' — ')[0]); return !seen.has(k) && seen.add(k); }).slice(0, 8).sort((a, b) => a.startDate - b.startDate);
    if (big.length >= 3) out.push([`Le grandi date ${where}`, `<ul class="tips">${big.map((e) => `<li>${link(e)}: ${esc(dIt(e))}, ${esc(e.venue)}${city ? '' : ` (${esc(cityName({ slug: e.citySlug, name: e.city }, 'it'))})`}${e.price > 0 ? `, da ${eurIt(e.price)}` : ''}</li>`).join('')}</ul>`]);
    return `<section class="prose"><h2>${esc(capIt(what))} ${esc(where)}: dove, quando e prezzi</h2>${out.map(([h, p]) => `<h3>${esc(h)}</h3>${p}`).join('')}</section>`;
  };
  const guideIt = (slug, name) => {
    const g = CITTA_IT[slug];
    return g ? `<section class="prose"><h2>Uscire ${esc(aIt(name))}: i luoghi da conoscere</h2><p>${esc(g.guide)}</p>${tipsHtml(g.halls)}<h3>Come muoversi</h3><p>${esc(g.transport)}</p><p class="muted">Fonti: ${g.sources.map(([u, t]) => `<a href="${u}" rel="noopener" target="_blank">${esc(t)}</a>`).join(', ')}.</p></section>` : '';
  };
  for (const lang of LANGS) {
    // Variables propres à la langue : /it/ ne montre que l'Italie.
    const IT = lang === 'it';
    const real = IT ? realIT : realAll;
    const wk = IT ? wkIT : wkAll;
    const intlCities = setOf(lang).cities;
    const itFree = setOf(lang).free;
    const itCityCats = setOf(lang).cityCats;
    const homeBig = IT ? homeBigAll.filter(IT_ONLY) : homeBigAll;
    const homeReel = IT && homeReelAll.filter(IT_ONLY).length >= 6 ? homeReelAll.filter(IT_ONLY) : homeReelAll;
    const T = L[lang];
    const U = UI[lang];
    const cityChips = chips(intlCities.map((ci) => ({ url: U.cityUrl(ci.slug), label: `${esc(cityName(ci, lang))} <small>${real.filter((e) => e.citySlug === ci.slug).length}</small>` })));
    const frBack = (url) => `<p class="muted">${esc(U.frNote)} <a href="${url}" hreflang="fr" lang="fr">${esc(T.frLink)}</a></p>`;
    // Accueil
    const homeFaq = T.faqHome(freeOf(real).length);
    const HS = {
      it: { greet: GREETINGS_IT, live: (n, c) => `${n} eventi in programma · ${c} città`, l1: "L'agenda", l2: 'delle tue uscite', rot: ['in Italia', 'a Milano', 'stasera', 'a Roma', 'questo weekend', 'a Bologna', 'a Firenze', 'in famiglia', 'a Torino', 'gratis', 'a Napoli'],
        sub: 'Concerti, partite, spettacoli, mostre e festival: tutto quello che succede vicino a te o dove stai andando, con date, luoghi e biglietti ufficiali.',
        srLabel: 'Cerca un evento, una città, un luogo', ph: 'Es.: concerti a Milano questo weekend', cityL: 'Città', allCities: 'Tutte le città', go: 'Cerca',
        quick: [{ url: '/it/stasera/', label: '🌙 Stasera' }, { url: U.weekendUrl, label: '📅 Questo weekend' }, { url: '/it/calendario/', label: '🗓️ Calendario' }, ...guidesIT.slice(0, 2).map((g) => ({ url: g.url, label: `✨ ${esc(g.name)}` })), ...tourPages.filter((p) => p.it).map((p) => ({ url: p.url, label: `🎤 Tour ${p.y}` })), ...(itFree.length ? [{ url: U.freeUrl, label: '🎁 Gratis' }] : []), ...(famOK(null, 'IT') ? [{ url: INTENT_URL.it.fam(null), label: '👨‍👩‍👧 Con i bambini' }] : []), ...(cheapOK(null) ? [{ url: INTENT_URL.it.cheap(null), label: '💶 Economici' }] : []), ...(MAP_IT.length >= 20 ? [{ url: '/it/mappa/', label: '🗺️ Mappa' }] : [])],
        stats: 'in cifre', ev: 'eventi', places: 'luoghi', citiesW: 'città', near: 'Vicino a te', nearH: 'Uscire a', nearAll: 'Tutto il programma', nearPrecise: 'Non è la tua città? Usa la mia posizione', nearNone: 'Nessuna grande città coperta vicino a te per ora.', nearFoot: `<a href="${U.weekendUrl}">📅 Questo weekend</a> · {c} eventi in programma`,
        r1: ['Per città', 'Dove uscire <em>questa stagione?</em>'], gN: (n) => `${n} città`, r2: ['In evidenza', 'I prossimi eventi <em>da non perdere</em>', 'Questo weekend'], prev: 'Precedente', next: 'Successivo',
        r3: ['Quando uscire', 'Questo weekend <em>e oltre</em>', 'Tutto il weekend'], r4: ['Per passione', (n) => `${n} mondi, <em>un'uscita per ognuno</em>`], r5: ['I grandi appuntamenti', 'Stadi, arene <em>e festival</em>', 'Tutti i concerti'],
        catUrl: (c) => U.catUrl(c), main: 'Italie',
        tix: ['Biglietti in vendita', 'I grandi tour <em>in vendita</em>', 'Tutti i concerti', '🎟️ Biglietti in vendita', (n, c) => `${n} date · ${c} città`, 'da', 'Biglietti', '🎟️ Biglietti venduti da TicketOne e Fnac Spectacles, biglietterie ufficiali (link partner, senza costi aggiuntivi).', 'IT'],
        hub: '/it/citta/', more: (n) => (n > 1 ? `Vedi le altre ${n} città` : "Vedi l'altra città"), all: (n) => `Tutte le città (${n})`,
        nav: ['⭐ In evidenza', '🎭 Per passione', '📅 Questo weekend', '🏙️ Per città', '🏟️ Grandi appuntamenti', '❓ Domande'], navL: 'Sezioni della home',
        hubTitle: 'Città italiane: concerti, spettacoli ed eventi per città', hubH1: 'Tutte le città italiane', hubLead: (n, c) => `${config.name} segue gli eventi di ${n} città in tutta Italia. Scegli una città per vedere concerti, spettacoli, mostre e partite in programma.`, hubDesc: (n, c) => `Le ${n} città italiane seguite da ${config.name}: concerti, spettacoli, mostre, festival e partite, con date e biglietti ufficiali.`,
        rotFirst: 'a Milano', webName: 'it' },
      en: { greet: GREETINGS_EN, live: (n, c) => `${n} upcoming events · ${c} cities`, l1: 'Your guide', l2: 'to going out', rot: ['in Paris', 'tonight', 'in London', 'this weekend', 'in Milan', 'in Madrid', 'with kids', 'in Rome', 'for free', 'in Berlin'],
        sub: 'Concerts, matches, shows, exhibitions and festivals: everything happening near you or where you are travelling, with dates, venues and official tickets.',
        srLabel: 'Search for an event, a city, a venue', ph: 'E.g. jazz in Paris this weekend', cityL: 'City', allCities: 'All cities', go: 'Search',
        quick: [{ url: U.weekendUrl, label: '📅 This weekend' }, ...(itFree.length >= 3 ? [{ url: U.freeUrl, label: '🎁 Free' }] : []), ...(famOK(null) ? [{ url: INTENT_URL.en.fam(null), label: '👨‍👩‍👧 With kids' }] : []), ...(cheapOK(null) ? [{ url: INTENT_URL.en.cheap(null), label: '💶 Cheap' }] : []), { url: '/carte/', label: '🗺️ Map' }],
        stats: 'in numbers', ev: 'events', places: 'venues', citiesW: 'cities', near: 'Near you', nearH: 'Going out in', nearAll: 'Full programme', nearPrecise: 'Not your city? Use my location', nearNone: 'No major city covered near you yet.', nearFoot: `<a href="${U.weekendUrl}">📅 This weekend</a> · {c} upcoming events`,
        r1: ['By city', 'Where to go out <em>this season?</em>'], gN: (n) => `${n} cit${n > 1 ? 'ies' : 'y'}`, r2: ['Highlights', 'Upcoming events <em>not to miss</em>', 'This weekend'], prev: 'Previous', next: 'Next',
        r3: ['When to go', 'This weekend <em>and beyond</em>', 'The whole weekend'], r4: ['By mood', (n) => `${n} worlds, <em>something for everyone</em>`], r5: ['The big dates', 'Stadiums, arenas <em>and festivals</em>', 'All concerts'],
        catUrl: (c) => U.catUrl(c), main: '',
        tix: ['Tickets on sale', 'The big tours <em>on sale</em>', 'All concerts', '🎟️ Tickets on sale', (n, c) => `${n} dates · ${c} cit${c > 1 ? 'ies' : 'y'}`, 'from', 'Tickets', '🎟️ Tickets sold by TicketOne and Fnac Spectacles, official box offices (partner links, no extra cost).', ''],
        hub: '/en/city/', more: (n) => (n > 1 ? `See the other ${n} cities` : 'See the other city'), all: (n) => `All cities (${n})`,
        nav: ['⭐ Highlights', '🎭 By mood', '📅 This weekend', '🏙️ By city', '🏟️ Big dates', '❓ FAQ'], navL: 'Homepage sections',
        hubTitle: 'All cities: concerts, shows and events by city', hubH1: 'All cities', hubLead: (n, c) => `${config.name} lists events in ${n} cities across ${c} countries. Pick a city to see upcoming concerts, shows, exhibitions and matches.`, hubDesc: (n, c) => `The ${n} cities covered by ${config.name} in ${c} countries: concerts, shows, exhibitions, festivals and matches, with dates and official tickets.` },
    };
    if (HS[lang]) {
      const H = HS[lang];
      // Accueil italien construit comme l'accueil français : bandeau animé, villes en photo, sélections, envies.
      const okCity = new Set(intlCities.map((ci) => ci.slug));
      const itCities = homeCities.filter((c) => okCity.has(c.slug)).sort((x, y) => (H.main ? (y.country === H.main) - (x.country === H.main) : 0) || y.n - x.n);
      const cname = (c) => cityName(c, lang);
      const ctry = (c) => U.countries[c] || c;
      const homeCats = config.categories.filter((c) => real.some((e) => e.category === c.slug));
      const toursL = toursOf(H.tix[8], IT ? 'IT' : '');
      const railL = tixRailOf(H.tix[8], IT ? 'IT' : '');
      const eurL = (n) => NF(U.tag, { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
      const nearL = nearData.filter((c) => okCity.has(c.s)).map((c) => ({ ...c, n: cityName({ slug: c.s, name: c.n }, lang), e: nearEvents.get(c.s).map((e) => ({ t: e.title, u: U.eventUrl(e.slug), i: e.image || '', d: whenL(e, lang), v: e.venue, k: catBySlug[e.category].emoji })) }));
      write(U.home, layout({
        lang, title: T.homeTitle, description: T.homeDesc, pathname: U.home,
        jsonLd: [SITE_LD(lang, U.home), ORG_LD, faqLd(homeFaq)],
        body: `<section class="hx" data-spot>
  <div class="hx-bg" aria-hidden="true"><div class="aurora"><i></i><i></i><i></i></div><div class="hx-grid"></div><div class="hx-noise"></div></div>
  <div class="hx-in">
    <div class="hx-text">
      ${giftBand(lang)}
      <p class="eyebrow hx-live"><span class="dot" aria-hidden="true"></span>${H.live(real.length, itCities.length)}</p>
      <h1 class="hx-title"><span class="ln"><span>${H.l1}</span></span> <span class="ln"><span>${H.l2}</span></span> <span class="ln"><span class="hx-rot" data-rotate='${esc(JSON.stringify(H.rot))}'><b>${H.rot[0]}</b></span></span></h1>
      <p class="hx-sub">${H.sub}</p>
      <form class="search" role="search" action="/recherche/" method="get" data-suggest>
        <label class="sr" for="q">${H.srLabel}</label>
        <div class="search-main"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input id="q" name="q" type="search" placeholder="${H.ph}" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="q-suggest" aria-autocomplete="list"></div>
        <label class="sr" for="f-city">${H.cityL}</label>
        <select id="f-city" name="ville"><option value="">${H.allCities}</option>${itCities.map((c) => `<option value="${c.slug}">${esc(cname(c))}</option>`).join('')}</select>
        <button type="submit" class="btn search-go">${H.go}</button>
        <div class="suggest" id="q-suggest" role="listbox" hidden></div>
      </form>
      ${chips(H.quick)}
      <p class="hx-org"><span>🎤 ${IT ? 'Organizzatori' : 'Organisers'}:</span> ${PROMO_ON ? `<a href="${PROMO_URLS[lang]}" class="hx-org-star">⭐ ${IT ? 'Metti in evidenza il tuo evento' : 'Feature your event'}</a>` : `<a href="/publier/" hreflang="fr">${IT ? 'Pubblica gratis il tuo evento' : 'Add your event for free'}</a>`}</p>
    </div>
    <div class="hx-reel" aria-hidden="true">${[0, 1].map((col) => `<div class="reel-col${col ? ' rev' : ''}"><div class="reel-track">${[0, 1].map(() => homeReel.filter((_, i) => i % 2 === col).map((e) => `<div class="reel-card cat-${e.category}"><img src="${esc(e.image)}" alt="" loading="lazy" decoding="async" width="300" height="380"><span>${esc(U.cats[e.category])} · ${esc(cityName({ slug: e.citySlug, name: e.city }, lang))}</span></div>`).join('')).join('')}</div></div>`).join('')}</div>
  </div>
</section>

${rubNav([['top10', '🏆 Top 10'], ['alertes-billets', TA_T[lang].nav], ['top', H.nav[0]], ['cats', H.nav[1]], wk.length && ['weekend', H.nav[2]], ['cities', H.nav[3]], homeBig.length && ['big', H.nav[4]], IT && newsIt.length && ['notizie', '📰 Notizie'], ['faq', H.nav[5]]], H.navL)}

<section class="rub near" data-near hidden data-city-url="${U.cityUrl('{s}')}" data-foot='${esc(H.nearFoot)}' data-none="${esc(H.nearNone)}">
  <header class="rh"><span class="rh-n" aria-hidden="true">📍</span><div><p class="eyebrow">${H.near}</p><h2>${H.nearH} <em data-near-city></em></h2></div><a class="rh-more" data-near-link href="${U.home}">${H.nearAll} <span aria-hidden="true">→</span></a></header>
  <div class="near-grid" data-near-list></div>
  <p class="near-foot"><span data-near-chips></span> <button type="button" class="linklike" data-near-precise>${H.nearPrecise}</button></p>
  <script type="application/json" id="near-data" data-src="${nearFile(lang, nearL)}"></script>
</section>

${top10Html(IT ? top10Big(['IT']) : top10Big(null), { from: IT ? ['da', 'it-IT', 'Pulsanti Biglietti: link partner.'] : ['from', 'en-GB', 'Tickets buttons: partner links.'], eyebrow: 'Top 10 Allonsy', title: IT ? 'I grandi appuntamenti <em>da non perdere</em>' : 'The big dates <em>not to miss</em>', url: (e) => U.eventUrl(e.slug), city: (e) => cityName({ slug: e.citySlug, name: e.city }, lang), date: (e) => (startDay(e) < parisDay && e.end ? `${IT ? 'fino al' : 'until'} ${fmtL(lang, e, e.endDate, e.end, { day: 'numeric', month: 'short', year: 'numeric' })}` : fmtL(lang, e, e.startDate, e.start, { day: 'numeric', month: 'short', year: 'numeric' })), btn: IT ? 'Biglietti' : 'Tickets', note: IT ? 'Classifica Allonsy: capienza del luogo, numero di città del tour, prezzo dei biglietti e numero di serate, nei prossimi nove mesi in Italia. Aggiornata ogni notte.' : 'Allonsy ranking: venue size, number of cities on the tour, ticket price and number of nights, over the next nine months. Updated every night.' })}

${toursL.length ? `<section class="rub tix-home" id="tickets">
  ${rubric('🎟️', H.tix[0], H.tix[1], { url: H.catUrl('concerts'), label: H.tix[2] })}
  ${toursL.length ? toursHtml(toursL, { url: (t) => artL(lang, t.name) || U.eventUrl(t.list[0].slug), dates: (t) => `${H.tix[4](t.n, t.cities)}${Number.isFinite(t.min) ? ` · ${H.tix[5]} ${esc(eurL(t.min))}` : ''}` }) : ''}
  <p class="muted tix-note">${H.tix[7]}</p>
</section>` : ''}
${ticketAlertHtml(TA_LISTS[lang] = taOf(top10Big(IT ? ['IT'] : null), toursL), lang)}

<section class="rub" id="top">
  ${rubric('01', H.r2[0], H.r2[1], { url: U.weekendUrl, label: H.r2[2] })}
  <div class="rail" data-rail>
    <button class="rail-btn prev" type="button" aria-label="${H.prev}">←</button>
    <div class="rail-track">${(IT ? picksOf('IT') : homePicks).map((e) => cardL(e, lang)).join('\n')}</div>
    <button class="rail-btn next" type="button" aria-label="${H.next}">→</button>
  </div>
</section>

<section class="rub" id="cats">
  ${rubric('02', H.r4[0], H.r4[1](homeCats.length))}
  <div class="bento">${homeCats.map((c, i) => `<a class="tile cat-${c.slug}" href="${H.catUrl(c.slug)}"><span class="tile-n">${String(i + 1).padStart(2, '0')}</span><span class="tile-emoji" aria-hidden="true">${c.emoji}</span><strong>${esc(U.cats[c.slug])}</strong><small>${U.event(real.filter((e) => e.category === c.slug).length)}</small><span class="tile-go" aria-hidden="true">→</span></a>`).join('')}</div>
</section>

${wk.length ? `<section class="rub" id="weekend">
  ${rubric('03', H.r3[0], H.r3[1], { url: U.weekendUrl, label: H.r3[2] })}
  <div class="rail" data-rail>
    <button class="rail-btn prev" type="button" aria-label="${H.prev}">←</button>
    <div class="rail-track">${[...new Map([...wk].reverse().map((e) => [`${e.venue}|${e.city}`, e])).values()].reverse().slice(0, 12).map((e) => cardL(e, lang)).join('\n')}</div>
    <button class="rail-btn next" type="button" aria-label="${H.next}">→</button>
  </div>
</section>` : ''}

<section class="rub" id="cities">
  ${rubric('04', H.r1[0], H.r1[1])}
  <div class="ctiles">${itCities.slice(0, 9).map((c, i) => `<a class="ctile${i === 0 ? ' big' : ''}" data-cc="${countryCodeOf[c.country] || ''}" href="${U.cityUrl(c.slug)}">${c.img ? `<img src="${esc(c.img)}" alt="" loading="lazy" decoding="async" width="600" height="400">` : ''}<span class="ctile-in"><small>${esc(ctry(c.country))}</small><strong>${esc(cname(c))}</strong><span>${U.event(c.n)} <b aria-hidden="true">→</b></span></span></a>`).join('')}</div>
  ${tileCredits(itCities.slice(0, 9).map((c) => ({ ...c, name: cname(c) })), IT ? 'Crediti foto (Wikimedia Commons, immagini ritagliate)' : 'Photo credits (Wikimedia Commons, cropped)')}
  ${cgroupsHtml(itCities.slice(9).filter((c) => !H.main || c.country === H.main), { first: H.main, ctry, gN: H.gN, ev: U.event, url: U.cityUrl, name: cname, hub: H.hub, more: H.more, all: H.all(itCities.length) })}
</section>

${homeBig.length ? `<section class="rub" id="big">
  ${rubric('05', H.r5[0], H.r5[1], { url: H.catUrl('concerts'), label: H.r5[2] })}
  <div class="rail" data-rail>
    <button class="rail-btn prev" type="button" aria-label="${H.prev}">←</button>
    <div class="rail-track">${homeBig.map((e) => cardL(e, lang)).join('\n')}</div>
    <button class="rail-btn next" type="button" aria-label="${H.next}">→</button>
  </div>
</section>` : ''}
${IT && newsIt.length ? `<section class="rub" id="notizie">
  ${rubric('06', 'Notizie', 'Nuove date <em>e selezioni del mese</em>', { url: '/it/notizie/', label: 'Tutte le notizie' })}
  <div class="nw-grid">${newsIt.slice(0, 3).map(newsCardIt).join('')}</div>
</section>` : ''}

${bookingModule(null, lang)}
<section class="prose"><h2>${esc(T.aboutH)}</h2><p>${esc(T.aboutP)}</p><p>${esc(T.catsP(joinL(catSummary(real, lang), lang)))}</p>${frBack('/')}</section>
<section id="faq"><h2>${T.faqH}</h2>${faqHtmlL(homeFaq)}</section>`,
      }));
      // Toutes les villes
      const hubCountries = cityGroups(itCities).length;
      write(H.hub, layout({
        lang, title: pageTitle(H.hubTitle), description: H.hubDesc(itCities.length, hubCountries), pathname: H.hub,
        body: cityHubBody(itCities, { ctry, gN: H.gN, ev: U.event, url: U.cityUrl, name: cname, h1: H.hubH1, lead: H.hubLead }),
      }));
    }
    // Ce week-end
    if (wk.length) {
      write(U.weekendUrl, layout({
        lang, title: T.wkTitle, description: T.wkDesc(wk.length), pathname: U.weekendUrl, jsonLd: [itemList(wk)],
        body: `<h1>${T.wkH1}</h1>
<p class="lead">${esc(T.wkLead(wk.length, uniq(wk.map((e) => e.citySlug)).length))}</p>
${chips(intlCities.filter((ci) => wk.some((e) => e.citySlug === ci.slug)).map((ci) => ({ url: IT && itDayCities.includes(ci) ? IT_WKND(ci) : U.cityUrl(ci.slug), label: esc(cityName(ci, lang)) })))}
${gridL(wk.slice(0, 48), lang)}
${frBack('/ce-week-end/')}`,
      }));
    }
    // Villes
    for (const ci of intlCities) {
      const list = real.filter((e) => e.citySlug === ci.slug);
      const name = cityName(ci, lang);
      const free = freeOf(list);
      const faq = T.cityFaq(name, weekendOf(list), free, list[0]);
      write(U.cityUrl(ci.slug), layout({
        lang, title: pageTitle(T.cityTitle(name)), description: T.cityDesc(name, list.length, joinL(catSummary(list, lang).slice(0, 4), lang)).slice(0, 300),
        pathname: U.cityUrl(ci.slug), jsonLd: [itemList(list), faqLd(faq)],
        image: (list.find((e) => e.image && e.image.startsWith('/')) || {}).image,
        body: `<p class="eyebrow">${esc(ci.country)}</p>
<h1>${T.cityH1(esc(name))}</h1>
<p class="lead">${esc(T.cityLead(name, list.length, free.length))}</p>
${(() => {
  const inL = new Set(list.map((e) => e.slug));
  const r = tixCityTop(ci.slug, (e) => inL.has(e.slug));
  return r.length >= 3 ? `<section class="tix-city">
  <h2>🎟️ ${lang === 'it' ? `Biglietti in vendita a ${esc(name)}` : `Tickets on sale in ${esc(name)}`}</h2>
  <div class="rail" data-rail>
    <button class="rail-btn prev" type="button" aria-label="${lang === 'it' ? 'Precedente' : 'Previous'}">←</button>
    <div class="rail-track">${r.map((e) => cardL(e, lang)).join('\n')}</div>
    <button class="rail-btn next" type="button" aria-label="${lang === 'it' ? 'Successivo' : 'Next'}">→</button>
  </div>
  <p class="muted tix-note">${ALT_T[lang].note}</p>
</section>` : '';
})()}
${canAlertCity(ci.slug) ? alertForm({ lang, city: ci.slug, compact: true, ...ALERT_L[lang].city(name) }) : ''}
${promoBox(promosIn(ci.slug).filter((e) => setOf(lang).events.includes(e)), (l) => gridL(l, lang), lang)}
${U.cityCatUrl ? chips(itCityCats.filter((x) => x.ci === ci).map(({ c }) => ({ url: U.cityCatUrl(ci.slug, c.slug), label: `${c.emoji} ${esc(U.cats[c.slug])}` }))) : ''}
${IT ? chips([...(itDayCities.includes(ci) ? [{ url: IT_TONIGHT(ci), label: '🌙 Stasera' }, { url: IT_WKND(ci), label: `📅 Questo weekend a ${esc(name)}` }] : []), ...itGuidesOf(ci).map((g) => ({ url: IT_GUIDE_URL(g, ci), label: `✨ ${esc(g.short)} a ${esc(name)}` })), ...teamsIT.filter((t) => t.home[0].citySlug === ci.slug).map((t) => ({ url: t.url, label: `⚽ ${esc(t.name)}: biglietti` }))]) : chips(enGuidesOf(ci).map((g) => ({ url: EN_GUIDE_URL(g, ci), label: `✨ ${esc(g.short)} in ${esc(name)}` })))}
${INTENT_URL[lang] ? chips(intlIntents.filter((x) => x.ci === ci && x.langs.includes(lang)).map((x) => ({ url: intentUrlOf(lang, x), label: x.kind === 'fam' ? (lang === 'it' ? '👨‍👩‍👧 Con i bambini' : '👨‍👩‍👧 With kids') : x.kind === 'cheap' ? (lang === 'it' ? '💶 Economici' : '💶 Cheap') : `${x.c.emoji} ${lang === 'it' ? 'Gratis' : 'Free'}: ${esc(U.cats[x.c.slug].toLowerCase())}` }))) : ''}
${list.some((e) => e.lat) ? `<p><a href="${IT && MAP_IT.length >= 20 ? `/it/mappa/?citta=${ci.slug}` : `/carte/?ville=${ci.slug}`}">${esc(T.mapLink(name))}</a></p>` : ''}
<section><h2>${T.upcomingH}</h2>${gridL(list.slice(0, 36), lang)}</section>
${bookingModule({ ...ci, name }, lang) || hotelBlock(null, { ...ci, name }, lang)}
${IT ? guideIt(ci.slug, name) + factsIt(list, { city: name }) : ''}
<section class="prose"><h2>${T.catsH}</h2><p>${esc(T.catsP(joinL(catSummary(list, lang), lang)))}</p>${frBack(`/ville/${ci.slug}/`)}</section>
${((vs) => (vs.length ? `<section><h2>${lang === 'it' ? `Luoghi e locali a ${esc(name)}` : `Venues in ${esc(name)}`}</h2>${chips(vs.map((v) => ({ url: VEN_L[lang](v.slug), label: `${esc(v.name)} <small>${v.list.length}</small>` })))}</section>` : ''))([...venuesOf(lang).values()].filter((v) => v.citySlug === ci.slug).sort((x, y) => y.list.length - x.list.length).slice(0, 16))}
${((as) => (as.length ? `<section><h2>${lang === 'it' ? `Artisti in programma a ${esc(name)}` : `Artists playing in ${esc(name)}`}</h2>${chips(as.map(([n]) => ({ url: ART_L[lang](n), label: esc(n) })))}</section>` : ''))([...artistsOf(lang).entries()].filter(([, l]) => l.some((e) => e.citySlug === ci.slug)).sort((x, y) => y[1].length - x[1].length).slice(0, 16))}
<section><h2>${T.faqH}</h2>${faqHtmlL(faq)}</section>
<section><h2>${T.otherCities}</h2>${cityChips}</section>`,
      }));
    }
  }

  // ---------- Italien : fiches événement, catégories, ville × catégorie, gratuit ----------
  {
    const lang = 'it';
    const U = UI.it;
    // Italie seulement.
    const { events: itEvents, cats: itCats, cityCats: itCityCats, cityCatSet: itCityCatSet, free: itFree, cities: intlCities } = IT_SET;
    const ital = (e) => cityName({ slug: e.citySlug, name: e.city }, 'it');
    const countryIt = (c) => U.countries[c] || c;
    const fIt = (e, d, iso, o) => DTF('it-IT', { timeZone: iso.length === 10 ? 'UTC' : e.timezone || 'UTC', ...o }).format(d);
    const longIt = (e) => {
      const day = { day: 'numeric', month: 'long', year: 'numeric' };
      if (e.tbc) return `data da confermare (tour fino al ${fIt(e, new Date(`${e.tourEnd}T12:00:00Z`), e.tourEnd, day)})`;
      if (multiDay(e)) return `dal ${fIt(e, e.startDate, e.start, day)} al ${fIt(e, e.endDate, e.end, day)}`;
      const d = fIt(e, e.startDate, e.start, { weekday: 'long', ...day });
      return e.allDay ? d : `${d}, ore ${fIt(e, e.startDate, e.start, { hour: '2-digit', minute: '2-digit' })}`;
    };
    const priceSentence = (e) => (e.price === 0 ? "L'ingresso è gratuito."
      : e.price > 0 ? `Prezzo: ${priceL(e, 'it').toLowerCase()}${e.priceText ? ' (tariffe dettagliate sulla biglietteria ufficiale)' : ''}.`
        : 'Prezzi e disponibilità sono indicati sulla biglietteria ufficiale.');
    const creditIt = (e) => e.imageCredit
      .replace(/^Photo d'illustration \(([^)]+)\)/, (m, c) => `Foto illustrativa (${cityName({ slug: slugify(c), name: c }, 'it')})`)
      .replace(/^Photo du lieu/, 'Foto del luogo').replace(/Photo : /g, 'Foto: ').replace(/, via l'agenda de /, ", dall'agenda di ")
      .replace(/organisateur/g, 'organizzatore').replace(/voir la page Wikimedia Commons/g, 'vedi la pagina Wikimedia Commons')
      .replace(/Droits réservés/g, 'Diritti riservati').replace(/^Visuel : /, 'Immagine: ');
    // Dates et horaires (rédigés en français par les imports) → italien.
    const DAY_IT = { lundi: 'lunedì', mardi: 'martedì', mercredi: 'mercoledì', jeudi: 'giovedì', vendredi: 'venerdì', samedi: 'sabato', dimanche: 'domenica' };
    const MONTH_IT = { janvier: 'gennaio', 'février': 'febbraio', mars: 'marzo', avril: 'aprile', mai: 'maggio', juin: 'giugno', juillet: 'luglio', 'août': 'agosto', septembre: 'settembre', octobre: 'ottobre', novembre: 'novembre', 'décembre': 'dicembre' };
    const DAYS_RE = '(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)';
    const keepCase = (src, out) => (/^[A-ZÀ-Ü]/.test(src) ? out.charAt(0).toUpperCase() + out.slice(1) : out);
    const scheduleIt = (t) => String(t)
      .replace(/^Certains jours sont sans séance : consultez le calendrier sur la page officielle\.?$/i, 'In alcuni giorni non ci sono spettacoli: consulta il calendario sulla pagina ufficiale')
      .replace(/^Dates\s*:\s*/i, 'Date: ').replace(/^Horaires?\s*:\s*/i, 'Orario: ').replace(/^Pas de séance /i, 'Nessuno spettacolo ')
      .replace(/(\d{1,2})\s*h\s*(\d{2})/g, '$1:$2').replace(/\b(\d{1,2})\s*h\b/g, '$1:00').replace(/\b1er\b/g, '1')
      .replace(/(^|\s)de (\d{1,2}:\d{2}) à (?=\d)/g, '$1dalle $2 alle ').replace(/(^|\s)à (?=\d)/g, '$1alle ').replace(/\btous les jours\b/gi, 'tutti i giorni')
      .replace(new RegExp(`^Le (?=${DAYS_RE}\\b)`, 'i'), '')
      .replace(new RegExp(`\\bdu ${DAYS_RE} au ${DAYS_RE}\\b`, 'gi'), 'dal $1 al $2')
      .replace(/\ble dimanche\b/gi, 'la domenica').replace(new RegExp(`\\ble ${DAYS_RE}\\b`, 'gi'), 'il $1')
      .replace(/\b([Dd])u (?=\d)/g, (m, d) => (d === 'D' ? 'Dal ' : 'dal ')).replace(/ au (?=\d)/g, ' al ').replace(new RegExp(`(^|\\s)([Dd])u (?=${DAYS_RE} \\d)`, 'gi'), (m, sp, d) => `${sp}${d === 'D' ? 'Dal' : 'dal'} `).replace(new RegExp(` au (?=${DAYS_RE} \\d)`, 'gi'), ' al ').replace(/\b([Ll])e (?=\d)/g, (m, l) => (l === 'L' ? 'Il ' : 'il '))
      .replace(/ et (?=(il|la) )/g, ' e ')
      .replace(new RegExp(`\\b${DAYS_RE}\\b`, 'gi'), (m) => keepCase(m, DAY_IT[m.toLowerCase()]))
      .replace(/\b(janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)\b/gi, (m) => keepCase(m, MONTH_IT[m.toLowerCase()]));
    const venueIt = (v) => (v === 'Multi-lieux' ? 'Più luoghi' : v);
    const crumbsIt = (extra) => [{ name: 'Home', url: U.home }, ...extra];
    const itCrumbLd = (extra) => ({
      '@context': 'https://schema.org', '@type': 'BreadcrumbList',
      itemListElement: crumbsIt(extra).map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: abs(b.url) })),
    });
    const crumbNav = (extra) => `<nav class="crumbs" aria-label="Percorso">${crumbsIt(extra).map((b, i, a) => (i === a.length - 1 ? `<span>${esc(b.name)}</span>` : `<a href="${b.url}">${esc(b.name)}</a>`)).join(' › ')}</nav>`;
    const cityCrumb = (e) => {
      const ci = intlCities.find((x) => x.slug === e.citySlug);
      return ci ? [{ name: ital(e), url: U.cityUrl(ci.slug) }] : [];
    };

    // Fiches événement
    for (const e of itEvents) {
      const url = U.eventUrl(e.slug);
      const c = catBySlug[e.category];
      const d = details.events[e.title] || {};
      const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${e.venue}, ${e.address}`)}`;
      const perf = performersOf(e);
      const quoted = /[«"“]/.test(e.title) ? e.title : `«${e.title}»`;
      const intro = `${U.catOne[e.category]} a ${ital(e)} (${countryIt(e.country)}): ${quoted}, ${longIt(e)}, presso ${venueIt(e.venue)}. ${priceSentence(e)}`;
      const partnerFeed = e.source === 'fnac' || e.source === 'ticketone';
      const frText = partnerFeed ? [] : [e.description, ...(d.about ? [].concat(d.about) : []), ...(e.body || [])].filter(Boolean);
      const inCity = itEvents.filter((o) => o !== e && o.citySlug === e.citySlug).slice(0, 4);
      const sameCat = itEvents.filter((o) => o !== e && o.category === e.category && !inCity.includes(o)).slice(0, 4);
      const ci = intlCities.find((x) => x.slug === e.citySlug);
      const facts = [
        ['Categoria', `<a href="${U.catUrl(e.category)}">${esc(U.cats[e.category])}</a>`],
        ...(perf.length ? [[perf.length > 1 ? 'Artisti' : 'Artista', perf.map((n) => (artL('it', n) ? `<a href="${artL('it', n)}">${esc(n)}</a>` : esc(n))).join(', ')]] : []),
        ['Data', `<time datetime="${esc(e.start)}">${esc(longIt(e))}</time>`],
        ['Luogo', `${venL('it', e) ? `<a href="${venL('it', e)}">${esc(venueIt(e.venue))}</a>` : esc(venueIt(e.venue))}<br><small>${esc(e.address)}</small><br><a href="${mapUrl}" target="_blank" rel="noopener nofollow">Vedi sulla mappa</a>`],
        ['Città', `${ci ? `<a href="${U.cityUrl(ci.slug)}">${esc(ital(e))}</a>` : esc(ital(e))}, ${esc(countryIt(e.country))}`],
        ['Prezzo', esc(e.price === 0 ? U.free : e.price > 0 ? priceL(e, 'it') : 'Indicato dalla biglietteria ufficiale')],
        ...(e.ticketUrl ? [['Sito ufficiale', `<a href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">${esc(e.officialHost || new URL(e.ticketUrl).hostname.replace(/^www\./, ''))}</a>`]] : []),
      ];
      const ld = eventLd(e) && { ...eventLd(e), url: abs(url), inLanguage: 'it' };
      write(url, layout({
        lang, pathname: url,
        title: e.tbc ? pageTitle(`${e.title} – ${ital(e)}: biglietti, tour ${e.tourEnd.slice(0, 4)}`) : ((full) => {
          if (full.length <= 65) return full;
          const tail = ` – ${ital(e)}, ${fIt(e, e.startDate, e.start, { day: 'numeric', month: 'long' })}`;
          return `${clipText(coreTitle(e), Math.max(24, 65 - tail.length))}${tail}`;
        })(pageTitle(`${e.title} – ${ital(e)}, ${multiDay(e) ? 'fino al ' : ''}${fIt(e, multiDay(e) ? e.endDate : e.startDate, multiDay(e) ? e.end : e.start, { day: 'numeric', month: 'long', year: 'numeric' })}`)),
        description: `${intro} Biglietti, orari e indirizzo su ${config.name}.`.slice(0, 300),
        image: e.image,
        jsonLd: [ld, itCrumbLd([...cityCrumb(e), { name: e.title, url }])].filter(Boolean),
        body: `${crumbNav([...cityCrumb(e), { name: e.title, url }])}
<article class="event">
  <div class="event-banner cat-${e.category}${sqImg(e)}"${sqImg(e) && ` style="--im:url('${esc(e.image)}')"`}>${e.image ? `<img src="${esc(e.image)}" alt="${esc(e.title)}" width="640" height="360" fetchpriority="high">` : `<span class="emoji" aria-hidden="true">${c.emoji}</span>`}</div>
  ${e.imageCredit ? `<p class="credit">${e.imageSource ? `<a href="${esc(e.imageSource)}" target="_blank" rel="noopener nofollow">${esc(creditIt(e))}</a>` : esc(creditIt(e))}</p>` : ''}
  <p class="card-meta"><a href="${U.catUrl(e.category)}">${esc(U.cats[e.category])}</a> · ${ci ? `<a href="${U.cityUrl(ci.slug)}">${esc(ital(e))}</a>` : esc(ital(e))}</p>
  <h1>${esc(e.title)}</h1>
  ${tixL(e, 'it', venueIt(e.venue))}
  <p class="lead">${esc(intro)}</p>
  ${e.tbc ? `<p class="notice">📅 <strong>Data da confermare.</strong> Il catalogo di ${esc(partnerName(e))} indica il periodo del tour ma non il giorno dello spettacolo a ${esc(ital(e))}: data e orario esatti sono sulla pagina di acquisto.</p>` : ''}
  <p class="actions">${fnacUrl(e) && e.past ? `<a class="btn btn-fnac" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Acquista i biglietti <small>${esc(partnerName(e))} · link partner</small></a>` : ''}${e.ticketUrl && e.ticketUrl !== fnacUrl(e) ? `<a class="btn" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">Biglietti e info ufficiali</a>` : ''}${e.tbc ? '' : `<a class="btn btn-ghost" href="${e.url}agenda.ics" download="${e.slug}.ics">Aggiungi al calendario</a>`}</p>
  ${shareBar(e, abs(url), 'it')}
  ${altTix(e, 'it', ital(e))}
  ${tixAlert(e, 'it')}
  ${evAlertL(e, 'it', ital(e))}
  ${promoCta(e, 'it')}
  ${offersHtml(e, 'it')}
  ${(() => { const fe = festOf.get(e.slug); return fe && FEST_IT.has(fe.slug) ? `<p class="fest-link">🎪 <a href="/it/festival/${fe.slug}/">${esc(fe.name)}: tutte le date, i luoghi e i biglietti</a></p>` : ''; })()}
  <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
  <section class="prose">
  ${e.schedule ? `<h2>Date e orari</h2>\n  <ul>${e.schedule.map((t) => `<li>${esc(scheduleIt(t))}</li>`).join('')}</ul>` : ''}
  ${e.textIt ? `<h2>Presentazione</h2>\n  <p>${esc(e.textIt)}</p>` : ''}
  ${frText.length && !e.textIt ? `<details open><summary>${e.textIt ? 'Dettagli in francese' : 'Presentazione dell\'organizzatore (in francese)'}</summary><div lang="fr">${frText.map((t) => `<p>${esc(t)}</p>`).join('')}</div></details>` : ''}
  ${aroundHtml(e, 'it', { keep: IT_ONLY, url: (o) => (IT_ONLY(o) ? U.eventUrl(o.slug) : o.url), city: ital, cat: (o) => U.cats[o.category], catHref: (o) => (itCityCatSet.has(`${o.citySlug}/${o.category}`) ? U.cityCatUrl(o.citySlug, o.category) : null) })}
  <p class="muted">Orari, prezzi e condizioni possono cambiare: verificali sempre sul sito ufficiale prima di muoverti. <a href="${e.url}" hreflang="fr" lang="fr">Version française</a></p>
  </section>
  ${hotelBlock(e, null, 'it')}
</article>
${inCity.length ? `<section><h2>Altri eventi a ${esc(ital(e))}</h2>${gridL(inCity, lang)}${ci ? `<p><a href="${U.cityUrl(ci.slug)}">Tutti gli eventi a ${esc(ital(e))} →</a></p>` : ''}</section>` : ''}
${sameCat.length ? `<section><h2>${esc(U.cats[e.category])}: altre date</h2>${gridL(sameCat, lang)}<p><a href="${U.catUrl(e.category)}">${esc(U.cats[e.category])}: tutto il programma →</a></p></section>` : ''}`,
      }));
    }

    // Catégories
    const catText = {
      concerts: 'Concerti di musica pop, rock, rap, jazz e classica',
      sport: 'Partite, gare e grandi eventi sportivi',
      cinema: 'Proiezioni, rassegne e cinema all\'aperto',
      spectacles: 'Teatro, danza, circo, comicità e spettacoli per famiglie',
      festivals: 'Festival di musica, cultura e feste popolari',
      expositions: 'Mostre d\'arte, fotografia, storia e scienza',
      soirees: 'Serate, club e feste',
      gastronomie: 'Mercati, degustazioni ed eventi gastronomici',
      conferences: 'Incontri, conferenze, letture e dibattiti',
    };
    const CAT_TIPS_IT = {
      concerts: ['Leggi bene il settore: nei concerti negli stadi il prato è in piedi, le tribune hanno il posto numerato.', 'Porta un documento: per molti grandi concerti il biglietto è nominativo.', 'Compra solo dalle biglietterie ufficiali indicate nella scheda, mai da profili privati sui social.', 'Prenota presto treno e hotel per le date estive negli stadi: sono i giorni in cui i prezzi salgono di più.'],
      spectacles: ['Controlla la durata e l\'età consigliata se vai con i bambini.', 'Nei teatri storici alcuni posti in galleria hanno visibilità ridotta: verifica la pianta della sala.', 'Per gli spettacoli in cartellone più giorni, le repliche infrasettimanali hanno spesso più posti disponibili.'],
      festivals: ['Verifica se il biglietto vale per un solo giorno o per tutta la durata del festival.', 'Leggi il regolamento prima di partire: zaini grandi, bottiglie e treppiedi sono spesso vietati.', 'Per i festival all\'aperto organizza in anticipo il ritorno: gli ultimi mezzi sono molto affollati.'],
      expositions: ['Per le mostre più richieste scegli una fascia oraria e prenota online.', 'Molti musei chiudono un giorno alla settimana, spesso il lunedì: controlla prima di partire.', 'Al mattino presto e a fine giornata c\'è in genere meno gente.'],
    };
    for (const c of itCats) {
      const list = itEvents.filter((e) => e.category === c.slug);
      const name = U.cats[c.slug];
      const url = U.catUrl(c.slug);
      const inCities = intlCities.filter((ci) => itCityCats.some((x) => x.ci === ci && x.c === c));
      write(url, layout({
        lang, pathname: url,
        title: pageTitle(`${name}: calendario e prossime date (${monthYear('it')})`),
        description: `${catText[c.slug]}: ${list.length} eventi in arrivo in ${uniq(list.map((e) => e.citySlug)).length} città, con date, luoghi, prezzi e biglietteria ufficiale.`,
        jsonLd: [itemList(list), itCrumbLd([{ name, url }])],
        body: `${crumbNav([{ name, url }])}
<h1>${c.emoji} ${esc(name)}</h1>
<p class="lead">${esc(catText[c.slug])}: ${list.length} eventi in programma, aggiornati ogni giorno.</p>
${gridL(list.slice(0, 60), lang)}
${factsIt(list, { cat: name })}
${CAT_TIPS_IT[c.slug] ? `<section class="prose"><h2>Consigli prima di comprare</h2>${tipsHtml(CAT_TIPS_IT[c.slug])}</section>` : ''}
${itCatMonthChips(null, c).length || itYearChips(null, c).length || specialChips(c, true).length ? `<section><h2>${esc(name)} mese per mese</h2>${chips([...itYearChips(null, c), ...specialChips(c, true), ...itCatMonthChips(null, c)])}</section>` : ''}
${c.slug === 'festivals' && FEST_IT.size ? `<section><h2>Le schede dei festival</h2>${chips([...FEST_IT.values()].sort((x, y) => x.next[0].startDate - y.next[0].startDate).map((f) => ({ url: `/it/festival/${f.slug}/`, label: `🎪 ${esc(f.name)}` })))}</section>` : ''}
${inCities.length ? `<section><h2>${esc(name)} per città</h2>${chips(inCities.map((ci) => ({ url: U.cityCatUrl(ci.slug, c.slug), label: `${esc(name)} a ${esc(cityName(ci, 'it'))}` })))}</section>` : ''}
<section><h2>Altre categorie</h2>${chips(itCats.filter((x) => x !== c).map((x) => ({ url: U.catUrl(x.slug), label: `${x.emoji} ${esc(U.cats[x.slug])}` })))}</section>`,
      }));
    }

    // Ville × catégorie
    for (const { ci, c } of itCityCats) {
      const list = itEvents.filter((e) => e.citySlug === ci.slug && e.category === c.slug);
      const name = U.cats[c.slug];
      const city = cityName(ci, 'it');
      const url = U.cityCatUrl(ci.slug, c.slug);
      write(url, layout({
        lang, pathname: url,
        title: pageTitle(`${name} a ${city}: prossime date`), noindex: list.length < 3,
        description: `${name} a ${city}: ${list.length} eventi in arrivo (${list.slice(0, 3).map((e) => e.title).join(', ')}). Date, luoghi, prezzi e biglietteria ufficiale.`.slice(0, 300),
        jsonLd: [itemList(list), itCrumbLd([{ name: city, url: U.cityUrl(ci.slug) }, { name, url }])],
        body: `${crumbNav([{ name: city, url: U.cityUrl(ci.slug) }, { name, url }])}
<h1>${esc(name)} a ${esc(city)}</h1>
<p class="lead">${list.length} eventi in programma a ${esc(city)}. Prossimo appuntamento: <a href="${U.eventUrl(list[0].slug)}">${esc(list[0].title)}</a>, ${esc(longIt(list[0]))}.</p>
${gridL(list, lang)}
${factsIt(list, { city, cat: name })}
${itCatMonthChips(ci, c).length || itYearChips(ci, c).length ? `<section><h2>${esc(name)} a ${esc(city)} mese per mese</h2>${chips([...itYearChips(ci, c), ...itCatMonthChips(ci, c)])}</section>` : ''}
<section><h2>Altro a ${esc(city)}</h2>${chips([{ url: U.cityUrl(ci.slug), label: `Tutti gli eventi a ${esc(city)}` }, ...itCityCats.filter((x) => x.ci === ci && x.c !== c).map((x) => ({ url: U.cityCatUrl(ci.slug, x.c.slug), label: `${x.c.emoji} ${esc(U.cats[x.c.slug])}` }))])}</section>`,
      }));
    }

    // Sorties gratuites
    if (itFree.length >= 3) {
      write(U.freeUrl, layout({
        lang, pathname: U.freeUrl,
        title: pageTitle(`Eventi gratuiti: cosa fare gratis (${monthYear('it')})`),
        description: `${itFree.length} eventi gratuiti in arrivo: mostre, concerti, spettacoli e incontri a ingresso libero, con date e luoghi.`,
        jsonLd: [itemList(itFree), itCrumbLd([{ name: 'Eventi gratuiti', url: U.freeUrl }])],
        body: `${crumbNav([{ name: 'Eventi gratuiti', url: U.freeUrl }])}
<h1>Eventi <em>gratuiti</em></h1>
<p class="lead">${itFree.length} eventi a ingresso libero in ${uniq(itFree.map((e) => e.citySlug)).length} città. Alcuni richiedono la prenotazione: controlla la scheda.</p>
${gridL(itFree.slice(0, 60), lang)}`,
      }));
    }


    // ---------- Pages italiennes en plus : stasera, domani, calendario mensile, categorie, esplora ----------
    {
      const dIt = (day, o) => DTF('it-IT', { timeZone: 'UTC', ...o }).format(new Date(`${day}T12:00:00Z`));
      const evIT = itEvents.filter((e) => !e.demo);
      const byStart = (day) => (a, b) => (startDay(b) === day) - (startDay(a) === day) || (hourOf(b) >= 17) - (hourOf(a) >= 17) || a.startDate - b.startDate;
      const dayBlock = (list, day) => {
        const starting = list.filter((e) => startDay(e) === day).sort(byStart(day));
        const ongoing = list.filter((e) => startDay(e) < day);
        return `${starting.length ? `<section><h2>${day === parisDay ? 'Oggi e stasera' : 'Domani'}</h2>${gridL(starting, lang)}</section>` : ''}${ongoing.length ? `<section><h2>Ancora in programma</h2>${gridL(ongoing.slice(0, 36), lang)}</section>` : ''}`;
      };
      const bigItCities = intlCities.filter((ci) => evIT.filter((e) => e.citySlug === ci.slug).length >= 30);
      const dayPage = (kind, ci) => {
        const day = kind === 'stasera' ? parisDay : tmDay;
        const base = ci ? evIT.filter((e) => e.citySlug === ci.slug) : evIT;
        const list = (kind === 'stasera' ? todayOf : tomorrowOf)(base);
        const city = ci ? cityName(ci, 'it') : '';
        const at = ci ? ` a ${city}` : '';
        const url = ci ? `/it/citta/${ci.slug}/${kind}/` : `/it/${kind}/`;
        const txt = dIt(day, { weekday: 'long', day: 'numeric', month: 'long' });
        const label = kind === 'stasera' ? 'Stasera' : 'Domani';
        write(url, layout({
          lang, pathname: url, noindex: list.length < 3,
          title: pageTitle(kind === 'stasera' ? `Cosa fare stasera${at}? Eventi di ${txt}` : `Cosa fare domani${at}? Eventi di ${txt}`),
          description: `Cosa fare ${kind === 'stasera' ? 'stasera' : 'domani'}${at} (${txt}): ${list.length} eventi, ${headlines(list).join(', ')}. Orari, luoghi e prezzi, aggiornati ogni giorno.`.slice(0, 300),
          jsonLd: [itemList(list.slice(0, 40)), itCrumbLd([...(ci ? [{ name: city, url: U.cityUrl(ci.slug) }] : []), { name: label, url }])],
          body: `${crumbNav([...(ci ? [{ name: city, url: U.cityUrl(ci.slug) }] : []), { name: label, url }])}
<h1>Cosa fare ${kind === 'stasera' ? '<em>stasera</em>' : '<em>domani</em>'}${esc(at)}?</h1>
<p class="lead">Il programma di ${esc(txt)}${esc(at)}: ${list.length ? `${list.length} eventi tra concerti, spettacoli, mostre e partite.` : 'nessun evento in agenda per ora.'}</p>
${list.length ? dayBlock(list, day) : `<p>Guarda il <a href="${U.weekendUrl}">weekend</a> o il <a href="/it/calendario/">calendario completo</a>.</p>`}
<section><h2>Vedi anche</h2>${chips([kind === 'stasera' ? { url: ci ? `/it/citta/${ci.slug}/domani/` : '/it/domani/', label: `Domani${esc(at)}` } : { url: ci ? `/it/citta/${ci.slug}/stasera/` : '/it/stasera/', label: `🌙 Stasera${esc(at)}` }, { url: U.weekendUrl, label: '📅 Questo weekend' }, { url: '/it/calendario/', label: 'Calendario mese per mese' }, ...(!ci ? bigItCities.map((c) => ({ url: `/it/citta/${c.slug}/${kind}/`, label: `${label} a ${esc(cityName(c, 'it'))}` })) : [{ url: U.cityUrl(ci.slug), label: `Tutti gli eventi a ${esc(city)}` }])])}</section>`,
        }));
      };
      // « Stasera » par ville : page plus complète écrite plus bas pour itDayCities (sinon l'adresse sortait deux fois dans le sitemap).
      for (const kind of ['stasera', 'domani']) { dayPage(kind, null); for (const ci of bigItCities) if (kind === 'domani' || !itDayCities.includes(ci)) dayPage(kind, ci); }
      // Calendario : un mois par page, Italie seulement.
      const mIt = (m) => dIt(m.first, { month: 'long', year: 'numeric' });
      const calMonths = months.map((m) => ({ m, list: monthStarting(evIT, m), slug: slugify(mIt(m)) })).filter((x) => x.list.length >= 3);
      const calNav = chips(calMonths.map((x) => ({ url: `/it/calendario/${x.slug}/`, label: `${capF(mIt(x.m))} <small>${x.list.length}</small>` })));
      for (const x of calMonths) {
        const url = `/it/calendario/${x.slug}/`;
        const name = capF(mIt(x.m));
        write(url, layout({
          lang, pathname: url,
          title: pageTitle(`Eventi a ${mIt(x.m)} in Italia: concerti, spettacoli, mostre`),
          description: `${x.list.length} eventi a ${mIt(x.m)} in Italia (${joinL(catSummary(x.list, lang).slice(0, 4), lang)}): ${headlines(x.list).join(', ')}. Date, luoghi e biglietti.`.slice(0, 300),
          jsonLd: [itemList(x.list.slice(0, 50)), itCrumbLd([{ name: 'Calendario', url: '/it/calendario/' }, { name, url }])],
          body: `${crumbNav([{ name: 'Calendario', url: '/it/calendario/' }, { name, url }])}
<h1>Eventi a <em>${esc(mIt(x.m))}</em></h1>
<p class="lead">${x.list.length} eventi in programma in Italia: ${esc(joinL(catSummary(x.list, lang).slice(0, 5), lang))}.</p>
<nav aria-label="Mesi">${calNav}</nav>
${gridL(x.list, lang)}
<section><h2>Per città</h2>${chips(intlCities.filter((ci) => x.list.some((e) => e.citySlug === ci.slug)).map((ci) => ({ url: U.cityUrl(ci.slug), label: esc(cityName(ci, 'it')) })))}</section>`,
        }));
      }
      write('/it/calendario/', layout({
        lang, pathname: '/it/calendario/',
        title: pageTitle('Calendario degli eventi in Italia mese per mese'),
        description: `Il calendario ${config.name} mese per mese: ${calMonths.map((x) => mIt(x.m)).join(', ')}. Concerti, sport, spettacoli, mostre e festival in Italia.`,
        jsonLd: [itCrumbLd([{ name: 'Calendario', url: '/it/calendario/' }])],
        body: `${crumbNav([{ name: 'Calendario', url: '/it/calendario/' }])}
<h1>Calendario <em>degli eventi</em></h1>
<p class="lead">Scegli un mese per vedere tutti gli eventi in arrivo in Italia, oppure una città.</p>
${chips([{ url: '/it/stasera/', label: '🌙 Stasera' }, { url: '/it/domani/', label: 'Domani' }, { url: U.weekendUrl, label: '📅 Questo weekend' }])}
<section><h2>Mese per mese</h2>${calNav}</section>
<section><h2>Per città</h2>${chips(intlCities.map((ci) => ({ url: U.cityUrl(ci.slug), label: esc(cityName(ci, 'it')) })))}</section>`,
      }));
      // Categorie
      write('/it/categorie/', layout({
        lang, pathname: '/it/categorie/',
        title: pageTitle('Tutte le categorie: concerti, spettacoli, mostre, sport'),
        description: `Gli eventi in Italia per categoria: ${joinL(catSummary(evIT, lang), lang)}.`.slice(0, 300),
        jsonLd: [itCrumbLd([{ name: 'Categorie', url: '/it/categorie/' }])],
        body: `${crumbNav([{ name: 'Categorie', url: '/it/categorie/' }])}
<h1>Tutte <em>le categorie</em></h1>
<p class="lead">${evIT.length} eventi in arrivo in Italia, divisi in ${itCats.length} categorie.</p>
<div class="cat-hub">${itCats.map((c) => { const l = evIT.filter((e) => e.category === c.slug && !e.tbc); const top = intlCities.map((ci) => [ci, l.filter((e) => e.citySlug === ci.slug).length]).filter(([ci, n]) => n && itCityCatSet.has(`${ci.slug}/${c.slug}`)).sort((x, y) => y[1] - x[1]).slice(0, 4); return `<section class="cat-card">
  <h2><a href="${U.catUrl(c.slug)}"><span aria-hidden="true">${c.emoji}</span> ${esc(U.cats[c.slug])}</a></h2>
  <p class="muted">${l.length} ${l.length > 1 ? 'eventi in arrivo' : 'evento in arrivo'}</p>
  ${top.length ? `<ul class="chips">${top.map(([ci, n]) => `<li><a href="${U.cityCatUrl(ci.slug, c.slug)}">${esc(cityName(ci, 'it'))} <small>${n}</small></a></li>`).join('')}</ul>` : ''}
</section>`; }).join('')}</div>`,
      }));
      // Esplora
      const ex = [
        ['Quando', [{ url: '/it/stasera/', label: '🌙 Stasera' }, { url: '/it/domani/', label: 'Domani' }, { url: U.weekendUrl, label: '📅 Questo weekend' }, { url: '/it/calendario/', label: '🗓️ Calendario mese per mese' }]],
        ['Cosa', [{ url: '/it/categorie/', label: '🎭 Tutte le categorie' }, ...itCats.map((c) => ({ url: U.catUrl(c.slug), label: `${c.emoji} ${esc(U.cats[c.slug])}` }))]],
        ['Dove', [{ url: '/it/citta/', label: '🏙️ Tutte le città' }, ...intlCities.slice(0, 10).map((ci) => ({ url: U.cityUrl(ci.slug), label: esc(cityName(ci, 'it')) }))]],
        ['Festival', [...FEST_IT.values()].sort((x, y) => x.next[0].startDate - y.next[0].startDate).slice(0, 12).map((f) => ({ url: `/it/festival/${f.slug}/`, label: `🎪 ${esc(f.name)}` }))],
        ['Chi', [...(intlArtists.size ? [{ url: ARTS_IDX.it, label: '🎤 Artisti' }] : []), ...(intlVenues.size ? [{ url: VENS_IDX.it, label: '🏟️ Luoghi' }] : [])]],
        ['Idee', [{ url: '/it/notizie/', label: '📰 Notizie' }, { url: '/it/idee-regalo/', label: '🎁 Idee regalo' }, { url: '/it/concerti-in-francia/', label: '🇫🇷 Concerti in Francia' }, ...(MAP_IT.length >= 20 ? [{ url: '/it/mappa/', label: '🗺️ Mappa' }] : []), { url: ALERT_URLS.it, label: '🔔 Avvisi e-mail' }]],
      ];
      write('/it/esplora/', layout({
        lang, pathname: '/it/esplora/',
        title: pageTitle('Esplora: tutti gli eventi per data, categoria e città'),
        description: 'Trova un evento in Italia: stasera, domani, nel weekend o mese per mese, per categoria, città, artista o luogo.',
        jsonLd: [itCrumbLd([{ name: 'Esplora', url: '/it/esplora/' }])],
        body: `${crumbNav([{ name: 'Esplora', url: '/it/esplora/' }])}
<h1>Esplora <em>gli eventi</em></h1>
${ex.filter(([, l]) => l.length).map(([h, l]) => `<section><h2>${h}</h2>${chips(l)}</section>`).join('\n')}`,
      }));
      console.log(`Pages italiennes en plus : stasera/domani (${1 + bigItCities.length} × 2), calendario (${calMonths.length} mesi), categorie, esplora.`);
    }

    // ---------- Carte en italien (/it/mappa/) : événements en Italie, fiches italiennes ----------
    if (MAP_IT.length >= 20) {
      fs.mkdirSync(path.join(DIST, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(DIST, 'assets/map-it.json'), JSON.stringify(MAP_IT.map((e) => ({
        t: e.title, u: U.eventUrl(e.slug), k: e.category, e: catBySlug[e.category].emoji, d: whenL(e, 'it'), v: venueIt(e.venue), c: e.citySlug,
        a: Math.round(e.lat * 1e5) / 1e5, o: Math.round(e.lon * 1e5) / 1e5, f: e.price === 0 ? 1 : 0, n: e.until,
      }))));
      const mc = [...new Map(MAP_IT.map((e) => [e.citySlug, e])).values()]
        .map((e) => ({ slug: e.citySlug, name: ital(e), n: MAP_IT.filter((x) => x.citySlug === e.citySlug).length })).sort((a, b) => b.n - a.n);
      const mcats = config.categories.filter((c) => MAP_IT.some((e) => e.category === c.slug));
      const first = MAP_IT.find((e) => e.citySlug === mc[0].slug);
      write('/it/mappa/', layout({
        lang, pathname: '/it/mappa/',
        title: pageTitle('Mappa interattiva degli eventi in Italia'),
        description: cutText(`Mappa interattiva di ${MAP_IT.length} eventi in arrivo a ${joinL(mc.slice(0, 6).map((c) => c.name), 'it')}: concerti, mostre, spettacoli, festival… Scopri cosa succede vicino a te.`, 158),
        head: '<link rel="stylesheet" href="/assets/vendor/leaflet/leaflet.css">',
        jsonLd: [itCrumbLd([{ name: 'Mappa', url: '/it/mappa/' }])],
        body: `${crumbNav([{ name: 'Mappa', url: '/it/mappa/' }])}
<p class="eyebrow">Intorno a te</p>
<h1>La mappa degli <em>eventi</em></h1>
<p class="lead">${MAP_IT.length} eventi in arrivo in Italia sulla mappa. Tocca un punto per vedere data e luogo e aprire la scheda.</p>
<div class="map-tools">
  <label class="map-city"><span>📍 Città</span><select data-city-select aria-label="Città">${mc.map((c) => `<option value="${c.slug}">${esc(c.name)} (${c.n})</option>`).join('')}</select></label>
  <div class="map-cats" role="group" aria-label="Categorie">${mcats.map((c) => `<button type="button" class="map-chip on" data-cat="${c.slug}" aria-pressed="true">${c.emoji} ${esc(U.cats[c.slug])}</button>`).join('')}<button type="button" class="map-chip" data-free aria-pressed="false">🎁 Gratis</button></div>
</div>
<div id="map" class="map" data-src="/assets/map-it.json" data-param="citta" data-free-label="Gratis" data-center="${first.lat},${first.lon}" data-cities='${esc(JSON.stringify(Object.fromEntries(mc.map((c) => [c.slug, 1]))))}'><noscript><p>La mappa ha bisogno di JavaScript. <a href="/it/calendario/">Vedi il calendario</a>.</p></noscript></div>
<p class="muted map-note">Mappa © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributori di OpenStreetMap</a>. Posizioni fornite dagli organizzatori e dalle biglietterie.</p>
<section>
  <h2>Gli eventi per città</h2>
  ${chips(mc.map((c) => { const ci = intlCitiesIT.find((x) => x.slug === c.slug); return { url: ci ? U.cityUrl(ci.slug) : `/it/mappa/?citta=${c.slug}`, label: `${esc(c.name)} <small>${c.n}</small>` }; }))}
</section>
<script src="/assets/vendor/leaflet/leaflet.js" defer></script>
<script src="/assets/map.js" defer></script>`,
      }));
      console.log(`Carte italienne : ${MAP_IT.length} événements, ${mc.length} villes.`);
    }

    // ---------- Fiches festivals en italien (/it/festival/slug/) ----------
    if (FEST_IT.size) {
      const dIt = (iso, o) => DTF('it-IT', { timeZone: 'UTC', ...o }).format(new Date(`${iso}T12:00:00Z`)).replace(/^1 /, '1° ');
      const joinI = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}`);
      const infoIt = (f) => {
        const nx = f.next.filter((e) => IT_ONLY(e) && !e.tbc && !e.demo);
        const from = nx[0].start.slice(0, 10);
        const to = nx.map((e) => (e.end || e.start).slice(0, 10)).sort().pop();
        const sameY = from.slice(0, 4) === to.slice(0, 4);
        const range = from === to ? `il ${dIt(from, { day: 'numeric', month: 'long', year: 'numeric' })}`
          : `dal ${dIt(from, sameY ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' })} al ${dIt(to, { day: 'numeric', month: 'long', year: 'numeric' })}`;
        const cs = uniq(nx.map((e) => ital(e)));
        const vs = uniq(nx.map((e) => e.venue).filter((v) => v && v !== 'Multi-lieux'));
        const place = cs.length > 1 ? `in ${cs.length} città (${joinI(cs.slice(0, 5))}${cs.length > 5 ? '…' : ''})`
          : vs.length === 1 ? `a ${vs[0]}, ${cs[0]}` : vs.length > 1 ? `in ${vs.length} luoghi a ${cs[0]}` : `a ${cs[0]}`;
        const prices = nx.map((e) => e.price).filter((x) => x > 0);
        const min = prices.length ? Math.min(...prices) : null;
        const year = sameY ? from.slice(0, 4) : `${from.slice(0, 4)}-${to.slice(2, 4)}`;
        return { nx, from, to, range, place, cs, vs, min, year, buy: nx.find((e) => fnacUrl(e)), free: nx.every((e) => e.price === 0) };
      };
      const allIt = [...FEST_IT.values()].map((f) => ({ f, I: infoIt(f) })).sort((a, b) => a.I.nx[0].startDate - b.I.nx[0].startDate);
      const short = (I) => I.range.replace(/^il |^dal /, '');
      for (const { f, I } of allIt) {
        const url = `/it/festival/${f.slug}/`;
        const name = esc(f.name);
        const first = I.nx[0];
        const others = allIt.filter((o) => o.f !== f && o.I.cs.some((c) => I.cs.includes(c))).slice(0, 8);
        const sameMonth = allIt.filter((o) => o.f !== f && !others.includes(o) && o.I.from.slice(0, 7) === I.from.slice(0, 7)).slice(0, 8 - others.length);
        const ci = intlCitiesIT.find((x) => x.slug === first.citySlug);
        const titles = joinI(I.nx.map((e) => e.title.replace(/\s(?:aux|à|au|a|al|allo|alla)\s.*$/, '')).slice(0, 6));
        const faq = [
          f.partial ? [`Quali concerti di ${f.name} ${I.year} sono annunciati?`, `${titles} (${I.range}). Il programma completo è pubblicato sul sito ufficiale del festival.`]
            : [`Quando si svolge ${f.name} ${I.year}?`, `${f.name} ${I.year} si svolge ${I.range}${I.nx.length > 1 ? `, con ${I.nx.length} date in programma` : ''}.`],
          [`Dove si svolge ${f.name}?`, `${f.name} si svolge ${I.place}.`],
          ...(I.min ? [[`Quanto costano i biglietti per ${f.name}?`, `I biglietti partono da ${euro(I.min)} a seconda della data e della formula scelta, secondo la biglietteria ufficiale.`]] : I.free ? [[`${f.name} è gratuito?`, `Sì, l'ingresso è annunciato come gratuito. Alcuni eventi possono richiedere la prenotazione: verifica sul sito ufficiale.`]] : []),
          ...(I.buy ? [[`Dove comprare i biglietti per ${f.name}?`, `Su ${partnerName(I.buy)}, biglietteria ufficiale, con il pulsante «Biglietti» di questa pagina (link partner, senza costi aggiuntivi).`]] : []),
          ...(config.hotels ? [[`Dove dormire vicino a ${f.name}?`, `Il pulsante «Hotel nelle vicinanze» mostra gli hotel intorno ${I.vs.length === 1 ? `a ${I.vs[0]}` : 'al festival'}, per la notte che preferisci.`]] : []),
        ];
        const hotel = hotelOf(first, 'it');
        write(url, layout({
          lang, pathname: url,
          title: [`${f.name} ${I.year}: date, luogo e biglietti`, `${f.name} ${I.year}: date e biglietti`, `${f.name} ${I.year}`].map(pageTitle).find((t) => t.length <= 65) || `${f.name} ${I.year}`,
          description: cutText(`${f.name} ${I.year} ${I.range} ${I.place}. ${I.nx.length > 1 ? `${I.nx.length} date, ` : ''}${I.min ? `biglietti da ${euro(I.min)}, ` : ''}programma, come arrivare e hotel vicini.`, 158),
          image: (I.nx.find((e) => e.image) || {}).image,
          jsonLd: [itemList(I.nx), faqLd(faq), itCrumbLd([{ name: 'Festival', url: U.catUrl('festivals') }, { name: f.name, url }])],
          body: `${crumbNav([{ name: 'Festival', url: U.catUrl('festivals') }, { name: f.name, url }])}
<p class="eyebrow">Festival · ${esc(joinI(I.cs.slice(0, 3)))}</p>
<h1>${name} <em>${esc(I.year)}</em></h1>
<p class="lead">${f.partial ? `${I.nx.length > 1 ? `${I.nx.length} concerti` : 'Un concerto'} di ${name} ${esc(I.year)} in calendario, <strong>${esc(I.range)}</strong> ${esc(I.place)}. Il programma completo è sul sito ufficiale del festival.` : `${name} ${esc(I.year)} si svolge <strong>${esc(I.range)}</strong> ${esc(I.place)}${I.nx.length > 1 ? `, con ${I.nx.length} date in programma` : ''}. Date, luoghi, prezzi e biglietteria ufficiale, aggiornati ogni giorno.`}</p>
${I.buy || hotel ? `<div class="tixbox">
  <div><p class="tix-k">Biglietti</p><p class="tix-v">${esc(I.min ? `Da ${euro(I.min)}` : I.free ? 'Gratis' : 'Prezzi online')}</p><p class="tix-s">${esc(short(I))}</p></div>
  <div class="tix-buy">${I.buy ? `<a class="btn btn-fnac" href="${esc(fnacUrl(I.buy))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Biglietti <small>${esc(partnerName(I.buy))} · link partner</small></a>` : ''}${hotel ? `<a class="btn btn-ghost" href="${esc(hotel)}" target="_blank" rel="noopener nofollow sponsored">🏨 Hotel nelle vicinanze</a>` : ''}</div>
</div>` : ''}
<section>
  <h2>${I.nx.length > 1 ? `Le ${I.nx.length} date di ${name} ${esc(I.year)}` : `${name} ${esc(I.year)}: la data`}</h2>
  ${gridL(I.nx, lang)}
</section>
${others.length || sameMonth.length ? `<section>
  <h2>${others.length ? `Altri festival ${I.cs.length === 1 ? `a ${esc(I.cs[0])}` : 'in queste città'}` : `Altri festival a ${esc(dIt(I.from, { month: 'long', year: 'numeric' }))}`}</h2>
  ${chips([...others, ...sameMonth].map((o) => ({ url: `/it/festival/${o.f.slug}/`, label: `🎪 ${esc(o.f.name)} <small>${esc(short(o.I))}</small>` })))}
</section>` : ''}
<section>
  <h2>Domande frequenti</h2>
  ${faqHtml(faq)}
</section>
<p>${chips([{ url: U.catUrl('festivals'), label: '🎪 Tutti i festival' }, ...(ci ? [{ url: U.cityUrl(ci.slug), label: `📍 Eventi a ${esc(cityName(ci, 'it'))}` }] : [])])}</p>`,
        }));
      }
      globalThis.FEST_IT_LIST = allIt.map(({ f, I }) => ({ slug: f.slug, name: f.name, when: short(I) }));
      console.log(`Fiches festivals en italien : ${allIt.length}.`);
    }

    // ---------- Guides de saison en italien (Natale, Capodanno, vacanze con i bambini) ----------
    const dayIt = (day, o) => DTF('it-IT', { timeZone: 'UTC', ...o }).format(new Date(`${day}T12:00:00Z`)).replace(/^1 /, '1° ');
    const periodIt = (g) => (g.from === g.to ? `il ${dayIt(g.from, { day: 'numeric', month: 'long', year: 'numeric' })}` : `dal ${dayIt(g.from, { day: 'numeric', month: 'long' })} al ${dayIt(g.to, { day: 'numeric', month: 'long', year: 'numeric' })}`);
    const guidesIdx = '/it/guida/';
    const sample = (l) => l.slice(0, 3).map((e) => `${e.title} (${ital(e)})`).join(', ');
    for (const g of guidesIT) {
      const free = g.list.filter((e) => e.price === 0);
      const catsIn = itCats.filter((c) => g.list.some((e) => e.category === c.slug)).map((c) => U.cats[c.slug].toLowerCase());
      const faq = [
        [`Cosa fare per ${g.name}?`, `${config.name} raccoglie ${g.list.length} eventi ${periodIt(g)}: ${joinL(catsIn, lang)}. Per esempio: ${sample(g.list)}.`],
        ...(g.byCity.length ? [['In quali città?', `${joinL(g.byCity.map((c) => `${cityName(c.ci, 'it')} (${c.list.length} eventi)`), lang)}.`]] : []),
        ...(free.length ? [['Ci sono eventi gratuiti?', `Sì, ${free.length} ${free.length > 1 ? 'eventi sono gratuiti' : 'evento è gratuito'}, tra cui ${sample(free)}.`]] : []),
      ];
      const others = guidesIT.filter((x) => x !== g).map((x) => ({ url: x.url, label: `✨ ${esc(x.name)}` }));
      const rest = g.list.filter((e) => !g.byCity.some((c) => c.ci.slug === e.citySlug));
      write(g.url, layout({
        lang, pathname: g.url,
        title: pageTitle(g.title('')),
        description: clipText(`${g.name}: ${g.list.length} idee ${periodIt(g)} a ${joinL(g.byCity.slice(0, 3).map((c) => cityName(c.ci, 'it')), lang) || 'in Italia'}. ${g.list.slice(0, 2).map((e) => e.title).join(', ')}… Date, luoghi e biglietti.`, 300),
        jsonLd: [itemList(g.list), faqLd(faq), itCrumbLd([{ name: 'Guide', url: guidesIdx }, { name: g.name, url: g.url }])],
        image: (g.list.find((e) => e.image && e.image.startsWith('/')) || {}).image,
        body: `${crumbNav([{ name: 'Guide', url: guidesIdx }, { name: g.name, url: g.url }])}
<p class="eyebrow">Guida</p>
<h1>${g.h1('')}</h1>
<p class="lead">${esc(g.lead(g.list.length, ' in tutta Italia'))}</p>
${g.byCity.length ? chips(g.byCity.map((c) => ({ url: IT_GUIDE_URL(g, c.ci), label: `${esc(g.short)} a ${esc(cityName(c.ci, 'it'))} <small>${c.list.length}</small>` }))) : ''}
${g.byCity.map((c) => `<section><h2>${esc(g.short)} a ${esc(cityName(c.ci, 'it'))}</h2>${gridL(c.list.slice(0, 6), lang)}<p><a href="${IT_GUIDE_URL(g, c.ci)}">Tutti i ${c.list.length} eventi a ${esc(cityName(c.ci, 'it'))} →</a></p></section>`).join('\n')}
${rest.length ? `<section><h2>Nel resto d'Italia</h2>${gridL(rest.slice(0, 24), lang)}</section>` : ''}
<section class="prose"><h2>I nostri consigli</h2>${tipsHtml(g.tips)}<p class="muted">Selezione aggiornata ogni giorno a partire dall'agenda. Date, orari e prezzi possono cambiare: verificali sulla biglietteria o sul sito ufficiale.</p></section>
<section><h2>Domande frequenti</h2>${faqHtml(faq)}</section>
${others.length ? `<section><h2>Altre guide</h2>${chips(others)}</section>` : ''}`,
      }));
      for (const { ci, list } of g.byCity) {
        const city = cityName(ci, 'it');
        const url = IT_GUIDE_URL(g, ci);
        const at = ` a ${city}`;
        const cFree = list.filter((e) => e.price === 0);
        const venuesIn = uniq(list.map((e) => e.venue)).slice(0, 8);
        const cfaq = [
          [`Cosa fare per ${g.short}${at}?`, `${list.length} eventi in programma ${periodIt(g)}${at}, tra cui ${list.slice(0, 4).map((e) => `${e.title} (${longIt(e)})`).join('; ')}.`],
          [`Dove si svolgono gli eventi?`, `${joinL(venuesIn, lang)}${uniq(list.map((e) => e.venue)).length > 8 ? ' e altri luoghi' : ''}.`],
          ...(cFree.length ? [[`Ci sono eventi gratuiti${at}?`, `Sì: ${cFree.slice(0, 4).map((e) => e.title).join(', ')}.`]] : []),
        ];
        write(url, layout({
          lang, pathname: url,
          title: pageTitle(g.title(at)),
          description: clipText(`${g.name}${at}: ${list.length} eventi ${periodIt(g)}. ${list.slice(0, 3).map((e) => e.title).join(', ')}… Date, orari, prezzi e biglietti ufficiali.`, 300),
          jsonLd: [itemList(list), faqLd(cfaq), itCrumbLd([{ name: 'Guide', url: guidesIdx }, { name: g.name, url: g.url }, { name: city, url }])],
          image: (list.find((e) => e.image && e.image.startsWith('/')) || {}).image,
          body: `${crumbNav([{ name: 'Guide', url: guidesIdx }, { name: g.name, url: g.url }, { name: city, url }])}
<p class="eyebrow">${esc(g.name)}</p>
<h1>${g.h1(esc(at))}</h1>
<p class="lead">${esc(g.lead(list.length, at))}</p>
${gridL(list, lang)}
<section class="prose"><h2>I nostri consigli</h2>${tipsHtml(g.tips)}</section>
<section><h2>Domande frequenti</h2>${faqHtml(cfaq)}</section>
<section><h2>Vedi anche</h2>${chips([
  ...itGuidesOf(ci).filter((x) => x !== g).map((x) => ({ url: IT_GUIDE_URL(x, ci), label: `✨ ${esc(x.short)} a ${esc(city)}` })),
  ...g.byCity.filter((c) => c.ci !== ci).slice(0, 8).map((c) => ({ url: IT_GUIDE_URL(g, c.ci), label: `${esc(g.short)} a ${esc(cityName(c.ci, 'it'))}` })),
  { url: U.cityUrl(ci.slug), label: `Tutti gli eventi a ${esc(city)}` },
  { url: g.url, label: `${esc(g.name)} in Italia` },
])}</section>`,
        }));
      }
    }
    if (guidesIT.length) {
      write(guidesIdx, layout({
        lang, pathname: guidesIdx,
        title: pageTitle('Guide: Natale, Capodanno e feste, cosa fare in Italia'),
        description: `Le nostre guide: ${guidesIT.map((g) => g.name).join(', ')}. Gli eventi delle feste città per città, aggiornati ogni giorno.`,
        jsonLd: [itCrumbLd([{ name: 'Guide', url: guidesIdx }])],
        body: `${crumbNav([{ name: 'Guide', url: guidesIdx }])}
<h1>Le guide <em>delle feste</em></h1>
<p class="lead">Gli eventi dei grandi momenti dell'anno, selezionati automaticamente dall'agenda e aggiornati ogni giorno.</p>
<ul class="tips">${guidesIT.map((g) => `<li><a href="${g.url}"><strong>${esc(g.name)}</strong></a>: ${g.list.length} eventi, ${esc(periodIt(g))}${g.byCity.length ? `. ${g.byCity.slice(0, 6).map((c) => `<a href="${IT_GUIDE_URL(g, c.ci)}">${esc(cityName(c.ci, 'it'))}</a>`).join(', ')}` : ''}</li>`).join('')}</ul>`,
      }));
    }

    // ---------- Stasera / questo weekend par ville ----------
    {
      const todayTxt = dayIt(parisDay, { weekday: 'long', day: 'numeric', month: 'long' });
      const wkTxt = `${dayIt(wkFri, { day: 'numeric' })}-${dayIt(wkSun, { day: 'numeric', month: 'long' })}`;
      for (const ci of itDayCities) {
        const city = cityName(ci, 'it');
        const base = itEvents.filter((e) => e.citySlug === ci.slug);
        const see = (here) => `<section><h2>Vedi anche</h2>${chips([
          here === 'tn' ? { url: IT_WKND(ci), label: `📅 Questo weekend a ${esc(city)}` } : { url: IT_TONIGHT(ci), label: `🌙 Stasera a ${esc(city)}` },
          ...itGuidesOf(ci).map((g) => ({ url: IT_GUIDE_URL(g, ci), label: `✨ ${esc(g.short)} a ${esc(city)}` })),
          ...itCityCats.filter((x) => x.ci === ci).slice(0, 6).map(({ c }) => ({ url: U.cityCatUrl(ci.slug, c.slug), label: `${c.emoji} ${esc(U.cats[c.slug])} a ${esc(city)}` })),
          { url: U.cityUrl(ci.slug), label: `Tutti gli eventi a ${esc(city)}` },
          ...itDayCities.filter((x) => x !== ci).slice(0, 8).map((x) => ({ url: here === 'tn' ? IT_TONIGHT(x) : IT_WKND(x), label: `${here === 'tn' ? 'Stasera' : 'Weekend'} a ${esc(cityName(x, 'it'))}` })),
        ])}</section>`;
        // Stasera
        {
          const list = base.filter((e) => overlaps(e, parisDay, parisDay));
          const starting = list.filter((e) => startDay(e) === parisDay).sort((a, b) => ((hourOf(b) >= 17) - (hourOf(a) >= 17)) || a.startDate - b.startDate);
          const ongoing = list.filter((e) => startDay(e) < parisDay);
          const night = starting.filter((e) => hourOf(e) !== null && hourOf(e) >= 17);
          const url = IT_TONIGHT(ci);
          write(url, layout({
            lang, pathname: url, noindex: list.length < 3,
            title: pageTitle(`Cosa fare stasera a ${city}: eventi di ${todayTxt}`),
            description: clipText(`Cosa fare stasera a ${city} (${todayTxt})? ${list.length} eventi: ${[...starting, ...ongoing].slice(0, 3).map((e) => e.title).join(', ')}. Orari, luoghi e biglietti, aggiornati ogni giorno.`, 300),
            jsonLd: [itemList([...starting, ...ongoing]), itCrumbLd([{ name: city, url: U.cityUrl(ci.slug) }, { name: 'Stasera', url }])],
            body: `${crumbNav([{ name: city, url: U.cityUrl(ci.slug) }, { name: 'Stasera', url }])}
<h1>Cosa fare stasera a ${esc(city)}?</h1>
<p class="lead">Il programma di ${esc(todayTxt)} a ${esc(city)}: ${night.length ? `${night.length} ${night.length > 1 ? 'eventi' : 'evento'} in serata, ` : ''}${list.length} eventi in tutto tra concerti, spettacoli e mostre. Pagina aggiornata ogni giorno.</p>
${starting.length ? `<section><h2>${night.length ? 'Stasera e oggi' : 'Oggi'}</h2>${gridL(starting, lang)}</section>` : ''}
${ongoing.length ? `<section><h2>Sempre in programma oggi</h2>${gridL(ongoing, lang)}</section>` : ''}
${list.length ? '' : `<p class="empty">Nessun evento segnalato stasera a ${esc(city)} per ora. Guarda <a href="${IT_WKND(ci)}">questo weekend</a> o <a href="${U.cityUrl(ci.slug)}">tutto il programma</a>.</p>`}
${see('tn')}`,
          }));
        }
        // Questo weekend
        {
          const list = weekendOf(base);
          const starting = list.filter((e) => startDay(e) >= wkFri);
          const ongoing = list.filter((e) => startDay(e) < wkFri);
          const url = IT_WKND(ci);
          write(url, layout({
            lang, pathname: url, noindex: list.length < 3,
            title: pageTitle(`Cosa fare a ${city} questo weekend (${wkTxt})`),
            description: clipText(`Cosa fare a ${city} questo weekend (${wkTxt})? ${list.length} eventi: ${[...starting, ...ongoing].slice(0, 3).map((e) => e.title).join(', ')}… Concerti, spettacoli, mostre e partite con date e biglietti.`, 300),
            jsonLd: [itemList([...starting, ...ongoing]), itCrumbLd([{ name: city, url: U.cityUrl(ci.slug) }, { name: 'Questo weekend', url }])],
            body: `${crumbNav([{ name: city, url: U.cityUrl(ci.slug) }, { name: 'Questo weekend', url }])}
<h1>Cosa fare a ${esc(city)} <em>questo weekend</em></h1>
<p class="lead">Gli eventi del weekend ${esc(wkTxt)} a ${esc(city)}: ${list.length} appuntamenti, dai concerti alle mostre.${freeOf(list).length ? ` ${freeOf(list).length} sono gratuiti.` : ''}</p>
${starting.length ? `<section><h2>Iniziano questo weekend</h2>${gridL(starting, lang)}</section>` : ''}
${ongoing.length ? `<section><h2>Sempre in programma</h2>${gridL(ongoing, lang)}</section>` : ''}
${list.length ? '' : `<p class="empty">Nessun evento segnalato questo weekend a ${esc(city)} per ora. Guarda <a href="${U.cityUrl(ci.slug)}">tutto il programma</a>.</p>`}
${see('wk')}`,
          }));
        }
      }
    }

    // ---------- Catégorie × mois ----------
    for (const { ci, c, m, url } of itCatMonthPages) {
      const name = U.cats[c.slug];
      const ml = itMonthLabel(m);
      const city = ci && cityName(ci, 'it');
      const at = ci ? ` a ${city}` : ' in Italia';
      const base = itEvents.filter((e) => e.category === c.slug && (!ci || e.citySlug === ci.slug));
      const list = monthStarting(base, m).sort((a, b) => a.startDate - b.startDate);
      const cr = [...(ci ? [{ name: city, url: U.cityUrl(ci.slug) }, { name, url: U.cityCatUrl(ci.slug, c.slug) }] : [{ name, url: U.catUrl(c.slug) }]), { name: capF(ml), url }];
      const cities = uniq(list.map(ital));
      const venues = uniq(list.map((e) => e.venue));
      const faq = [
        [`Quali ${name.toLowerCase()}${at} a ${ml}?`, `${list.length} eventi in programma${at} a ${ml}, tra cui ${list.slice(0, 5).map((e) => `${e.title} (${longIt(e)})`).join('; ')}.`],
        [ci ? `Dove si svolgono?` : `In quali città?`, `${joinL((ci ? venues : cities).slice(0, 10), lang)}${(ci ? venues : cities).length > 10 ? ' e altri' : ''}.`],
      ];
      write(url, layout({
        lang, pathname: url,
        title: pageTitle(`${name}${at} a ${ml}: date e biglietti`),
        description: clipText(`${name}${at} a ${ml}: ${list.length} date, tra cui ${list.slice(0, 3).map((e) => e.title).join(', ')}. Luoghi, orari, prezzi e biglietteria ufficiale.`, 300),
        jsonLd: [itemList(list), faqLd(faq), itCrumbLd(cr)],
        body: `${crumbNav(cr)}
<h1>${c.emoji} ${esc(name)}${esc(at)} a <em>${esc(ml)}</em></h1>
<p class="lead">${list.length} ${name.toLowerCase()} in programma${esc(at)} a ${esc(ml)}${ci ? '' : `, in ${cities.length} città`}. Primo appuntamento: <a href="${U.eventUrl(list[0].slug)}">${esc(list[0].title)}</a>, ${esc(longIt(list[0]))}.</p>
${gridL(list, lang)}
<section><h2>Domande frequenti</h2>${faqHtml(faq)}</section>
<section><h2>Altri mesi e città</h2>${chips([
  ...itCatMonthChips(ci, c).filter((x) => x.url !== url),
  ...(ci ? [{ url: U.cityCatUrl(ci.slug, c.slug), label: `Tutti i ${esc(name.toLowerCase())} a ${esc(city)}` }] : [{ url: U.catUrl(c.slug), label: `Tutti i ${esc(name.toLowerCase())}` }]),
  ...(ci ? itCatMonthPages.filter((x) => !x.ci && x.c === c && x.m === m).map((x) => ({ url: x.url, label: `${esc(name)} in Italia a ${esc(ml)}` }))
    : itCatMonthPages.filter((x) => x.ci && x.c === c && x.m === m).map((x) => ({ url: x.url, label: `${esc(name)} a ${esc(cityName(x.ci, 'it'))}` }))),
])}</section>`,
      }));
    }

    // ---------- Squadre : biglietti e calendario ----------
    for (const t of teamsIT) {
      const url = t.url;
      const all = [...t.home, ...t.away].sort((a, b) => a.tbc - b.tbc || a.startDate - b.startDate);
      const nx = all[0];
      const stadium = uniq(t.home.map((e) => e.venue))[0];
      const city = ital(t.home[0]);
      const season = ((d) => { const y = d.getUTCFullYear(); return d.getUTCMonth() >= 6 ? `${y}/${String(y + 1).slice(2)}` : `${y - 1}/${String(y).slice(2)}`; })(NOW);
      const comps = uniq(all.map((e) => (/Serie A/i.test(e.title) ? 'Serie A' : /Champions|champions/i.test(e.title) ? 'Champions League' : /Supercoppa/i.test(e.title) ? 'Supercoppa Italiana' : /Coppa Italia/i.test(e.title) ? 'Coppa Italia' : null)).filter(Boolean));
      const matchTxt = (e) => e.title.replace(/, Ligue des champions/, ', Champions League').replace(/, finale de la Supercoppa Italiana/, ', finale di Supercoppa Italiana').replace(/\s*\(.*\)$/, '');
      const rows = (l) => `<ol class="tix-list">${l.map((e) => `<li class="tix-row">
  <time class="tix-date" datetime="${esc(e.start)}"><b>${esc(fIt(e, e.startDate, e.start, { day: 'numeric' }))}</b><small>${esc(fIt(e, e.startDate, e.start, { month: 'short' }))}</small></time>
  <div class="tix-info"><a href="${U.eventUrl(e.slug)}">${esc(matchTxt(e))}</a><small>${esc(longIt(e))} · ${esc(e.venue)}, ${esc(ital(e))}</small></div>
  ${fnacUrl(e) ? `<a class="btn btn-fnac btn-small" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Biglietti</a>` : e.ticketUrl ? `<a class="btn btn-ghost btn-small" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">Biglietteria</a>` : `<a class="btn btn-ghost btn-small" href="${U.eventUrl(e.slug)}">Info</a>`}
</li>`).join('\n')}</ol>`;
      const faq = [
        [`Quando gioca in casa ${t.name}?`, `Prossime partite in casa allo ${stadium}: ${t.home.slice(0, 8).map((e) => `${matchTxt(e)} (${longIt(e)})`).join('; ')}.`],
        [`Come comprare i biglietti per le partite di ${t.name}?`, `I biglietti si acquistano sulla biglietteria ufficiale del club: tocca «Biglietteria» accanto alla partita scelta. Diffida dei siti di rivendita non autorizzati.`],
        [`Dove gioca ${t.name}?`, `${t.name} gioca le partite in casa allo ${stadium}, a ${city}.`],
        ...(t.away.length ? [[`Dove gioca ${t.name} in trasferta?`, t.away.slice(0, 6).map((e) => `${matchTxt(e)}, ${e.venue} (${longIt(e)})`).join('; ') + '.']] : []),
      ];
      const otherTeams = teamsIT.filter((x) => x !== t);
      write(url, layout({
        lang, pathname: url,
        title: pageTitle(`${t.name}: biglietti e calendario partite ${season}`),
        description: clipText(`Biglietti ${t.name}: calendario delle partite in casa allo ${stadium}${t.away.length ? ' e in trasferta' : ''}, stagione ${season}. Prossima: ${matchTxt(nx)}, ${longIt(nx)}. Orari e biglietteria ufficiale.`, 300),
        image: (all.find((e) => e.image) || {}).image,
        jsonLd: [
          { '@context': 'https://schema.org', '@type': 'SportsTeam', name: t.full, alternateName: t.name, sport: 'Calcio', url: abs(url), location: { '@type': 'StadiumOrArena', name: stadium, address: { '@type': 'PostalAddress', addressLocality: city, addressCountry: 'IT' } }, event: all.map((e) => { const x = eventLd(e, { context: false }); return x && { ...x, url: abs(U.eventUrl(e.slug)), inLanguage: 'it' }; }).filter(Boolean) },
          itemList(all), faqLd(faq), itCrumbLd([{ name: t.name, url }]),
        ],
        body: `${crumbNav([{ name: t.name, url }])}
<p class="eyebrow">Squadra · ${esc(comps.join(' · ') || 'Calcio')}</p>
<h1>${esc(t.name)}: <em>biglietti e calendario partite</em></h1>
<p class="lead">${all.length} partite in programma per ${esc(t.full)} nella stagione ${season}${t.home.length ? `, di cui ${t.home.length} in casa allo ${esc(stadium)}` : ''}. Prossima partita: <a href="${U.eventUrl(nx.slug)}">${esc(matchTxt(nx))}</a>, ${esc(longIt(nx))}.</p>
<section><h2>Partite in casa allo ${esc(stadium)}</h2>${rows(t.home)}</section>
${t.away.length ? `<section><h2>Partite in trasferta</h2>${rows(t.away)}</section>` : ''}
<dl class="facts">
  <div><dt>Stadio</dt><dd>${venL('it', t.home[0]) ? `<a href="${venL('it', t.home[0])}">${esc(stadium)}</a>` : esc(stadium)}<br><small>${esc(city)}</small></dd></div>
  <div><dt>Partite in casa</dt><dd>${t.home.length}</dd></div>
  <div><dt>Competizioni</dt><dd>${esc(comps.join(', ') || 'Calcio')}</dd></div>
  <div><dt>Prossima partita</dt><dd><a href="${U.eventUrl(nx.slug)}">${esc(longIt(nx))}</a></dd></div>
</dl>
<section class="prose"><h2>Consigli per andare allo stadio</h2>${tipsHtml(['Per le partite di cartello (derby, big match, Champions League) i biglietti finiscono in pochi giorni: acquistali appena aprono le vendite.', 'Per entrare allo stadio servono un documento d\'identità e il biglietto nominativo: il nome deve corrispondere.', 'Data e orario delle partite di campionato vengono confermati dalla Lega poche settimane prima: verifica sempre sulla biglietteria ufficiale.'])}</section>
<section><h2>Domande frequenti</h2>${faqHtml(faq)}</section>
<section><h2>Vedi anche</h2>${chips([
  ...otherTeams.map((x) => ({ url: x.url, label: `⚽ ${esc(x.name)}` })),
  ...(itCityCatSet.has(`${t.home[0].citySlug}/sport`) ? [{ url: U.cityCatUrl(t.home[0].citySlug, 'sport'), label: `Sport a ${esc(city)}` }] : []),
  { url: U.cityUrl(t.home[0].citySlug), label: `Tutti gli eventi a ${esc(city)}` },
])}</section>`,
      }));
    }
  }

  // ---------- Pages d'intention en italien et en anglais ----------
  {
    const FREE_CAT_L = {
      it: { concerts: 'Concerti gratuiti', spectacles: 'Spettacoli gratuiti', expositions: 'Mostre gratuite', festivals: 'Festival gratuiti', conferences: 'Incontri e conferenze gratuiti', cinema: 'Cinema gratis', soirees: 'Serate gratuite', gastronomie: 'Mercati e degustazioni gratuiti', sport: 'Sport gratis' },
      en: { concerts: 'Free concerts', spectacles: 'Free shows', expositions: 'Free exhibitions', festivals: 'Free festivals', conferences: 'Free talks', cinema: 'Free film screenings', soirees: 'Free nights out', gastronomie: 'Free food markets and tastings', sport: 'Free sport' },
    };
    const W = {
      it: {
        at: (city) => (city ? ` a ${city}` : ''), home: 'Home', crumbL: 'Percorso', and: 'e', faqH: 'Domande frequenti', seeH: 'Vedi anche', nextH: 'Prossimi appuntamenti', longH: 'In programma per più settimane',
        famCrumb: 'Con i bambini', cheapCrumb: 'Economici',
        famTitle: (at, n) => `Cosa fare${at} con i bambini? ${n} eventi per famiglie`,
        famH1: (at) => `Cosa fare${esc(at)} con i bambini?`,
        famDesc: (at, n, wk, ex) => `Cosa fare${at} con i bambini? ${n} eventi per famiglie${wk ? `, di cui ${wk} questo weekend` : ''}: ${ex}… Spettacoli per ragazzi, fiabe, circo e mostre.`,
        famLead: (at, n, cats, wk, free) => `${n} uscite da condividere in famiglia${esc(at)}: ${esc(cats)}.${wk ? ` ${wk} questo weekend.` : ''}${free ? ` ${free} ${free > 1 ? 'sono gratuite' : 'è gratuita'}.` : ''} Selezione aggiornata ogni notte dalle schede che citano bambini, famiglie o pubblico giovane.`,
        famFaq: (at, n, ex, nx, venues, free, freeEx) => [
          [`Cosa fare${at} con i bambini?`, `${config.name} segnala ${n} eventi adatti alle famiglie${at}, per esempio ${ex}.`],
          ...(nx ? [[`Qual è il prossimo evento per famiglie${at}?`, nx]] : []),
          ...(venues ? [[`Dove portare i bambini${at}?`, `I luoghi più attivi per il pubblico giovane in questo periodo: ${venues}.`]] : []),
          [`Ci sono eventi gratuiti per bambini${at}?`, free ? `Sì: ${free} eventi per famiglie sono gratuiti, come ${freeEx}.` : `Al momento no tra gli eventi per famiglie segnalati${at}.`],
        ],
        cheapTitle: (at, n) => `Eventi economici${at}: ${n} idee a ${CHEAP_MAX} € o meno`,
        cheapH1: (at) => `Eventi economici${esc(at)}: <em>${CHEAP_MAX}&nbsp;€ o meno</em>`,
        cheapDesc: (at, n, ex) => `Uscire${at} spendendo poco: ${n} eventi con biglietti a ${CHEAP_MAX} € o meno (${ex}…), con prezzi e biglietti ufficiali.`,
        cheapLead: (at, n, u10, cats) => `${n} eventi${esc(at)} con biglietti a ${CHEAP_MAX}&nbsp;€ o meno${u10 ? `, di cui ${u10} a 10&nbsp;€ o meno` : ''}: ${esc(cats)}. Il prezzo indicato è la tariffa più bassa nota e può variare secondo il settore.`,
        cheapFaq: (at, n, cats, cheapest) => [
          [`Cosa fare${at} spendendo poco?`, `${config.name} segnala ${n} eventi${at} a ${CHEAP_MAX} € o meno, soprattutto: ${cats}.`],
          [`Qual è l'evento meno caro${at}?`, cheapest],
          ['I prezzi sono aggiornati?', 'Provengono dalle biglietterie ufficiali e sono aggiornati ogni notte. Il prezzo finale dipende dal settore e dalle commissioni.'],
        ],
        freeTitle: (name, at, n) => `${name}${at}: ${n} date in programma`,
        freeDesc: (name, at, n, wk, ex) => `${name}${at}: ${n} eventi a ingresso libero${wk ? `, di cui ${wk} questo weekend` : ''}. ${ex}… Date, luoghi e condizioni di accesso.`,
        freeLead: (at, n, venues, wk) => `${n} eventi gratuiti${esc(at)}${venues ? ` (${esc(venues)}…)` : ''}.${wk ? ` ${wk} questo weekend.` : ''} Alcuni richiedono la prenotazione (gratuita): i dettagli sono nella scheda.`,
        freeFaq: (name, at, n, venues, nx) => [
          [`Dove trovare ${name.toLowerCase()}${at}?`, `${config.name} ne segnala ${n}${at}${venues ? `, in particolare in questi luoghi: ${venues}` : ''}. L'elenco è aggiornato ogni notte.`],
          ...(nx ? [['Qual è il prossimo appuntamento gratuito?', nx]] : []),
          ['Bisogna prenotare?', 'Spesso no, ma alcuni eventi gratuiti hanno posti limitati e richiedono l\'iscrizione: verifica nella scheda e sul sito dell\'organizzatore.'],
        ],
        next: (e, city) => `«${e.title}», ${whenL(e, 'it')} (${e.venue}${city ? `, ${city}` : ''}).`,
        cheapest: (e, city) => `«${e.title}» (${e.venue}${city ? `, ${city}` : ''}), ${whenL(e, 'it')}, con biglietti da ${priceL(e, 'it').replace(/^da /, '')}.`,
        cityAll: (city) => `Tutti gli eventi a ${esc(city)}`, freeAll: 'Eventi gratuiti', allOf: (name) => `${esc(name)} ovunque`, catAll: (cat, at) => `${esc(cat)}${esc(at)}`, famChip: '👨‍👩‍👧 Con i bambini', cheapChip: '💶 Economici',
      },
      en: {
        at: (city) => (city ? ` in ${city}` : ''), home: 'Home', crumbL: 'Breadcrumb', and: 'and', faqH: 'Frequently asked questions', seeH: 'See also', nextH: 'Coming up', longH: 'On for several weeks',
        famCrumb: 'With kids', cheapCrumb: 'Cheap',
        famTitle: (at, n) => `Things to do${at} with kids: ${n} family events`,
        famH1: (at) => `Things to do${esc(at)} with kids`,
        famDesc: (at, n, wk, ex) => `Things to do${at} with kids: ${n} family events${wk ? `, ${wk} of them this weekend` : ''}: ${ex}… Children's shows, storytelling, circus and exhibitions.`,
        famLead: (at, n, cats, wk, free) => `${n} family-friendly events${esc(at)}: ${esc(cats)}.${wk ? ` ${wk} this weekend.` : ''}${free ? ` ${free} ${free > 1 ? 'are' : 'is'} free.` : ''} Updated every night from listings that mention children, families or young audiences.`,
        famFaq: (at, n, ex, nx, venues, free, freeEx) => [
          [`What can you do${at} with kids?`, `${config.name} lists ${n} family-friendly events${at}, such as ${ex}.`],
          ...(nx ? [[`What is the next family event${at}?`, nx]] : []),
          ...(venues ? [[`Where to take children${at}?`, `The busiest venues for young audiences right now: ${venues}.`]] : []),
          [`Are there free events for kids${at}?`, free ? `Yes: ${free} family events are free, such as ${freeEx}.` : `Not at the moment among the family events listed${at}.`],
        ],
        cheapTitle: (at, n) => `Cheap things to do${at}: ${n} events for €${CHEAP_MAX} or less`,
        cheapH1: (at) => `Cheap things to do${esc(at)}: <em>€${CHEAP_MAX} or less</em>`,
        cheapDesc: (at, n, ex) => `Going out${at} on a budget: ${n} events with tickets for €${CHEAP_MAX} or less (${ex}…), with prices and official tickets.`,
        cheapLead: (at, n, u10, cats) => `${n} events${esc(at)} with tickets for €${CHEAP_MAX} or less${u10 ? `, ${u10} of them for €10 or less` : ''}: ${esc(cats)}. The price shown is the lowest known fare and may vary with the seat category.`,
        cheapFaq: (at, n, cats, cheapest) => [
          [`What can you do${at} on a budget?`, `${config.name} lists ${n} events${at} for €${CHEAP_MAX} or less, mostly: ${cats}.`],
          [`What is the cheapest event${at}?`, cheapest],
          ['Are prices up to date?', 'They come from the official box offices and are updated every night. The final price depends on the seat category and booking fees.'],
        ],
        freeTitle: (name, at, n) => `${name}${at}: ${n} upcoming dates`,
        freeDesc: (name, at, n, wk, ex) => `${name}${at}: ${n} free-entry events${wk ? `, ${wk} of them this weekend` : ''}. ${ex}… Dates, venues and entry conditions.`,
        freeLead: (at, n, venues, wk) => `${n} free events${esc(at)}${venues ? ` (${esc(venues)}…)` : ''}.${wk ? ` ${wk} this weekend.` : ''} Some require a (free) booking: details are on each listing.`,
        freeFaq: (name, at, n, venues, nx) => [
          [`Where to find ${name.toLowerCase()}${at}?`, `${config.name} lists ${n}${at}${venues ? `, especially at these venues: ${venues}` : ''}. The list is updated every night.`],
          ...(nx ? [['What is the next free event?', nx]] : []),
          ['Do I need to book?', 'Often not, but some free events have limited places and require registration: check the listing and the organiser\'s website.'],
        ],
        next: (e, city) => `"${e.title}", ${whenL(e, 'en')} (${e.venue}${city ? `, ${city}` : ''}).`,
        cheapest: (e, city) => `"${e.title}" (${e.venue}${city ? `, ${city}` : ''}), ${whenL(e, 'en')}, with tickets from ${priceL(e, 'en').replace(/^from /, '')}.`,
        cityAll: (city) => `All events in ${esc(city)}`, freeAll: 'Free events', allOf: (name) => `${esc(name)} everywhere`, catAll: (cat, at) => `${esc(cat)}${esc(at)}`, famChip: '👨‍👩‍👧 With kids', cheapChip: '💶 Cheap',
      },
    };
    let intlN = 0;
    for (const lang of ['it', 'en']) {
      const U = UI[lang];
      const T = W[lang];
      const has = (u) => intlIntentSet.has(u) || pages.includes(u);
      const quote = (e) => (/^\s*[«"“]/.test(e.title) ? e.title.trim() : lang === 'it' ? `«${e.title}»` : `"${e.title}"`);
      const intlCities = setOf(lang).cities;
      for (const x of intlIntents.filter((y) => y.langs.includes(lang))) {
        const { kind, ci, c, cc } = x;
        const url = intentUrlOf(lang, x);
        const city = ci ? cityName(ci, lang) : '';
        const at = cc === 'IT' ? ' in Italia' : T.at(city);
        const raw = kind === 'fam' ? famList(ci, cc) : kind === 'cheap' ? cheapList(ci, cc) : freeCatList(ci, c, cc);
        const list = [...raw.filter((e) => !LONG_RUN(e)), ...raw.filter(LONG_RUN)];
        const shown = list.slice(0, ci ? 36 : 60);
        const n = list.length;
        const ex = list.slice(0, 3).map(quote).join(', ');
        const wk = weekendOf(list).length;
        const cats = joinL(config.categories.filter((k) => list.some((e) => e.category === k.slug)).map((k) => U.cats[k.slug].toLowerCase()), lang);
        const venues = topVenues(list);
        const cityOf = (e) => (ci ? '' : cityName({ slug: e.citySlug, name: e.city }, lang));
        const nx = nextOf(list);
        let title; let h1; let description; let lead; let faq; let crumb;
        if (kind === 'fam') {
          const free = freeOf(list);
          title = T.famTitle(at, n); h1 = T.famH1(at); description = T.famDesc(at, n, wk, ex); crumb = T.famCrumb;
          lead = T.famLead(at, n, cats, wk, free.length);
          faq = T.famFaq(at, n, ex, nx && T.next(nx, cityOf(nx)), venues.length > 1 ? joinL(venues, lang) : '', free.length, free[0] && quote(free[0]));
        } else if (kind === 'cheap') {
          const cheapest = [...list].sort((a, b) => a.price - b.price)[0];
          title = T.cheapTitle(at, n); h1 = T.cheapH1(at); description = T.cheapDesc(at, n, ex); crumb = T.cheapCrumb;
          lead = T.cheapLead(at, n, list.filter((e) => e.price <= 10).length, cats);
          faq = T.cheapFaq(at, n, cats, T.cheapest(cheapest, cityOf(cheapest)));
        } else {
          const name = FREE_CAT_L[lang][c.slug];
          title = T.freeTitle(name, at, n); h1 = `${c.emoji} ${esc(name)}${esc(at)}`; description = T.freeDesc(name, at, n, wk, ex); crumb = name;
          lead = T.freeLead(at, n, joinL(venues.slice(0, 3), lang), wk);
          faq = T.freeFaq(name, at, n, venues.length ? joinL(venues, lang) : '', nx && T.next(nx, cityOf(nx)));
        }
        const crumbs = [{ name: T.home, url: U.home }, ...(ci ? [{ name: city, url: U.cityUrl(ci.slug) }] : []), { name: crumb, url }];
        const see = [
          ci ? { url: U.cityUrl(ci.slug), label: T.cityAll(city) } : null,
          kind !== 'fam' ? { url: INTENT_URL[lang].fam(ci), label: T.famChip } : null,
          kind !== 'cheap' ? { url: INTENT_URL[lang].cheap(ci), label: T.cheapChip } : null,
          ...config.categories.filter((k) => kind !== 'free' || k !== c).map((k) => ({ url: INTENT_URL[lang].free(ci, k), label: `${k.emoji} ${esc(FREE_CAT_L[lang][k.slug])}` })),
          kind === 'free' && ci ? { url: INTENT_URL[lang].free(null, c), label: T.allOf(FREE_CAT_L[lang][c.slug]) } : null,
          kind === 'free' && !ci ? null : null,
          ...(kind === 'free' && !ci ? intlCities.filter((y) => freeCatOK(y, c)).map((y) => ({ url: INTENT_URL[lang].free(y, c), label: `${esc(FREE_CAT_L[lang][c.slug])}${esc(T.at(cityName(y, lang)))}` })) : []),
          ...(kind !== 'free' && !ci ? intlCities.filter((y) => (kind === 'fam' ? famOK(y) : cheapOK(y))).map((y) => ({ url: INTENT_URL[lang][kind](y), label: esc(cityName(y, lang)) })) : []),
          { url: U.weekendUrl, label: `📅 ${U.weekend}` },
        ].filter((y) => y && y.url !== url && has(y.url));
        write(url, layout({
          lang, pathname: url, title: pageTitle(title), description: description.slice(0, 300),
          jsonLd: [itemList(shown), faqLd(faq), { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs.map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: abs(b.url) })) }],
          body: `<nav class="crumbs" aria-label="${T.crumbL}">${crumbs.map((b, i, a) => (i === a.length - 1 ? `<span>${esc(b.name)}</span>` : `<a href="${b.url}">${esc(b.name)}</a>`)).join(' › ')}</nav>
<h1>${h1}</h1>
<p class="lead">${lead}</p>
${gridL(shown, lang)}
<section><h2>${T.faqH}</h2>${faqHtml(faq)}</section>
${see.length ? `<section><h2>${T.seeH}</h2>${chips(see)}</section>` : ''}`,
        }));
        intlN++;
      }
    }
    console.log(`Pages d'intention traduites : ${intlN}.`);
  }

  // ---------- Guides en anglais (Christmas, New Year's Eve) et pages « année » (FR, IT) ----------
  {
    const crumbsL = (lang, list) => {
      const all = [{ name: 'Home', url: UI[lang].home }, ...list];
      return {
        nav: `<nav class="crumbs" aria-label="${lang === 'it' ? 'Percorso' : 'Breadcrumb'}">${all.map((b, i, a) => (i === a.length - 1 ? `<span>${esc(b.name)}</span>` : `<a href="${b.url}">${esc(b.name)}</a>`)).join(' › ')}</nav>`,
        ld: { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: all.map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: abs(b.url) })) },
      };
    };
    // Anglais
    const lang = 'en';
    const U = UI.en;
    const dayEn = (day, o) => DTF('en-GB', { timeZone: 'UTC', ...o }).format(new Date(`${day}T12:00:00Z`));
    const periodEn = (g) => (g.from === g.to ? `on ${dayEn(g.from, { day: 'numeric', month: 'long', year: 'numeric' })}` : `from ${dayEn(g.from, { day: 'numeric', month: 'long' })} to ${dayEn(g.to, { day: 'numeric', month: 'long', year: 'numeric' })}`);
    const enCity = (ci) => cityName(ci, 'en');
    const idx = '/en/guide/';
    for (const g of guidesEN) {
      const free = g.list.filter((e) => e.price === 0);
      const faq = [
        [`What to do for ${g.name}?`, `${config.name} lists ${g.list.length} events ${periodEn(g)}, for example: ${g.list.slice(0, 3).map((e) => `${e.title} (${cityName({ slug: e.citySlug, name: e.city }, 'en')})`).join(', ')}.`],
        ...(g.byCity.length ? [['In which cities?', `${joinL(g.byCity.map((c) => `${enCity(c.ci)} (${c.list.length} events)`), lang)}.`]] : []),
        ...(free.length ? [['Are there free events?', `Yes, ${free.length} ${free.length > 1 ? 'events are' : 'event is'} free.`]] : []),
      ];
      const cr = crumbsL(lang, [{ name: 'Guides', url: idx }, { name: g.name, url: g.url }]);
      write(g.url, layout({
        lang, pathname: g.url,
        title: pageTitle(g.title('')),
        description: clipText(`${g.name}: ${g.list.length} ideas ${periodEn(g)} in ${joinL(g.byCity.slice(0, 4).map((c) => enCity(c.ci)), lang)}. ${g.list.slice(0, 2).map((e) => e.title).join(', ')}… Dates, venues and tickets.`, 300),
        jsonLd: [itemList(g.list), faqLd(faq), cr.ld],
        image: (g.list.find((e) => e.image && e.image.startsWith('/')) || {}).image,
        body: `${cr.nav}
<p class="eyebrow">Guide</p>
<h1>${g.h1('')}</h1>
<p class="lead">${esc(g.lead(g.list.length, ' across Europe'))}</p>
${chips(g.byCity.map((c) => ({ url: EN_GUIDE_URL(g, c.ci), label: `${esc(enCity(c.ci))} <small>${c.list.length}</small>` })))}
${g.byCity.slice(0, 12).map((c) => `<section><h2>${esc(g.short)} in ${esc(enCity(c.ci))}</h2>${gridL(c.list.slice(0, 6), lang)}<p><a href="${EN_GUIDE_URL(g, c.ci)}">All ${c.list.length} events in ${esc(enCity(c.ci))} →</a></p></section>`).join('\n')}
<section class="prose"><h2>Our tips</h2>${tipsHtml(g.tips)}<p class="muted">Updated every day from our listings. Dates, times and prices can change: check them on the official website.</p></section>
<section><h2>FAQ</h2>${faqHtml(faq)}</section>
${guidesEN.length > 1 ? `<section><h2>More guides</h2>${chips(guidesEN.filter((x) => x !== g).map((x) => ({ url: x.url, label: `✨ ${esc(x.name)}` })))}</section>` : ''}`,
      }));
      for (const { ci, list } of g.byCity) {
        const city = enCity(ci);
        const url = EN_GUIDE_URL(g, ci);
        const at = ` in ${city}`;
        const venuesIn = uniq(list.map((e) => e.venue));
        const cfaq = [
          [`What to do for ${g.short}${at}?`, `${list.length} events ${periodEn(g)}${at}, including ${list.slice(0, 4).map((e) => `${e.title} (${whenL(e, lang)})`).join('; ')}.`],
          ['Where are the events?', `${joinL(venuesIn.slice(0, 8), lang)}${venuesIn.length > 8 ? ' and other venues' : ''}.`],
        ];
        const ccr = crumbsL(lang, [{ name: 'Guides', url: idx }, { name: g.name, url: g.url }, { name: city, url }]);
        write(url, layout({
          lang, pathname: url,
          title: pageTitle(g.title(at)),
          description: clipText(`${g.name}${at}: ${list.length} events ${periodEn(g)}. ${list.slice(0, 3).map((e) => e.title).join(', ')}… Dates, times, prices and official tickets.`, 300),
          jsonLd: [itemList(list), faqLd(cfaq), ccr.ld],
          image: (list.find((e) => e.image && e.image.startsWith('/')) || {}).image,
          body: `${ccr.nav}
<p class="eyebrow">${esc(g.name)}</p>
<h1>${g.h1(esc(at))}</h1>
<p class="lead">${esc(g.lead(list.length, at))}</p>
${gridL(list, lang)}
<section class="prose"><h2>Our tips</h2>${tipsHtml(g.tips)}</section>
<section><h2>FAQ</h2>${faqHtml(cfaq)}</section>
<section><h2>See also</h2>${chips([
  ...enGuidesOf(ci).filter((x) => x !== g).map((x) => ({ url: EN_GUIDE_URL(x, ci), label: `✨ ${esc(x.short)}${esc(at)}` })),
  ...g.byCity.filter((c) => c.ci !== ci).slice(0, 8).map((c) => ({ url: EN_GUIDE_URL(g, c.ci), label: `${esc(g.short)} in ${esc(enCity(c.ci))}` })),
  { url: U.cityUrl(ci.slug), label: `All events in ${esc(city)}` },
  { url: g.url, label: `${esc(g.name)}: all cities` },
])}</section>`,
        }));
      }
    }
    if (guidesEN.length) {
      const cr = crumbsL(lang, [{ name: 'Guides', url: idx }]);
      write(idx, layout({
        lang, pathname: idx,
        title: pageTitle("Guides: Christmas and New Year's Eve events in Europe"),
        description: `Our guides: ${guidesEN.map((g) => g.name).join(', ')}. The best events of the season, city by city, updated every day.`,
        jsonLd: [cr.ld],
        body: `${cr.nav}
<h1>Seasonal <em>guides</em></h1>
<p class="lead">The events of the big moments of the year, picked from our listings and updated every day.</p>
<ul class="tips">${guidesEN.map((g) => `<li><a href="${g.url}"><strong>${esc(g.name)}</strong></a>: ${g.list.length} events. ${g.byCity.slice(0, 8).map((c) => `<a href="${EN_GUIDE_URL(g, c.ci)}">${esc(enCity(c.ci))}</a>`).join(', ')}</li>`).join('')}</ul>`,
      }));
    }

    // Pages « année » en français
    const byMonth = (list) => [...list.reduce((m, e) => m.set(e.start.slice(0, 7), (m.get(e.start.slice(0, 7)) || 0) + 1), new Map())].sort((a, b) => a[0].localeCompare(b[0]));
    for (const { ci, c, y, url } of yearPages) {
      const at = ci ? ` à ${ci.name}` : '';
      const list = yearStarting(upcoming.filter((e) => e.category === c.slug && !e.demo && (!ci || e.citySlug === ci.slug)), y).sort((a, b) => a.startDate - b.startDate);
      const lc = lower(c.name);
      const mons = byMonth(list).map(([k, n]) => {
        const label = dayFmt(`${k}-01`, { month: 'long' });
        const mp = catMonthPages.find((x) => x.ci === ci && x.c === c && x.m.first.slice(0, 7) === k);
        return { label, n, url: mp && mp.url };
      });
      const heads = uniq(list.flatMap((e) => performersOf(e))).filter((n) => artists.has(n)).slice(0, 20);
      const cities = uniq(list.map((e) => e.city));
      const venuesIn = uniq(list.map((e) => e.venue));
      const faq = [
        [`Quels ${lc}${at} en ${y} ?`, `${plural(list.length, 'date')} déjà annoncée${list.length > 1 ? 's' : ''}${at} pour ${y}, dont ${list.slice(0, 5).map((e) => `${e.title} (${fmtDate(e, DAY)})`).join(' ; ')}.`],
        ...(heads.length ? [[`Quels artistes${at} en ${y} ?`, `${joinFr(heads.slice(0, 12))}.`]] : []),
        [ci ? 'Dans quelles salles ?' : 'Dans quelles villes ?', `${joinFr((ci ? venuesIn : cities).slice(0, 10))}${(ci ? venuesIn : cities).length > 10 ? ' et d\'autres' : ''}.`],
        [`Quel est le mois le plus chargé ?`, ((m) => `${capF(m.label)}, avec ${plural(m.n, 'date')}.`)(mons.reduce((a, b) => (b.n > a.n ? b : a)))],
      ];
      write(url, layout({
        title: pageTitle(ci ? `${c.name}${at} en ${y} : dates et billets` : `${c.name} ${y} : agenda des dates et billets`),
        description: clipText(`${c.name}${at} en ${y} : ${plural(list.length, 'date')} déjà annoncée${list.length > 1 ? 's' : ''}, dont ${list.slice(0, 3).map((e) => e.title).join(', ')}. Calendrier mois par mois, salles, prix et billetterie.`, 300),
        pathname: url,
        breadcrumbs: [...(ci ? [{ name: ci.name, url: `/ville/${ci.slug}/` }, ...(cityCatSet.has(`${ci.slug}/${c.slug}`) ? [{ name: c.name, url: `/ville/${ci.slug}/${c.slug}/` }] : [])] : [{ name: c.name, url: `/${c.slug}/` }]), { name: String(y), url }],
        jsonLd: [itemList(list), faqLd(faq)],
        body: `<h1>${c.emoji} ${esc(c.name)}${esc(at)} en <em>${y}</em></h1>
<p class="lead">${plural(list.length, 'date')} déjà annoncée${list.length > 1 ? 's' : ''}${esc(at)} pour ${y}${ci ? '' : `, dans ${plural(cities.length, 'ville')}`}. Le calendrier se complète au fil des annonces&nbsp;: page mise à jour chaque jour.</p>
<section><h2>${esc(c.name)} ${y} mois par mois</h2>${chips(mons.map((m) => ({ url: m.url || `#m-${m.label}`, label: `${esc(capF(m.label))} <small>${m.n}</small>` })).filter((x) => !x.url.startsWith('#')))}<p>${mons.map((m) => `${esc(capF(m.label))}&nbsp;: ${m.n}`).join(' · ')}</p></section>
${heads.length ? `<section><h2>Les artistes${esc(at)} en ${y}</h2>${chips(heads.map((n) => ({ url: artistUrl(n), label: esc(n) })))}</section>` : ''}
<section><h2>Toutes les dates ${y}</h2>${grid(list, '')}</section>
<section><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>
<section><h2>Voir aussi</h2>${chips([
  ...(ci ? [{ url: cityCatSet.has(`${ci.slug}/${c.slug}`) ? `/ville/${ci.slug}/${c.slug}/` : `/ville/${ci.slug}/`, label: `Tous les ${esc(lc)}${esc(at)}` }, ...yearPages.filter((x) => !x.ci && x.c === c && x.y === y).map((x) => ({ url: x.url, label: `${esc(c.name)} ${y} : toutes les villes` }))]
    : [{ url: `/${c.slug}/`, label: `Tous les ${esc(lc)}` }, ...yearPages.filter((x) => x.ci && x.c === c && x.y === y).slice(0, 16).map((x) => ({ url: x.url, label: `${esc(c.name)} ${y} à ${esc(x.ci.name)}` }))]),
  ...yearPages.filter((x) => x.ci === ci && x.c !== c && x.y === y).map((x) => ({ url: x.url, label: `${esc(x.c.name)}${esc(at)} ${y}` })),
])}</section>`,
      }));
    }

    // Pages « année » en italien
    {
      const U = UI.it;
      for (const { ci, c, y, url } of itYearPages) {
        const name = U.cats[c.slug];
        const city = ci && cityName(ci, 'it');
        const at = ci ? ` a ${city}` : ' in Italia';
        const list = yearStarting(itEventsIT.filter((e) => e.category === c.slug && (!ci || e.citySlug === ci.slug)), y).sort((a, b) => a.startDate - b.startDate);
        const mons = byMonth(list).map(([k, n]) => {
          const mp = itCatMonthPages.find((x) => x.ci === ci && x.c === c && x.m.first.slice(0, 7) === k);
          return { label: DTF('it-IT', { month: 'long', timeZone: 'UTC' }).format(new Date(`${k}-01T12:00:00Z`)), n, url: mp && mp.url };
        });
        const heads = uniq(list.flatMap((e) => performersOf(e))).filter((n) => intlArtistsIT.has(n)).slice(0, 20);
        const cities = uniq(list.map((e) => cityName({ slug: e.citySlug, name: e.city }, 'it')));
        const venuesIn = uniq(list.map((e) => e.venue));
        const faq = [
          [`Quali ${name.toLowerCase()}${at} nel ${y}?`, `${list.length} date già annunciate${at} per il ${y}, tra cui ${list.slice(0, 5).map((e) => `${e.title} (${whenL(e, 'it')})`).join('; ')}.`],
          ...(heads.length ? [[`Quali artisti${at} nel ${y}?`, `${joinL(heads.slice(0, 12), 'it')}.`]] : []),
          [ci ? 'In quali locali?' : 'In quali città?', `${joinL((ci ? venuesIn : cities).slice(0, 10), 'it')}${(ci ? venuesIn : cities).length > 10 ? ' e altri' : ''}.`],
          ['Qual è il mese con più date?', ((m) => `${capF(m.label)}, con ${m.n} date.`)(mons.reduce((a, b) => (b.n > a.n ? b : a)))],
        ];
        const cr = crumbsL('it', [...(ci ? [{ name: city, url: U.cityUrl(ci.slug) }, { name, url: U.cityCatUrl(ci.slug, c.slug) }] : [{ name, url: U.catUrl(c.slug) }]), { name: String(y), url }]);
        write(url, layout({
          lang: 'it', pathname: url,
          title: pageTitle(ci ? `${name}${at} ${y}: date, biglietti e calendario` : `${name} ${y} in Italia: date, tour e biglietti`),
          description: clipText(`${name}${at} nel ${y}: ${list.length} date già annunciate, tra cui ${list.slice(0, 3).map((e) => e.title).join(', ')}. Calendario mese per mese, luoghi, prezzi e biglietteria ufficiale.`, 300),
          jsonLd: [itemList(list), faqLd(faq), cr.ld],
          body: `${cr.nav}
<h1>${c.emoji} ${esc(name)}${esc(at)} <em>${y}</em></h1>
<p class="lead">${list.length} date già annunciate${esc(at)} per il ${y}${ci ? '' : `, in ${cities.length} città`}. Il calendario si arricchisce con i nuovi annunci: pagina aggiornata ogni giorno.</p>
<section><h2>${esc(name)} ${y} mese per mese</h2>${chips(mons.filter((m) => m.url).map((m) => ({ url: m.url, label: `${esc(capF(m.label))} <small>${m.n}</small>` })))}<p>${mons.map((m) => `${esc(capF(m.label))}: ${m.n}`).join(' · ')}</p></section>
${heads.length ? `<section><h2>Gli artisti${esc(at)} nel ${y}</h2>${chips(heads.map((n) => ({ url: ART_L.it(n), label: esc(n) })))}</section>` : ''}
<section><h2>Tutte le date ${y}</h2>${gridL(list, 'it')}</section>
<section><h2>Domande frequenti</h2>${faqHtml(faq)}</section>
<section><h2>Vedi anche</h2>${chips([
  ...(ci ? [{ url: U.cityCatUrl(ci.slug, c.slug), label: `Tutti i ${esc(name.toLowerCase())}${esc(at)}` }, ...itYearPages.filter((x) => !x.ci && x.c === c && x.y === y).map((x) => ({ url: x.url, label: `${esc(name)} ${y} in Italia` }))]
    : [{ url: U.catUrl(c.slug), label: `Tutti i ${esc(name.toLowerCase())}` }, ...itYearPages.filter((x) => x.ci && x.c === c && x.y === y).slice(0, 16).map((x) => ({ url: x.url, label: `${esc(name)} ${y} a ${esc(cityName(x.ci, 'it'))}` }))]),
  ...itYearPages.filter((x) => x.ci === ci && x.c !== c && x.y === y).map((x) => ({ url: x.url, label: `${esc(U.cats[x.c.slug])}${esc(at)} ${y}` })),
])}</section>`,
        }));
      }
    }

    // ---------- Salles × année, tournées, stades, festivals d'été ----------
    {
      const UIt = UI.it;
      const monthsOf = (list, lang) => [...list.reduce((m, e) => m.set(e.start.slice(0, 7), (m.get(e.start.slice(0, 7)) || 0) + 1), new Map())].sort((a, b) => a[0].localeCompare(b[0]))
        .map(([k, n]) => `${esc(capF(DTF(lang === 'it' ? 'it-IT' : 'fr-FR', { month: 'long', timeZone: 'UTC' }).format(new Date(`${k}-01T12:00:00Z`))))}${lang === 'it' ? ':' : '&nbsp;:'} ${n}`).join(' · ');
      const dFr = (e) => fmtDate(e, DAY);
      const dIt = (e) => whenL(e, 'it');
      // Salles × année (français)
      for (const x of venueYearPages) {
        const list = [...x.list].sort((a, b) => a.startDate - b.startDate);
        const heads = uniq(list.flatMap((e) => performersOf(e))).slice(0, 24);
        const cats = config.categories.filter((c) => list.some((e) => e.category === c.slug)).map((c) => lower(c.name));
        const prices = list.filter((e) => e.price > 0).map((e) => e.price);
        const faq = [
          [`${x.name} : quels concerts et événements en ${x.y} ?`, `${plural(list.length, 'date')} annoncée${list.length > 1 ? 's' : ''} en ${x.y}, dont ${list.slice(0, 6).map((e) => `${e.title} (${dFr(e)})`).join(' ; ')}.`],
          ...(heads.length ? [[`${x.name} : quels artistes en ${x.y} ?`, `${joinFr(heads.slice(0, 15))}.`]] : []),
          ...(prices.length ? [[`Combien coûtent les billets ?`, `De ${euro(Math.min(...prices))} à ${euro(Math.max(...prices))} selon l'événement et la catégorie de place.`]] : []),
        ];
        write(x.url, layout({
          title: vyTitle(x, 'fr'),
          description: clipText(`${x.name} (${x.city}) en ${x.y} : ${plural(list.length, 'date')} au programme, dont ${list.slice(0, 3).map((e) => e.title).join(', ')}. Calendrier mois par mois, prix et billetterie.`, 300),
          pathname: x.url,
          breadcrumbs: [{ name: x.city, url: `/ville/${x.citySlug}/` }, { name: x.name, url: `/lieu/${x.slug}/` }, { name: String(x.y), url: x.url }],
          jsonLd: [itemList(list), faqLd(faq)],
          body: `<p class="eyebrow">${esc(x.city)}</p>
<h1>${esc(x.name)} <em>${x.y}</em>&nbsp;: programme et billets</h1>
<p class="lead">Programme ${x.y}&nbsp;: ${plural(list.length, 'date')} déjà annoncée${list.length > 1 ? 's' : ''}${cats.length ? ` (${esc(joinFr(cats))})` : ''}. Page mise à jour chaque jour, au fil des annonces.</p>
<section><h2>Mois par mois</h2><p>${monthsOf(list, 'fr')}</p></section>
${heads.length ? `<section><h2>Les artistes attendus</h2>${chips(heads.map((n) => ({ url: artistUrl(n), label: esc(n) })))}</section>` : ''}
<section><h2>Toutes les dates ${x.y}</h2>${grid(list, '')}</section>
<section><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>
<section><h2>Voir aussi</h2>${chips([{ url: `/lieu/${x.slug}/`, label: `${esc(x.name)} : accès et programme` }, ...venueYearPages.filter((o) => o.citySlug === x.citySlug && o !== x && o.y === x.y).slice(0, 10).map((o) => ({ url: o.url, label: `${esc(o.name)} ${o.y}` })), { url: `/ville/${x.citySlug}/`, label: `Tout l'agenda de ${esc(x.city)}` }])}</section>`,
        }));
      }
      // Salles × année (italien)
      for (const x of itVenueYears) {
        const list = [...x.list].sort((a, b) => a.startDate - b.startDate);
        const city = cityName({ slug: x.citySlug, name: x.city }, 'it');
        const heads = uniq(list.flatMap((e) => performersOf(e))).slice(0, 24);
        const faq = [
          [`${x.name}: quali concerti ed eventi nel ${x.y}?`, `${list.length} date annunciate nel ${x.y}, tra cui ${list.slice(0, 6).map((e) => `${e.title} (${dIt(e)})`).join('; ')}.`],
          ...(heads.length ? [[`${x.name}: quali artisti nel ${x.y}?`, `${joinL(heads.slice(0, 15), 'it')}.`]] : []),
        ];
        const cr = crumbsL('it', [{ name: city, url: UIt.cityUrl(x.citySlug) }, { name: x.name, url: VEN_L.it(x.slug) }, { name: String(x.y), url: x.url }]);
        write(x.url, layout({
          lang: 'it', pathname: x.url,
          title: vyTitle(x, 'it'),
          description: clipText(`${x.name} (${city}) nel ${x.y}: ${list.length} date in programma, tra cui ${list.slice(0, 3).map((e) => e.title).join(', ')}. Calendario mese per mese, prezzi e biglietteria ufficiale.`, 300),
          jsonLd: [itemList(list), faqLd(faq), cr.ld],
          body: `${cr.nav}
<p class="eyebrow">${esc(city)}</p>
<h1>${esc(x.name)} <em>${x.y}</em>: concerti e biglietti</h1>
<p class="lead">Programma ${x.y}: ${list.length} date già annunciate. Pagina aggiornata ogni giorno con i nuovi annunci.</p>
<section><h2>Mese per mese</h2><p>${monthsOf(list, 'it')}</p></section>
${heads.length ? `<section><h2>Gli artisti attesi</h2>${chips(heads.map((n) => ({ url: intlArtistsIT.has(n) ? ART_L.it(n) : null, label: esc(n) })).filter((c) => c.url))}</section>` : ''}
<section><h2>Tutte le date ${x.y}</h2>${gridL(list, 'it')}</section>
<section><h2>Domande frequenti</h2>${faqHtml(faq)}</section>
<section><h2>Vedi anche</h2>${chips([{ url: VEN_L.it(x.slug), label: `${esc(x.name)}: programma` }, ...itVenueYears.filter((o) => o.citySlug === x.citySlug && o !== x && o.y === x.y).slice(0, 10).map((o) => ({ url: o.url, label: `${esc(o.name)} ${o.y}` })), { url: UIt.cityUrl(x.citySlug), label: `Tutti gli eventi a ${esc(city)}` }])}</section>`,
        }));
      }
      // Tournées
      for (const p of tourPages) {
        const it = !!p.it;
        const lang = it ? 'it' : 'fr';
        const cityOf = (e) => (it ? cityName({ slug: e.citySlug, name: e.city }, 'it') : e.city);
        const linkOf = (n) => (it ? ART_L.it(n) : artistUrl(n));
        const groups = [['concerts', it ? 'Concerti' : 'Concerts'], ['spectacles', it ? 'Spettacoli e comici' : 'Spectacles et humour'], ['festivals', 'Festival']]
          .map(([cat, h]) => [h, p.list.filter(([, l]) => l[0].category === cat)]).filter(([, l]) => l.length);
        const row = ([n, l]) => `<li><a href="${linkOf(n)}"><strong>${esc(n)}</strong></a> — ${l.length} date${it ? '' : 's'}&nbsp;: ${esc(uniq(l.map(cityOf)).slice(0, 8).join(', '))}${uniq(l.map(cityOf)).length > 8 ? '…' : ''} <small>(${it ? 'dal' : 'dès le'} ${esc(it ? dIt(l[0]) : dFr(l[0]))})</small></li>`;
        const top = p.list.slice(0, 10).map(([n]) => n);
        const faq = it ? [
          [`Quali artisti sono in tour nel ${p.y}?`, `${p.list.length} artisti hanno almeno due date annunciate in Italia nel ${p.y}, tra cui ${joinL(top, 'it')}.`],
          [`Chi ha più date nel ${p.y}?`, `${p.list.slice(0, 5).map(([n, l]) => `${n} (${l.length} date)`).join(', ')}.`],
        ] : [
          [`Quels artistes sont en tournée en ${p.y} ?`, `${p.list.length} artistes ont au moins deux dates annoncées en ${p.y}, dont ${joinFr(top)}.`],
          [`Qui a le plus de dates en ${p.y} ?`, `${p.list.slice(0, 5).map(([n, l]) => `${n} (${l.length} dates)`).join(', ')}.`],
        ];
        const listLdA = { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: p.list.slice(0, 100).map(([n], i) => ({ '@type': 'ListItem', position: i + 1, url: abs(linkOf(n)), name: n })) };
        const cap = 300;
        const body = `<h1>${it ? `Tour <em>${p.y}</em>: tutti i concerti annunciati in Italia` : `Tournées <em>${p.y}</em>&nbsp;: les artistes en tournée`}</h1>
<p class="lead">${it ? `${p.list.length} artisti con almeno due date in Italia nel ${p.y}: cantanti, band e comici, con le città e la prima data. Lista aggiornata ogni giorno con i nuovi annunci.` : `${p.list.length} artistes avec au moins deux dates annoncées en ${p.y}&nbsp;: chanteurs, groupes et humoristes, avec leurs villes et leur première date. Liste mise à jour chaque jour.`}</p>
${groups.map(([h, l]) => `<section><h2>${esc(h)} ${p.y}</h2><ul class="tips">${l.slice(0, cap).map(row).join('')}</ul>${l.length > cap ? `<p class="muted">${it ? `E altri ${l.length - cap} artisti.` : `Et ${l.length - cap} autres artistes.`}</p>` : ''}</section>`).join('\n')}
<section><h2>${it ? 'Domande frequenti' : 'Questions fréquentes'}</h2>${faqHtml(faq)}</section>
<section><h2>${it ? 'Vedi anche' : 'Voir aussi'}</h2>${chips([...stadiumPages.filter((s) => !!s.it === it && s.y === p.y), ...summerFestPages.filter((s) => !!s.it === it && s.y === p.y)].map((s) => ({ url: s.url, label: esc(s.url.includes('stad') ? (it ? `Concerti negli stadi ${s.y}` : `Concerts dans les stades ${s.y}`) : (it ? `Festival estate ${s.y}` : `Festivals été ${s.y}`)) })).concat(it ? itYearPages.filter((x) => !x.ci && x.y === p.y).map((x) => ({ url: x.url, label: `${esc(UIt.cats[x.c.slug])} ${x.y}` })) : yearPages.filter((x) => !x.ci && x.y === p.y).map((x) => ({ url: x.url, label: `${esc(x.c.name)} ${x.y}` }))))}</section>`;
        if (it) {
          const cr = crumbsL('it', [{ name: `Tour ${p.y}`, url: p.url }]);
          write(p.url, layout({ lang: 'it', pathname: p.url, title: pageTitle(`Tour ${p.y}: tutti i concerti annunciati in Italia`), description: clipText(`Tour ${p.y} in Italia: ${p.list.length} artisti con date annunciate, tra cui ${top.slice(0, 5).join(', ')}. Città, date e biglietti.`, 300), jsonLd: [listLdA, faqLd(faq), cr.ld], body: `${cr.nav}\n${body}` }));
        } else {
          write(p.url, layout({ title: pageTitle(`Tournées ${p.y} : tous les artistes en tournée et leurs dates`), description: clipText(`Tournées ${p.y} : ${p.list.length} artistes en tournée, dont ${top.slice(0, 5).join(', ')}. Villes, dates et billets.`, 300), pathname: p.url, breadcrumbs: [{ name: `Tournées ${p.y}`, url: p.url }], jsonLd: [listLdA, faqLd(faq)], body }));
        }
      }
      // Stades et festivals d'été : liste d'événements.
      const evPage = (p, o) => {
        const it = !!p.it;
        const cityOf = (e) => (it ? cityName({ slug: e.citySlug, name: e.city }, 'it') : e.city);
        const venues = uniq(p.list.map((e) => `${e.venue} (${cityOf(e)})`));
        const faq = it ? [
          [o.qIt, `${p.list.length} date annunciate, tra cui ${p.list.slice(0, 8).map((e) => `${e.title} (${dIt(e)})`).join('; ')}.`],
          [o.wIt, `${joinL(venues.slice(0, 12), 'it')}${venues.length > 12 ? ' e altri' : ''}.`],
        ] : [
          [o.qFr, `${plural(p.list.length, 'date')} annoncée${p.list.length > 1 ? 's' : ''}, dont ${p.list.slice(0, 8).map((e) => `${e.title} (${dFr(e)})`).join(' ; ')}.`],
          [o.wFr, `${joinFr(venues.slice(0, 12))}${venues.length > 12 ? ' et d\'autres' : ''}.`],
        ];
        const body = `<h1>${it ? o.h1It : o.h1Fr}</h1>
<p class="lead">${esc(it ? o.leadIt(p.list.length) : o.leadFr(p.list.length))}</p>
<section><h2>${it ? 'Mese per mese' : 'Mois par mois'}</h2><p>${monthsOf(p.list, it ? 'it' : 'fr')}</p></section>
<section><h2>${it ? 'Tutte le date' : 'Toutes les dates'}</h2>${it ? gridL(p.list, 'it') : grid(p.list, '')}</section>
<section><h2>${it ? 'Domande frequenti' : 'Questions fréquentes'}</h2>${faqHtml(faq)}</section>
<section><h2>${it ? 'Vedi anche' : 'Voir aussi'}</h2>${chips([...tourPages, ...stadiumPages, ...summerFestPages].filter((s) => !!s.it === it && s !== p && s.y === p.y).map((s) => ({ url: s.url, label: esc(s.url.includes('tour') ? (it ? `Tour ${s.y}` : `Tournées ${s.y}`) : s.url.includes('stad') ? (it ? `Concerti negli stadi ${s.y}` : `Concerts dans les stades ${s.y}`) : (it ? `Festival estate ${s.y}` : `Festivals été ${s.y}`)) })))}</section>`;
        if (it) {
          const cr = crumbsL('it', [{ name: o.crIt, url: p.url }]);
          write(p.url, layout({ lang: 'it', pathname: p.url, title: pageTitle(o.titleIt), description: clipText(o.descIt(p.list), 300), jsonLd: [itemList(p.list), faqLd(faq), cr.ld], body: `${cr.nav}\n${body}` }));
        } else {
          write(p.url, layout({ title: pageTitle(o.titleFr), description: clipText(o.descFr(p.list), 300), pathname: p.url, breadcrumbs: [{ name: o.crFr, url: p.url }], jsonLd: [itemList(p.list), faqLd(faq)], body }));
        }
      };
      for (const p of stadiumPages) {
        const y = p.y;
        evPage(p, {
          titleFr: `Concerts dans les stades ${y} : dates et billets`, titleIt: `Concerti negli stadi ${y}: date e biglietti`,
          h1Fr: `Concerts dans les stades <em>${y}</em>`, h1It: `Concerti negli stadi <em>${y}</em>`,
          crFr: `Stades ${y}`, crIt: `Stadi ${y}`,
          leadFr: (n) => `Les grands concerts de ${y} dans les stades et les grands espaces en plein air : ${n} dates déjà annoncées. Les places partent vite : page mise à jour chaque jour.`,
          leadIt: (n) => `I grandi concerti del ${y} negli stadi, negli ippodromi e nei grandi spazi all'aperto: ${n} date già annunciate. I biglietti vanno a ruba: pagina aggiornata ogni giorno.`,
          descFr: (l) => `Concerts dans les stades en ${y} : ${l.length} dates, dont ${l.slice(0, 4).map((e) => e.title.split(' — ')[0]).join(', ')}. Dates, stades et billets.`,
          descIt: (l) => `Concerti negli stadi ${y}: ${l.length} date, tra cui ${l.slice(0, 4).map((e) => e.title.split(' — ')[0]).join(', ')}. Date, stadi e biglietti.`,
          qFr: `Quels concerts dans les stades en ${y} ?`, qIt: `Quali concerti negli stadi nel ${y}?`, wFr: 'Dans quels stades ?', wIt: 'In quali stadi?',
        });
      }
      for (const p of summerFestPages) {
        const y = p.y;
        evPage(p, {
          titleFr: `Festivals été ${y} : programmation, dates et billets`, titleIt: `Festival estate ${y}: programma, date e biglietti`,
          h1Fr: `Festivals de l'été <em>${y}</em>`, h1It: `Festival dell'estate <em>${y}</em>`,
          crFr: `Festivals été ${y}`, crIt: `Festival estate ${y}`,
          leadFr: (n) => `Les festivals de musique de l'été ${y}, de juin à mi-septembre : ${n} dates déjà annoncées. La liste s'allonge au fil des annonces de programmation.`,
          leadIt: (n) => `I festival musicali dell'estate ${y}, da giugno a metà settembre: ${n} date già annunciate. La lista cresce con i nuovi annunci.`,
          descFr: (l) => `Festivals de l'été ${y} : ${l.length} dates, dont ${l.slice(0, 4).map((e) => e.title.split(' — ')[0]).join(', ')}. Programmation, dates, lieux et billets.`,
          descIt: (l) => `Festival estate ${y}: ${l.length} date, tra cui ${l.slice(0, 4).map((e) => e.title.split(' — ')[0]).join(', ')}. Programma, date, luoghi e biglietti.`,
          qFr: `Quels festivals pendant l'été ${y} ?`, qIt: `Quali festival nell'estate ${y}?`, wFr: 'Où ont-ils lieu ?', wIt: 'Dove si svolgono?',
        });
      }
    }
  }

  // ---------- Pages artistes et salles en italien et en anglais ----------
  {
    const AV = {
      it: {
        crumbL: 'Percorso', faqH: 'Domande frequenti', seeH: 'Vedi anche', artists: 'Artisti', venues: 'Luoghi', artist: 'Artista',
        noun: { concerts: 'concerti', spectacles: 'spettacoli', festivals: 'festival', sport: 'partite' }, nounDef: 'date',
        title: (n, kind, yrs) => `${n} ${kind} ${yrs}: date e biglietti`,
        h1: (n, kind) => `${esc(n)}: <em>${kind} e biglietti</em>`,
        desc: (n, cnt, ex, min) => `${n}: ${cnt > 3 ? `${cnt} date, tra cui ` : ''}${ex}.${min ? ` Biglietti da ${min}.` : ''} Luoghi, orari e biglietteria ufficiale.`,
        lead: (n, cnt, cities, nx) => `${cnt} date in programma per ${esc(n)}: ${esc(cities)}. Prossima data: ${nx}.`,
        allH: (n) => `${esc(n)}: tutte le date e i biglietti`, tourH: (n) => `Il tour di ${esc(n)} in breve`, calH: 'Calendario', imgH: 'In immagini',
        tour: (n, cnt, nc, countries, from, to) => `${n} ha ${cnt} date in programma in ${nc} ${nc > 1 ? 'città' : 'città'}${countries ? ` e ${countries}` : ''}${from ? `, ${dalIt(from)} ${alIt(to)}` : ''}.`,
        tourV: (vs, more) => `${vs.length > 1 ? 'Luoghi annunciati' : 'Luogo annunciato'}: ${vs.join(', ')}${more ? ' e altri' : ''}.`,
        busy: (m, k) => `Il mese con più date: ${m} (${k}).`,
        prices: (a, b) => (a === b ? `I biglietti sono annunciati a ${a}.` : `I biglietti vanno da ${a} a ${b} a seconda della città e del settore.`),
        tbcS: (k) => `Per ${k} ${k > 1 ? 'date' : 'data'} il giorno esatto è da confermare sulla biglietteria.`,
        nCountries: (k) => `${k} paesi`, dates: (k) => `${k} ${k > 1 ? 'date' : 'data'}`, evs: (k) => `${k} event${k > 1 ? 'i' : 'o'}`,
        facts: ['Date in programma', 'Città', 'Biglietti', 'Prossima data'], fromP: (p) => `Da ${p}`, tbc: 'Da confermare', tbcSmall: 'da conf.',
        faqA: (n, cnt, list, venues, partners, prices) => [
          [`Quando vedere ${n} dal vivo?`, `${n} ha ${cnt} date in programma: ${list}.`],
          [`Dove si esibisce ${n}?`, `${n} si esibirà presso ${venues}.`],
          ...(partners ? [[`Come comprare i biglietti per ${n}?`, `I biglietti sono in vendita su ${partners}: tocca «Acquista» accanto alla data scelta (link partner, senza costi aggiuntivi).`]] : []),
          ...(prices ? [[`Quanto costano i biglietti per ${n}?`, `${prices}. I prezzi possono cambiare: verificali sulla biglietteria ufficiale.`]] : []),
        ],
        relH: (city) => `Altri artisti in programma${city ? ` a ${esc(city)}` : ' nelle stesse città'}`, allArtists: 'Tutti gli artisti', catIn: (cat, city) => `${esc(cat)} a ${esc(city)}`,
        buy: 'Acquista', box: 'Biglietteria', info: 'Info', soldOut: 'Esaurito', note: '🎟️ Acquista: link partner (TicketOne o Fnac Spectacles). Il prezzo per te non cambia.',
        vEyebrow: 'Luogo', vAbout: (v, city, country, cats, k) => `${v} è un luogo di eventi a ${city} (${country}) che ospita ${cats}. ${k} in programma prossimamente.`,
        vFacts: ['Indirizzo', 'In programma'], map: 'Vedi sulla mappa', nextV: 'Prossimo appuntamento',
        vTitle: (v, yrs, tix) => `${v}: programma ${yrs}${tix ? ' e biglietti' : ''}`,
        vDesc: (v, city, k, cats, nx, min) => `${v} a ${city}: ${k} in programma${cats ? ` (${cats})` : ''}. ${nx ? `Prossimo: ${nx}. ` : ''}${min ? `Biglietti da ${min}. ` : ''}Programma, indirizzo e biglietti.`,
        vProgH: (v) => `Il programma di ${esc(v)} in breve`, vListH: (v) => `${esc(v)}: programma e prossimi eventi`, vImgH: 'In cartellone',
        vText: (v, k, from, to, mix) => `${v} ha ${k} in programma${from ? `, ${dalIt(from)} ${alIt(to)}` : ''}${mix ? `: ${mix}` : ''}.`,
        vHeads: (l) => `In cartellone tra gli altri: ${l}.`, vPrices: (a, b, free) => (a === b ? `Prezzo indicato: ${a}.` : `I prezzi vanno da ${a} a ${b}.`) + (free ? ` ${free} ${free > 1 ? 'eventi sono gratuiti' : 'evento è gratuito'}.` : ''),
        vWk: (l, more) => `Questo weekend: ${l}${more ? ` e altri ${more}` : ''}.`, monthsL: 'Mese per mese',
        vFaq: (v, k, list, addr, min, free) => [
          [`Cosa vedere prossimamente a ${v}?`, `${k} in programma: ${list}.`],
          [`Dove si trova ${v}?`, `${v} si trova ${addr}.`],
          ...(min ? [[`Quanto costano i biglietti a ${v}?`, `I biglietti partono da ${min} a seconda dell'evento. I prezzi esatti sono su ogni scheda e sulla biglietteria.`]] : []),
          ...(free ? [[`Ci sono eventi gratuiti a ${v}?`, `Sì: ${free}.`]] : []),
        ],
        addrAt: (a) => `all'indirizzo ${a}`, otherV: (city) => `Altri luoghi a ${esc(city)}`, allIn: (city) => `Tutti gli eventi a ${esc(city)} →`, allV: 'Tutti i luoghi →',
        idxATitle: 'Artisti in tour: tutte le date e i biglietti', idxAH: 'Artisti <em>in tour</em>',
        idxADesc: (k, ex) => `${k} artisti in tour con date e biglietti: ${ex}…`, idxALead: (k) => `${k} artisti con almeno due date in programma. Scegli un nome per vedere tutte le date, i luoghi e i prezzi.`,
        idxVTitle: 'Luoghi, teatri e locali per concerti: programmi', idxVH: 'Luoghi e <em>locali</em>',
        idxVDesc: (k, c) => `${k} locali per concerti, teatri, palazzetti e stadi in ${c} città, con il programma e i biglietti.`, idxVLead: (k, c) => `${k} luoghi in ${c} città, con il programma dei prossimi eventi.`,
      },
      en: {
        crumbL: 'Breadcrumb', faqH: 'Frequently asked questions', seeH: 'See also', artists: 'Artists', venues: 'Venues', artist: 'Artist',
        noun: { concerts: 'tour', spectacles: 'shows', festivals: 'festivals', sport: 'fixtures' }, nounDef: 'dates',
        title: (n, kind, yrs) => `${n} ${kind} ${yrs}: dates and tickets`,
        h1: (n, kind) => `${esc(n)}: <em>${kind === 'tour' ? 'tour dates' : kind} and tickets</em>`,
        desc: (n, cnt, ex, min) => `${n}: ${cnt > 3 ? `${cnt} dates including ` : ''}${ex}.${min ? ` Tickets from ${min}.` : ''} Venues, times and official box office.`,
        lead: (n, cnt, cities, nx) => `${cnt} upcoming dates for ${esc(n)}: ${esc(cities)}. Next date: ${nx}.`,
        allH: (n) => `${esc(n)}: all dates and tickets`, tourH: (n) => `${esc(n)} on tour at a glance`, calH: 'Calendar', imgH: 'In pictures',
        tour: (n, cnt, nc, countries, from, to) => `${n} has ${cnt} upcoming dates in ${nc} ${nc > 1 ? 'cities' : 'city'}${countries ? ` and ${countries}` : ''}${from ? `, from ${from} to ${to}` : ''}.`,
        tourV: (vs, more) => `${vs.length > 1 ? 'Venues announced' : 'Venue announced'}: ${vs.join(', ')}${more ? ', among others' : ''}.`,
        busy: (m, k) => `Busiest month: ${m} (${k}).`,
        prices: (a, b) => (a === b ? `Tickets are listed at ${a}.` : `Tickets range from ${a} to ${b} depending on the city and seat category.`),
        tbcS: (k) => `For ${k} ${k > 1 ? 'dates' : 'date'}, the exact day is still to be confirmed on the box office.`,
        nCountries: (k) => `${k} countries`, dates: (k) => `${k} date${k > 1 ? 's' : ''}`, evs: (k) => `${k} event${k > 1 ? 's' : ''}`,
        facts: ['Upcoming dates', 'Cities', 'Tickets', 'Next date'], fromP: (p) => `From ${p}`, tbc: 'To be confirmed', tbcSmall: 'TBC',
        faqA: (n, cnt, list, venues, partners, prices) => [
          [`When can I see ${n} live?`, `${n} has ${cnt} upcoming dates: ${list}.`],
          [`Where is ${n} playing?`, `${n} will perform at ${venues}.`],
          ...(partners ? [[`How do I buy tickets for ${n}?`, `Tickets are on sale on ${partners}: tap "Buy" next to the date you want (partner link, no extra cost).`]] : []),
          ...(prices ? [[`How much are tickets for ${n}?`, `${prices}. Prices may change: check them on the official box office.`]] : []),
        ],
        relH: (city) => `Other artists playing${city ? ` in ${esc(city)}` : ' in the same cities'}`, allArtists: 'All artists', catIn: (cat, city) => `${esc(cat)} in ${esc(city)}`,
        buy: 'Buy', box: 'Box office', info: 'Info', soldOut: 'Sold out', note: '🎟️ Buy: partner link (TicketOne or Fnac Spectacles). The price is the same for you.',
        vEyebrow: 'Venue', vAbout: (v, city, country, cats, k) => `${v} is an events venue in ${city} (${country}) hosting ${cats}. ${k} coming up.`,
        vFacts: ['Address', 'Coming up'], map: 'View on the map', nextV: 'Next up',
        vTitle: (v, yrs, tix) => `${v}: ${yrs} programme${tix ? ' and tickets' : ''}`,
        vDesc: (v, city, k, cats, nx, min) => `${v}, ${city}: ${k} coming up${cats ? ` (${cats})` : ''}. ${nx ? `Next: ${nx}. ` : ''}${min ? `Tickets from ${min}. ` : ''}Programme, address and tickets.`,
        vProgH: (v) => `What's on at ${esc(v)}`, vListH: (v) => `${esc(v)}: programme and upcoming events`, vImgH: 'On stage',
        vText: (v, k, from, to, mix) => `${v} has ${k} coming up${from ? `, from ${from} to ${to}` : ''}${mix ? `: ${mix}` : ''}.`,
        vHeads: (l) => `Headliners include ${l}.`, vPrices: (a, b, free) => (a === b ? `Listed price: ${a}.` : `Prices range from ${a} to ${b}.`) + (free ? ` ${free} ${free > 1 ? 'events are' : 'event is'} free.` : ''),
        vWk: (l, more) => `This weekend: ${l}${more ? ` and ${more} more` : ''}.`, monthsL: 'Month by month',
        vFaq: (v, k, list, addr, min, free) => [
          [`What's on at ${v}?`, `${k} coming up: ${list}.`],
          [`Where is ${v}?`, `${v} is located ${addr}.`],
          ...(min ? [[`How much are tickets at ${v}?`, `Tickets start from ${min} depending on the event. Exact prices are on each listing and on the box office.`]] : []),
          ...(free ? [[`Are there free events at ${v}?`, `Yes: ${free}.`]] : []),
        ],
        addrAt: (a) => `at ${a}`, otherV: (city) => `Other venues in ${esc(city)}`, allIn: (city) => `All events in ${esc(city)} →`, allV: 'All venues →',
        idxATitle: 'Artists on tour: all dates and tickets', idxAH: 'Artists <em>on tour</em>',
        idxADesc: (k, ex) => `${k} artists on tour with dates and tickets: ${ex}…`, idxALead: (k) => `${k} artists with at least two upcoming dates. Pick a name to see every date, venue and price.`,
        idxVTitle: 'Concert venues, theatres and arenas: what\'s on', idxVH: 'Venues and <em>theatres</em>',
        idxVDesc: (k, c) => `${k} concert halls, theatres, arenas and stadiums in ${c} cities, with their programme and tickets.`, idxVLead: (k, c) => `${k} venues in ${c} cities, with their upcoming programme.`,
      },
    };
    const byDate = (a, b) => sortKey(a) - sortKey(b);
    const dalIt = (d) => (/^(1|8|11)\s/.test(d) ? `dall'${d}` : `dal ${d}`);
    const alIt = (d) => (/^(1|8|11)\s/.test(d) ? `all'${d}` : `al ${d}`);
    let avN = 0;
    for (const lang of ['it', 'en']) {
      const U = UI[lang];
      const T = AV[lang];
      // /it/ : artistes (dates en Italie seulement) et salles en Italie.
      const intlArtists = artistsOf(lang);
      const intlVenues = venuesOf(lang);
      const intlCities = setOf(lang).cities;
      const itCityCatSet = setOf(lang).cityCatSet;
      const cityL = (e) => cityName({ slug: e.citySlug, name: e.city }, lang);
      const ctryL = (c) => U.countries[c] || c;
      const evU = (e) => U.eventUrl(e.slug);
      const DAYO = { day: 'numeric', month: 'long', year: 'numeric' };
      const dayL = (e) => fmtL(lang, e, e.startDate, e.start, DAYO);
      const eur = (n) => NF(U.tag, { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2, minimumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
      const quote = (t) => (/^\s*[«"“]/.test(t) ? t.trim() : lang === 'it' ? `«${t}»` : `"${t}"`);
      const yearsOf = tourYears;
      const monthsL = (l) => [...l.filter((e) => !e.tbc).reduce((m, e) => {
        const k = e.start.slice(0, 7);
        return m.set(k, { label: fmtL(lang, e, e.startDate, e.start, { month: 'long', year: 'numeric' }), n: ((m.get(k) || {}).n || 0) + 1 });
      }, new Map())].sort((a, b) => a[0].localeCompare(b[0])).map(([, v]) => v);
      const crumbs = (list) => ({
        nav: `<nav class="crumbs" aria-label="${T.crumbL}">${list.map((b, i, a) => (i === a.length - 1 ? `<span>${esc(b.name)}</span>` : `<a href="${b.url}">${esc(b.name)}</a>`)).join(' › ')}</nav>`,
        ld: { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: list.map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: abs(b.url) })) },
      });
      const listLd = (l) => ({ '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: l.slice(0, 100).map((e, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(evU(e)), name: e.title })) });
      const evLd = (e) => { const x = eventLd(e, { context: false }); return x && { ...x, url: abs(evU(e)), inLanguage: lang }; };
      const rowsL = (list, { showVenue = true, showCity = true } = {}) => `<ol class="tix-list">${list.slice(0, 60).map((e) => {
        const buy = fnacUrl(e);
        const vu = showVenue && venL(lang, e);
        const where = [showVenue ? (vu ? `<a href="${vu}">${esc(e.venue)}</a>` : esc(e.venue)) : '', showCity ? esc(cityL(e)) : ''].filter(Boolean).join(' · ');
        const price = priceL(e, lang);
        return `<li class="tix-row">
  ${e.tbc ? `<span class="tix-date"><b>?</b><small>${T.tbcSmall}</small></span>` : `<time class="tix-date" datetime="${esc(e.start)}"><b>${esc(fmtL(lang, e, e.startDate, e.start, { day: 'numeric' }))}</b><small>${esc(fmtL(lang, e, e.startDate, e.start, { month: 'short' }).replace('.', ''))} ${esc(fmtL(lang, e, e.startDate, e.start, { year: 'numeric' }))}</small></time>`}
  <div class="tix-info"><a href="${evU(e)}">${esc(e.title)}</a><small>${esc(whenL(e, lang))}${where ? ` · ${where}` : ''}${price ? ` · <b>${esc(price)}</b>` : ''}${e.soldOut ? ` · <b class="tix-out">${T.soldOut}</b>` : ''}</small></div>
  ${rowHotel(e, lang)}${buy ? `<a class="btn btn-fnac btn-small" href="${esc(buy)}" target="_blank" rel="noopener nofollow sponsored" title="${esc(partnerName(e))}">🎟️ ${T.buy}</a>`
    : e.ticketUrl ? `<a class="btn btn-ghost btn-small" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">${T.box}</a>`
      : `<a class="btn btn-ghost btn-small" href="${evU(e)}">${T.info}</a>`}
</li>`;
      }).join('\n')}</ol>${list.some((e) => fnacUrl(e)) ? `<p class="muted tix-note">${T.note}</p>` : ''}`;

      // Artistes
      for (const [name, raw] of intlArtists) {
        if (lang === 'it' && TEAMS_IT.has(name)) continue; // page squadra dédiée
        const next = [...raw].sort(byDate);
        const url = ART_L[lang](name);
        const dom = Object.entries(next.reduce((m, e) => ({ ...m, [e.category]: (m[e.category] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1])[0][0];
        const kind = T.noun[dom] || T.nounDef;
        const dated = next.filter((e) => !e.tbc);
        const cityList = uniq(next.map(cityL));
        const ctries = uniq(next.map((e) => e.country));
        const priced = next.filter((e) => e.price > 0).map((e) => e.price);
        const min = priced.length ? Math.min(...priced) : 0;
        const venues = uniq(next.map((e) => e.venue));
        const cal = monthsL(next);
        const busiest = cal.length > 1 ? cal.reduce((a, b) => (b.n > a.n ? b : a)) : null;
        const nx = next[0];
        const nxTxt = `<a href="${evU(nx)}">${esc(nx.title)}</a>, ${esc(whenL(nx, lang))}`;
        const placeOf = (e) => `${e.venue} (${cityL(e)})`;
        const tourText = [
          T.tour(name, next.length, cityList.length, ctries.length > 1 ? `${T.nCountries(ctries.length)} (${joinL(ctries.map(ctryL), lang)})` : '', dated.length >= 2 && dayL(dated[0]), dated.length >= 2 && dayL(dated[dated.length - 1])),
          T.tourV(venues.slice(0, 6), venues.length > 6),
          ...(busiest ? [T.busy(busiest.label, T.dates(busiest.n))] : []),
          ...(priced.length ? [T.prices(eur(min), eur(Math.max(...priced)))] : []),
          ...(next.some((e) => e.tbc) ? [T.tbcS(next.filter((e) => e.tbc).length)] : []),
        ];
        const partners = uniq(next.filter((e) => fnacUrl(e)).map((e) => partnerName(e)));
        const pricesTxt = next.filter((e) => e.price > 0).slice(0, 12).map((e) => `${cityL(e)}: ${priceL(e, lang)}`).join('; ');
        const faq = T.faqA(name, next.length, next.slice(0, 15).map((e) => `${whenL(e, lang)}, ${placeOf(e)}`).join('; '), joinL(uniq(next.map(placeOf)).slice(0, 10), lang), partners.length ? joinL(partners, lang) : '', pricesTxt);
        const cr = crumbs([{ name: 'Home', url: U.home }, { name: T.artists, url: ARTS_IDX[lang] }, { name, url }]);
        const rel = [...intlArtists.entries()].filter(([n, l]) => n !== name && l.some((e) => next.some((x) => x.citySlug === e.citySlug && x.category === e.category)))
          .sort((x, y) => y[1].length - x[1].length).slice(0, 12).map(([n]) => n);
        const see = [
          ...uniq(next.filter((e) => itCityCatSet.has(`${e.citySlug}/${dom}`)).map((e) => e.citySlug)).slice(0, 10)
            .map((s) => ({ url: U.cityCatUrl(s, dom), label: T.catIn(U.cats[dom], cityName({ slug: s, name: (next.find((e) => e.citySlug === s) || {}).city }, lang)) })),
          { url: ARTS_IDX[lang], label: T.allArtists },
        ];
        write(url, layout({
          lang, pathname: url,
          title: pageTitle(T.title(name, kind, yearsOf(next))),
          description: clipText(T.desc(name, next.length, next.slice(0, 3).map((e) => `${cityL(e)}${e.tbc ? '' : ` ${fmtL(lang, e, e.startDate, e.start, { day: 'numeric', month: 'long' })}`}`).join(', '), min && eur(min)), 300),
          image: (next.find((e) => e.image) || {}).image,
          jsonLd: [
            { '@context': 'https://schema.org', '@type': globalThis.PERSON_NAMES.has(name) ? 'Person' : 'PerformingGroup', name, url: abs(url), [globalThis.PERSON_NAMES.has(name) ? 'performerIn' : 'event']: next.map(evLd).filter(Boolean) },
            listLd(next), faqLd(faq), cr.ld,
          ],
          body: `${cr.nav}
<p class="eyebrow">${T.artist}</p>
<h1>${T.h1(name, kind)}</h1>
<p class="lead">${T.lead(name, next.length, joinL(cityList.slice(0, 8), lang) + (cityList.length > 8 ? '…' : ''), nxTxt)}</p>
<p class="art-acts">${artistBuy(next, lang, lang === 'it' ? ['Biglietti', 'da', 'link partner', 'date in vendita'] : ['Tickets', 'from', 'partner link', 'dates on sale'])}<a class="btn btn-alert" href="#alerte">🔔 ${ALERT_L[lang].btn}</a></p>
<section id="dates"><h2>${T.allH(name)}</h2>${rowsL(next)}</section>
${alertForm({ lang, artist: name, compact: true, ...ALERT_L[lang].art(name) })}
<section class="prose"><h2>${T.tourH(name)}</h2><p>${tourText.map(esc).join(' ')}</p>${cal.length > 1 ? `<p><strong>${T.calH}:</strong> ${cal.map((m) => `${esc(m.label)} (${T.dates(m.n)})`).join(' · ')}</p>` : ''}</section>
<dl class="facts">
  <div><dt>${T.facts[0]}</dt><dd>${next.length}</dd></div>
  <div><dt>${T.facts[1]}</dt><dd>${esc(cityList.slice(0, 6).join(', '))}${cityList.length > 6 ? '…' : ''}</dd></div>
  ${min ? `<div><dt>${T.facts[2]}</dt><dd>${esc(T.fromP(eur(min)))}</dd></div>` : ''}
  <div><dt>${T.facts[3]}</dt><dd><a href="${evU(nx)}">${esc(nx.tbc ? T.tbc : dayL(nx))}</a><br><small>${esc(nx.venue)}, ${esc(cityL(nx))}</small></dd></div>
</dl>
${next.some((e) => e.image) ? `<section><h2>${T.imgH}</h2>${gridL(next.filter((e) => e.image).slice(0, 6), lang)}</section>` : ''}
<section><h2>${T.faqH}</h2>${faqHtml(faq)}</section>
${rel.length ? `<section><h2>${T.relH(cityList.length === 1 ? cityList[0] : '')}</h2>${chips(rel.map((n) => ({ url: ART_L[lang](n), label: esc(n) })))}</section>` : ''}
<section><h2>${T.seeH}</h2>${chips(see)}</section>`,
        }));
        avN++;
      }
      if (intlArtists.size) {
        const names = [...intlArtists.keys()].sort((a, b) => a.localeCompare(b, lang));
        const top = [...intlArtists.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 8).map(([n]) => n);
        const cr = crumbs([{ name: 'Home', url: U.home }, { name: T.artists, url: ARTS_IDX[lang] }]);
        write(ARTS_IDX[lang], layout({
          lang, pathname: ARTS_IDX[lang], title: pageTitle(T.idxATitle), description: T.idxADesc(names.length, top.join(', ')),
          jsonLd: [cr.ld],
          body: `${cr.nav}
<h1>${T.idxAH}</h1>
<p class="lead">${T.idxALead(names.length)}</p>
${chips(names.map((n) => ({ url: ART_L[lang](n), label: `${esc(n)} <small>${intlArtists.get(n).length}</small>` })))}`,
        }));
      }

      // Salles
      for (const v of intlVenues.values()) {
        const list = [...v.list].sort(byDate);
        const url = VEN_L[lang](v.slug);
        const city = cityName({ slug: v.citySlug, name: v.city }, lang);
        const ci = intlCities.find((x) => x.slug === v.citySlug);
        const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${v.name}, ${v.address}`)}`;
        const mix = Object.entries(list.reduce((m, e) => ({ ...m, [e.category]: (m[e.category] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
        const catsTxt = joinL(mix.slice(0, 3).map(([c]) => U.cats[c].toLowerCase()), lang);
        const dated = list.filter((e) => !e.tbc);
        const nextUp = dated.find((e) => e.startDate >= NOW) || list[0];
        const priced = list.filter((e) => e.price > 0).map((e) => e.price);
        const min = priced.length ? Math.min(...priced) : 0;
        const free = list.filter((e) => e.price === 0);
        const heads = uniq(list.flatMap((e) => performersOf(e))).slice(0, 5);
        const wk = weekendOf(list);
        const cal = monthsL(list);
        const geo = list.find((e) => e.lat);
        const label = v.name.includes(v.city) || v.name.includes(city) ? v.name : `${v.name} ${city}`;
        const about = T.vAbout(v.name, city, ctryL(v.country), catsTxt, T.evs(list.length));
        const vText = [
          T.vText(v.name, T.evs(list.length), dated.length >= 2 && dayL(dated[0]), dated.length >= 2 && dayL(dated[dated.length - 1]), mix.length > 1 ? joinL(mix.map(([c, n]) => `${n} ${U.cats[c].toLowerCase()}`), lang) : ''),
          ...(heads.length ? [T.vHeads(joinL(heads, lang))] : []),
          ...(priced.length ? [T.vPrices(eur(min), eur(Math.max(...priced)), free.length)] : []),
          ...(wk.length ? [T.vWk(joinL(wk.slice(0, 3).map((e) => e.title), lang), wk.length > 3 ? wk.length - 3 : 0)] : []),
        ];
        const vfaq = T.vFaq(v.name, T.evs(list.length), list.slice(0, 5).map((e) => `${quote(e.title)} (${whenL(e, lang)})`).join('; '),
          v.address ? T.addrAt(v.address) : T.addrAt(city), min && eur(min), free.length ? joinL(free.slice(0, 3).map((e) => quote(e.title)), lang) : '');
        const cr = crumbs([{ name: 'Home', url: U.home }, ...(ci ? [{ name: city, url: U.cityUrl(ci.slug) }] : [{ name: T.venues, url: VENS_IDX[lang] }]), { name: v.name, url }]);
        const others = [...intlVenues.values()].filter((o) => o.citySlug === v.citySlug && o.slug !== v.slug).sort((x, y) => y.list.length - x.list.length).slice(0, 12);
        const titleCands = [T.vTitle(label, yearsOf(list), priced.length), T.vTitle(v.name, yearsOf(list), false)].map(pageTitle);
        write(url, layout({
          lang, pathname: url,
          title: titleCands.find((t) => t.length <= 65) || `${clipText(v.name, 52)}: ${lang === 'it' ? 'biglietti' : 'tickets'}`,
          description: clipText(T.vDesc(v.name, city, T.evs(list.length), catsTxt, nextUp && !nextUp.tbc ? `${nextUp.title}, ${dayL(nextUp)}` : '', min && eur(min)), 300),
          image: (list.find((e) => e.image) || {}).image,
          jsonLd: [{
            '@context': 'https://schema.org', '@type': 'EventVenue', name: v.name, url: abs(url), description: about,
            address: { '@type': 'PostalAddress', streetAddress: v.address, addressLocality: v.city, addressCountry: v.countryCode },
            ...(geo && { geo: { '@type': 'GeoCoordinates', latitude: geo.lat, longitude: geo.lon } }),
          }, listLd(list), faqLd(vfaq), cr.ld],
          body: `${cr.nav}
<p class="eyebrow">${T.vEyebrow}</p>
<h1>${esc(v.name)}${v.name.includes(v.city) || v.name.includes(city) ? '' : ` <small>${esc(city)}</small>`}</h1>
<p class="lead">${esc(about)}${nextUp ? ` ${T.nextV}: <a href="${evU(nextUp)}">${esc(nextUp.title)}</a>, ${esc(whenL(nextUp, lang))}.` : ''}</p>
<dl class="facts">
  <div><dt>${T.vFacts[0]}</dt><dd>${esc(v.address || city)}<br><a href="${mapUrl}" target="_blank" rel="noopener nofollow">${T.map}</a></dd></div>
  <div><dt>${T.vFacts[1]}</dt><dd>${esc(T.evs(list.length))}</dd></div>
  ${min ? `<div><dt>${T.facts[2]}</dt><dd>${esc(T.fromP(eur(min)))}</dd></div>` : ''}
</dl>
${lang === 'it' && ACCESS[v.slug] && ACCESS[v.slug].it ? `<p><a class="btn" href="/it/come-arrivare/${v.slug}/">🚇 Come arrivare: trasporti, ritorno dopo il concerto, hotel →</a></p>` : ''}
<section class="prose"><h2>${T.vProgH(v.name)}</h2><p>${vText.map(esc).join(' ')}</p>${cal.length > 1 ? `<p><strong>${T.monthsL}:</strong> ${cal.map((m) => `${esc(m.label)} (${T.dates(m.n)})`).join(' · ')}</p>` : ''}</section>
${lang === 'it' ? itVenueYears.filter((x) => x.slug === v.slug).map((x) => `<p><a href="${x.url}">📅 ${esc(v.name)} ${x.y}: tutte le ${x.list.length} date dell'anno →</a></p>`).join('') : ''}
<section><h2>${T.vListH(v.name)}</h2>${rowsL(list, { showVenue: false, showCity: false })}</section>
${list.filter((e) => e.image).length >= 3 ? `<section><h2>${T.vImgH}</h2>${gridL(list.filter((e) => e.image).slice(0, 6), lang)}</section>` : ''}
<section><h2>${T.faqH}</h2>${faqHtml(vfaq)}</section>
<section><h2>${T.otherV(city)}</h2>${others.length ? chips(others.map((o) => ({ url: VEN_L[lang](o.slug), label: esc(o.name) }))) : ''}
<p>${ci ? `<a href="${U.cityUrl(ci.slug)}">${T.allIn(city)}</a> · ` : ''}<a href="${VENS_IDX[lang]}">${T.allV}</a></p></section>`,
        }));
        avN++;
      }
      if (intlVenues.size) {
        const byCity = cities.map((c) => ({ c, list: [...intlVenues.values()].filter((v) => v.citySlug === c.slug).sort((x, y) => y.list.length - x.list.length) })).filter((x) => x.list.length);
        const cr = crumbs([{ name: 'Home', url: U.home }, { name: T.venues, url: VENS_IDX[lang] }]);
        write(VENS_IDX[lang], layout({
          lang, pathname: VENS_IDX[lang], title: pageTitle(T.idxVTitle), description: T.idxVDesc(intlVenues.size, byCity.length),
          jsonLd: [cr.ld],
          body: `${cr.nav}
<h1>${T.idxVH}</h1>
<p class="lead">${T.idxVLead(intlVenues.size, byCity.length)}</p>
${byCity.map(({ c, list }) => `<section><h2>${intlCities.includes(c) ? `<a class="plain" href="${U.cityUrl(c.slug)}">${esc(cityName(c, lang))}</a>` : esc(cityName(c, lang))}</h2>${chips(list.map((v) => ({ url: VEN_L[lang](v.slug), label: `${esc(v.name)} <small>${v.list.length}</small>` })))}</section>`).join('\n')}`,
        }));
      }
    }
    console.log(`Pages artistes et salles traduites : ${avN}.`);
  }

  // ---------- Anglais : fiches événement, catégories, ville × catégorie, gratuit ----------
  {
    const lang = 'en';
    const U = UI.en;
    const cityEn = (e) => cityName({ slug: e.citySlug, name: e.city }, 'en');
    const countryEn = (c) => U.countries[c] || c;
    const fEn = (e, d, iso, o) => DTF('en-GB', { timeZone: iso.length === 10 ? 'UTC' : e.timezone || 'UTC', ...o }).format(d);
    const longEn = (e) => {
      const day = { day: 'numeric', month: 'long', year: 'numeric' };
      if (e.tbc) return `date to be confirmed (tour until ${fEn(e, new Date(`${e.tourEnd}T12:00:00Z`), e.tourEnd, day)})`;
      if (multiDay(e)) return `from ${fEn(e, e.startDate, e.start, day)} to ${fEn(e, e.endDate, e.end, day)}`;
      const d = fEn(e, e.startDate, e.start, { weekday: 'long', ...day });
      return e.allDay ? d : `${d} at ${fEn(e, e.startDate, e.start, { hour: '2-digit', minute: '2-digit' })}`;
    };
    const priceSentence = (e) => (e.price === 0 ? 'Admission is free.'
      : e.price > 0 ? `Price: ${priceL(e, 'en').toLowerCase()}${e.priceText ? ' (full prices on the official box office)' : ''}.`
        : 'Prices and availability are shown on the official box office.');
    const creditEn = (e) => e.imageCredit
      .replace(/^Photo d'illustration \(([^)]+)\)/, (m, c) => `Illustrative photo (${cityName({ slug: slugify(c), name: c }, 'en')})`)
      .replace(/^Photo du lieu/, 'Photo of the venue').replace(/Photo : /g, 'Photo: ').replace(/, via l'agenda de /, ', from the events calendar of ')
      .replace(/organisateur/g, 'organiser').replace(/voir la page Wikimedia Commons/g, 'see the Wikimedia Commons page')
      .replace(/Droits réservés/g, 'All rights reserved').replace(/^Visuel : /, 'Image: ');
    const DAY_EN = { lundi: 'Monday', mardi: 'Tuesday', mercredi: 'Wednesday', jeudi: 'Thursday', vendredi: 'Friday', samedi: 'Saturday', dimanche: 'Sunday' };
    const MONTH_EN = { janvier: 'January', 'février': 'February', mars: 'March', avril: 'April', mai: 'May', juin: 'June', juillet: 'July', 'août': 'August', septembre: 'September', octobre: 'October', novembre: 'November', 'décembre': 'December' };
    const DAYS_RE = '(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)';
    const scheduleEn = (t) => String(t)
      .replace(/^Certains jours sont sans séance : consultez le calendrier sur la page officielle\.?$/i, 'There are no performances on some days: check the calendar on the official page')
      .replace(/^Dates\s*:\s*/i, 'Dates: ').replace(/^Horaires?\s*:\s*/i, 'Times: ').replace(/^Pas de séance /i, 'No performance ')
      .replace(/(\d{1,2})\s*h\s*(\d{2})/g, '$1:$2').replace(/\b(\d{1,2})\s*h\b/g, '$1:00').replace(/\b1er\b/g, '1')
      .replace(/(^|\s)de (\d{1,2}:\d{2}) à (?=\d)/g, '$1from $2 to ').replace(/(^|\s)à (?=\d)/g, '$1at ').replace(/\btous les jours\b/gi, 'every day')
      .replace(new RegExp(`^Le (?=${DAYS_RE}\\b)`, 'i'), '')
      .replace(new RegExp(`\\bdu ${DAYS_RE} au ${DAYS_RE}\\b`, 'gi'), 'from $1 to $2')
      .replace(new RegExp(`\\ble ${DAYS_RE}\\b`, 'gi'), 'on $1')
      .replace(/\b([Dd])u (?=\d)/g, (m, d) => (d === 'D' ? 'From ' : 'from ')).replace(/ au (?=\d)/g, ' to ')
      .replace(new RegExp(`(^|\\s)([Dd])u (?=${DAYS_RE} \\d)`, 'gi'), (m, sp, d) => `${sp}${d === 'D' ? 'From' : 'from'} `).replace(new RegExp(` au (?=${DAYS_RE} \\d)`, 'gi'), ' to ')
      .replace(/\b([Ll])e (?=\d)/g, (m, l) => (l === 'L' ? 'On ' : 'on ')).replace(/ et (?=on )/g, ' and ')
      .replace(new RegExp(`\\b${DAYS_RE}\\b`, 'gi'), (m) => DAY_EN[m.toLowerCase()])
      .replace(/\b(janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)\b/gi, (m) => MONTH_EN[m.toLowerCase()]);
    const venueEn = (v) => (v === 'Multi-lieux' ? 'Various venues' : v);
    const crumbsEn = (extra) => [{ name: 'Home', url: U.home }, ...extra];
    const enCrumbLd = (extra) => ({
      '@context': 'https://schema.org', '@type': 'BreadcrumbList',
      itemListElement: crumbsEn(extra).map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: b.name, item: abs(b.url) })),
    });
    const crumbNav = (extra) => `<nav class="crumbs" aria-label="Breadcrumb">${crumbsEn(extra).map((b, i, a) => (i === a.length - 1 ? `<span>${esc(b.name)}</span>` : `<a href="${b.url}">${esc(b.name)}</a>`)).join(' › ')}</nav>`;
    const cityCrumb = (e) => {
      const ci = intlCities.find((x) => x.slug === e.citySlug);
      return ci ? [{ name: cityEn(e), url: U.cityUrl(ci.slug) }] : [];
    };

    // Fiches événement
    for (const e of itEvents) {
      if (!EN_PAGE.has(e.slug)) continue; // pas de fiche anglaise (voir EN_CATS)
      const url = U.eventUrl(e.slug);
      const c = catBySlug[e.category];
      const d = details.events[e.title] || {};
      const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${e.venue}, ${e.address}`)}`;
      const perf = performersOf(e);
      const intro = `${U.catOne[e.category]} in ${cityEn(e)} (${countryEn(e.country)}): “${e.title}”, ${longEn(e)}, at ${venueEn(e.venue)}. ${priceSentence(e)}`;
      const partnerFeed = e.source === 'fnac' || e.source === 'ticketone';
      const frText = partnerFeed ? [] : [e.description, ...(d.about ? [].concat(d.about) : []), ...(e.body || [])].filter(Boolean);
      const inCity = itEvents.filter((o) => o !== e && o.citySlug === e.citySlug).slice(0, 4);
      const sameCat = itEvents.filter((o) => o !== e && o.category === e.category && !inCity.includes(o)).slice(0, 4);
      const ci = intlCities.find((x) => x.slug === e.citySlug);
      const facts = [
        ['Category', `<a href="${U.catUrl(e.category)}">${esc(U.cats[e.category])}</a>`],
        ...(perf.length ? [[perf.length > 1 ? 'Artists' : 'Artist', perf.map((n) => (artL('en', n) ? `<a href="${artL('en', n)}">${esc(n)}</a>` : esc(n))).join(', ')]] : []),
        ['Date', `<time datetime="${esc(e.start)}">${esc(longEn(e))}</time>`],
        ['Venue', `${venL('en', e) ? `<a href="${venL('en', e)}">${esc(venueEn(e.venue))}</a>` : esc(venueEn(e.venue))}<br><small>${esc(e.address)}</small><br><a href="${mapUrl}" target="_blank" rel="noopener nofollow">View on the map</a>`],
        ['City', `${ci ? `<a href="${U.cityUrl(ci.slug)}">${esc(cityEn(e))}</a>` : esc(cityEn(e))}, ${esc(countryEn(e.country))}`],
        ['Price', esc(e.price === 0 ? U.free : e.price > 0 ? priceL(e, 'en') : 'Shown on the official box office')],
        ...(e.ticketUrl ? [['Official website', `<a href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">${esc(e.officialHost || new URL(e.ticketUrl).hostname.replace(/^www\./, ''))}</a>`]] : []),
      ];
      const ld = eventLd(e) && { ...eventLd(e), url: abs(url), inLanguage: 'en' };
      write(url, layout({
        lang, pathname: url,
        title: e.tbc ? pageTitle(`${e.title} – ${cityEn(e)}: tickets, ${e.tourEnd.slice(0, 4)} tour`) : ((full) => {
          if (full.length <= 65) return full;
          const tail = ` – ${cityEn(e)}, ${fEn(e, e.startDate, e.start, { day: 'numeric', month: 'long' })}`;
          return `${clipText(coreTitle(e), Math.max(24, 65 - tail.length))}${tail}`;
        })(pageTitle(`${e.title} – ${cityEn(e)}, ${multiDay(e) ? 'until ' : ''}${fEn(e, multiDay(e) ? e.endDate : e.startDate, multiDay(e) ? e.end : e.start, { day: 'numeric', month: 'long', year: 'numeric' })}`)),
        description: `${intro} Tickets, times and address on ${config.name}.`.slice(0, 300),
        image: e.image,
        noindex: SECONDARY.has(url),
        jsonLd: [ld, enCrumbLd([...cityCrumb(e), { name: e.title, url }])].filter(Boolean),
        body: `${crumbNav([...cityCrumb(e), { name: e.title, url }])}
<article class="event">
  <div class="event-banner cat-${e.category}${sqImg(e)}"${sqImg(e) && ` style="--im:url('${esc(e.image)}')"`}>${e.image ? `<img src="${esc(e.image)}" alt="${esc(e.title)}" width="640" height="360" fetchpriority="high">` : `<span class="emoji" aria-hidden="true">${c.emoji}</span>`}</div>
  ${e.imageCredit ? `<p class="credit">${e.imageSource ? `<a href="${esc(e.imageSource)}" target="_blank" rel="noopener nofollow">${esc(creditEn(e))}</a>` : esc(creditEn(e))}</p>` : ''}
  <p class="card-meta"><a href="${U.catUrl(e.category)}">${esc(U.cats[e.category])}</a> · ${ci ? `<a href="${U.cityUrl(ci.slug)}">${esc(cityEn(e))}</a>` : esc(cityEn(e))}</p>
  <h1>${esc(e.title)}</h1>
  ${tixL(e, 'en', venueEn(e.venue))}
  <p class="lead">${esc(intro)}</p>
  ${e.tbc ? `<p class="notice">📅 <strong>Date to be confirmed.</strong> The ${esc(partnerName(e))} catalogue gives the tour period but not the day of the show in ${esc(cityEn(e))}: the exact date and time are on the booking page.</p>` : ''}
  <p class="actions">${fnacUrl(e) && e.past ? `<a class="btn btn-fnac" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">🎟️ Buy tickets <small>${esc(partnerName(e))} · partner link</small></a>` : ''}${e.ticketUrl && e.ticketUrl !== fnacUrl(e) ? `<a class="btn" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">Official tickets &amp; info</a>` : ''}${e.tbc ? '' : `<a class="btn btn-ghost" href="${e.url}agenda.ics" download="${e.slug}.ics">Add to calendar</a>`}</p>
  ${shareBar(e, abs(url), 'en')}
  ${altTix(e, 'en', cityEn(e))}
  ${evAlertL(e, 'en', cityEn(e))}
  ${promoCta(e, 'en')}
  <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
  <section class="prose">
  ${e.schedule ? `<h2>Dates and times</h2>\n  <ul>${e.schedule.map((t) => `<li>${esc(scheduleEn(t))}</li>`).join('')}</ul>` : ''}
  ${frText.length ? `<details open><summary>Organiser's description (in French)</summary><div lang="fr">${frText.map((t) => `<p>${esc(t)}</p>`).join('')}</div></details>` : ''}
  ${aroundHtml(e, 'en', { url: (o) => U.eventUrl(o.slug), city: cityEn, cat: (o) => U.cats[o.category], catHref: (o) => (itCityCatSet.has(`${o.citySlug}/${o.category}`) ? U.cityCatUrl(o.citySlug, o.category) : null) })}
  <p class="muted">Times, prices and conditions may change: always check the official website before you go. <a href="${e.url}" hreflang="fr" lang="fr">Version française</a></p>
  </section>
  ${hotelBlock(e, null, 'en')}
</article>
${inCity.length ? `<section><h2>More events in ${esc(cityEn(e))}</h2>${gridL(inCity, lang)}${ci ? `<p><a href="${U.cityUrl(ci.slug)}">All events in ${esc(cityEn(e))} →</a></p>` : ''}</section>` : ''}
${sameCat.length ? `<section><h2>${esc(U.cats[e.category])}: more dates</h2>${gridL(sameCat, lang)}<p><a href="${U.catUrl(e.category)}">${esc(U.cats[e.category])}: full programme →</a></p></section>` : ''}`,
      }));
    }

    // Catégories
    const catText = {
      concerts: 'Pop, rock, rap, jazz and classical music concerts',
      sport: 'Matches, races and major sporting events',
      cinema: 'Screenings, film seasons and open-air cinema',
      spectacles: 'Theatre, dance, circus, comedy and family shows',
      festivals: 'Music and culture festivals and street parties',
      expositions: 'Art, photography, history and science exhibitions',
      soirees: 'Nights out, clubs and parties',
      gastronomie: 'Markets, tastings and food events',
      conferences: 'Talks, lectures, readings and debates',
    };
    for (const c of itCats) {
      const list = itEvents.filter((e) => e.category === c.slug);
      const name = U.cats[c.slug];
      const url = U.catUrl(c.slug);
      const inCities = intlCities.filter((ci) => itCityCats.some((x) => x.ci === ci && x.c === c));
      write(url, layout({
        lang, pathname: url,
        title: pageTitle(`${name}: what's on and upcoming dates (${monthYear('en')})`),
        description: `${catText[c.slug]}: ${list.length} upcoming events in ${uniq(list.map((e) => e.citySlug)).length} cities, with dates, venues, prices and official tickets.`,
        jsonLd: [itemList(list), enCrumbLd([{ name, url }])],
        body: `${crumbNav([{ name, url }])}
<h1>${c.emoji} ${esc(name)}</h1>
<p class="lead">${esc(catText[c.slug])}: ${list.length} upcoming events, updated every day.</p>
${gridL(list.slice(0, 60), lang)}
${inCities.length ? `<section><h2>${esc(name)} by city</h2>${chips(inCities.map((ci) => ({ url: U.cityCatUrl(ci.slug, c.slug), label: `${esc(name)} in ${esc(cityName(ci, 'en'))}` })))}</section>` : ''}
<section><h2>Other categories</h2>${chips(itCats.filter((x) => x !== c).map((x) => ({ url: U.catUrl(x.slug), label: `${x.emoji} ${esc(U.cats[x.slug])}` })))}</section>`,
      }));
    }

    // Ville × catégorie
    for (const { ci, c } of itCityCats) {
      const list = itEvents.filter((e) => e.citySlug === ci.slug && e.category === c.slug);
      const name = U.cats[c.slug];
      const city = cityName(ci, 'en');
      const url = U.cityCatUrl(ci.slug, c.slug);
      write(url, layout({
        lang, pathname: url,
        title: pageTitle(`${name} in ${city}: upcoming dates`), noindex: list.length < 3,
        description: `${name} in ${city}: ${list.length} upcoming events (${list.slice(0, 3).map((e) => e.title).join(', ')}). Dates, venues, prices and official tickets.`.slice(0, 300),
        jsonLd: [itemList(list), enCrumbLd([{ name: city, url: U.cityUrl(ci.slug) }, { name, url }])],
        body: `${crumbNav([{ name: city, url: U.cityUrl(ci.slug) }, { name, url }])}
<h1>${esc(name)} in ${esc(city)}</h1>
<p class="lead">${list.length} upcoming events in ${esc(city)}. Next up: <a href="${U.eventUrl(list[0].slug)}">${esc(list[0].title)}</a>, ${esc(longEn(list[0]))}.</p>
${gridL(list, lang)}
<section><h2>More in ${esc(city)}</h2>${chips([{ url: U.cityUrl(ci.slug), label: `All events in ${esc(city)}` }, ...itCityCats.filter((x) => x.ci === ci && x.c !== c).map((x) => ({ url: U.cityCatUrl(ci.slug, x.c.slug), label: `${x.c.emoji} ${esc(U.cats[x.c.slug])}` }))])}</section>`,
      }));
    }

    // Sorties gratuites
    if (itFree.length >= 3) {
      write(U.freeUrl, layout({
        lang, pathname: U.freeUrl,
        title: pageTitle(`Free events: free things to do (${monthYear('en')})`),
        description: `${itFree.length} upcoming free events: exhibitions, concerts, shows and talks with free admission, with dates and venues.`,
        jsonLd: [itemList(itFree), enCrumbLd([{ name: 'Free events', url: U.freeUrl }])],
        body: `${crumbNav([{ name: 'Free events', url: U.freeUrl }])}
<h1>Free <em>events</em></h1>
<p class="lead">${itFree.length} free events in ${uniq(itFree.map((e) => e.citySlug)).length} cities. Some require booking: check the event page.</p>
${gridL(itFree.slice(0, 60), lang)}`,
      }));
    }
  }

  // ---------- Alertes e-mail en italien et en anglais : pages d'inscription et de retour, données du jeudi ----------
  const ALP = {
    it: { name: 'Avvisi e-mail', title: 'Avvisi e-mail: il programma del weekend nella tua città', h1: 'Avvisi <em>e-mail</em>',
      desc: 'Ogni giovedì le migliori uscite del weekend nella tua città e le nuove date dei tuoi artisti. Gratis, disiscrizione con un clic.',
      lead: 'Ogni giovedì le migliori uscite del weekend nella tua città. E un\'e-mail appena un artista che segui annuncia una nuova data (pulsante «Avvisami» in ogni pagina artista).',
      boxH: '📬 Il programma del weekend', cityAria: 'La tua città', more: 'Cosa fare questo weekend?',
      thanks: ['grazie', 'Quasi fatto!', 'Ti abbiamo appena inviato un\'e-mail: tocca il link che contiene per confermare l\'iscrizione. Controlla anche la cartella spam.'],
      ok: ['confermato', 'Iscrizione confermata!', 'La tua iscrizione è attiva. Programma del weekend: ogni giovedì. Nuove date dei tuoi artisti: appena appaiono.'],
      bye: ['disiscritto', 'Disiscrizione completata', 'Il tuo indirizzo è stato cancellato: non riceverai più e-mail da noi.'] },
    en: { name: 'E-mail alerts', title: 'E-mail alerts: the weekend programme in your city', h1: 'E-mail <em>alerts</em>',
      desc: 'Every Thursday, the best things to do this weekend in your city, plus new dates from the artists you follow. Free, one-click unsubscribe.',
      lead: 'Every Thursday, the best things to do this weekend in your city. And an e-mail as soon as an artist you follow announces a new date (“Alert me” button on every artist page).',
      boxH: '📬 The weekend programme', cityAria: 'Your city', more: 'What\'s on this weekend?',
      thanks: ['thanks', 'Almost done!', 'We have just sent you an e-mail: tap the link inside to confirm your subscription. Check your spam folder too.'],
      ok: ['confirmed', 'Subscription confirmed!', 'Your subscription is active. Weekend programme: every Thursday. New dates from your artists: as soon as they appear.'],
      bye: ['unsubscribed', 'You are unsubscribed', 'Your address has been deleted: you will no longer receive e-mails from us.'] },
  };
  for (const lang of LANGS) {
    const U = UI[lang];
    const A = ALP[lang];
    const base = ALERT_URLS[lang];
    const list = lang === 'it' ? alertCities.filter(ciIT) : alertCities;
    if (!list.length) continue;
    const opts = list.map((ci) => ({ slug: ci.slug, name: cityName(ci, lang) })).sort((a, b) => a.name.localeCompare(b.name, U.tag));
    const cr = { nav: `<nav class="crumbs" aria-label="${lang === 'it' ? 'Percorso' : 'Breadcrumb'}"><a href="${U.home}">Home</a> › <span>${A.name}</span></nav>`,
      ld: { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: abs(U.home) }, { '@type': 'ListItem', position: 2, name: A.name, item: abs(base) }] } };
    write(base, layout({
      lang, pathname: base, title: pageTitle(A.title), description: A.desc, jsonLd: [cr.ld],
      body: `${cr.nav}
<h1>${A.h1}</h1>
<p class="lead">${esc(A.lead)}</p>
<section class="alert-box">
  <h2>${A.boxH}</h2>
  <form class="alert-form" method="POST" action="/api/alerte">
    ${alertFields(lang)}
    <select name="ville" required aria-label="${A.cityAria}">${opts.map((o) => `<option value="${o.slug}">${esc(o.name)}</option>`).join('')}</select>
    <input type="email" name="email" required placeholder="${ALERT_T[lang].ph}" autocomplete="email" aria-label="${ALERT_T[lang].ph}">
    <button class="btn" type="submit">${ALERT_T[lang].join}</button>
  </form>
  <p class="alert-legal">${ALERT_T[lang].legal}</p>
</section>
${ticketAlertHtml(TA_LISTS[lang] || [], lang, true)}`,
    }));
    for (const [slug, h1, lead] of [A.thanks, A.ok, A.bye]) {
      const url = `${base}${slug}/`;
      write(url, layout({ lang, pathname: url, noindex: true, title: `${h1} | ${config.name}`, description: lead,
        body: `<h1>${h1}</h1><p class="lead">${esc(lead)}</p><p><a class="btn" href="${U.home}">Home</a> <a class="btn btn-ghost" href="${U.weekendUrl}">${A.more}</a></p>` }), { index: false });
    }
    // Données du jeudi dans la langue de l'abonné : « u » reste l'adresse française (identifiant des dates déjà envoyées), « h » est le lien à ouvrir.
    const inIT = new Set(IT_SET.events);
    const inEN = new Set(EN_SET.events);
    const href = (e) => (lang === 'it' && inIT.has(e) ? UI.it.eventUrl(e.slug) : inEN.has(e) ? UI.en.eventUrl(e.slug) : e.url);
    const nlL = { cities: {}, artists: {} };
    for (const [slug, picked] of NL_PICK.cities) {
      const ci = alertCities.find((x) => x.slug === slug);
      const hasPage = setOf(lang).cities.includes(ci);
      nlL.cities[slug] = { name: cityName(ci, lang),
        url: lang === 'it' && itDayCities.includes(ci) ? IT_WKND(ci) : hasPage ? U.cityUrl(slug) : `/ville/${slug}/`,
        events: picked.map((e) => ({ t: e.title, u: e.url, h: href(e), d: whenL(e, lang), v: e.venue, p: priceL(e, lang) })) };
    }
    for (const [name, next] of NL_PICK.artists) {
      nlL.artists[slugify(name)] = { name, events: next.map((e) => ({ u: e.url, h: href(e), t: e.title, d: whenL(e, lang), c: cityName({ slug: e.citySlug, name: e.city }, lang) })) };
    }
    addShort(nlL.artists);
    fs.writeFileSync(path.join(DIST, `assets/newsletter-${lang}.json`), JSON.stringify(nlL));
  }
}

// Carte interactive des événements géolocalisés (Leaflet, fonds OpenStreetMap).
const mapped = upcoming.filter((e) => e.lat && e.lon && !e.demo);
const mapCities = [...new Map(mapped.map((e) => [e.citySlug, e.city])).entries()]
  .map(([slug, name]) => ({ slug, name, n: mapped.filter((e) => e.citySlug === slug).length })).sort((a, b) => b.n - a.n);
if (mapped.length) {
  fs.writeFileSync(path.join(DIST, 'assets/map.json'), JSON.stringify(mapped.map((e) => ({
    t: e.title, u: e.url, k: e.category, e: catBySlug[e.category].emoji, d: when(e), v: e.venue, c: e.citySlug,
    a: Math.round(e.lat * 1e5) / 1e5, o: Math.round(e.lon * 1e5) / 1e5, f: e.price === 0 ? 1 : 0, n: e.until,
  }))));
  const mapCats = config.categories.filter((c) => mapped.some((e) => e.category === c.slug));
  write('/carte/', layout({
    title: pageTitle('Carte interactive des sorties et événements'),
    description: `Carte interactive de ${mapped.length} sorties à venir à ${joinFr(mapCities.map((c) => c.name))} : concerts, expositions, spectacles, festivals… Trouvez ce qui se passe près de chez vous.`,
    pathname: '/carte/',
    breadcrumbs: [{ name: 'Carte des sorties', url: '/carte/' }],
    head: '<link rel="stylesheet" href="/assets/vendor/leaflet/leaflet.css">',
    body: `<p class="eyebrow">Autour de vous</p>
<h1>La carte des <em>sorties</em></h1>
<p class="lead">${mapped.length} événements à venir placés sur la carte. Touchez un point pour voir la date, le lieu et ouvrir la fiche.</p>
<div class="map-tools">
  <label class="map-city"><span>📍 Ville</span><select data-city-select aria-label="Ville">${cityGroups(mapCities.map((c) => ({ ...c, country: (cities.find((x) => x.slug === c.slug) || {}).country || '' }))).map((g) => `<optgroup label="${esc(`${g.flag} ${g.country}`)}">${g.cities.map((c) => `<option value="${c.slug}">${esc(c.name)} (${c.n})</option>`).join('')}</optgroup>`).join('')}</select></label>
  <div class="map-cats" role="group" aria-label="Catégories">${mapCats.map((c) => `<button type="button" class="map-chip on" data-cat="${c.slug}" aria-pressed="true">${c.emoji} ${esc(c.name)}</button>`).join('')}<button type="button" class="map-chip" data-free aria-pressed="false">Gratuit seulement</button></div>
</div>
<div id="map" class="map" data-cities='${esc(JSON.stringify(Object.fromEntries(mapCities.map((c) => [c.slug, 1]))))}'><noscript><p>La carte a besoin de JavaScript. <a href="/agenda/">Voir l'agenda</a>.</p></noscript></div>
<p class="muted map-note">Fonds de carte © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs OpenStreetMap</a>. Positions fournies par les organisateurs et les portails de données ouvertes.</p>
<section>
  <h2>Les sorties par ville</h2>
  <div class="cgroups">${cityGroups(mapCities.map((c) => ({ ...c, country: (cities.find((x) => x.slug === c.slug) || {}).country || '' }))).map((g) => `<details class="cgroup" data-cc="${countryCodeOf[g.country] || ''}"><summary><span class="cg-flag" aria-hidden="true">${g.flag}</span> ${esc(g.country)} <small>${plural(g.cities.length, 'ville')} · ${plural(g.n, 'sortie')}</small></summary>
  ${chips(g.cities.map((c) => ({ url: `/ville/${c.slug}/`, label: `${esc(c.name)} <small>${c.n}</small>` })))}</details>`).join('\n')}</div>
</section>
<script src="/assets/vendor/leaflet/leaflet.js" defer></script>
<script src="/assets/map.js" defer></script>`,
  }));
}

// Recherche : résultats complets, calculés dans le navigateur à partir de l'index (non indexée par Google).
write('/recherche/', layout({
  title: `Rechercher une sortie | ${config.name}`,
  description: `Cherchez parmi les ${upcoming.length} événements de l'agenda : artiste, ville, salle, date ou sorties gratuites.`,
  pathname: '/recherche/',
  noindex: true,
  breadcrumbs: [{ name: 'Recherche', url: '/recherche/' }],
  body: `<h1>Rechercher une sortie</h1>
<form class="search search-page" role="search" action="/recherche/" method="get" id="rs-form">
  <label class="sr" for="rs-q">Rechercher</label>
  <div class="search-main"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input id="rs-q" name="q" type="search" placeholder="Ex. : concert gratuit à Paris ce week-end" autocomplete="off"></div>
  <label class="sr" for="rs-city">Ville</label>
  <select id="rs-city" name="ville"><option value="">Toutes les villes</option>${cities.filter((c) => upcoming.some((e) => e.citySlug === c.slug && !e.demo)).sort((a, b) => a.name.localeCompare(b.name, 'fr')).map((c) => `<option value="${c.slug}">${esc(c.name)}</option>`).join('')}</select>
  <label class="sr" for="rs-cat">Catégorie</label>
  <select id="rs-cat" name="cat"><option value="">Toutes les catégories</option>${config.categories.map((c) => `<option value="${c.slug}">${esc(c.name)}</option>`).join('')}</select>
</form>
<div class="rs-when" role="group" aria-label="Quand">
  <button type="button" data-when="" aria-pressed="true">Toutes les dates</button>
  <button type="button" data-when="today" aria-pressed="false">Aujourd'hui</button>
  <button type="button" data-when="tomorrow" aria-pressed="false">Demain</button>
  <button type="button" data-when="weekend" aria-pressed="false">Ce week-end</button>
  <button type="button" data-when="week" aria-pressed="false">7 jours</button>
  <button type="button" data-when="month" aria-pressed="false">30 jours</button>
  <button type="button" data-free aria-pressed="false">🎁 Gratuit</button>
</div>
<div class="rs-bar"><p id="rs-count" aria-live="polite">Chargement…</p><label>Trier <select id="rs-sort"><option value="">Pertinence</option><option value="date">Date</option></select></label></div>
<div class="rs-pages" id="rs-pages"></div>
<div class="grid" id="rs-grid"></div>
<p class="center"><button type="button" class="btn btn-ghost" id="rs-more" hidden>Afficher plus de résultats</button></p>
<div class="empty" id="rs-empty" hidden><p>Aucun événement ne correspond.</p><p>Essayez sans filtre de date, avec une autre orthographe, ou parcourez <a href="/ce-week-end/">les sorties du week-end</a> et <a href="/agenda/">l'agenda complet</a>.</p></div>
<noscript><p>La recherche a besoin de JavaScript. Parcourez <a href="/agenda/">l'agenda par mois</a> ou <a href="/ce-week-end/">les sorties du week-end</a>.</p></noscript>`,
}), { index: false });

// Explorer : page d'entrée de la découverte (recherche avancée, dates, budget, carte, villes, catégories, artistes et lieux).
const nCat = (slug) => upcoming.filter((e) => e.category === slug && !e.demo && !e.tbc).length;
write('/explorer/', layout({
  title: pageTitle('Explorer les sorties : recherche avancée, carte et idées'),
  description: `Trouvez une sortie parmi ${upcoming.length} événements dans ${homeCities.length} villes : recherche par ville, catégorie, date et prix, carte, sorties gratuites, en famille et idées du week-end.`,
  pathname: '/explorer/',
  breadcrumbs: [{ name: 'Explorer', url: '/explorer/' }],
  body: `<h1>Explorer les sorties</h1>
<p class="lead">Concerts, matchs, spectacles, expos et festivals&nbsp;: ${upcoming.length} événements à venir dans ${homeCities.length} villes. Cherchez précisément, ou laissez-vous guider par la date, le budget ou la carte.</p>
<section class="xp-search">
  <h2>🔎 Recherche avancée</h2>
  <form class="xp-form" action="/recherche/" method="get" role="search">
    <label class="xp-q"><span>Quoi&nbsp;?</span><input type="search" name="q" placeholder="Artiste, spectacle, salle…" autocomplete="off"></label>
    <label><span>Où&nbsp;?</span><select name="ville"><option value="">Toutes les villes</option>${[...homeCities].sort((a, b) => a.name.localeCompare(b.name, 'fr')).map((c) => `<option value="${c.slug}">${esc(c.name)} (${c.n})</option>`).join('')}</select></label>
    <label><span>Quel genre&nbsp;?</span><select name="cat"><option value="">Toutes les catégories</option>${config.categories.filter((c) => nCat(c.slug)).map((c) => `<option value="${c.slug}">${c.emoji} ${esc(c.name)}</option>`).join('')}</select></label>
    <label><span>Quand&nbsp;?</span><select name="quand"><option value="">Toutes les dates</option><option value="today">Aujourd'hui</option><option value="tomorrow">Demain</option><option value="weekend">Ce week-end</option><option value="week">Les 7 prochains jours</option><option value="month">Les 30 prochains jours</option></select></label>
    <label class="xp-check"><input type="checkbox" name="gratuit" value="1"> <span>🎁 Gratuit seulement</span></label>
    <button class="btn" type="submit">Voir les sorties</button>
  </form>
</section>
<section>
  <h2>📅 Quand sortir&nbsp;?</h2>
  ${chips([{ url: '/ce-soir/', label: '🌙 Ce soir' }, { url: '/demain/', label: '☀️ Demain' }, { url: '/ce-week-end/', label: '📅 Ce week-end' }, { url: '/agenda/', label: '🗓️ Agenda par mois' }].filter((x) => pages.includes(x.url)))}
</section>
<section>
  <h2>💶 Selon votre budget et vos envies</h2>
  ${chips([{ url: '/gratuit/', label: '🎁 Sorties gratuites' }, { url: '/petits-prix/', label: `💶 ${CHEAP_MAX} € ou moins` }, { url: '/en-famille/', label: '👨‍👩‍👧 En famille' }].filter((x) => pages.includes(x.url)))}
  <p><a class="btn btn-ghost" href="/ce-week-end/" data-surprise>🎲 Surprenez-moi</a></p>
</section>
<section class="xp-map">
  <h2>🗺️ Autour de vous, sur la carte</h2>
  <p>Toutes les sorties à venir placées sur la carte&nbsp;: zoomez sur votre quartier ou sur la ville où vous partez.</p>
  <p><a class="btn" href="/carte/">Ouvrir la carte</a></p>
</section>
<section>
  <h2>📍 Par ville</h2>
  ${chips([...homeCities.slice(0, 18).map((c) => ({ url: `/ville/${c.slug}/`, label: `${esc(c.name)} <small>${c.n}</small>` })), { url: '/villes/', label: `Toutes les villes, tous pays (${homeCities.length}) →` }])}
</section>
<section>
  <h2>🎭 Par catégorie</h2>
  ${chips([...config.categories.filter((c) => nCat(c.slug)).map((c) => ({ url: `/${c.slug}/`, label: `${c.emoji} ${esc(c.name)} <small>${nCat(c.slug)}</small>` })), { url: '/categories/', label: 'Toutes les catégories →' }])}
</section>
<section>
  <h2>🎤 Artistes, salles et festivals</h2>
  ${chips([{ url: '/artistes/', label: '🎤 Artistes et tournées' }, { url: '/lieux/', label: '🏟️ Salles, stades et lieux' }, { url: '/festival/', label: '🎪 Fiches des festivals' }, { url: '/festivals/', label: '📅 Agenda des festivals' }].filter((x) => pages.includes(x.url)))}
</section>
${guides.length ? `<section>
  <h2>📖 Guides et idées de sorties</h2>
  ${chips([{ url: '/guides/', label: '📖 Tous les guides' }, ...guides.slice(0, 6).map((g) => ({ url: g.url, label: esc(g.name) }))])}
</section>` : ''}`,
}));

// Catégories : toutes les rubriques, avec le nombre de dates et les villes les plus fournies.
write('/categories/', layout({
  title: pageTitle('Catégories : concerts, sport, spectacles, expos, festivals…'),
  description: `Toutes les catégories de sorties sur ${config.name} : ${config.categories.map((c) => c.name.toLowerCase()).join(', ')}. Dates, lieux et billets officiels.`,
  pathname: '/categories/',
  breadcrumbs: [{ name: 'Catégories', url: '/categories/' }],
  body: `<h1>Toutes les catégories</h1>
<p class="lead">Choisissez une envie&nbsp;: chaque catégorie réunit les prochaines dates, ville par ville et mois par mois.</p>
<div class="cat-hub">${config.categories.map((c) => {
    const list = upcoming.filter((e) => e.category === c.slug && !e.demo && !e.tbc);
    const top = homeCities.map((ci) => [ci, list.filter((e) => e.citySlug === ci.slug).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, 4);
    return `<section class="cat-card">
  <h2><a href="/${c.slug}/"><span aria-hidden="true">${c.emoji}</span> ${esc(c.name)}</a></h2>
  <p>${esc(c.intro)}</p>
  <p class="muted">${list.length ? `${list.length} date${list.length > 1 ? 's' : ''} à venir` : 'Pas de date à venir pour le moment'}</p>
  ${top.length ? `<ul class="chips">${top.map(([ci, n]) => `<li><a href="/ville/${ci.slug}/${c.slug}/">${esc(ci.name)} <small>${n}</small></a></li>`).join('')}</ul>` : ''}
</section>`;
  }).join('\n')}</div>`,
}));

// Favoris : page affichée dans le navigateur à partir des favoris enregistrés.
write('/favoris/', layout({
  title: `Mon calendrier | ${config.name}`,
  description: 'Les événements que vous avez gardés, dans un calendrier, avec un rappel par e-mail la veille.',
  pathname: '/favoris/',
  noindex: true,
  breadcrumbs: [{ name: 'Mon calendrier', url: '/favoris/' }],
  body: `<h1>Mon calendrier</h1>
<p class="lead">Touchez le cœur d'un événement pour l'ajouter ici. Vos événements restent dans ce navigateur, sans compte ni inscription.</p>
<p class="notice" id="rem-msg" hidden></p>
<div class="cal-bar" id="cal-bar" hidden>
  <div class="cal-tabs" role="group" aria-label="Affichage"><button type="button" data-view="cal" aria-pressed="true">🗓️ Calendrier</button><button type="button" data-view="list" aria-pressed="false">☰ Liste</button></div>
  <button type="button" class="btn btn-ghost btn-small" id="cal-ics">📥 Tout ajouter à mon agenda</button>
</div>
<div id="cal"></div>
<div class="grid" id="fav-grid" hidden></div>
<p class="empty" id="fav-empty" hidden>Aucun événement gardé pour le moment. <a href="/ce-week-end/">Voir les sorties de ce week-end</a> ou <a href="/explorer/">explorer l'agenda</a>.</p>
<section class="rem-box" id="rappel" hidden>
  <h2>📧 Un rappel la veille</h2>
  <p>Recevez un e-mail la veille de chaque événement de votre calendrier, avec le lieu et le lien. Un seul e-mail de confirmation, puis seulement les rappels&nbsp;; désinscription en un clic.</p>
  <form class="alert-form" action="/api/rappel" method="post" id="rem-form">
    <label class="sr" for="rem-email">Votre e-mail</label>
    <input id="rem-email" type="email" name="email" required placeholder="votre@email.fr" autocomplete="email">
    <input type="hidden" name="items" id="rem-items">
    <p hidden><label>Ne pas remplir <input name="site-web" tabindex="-1" autocomplete="off"></label></p>
    <button class="btn" type="submit">Me rappeler la veille</button>
  </form>
  <p class="muted">Votre adresse sert uniquement à ces rappels. Voir la <a href="/confidentialite/">confidentialité</a>.</p>
</section>`,
}), { index: false });

// Index de recherche (fenêtre « Rechercher », recherche de l'accueil, page /recherche/ et « Surprenez-moi »).
// ev : événements à venir ; pg : pages utiles (villes, catégories, artistes, guides…) proposées en raccourci.
{
  const has = (u) => pages.includes(u);
  const pg = [];
  const add = (t, u, e, sub, x = '', w = 0, y = '') => { if (has(u)) pg.push({ t, u, e, s: sub, x, w, ...(y && { y }) }); };
  const nCity = (slug) => upcoming.filter((e) => e.citySlug === slug && !e.demo).length;
  add('Ce week-end', '/ce-week-end/', '📅', 'Toutes les sorties du week-end', 'weekend we samedi dimanche', 5);
  add('Sorties gratuites', '/gratuit/', '🎁', 'Événements gratuits', 'gratuit free', 5);
  add('Sorties en famille', '/en-famille/', '👨‍👩‍👧', 'Avec des enfants', 'famille enfants enfant kids jeune public', 4);
  add('Sorties pas chères', '/petits-prix/', '💶', `${CHEAP_MAX} € ou moins`, 'pas cher petit prix budget', 4);
  for (const c of config.categories) add(FREE_CAT[c.slug], `/gratuit/${c.slug}/`, c.emoji, 'Gratuit', `gratuit free ${c.slug}`, 2);
  add('Carte des sorties', '/carte/', '🗺️', 'Autour de vous, sur la carte', 'carte map plan autour', 2);
  add('Que faire ce soir', '/ce-soir/', '🌙', 'Les sorties de ce soir', 'ce soir aujourd hui tonight', 4);
  add('Que faire demain', '/demain/', '📅', 'Les sorties de demain', 'demain tomorrow', 3);
  add('Salles et lieux', '/lieux/', '🏛️', 'Salles, théâtres et lieux par ville', 'salle salles lieu lieux theatre stade musee', 2);
  for (const c of config.categories) add(c.name, `/${c.slug}/`, c.emoji, 'Catégorie', c.slug, 3);
  for (const ci of cities) {
    const n = nCity(ci.slug);
    if (!n) continue;
    add(`Que faire à ${ci.name}`, `/ville/${ci.slug}/`, '📍', `${n} événement${n > 1 ? 's' : ''} · ${ci.country}`, `${ci.name} ${ci.country}`, 4 + Math.min(3, n / 100), ci.slug);
    add(`${ci.name} ce week-end`, `/ville/${ci.slug}/ce-week-end/`, '📅', 'Sorties du week-end', `${ci.name} weekend we`, 3, ci.slug);
    add(`Sorties gratuites à ${ci.name}`, `/ville/${ci.slug}/gratuit/`, '🎁', 'Événements gratuits', `${ci.name} gratuit free`, 3, ci.slug);
    add(`${ci.name} avec des enfants`, `/ville/${ci.slug}/en-famille/`, '👨‍👩‍👧', 'Sorties en famille', `${ci.name} famille enfants enfant kids`, 3, ci.slug);
    add(`Sorties pas chères à ${ci.name}`, `/ville/${ci.slug}/petits-prix/`, '💶', `${CHEAP_MAX} € ou moins`, `${ci.name} pas cher petit prix`, 2, ci.slug);
    for (const c of config.categories) add(`${FREE_CAT[c.slug]} à ${ci.name}`, `/ville/${ci.slug}/gratuit/${c.slug}/`, c.emoji, 'Gratuit', `${ci.name} gratuit ${c.slug}`, 2, ci.slug);
    for (const c of config.categories) add(`${c.name} à ${ci.name}`, `/ville/${ci.slug}/${c.slug}/`, c.emoji, ci.name, `${ci.name} ${c.slug}`, 2, ci.slug);
    add(`${ci.name} ce soir`, `/ville/${ci.slug}/ce-soir/`, '🌙', 'Sorties de ce soir', `${ci.name} ce soir aujourd hui`, 3, ci.slug);
    add(`${ci.name} demain`, `/ville/${ci.slug}/demain/`, '📅', 'Sorties de demain', `${ci.name} demain`, 2, ci.slug);
    TONIGHT_CATS.filter((c) => tonightCat(ci, c)).forEach((c) => add(`${catBySlug[c].name} ce soir à ${ci.name}`, tonightCatUrl(ci, c), '🌙', `${catBySlug[c].name} du jour`, `${ci.name} ${c} ce soir aujourd hui`, 2, ci.slug));
  }
  for (const v of venuePages.values()) {
    if (v.list.length) add(v.name, `/lieu/${v.slug}/`, '🏛️', `Lieu · ${v.city} · ${v.list.length} événement${v.list.length > 1 ? 's' : ''}`, `salle lieu ${v.city}`, 3);
  }
  for (const [name, list] of artists) {
    const next = list.filter((e) => !e.past);
    if (next.length) add(name, artistUrl(name), '🎤', `Artiste · ${next.length} date${next.length > 1 ? 's' : ''}`, 'artiste', 3);
  }
  for (const g of guides) add(g.name, g.url, '✨', `Guide · ${periodFr(g)}`, 'guide', 3);
  for (const m of monthPages) add(`Agenda de ${m.label}`, `/agenda/${m.slug}/`, '🗓️', 'Agenda du mois', '', 1);
  fs.writeFileSync(path.join(DIST, 'assets/search.json'), JSON.stringify({
    ev: upcoming.filter((e) => !e.demo).map((e) => ({
      t: e.title, c: e.city, v: e.venue, k: catBySlug[e.category].name, e: catBySlug[e.category].emoji, d: when(e), u: e.url, n: e.until,
      s: e.startDate.getTime(), y: e.citySlug, z: e.category, ...(e.price === 0 && { f: 1 }), ...(e.image && { i: e.image }),
      ...(performersOf(e).length && { a: performersOf(e).join(' ') }), ...(priceOf(e) && { p: priceOf(e) }), sl: e.slug,
    })),
    pg,
  }));
}

// Application installable : manifeste, page hors ligne et service worker.
fs.writeFileSync(path.join(DIST, 'manifest.webmanifest'), JSON.stringify({
  name: `${config.name} — l'agenda des sorties`, short_name: config.name, lang: 'fr', dir: 'ltr',
  description: config.tagline, start_url: '/?source=app', scope: '/', display: 'standalone',
  background_color: '#ffffff', theme_color: '#07071a', categories: ['entertainment', 'lifestyle', 'travel'],
  icons: [
    { src: '/assets/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/assets/logo-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/assets/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
  shortcuts: [
    { name: 'Ce week-end', url: '/ce-week-end/', icons: [{ src: '/assets/icon-192.png', sizes: '192x192' }] },
    { name: 'Carte des sorties', url: '/carte/', icons: [{ src: '/assets/icon-192.png', sizes: '192x192' }] },
    { name: 'Mes favoris', url: '/favoris/', icons: [{ src: '/assets/icon-192.png', sizes: '192x192' }] },
  ],
}, null, 1));
write('/hors-ligne/', layout({
  title: `Hors ligne | ${config.name}`, description: 'Vous êtes hors ligne.', pathname: '/hors-ligne/', noindex: true,
  body: `<h1>Vous êtes hors ligne</h1>
<p class="lead">Pas de connexion pour le moment. Les pages déjà consultées restent disponibles, ainsi que <a href="/favoris/">vos favoris</a>.</p>
<p><button type="button" class="btn" onclick="location.reload()">Réessayer</button></p>`,
}), { index: false });
// Télécharger l'application : bouton d'installation (Chrome, Edge, Android) et pas-à-pas iPhone, Android, ordinateur.
{
  const AP = {
    fr: { title: `Télécharger l'application ${config.name} : agenda des sorties gratuit sur iPhone et Android`, h1: `L'application <em>${esc(config.name)}</em>`,
      desc: `Installez gratuitement l'application ${config.name} sur iPhone, Android ou ordinateur : concerts, matchs, festivals et sorties près de chez vous, vos favoris et le programme du week-end, en un geste.`,
      lead: `Gardez l'agenda des sorties sur votre écran d'accueil : ouverture instantanée, plein écran, vos favoris et les pages déjà consultées même sans connexion. Gratuit, sans inscription, sans passer par l'App Store.`,
      btn: '📲 Installer l\'application', done: '✅ L\'application est installée sur cet appareil.',
      inApp: 'Vous êtes dans le navigateur d\'une appli (Instagram, Facebook…) : ouvrez cette page dans Safari ou Chrome pour installer l\'application.',
      steps: [
        ['iphone', '🍏 Sur iPhone et iPad (Safari)', ['Ouvrez allonsy.live dans <strong>Safari</strong>.', 'Touchez le bouton <strong>Partager</strong> (le carré avec une flèche vers le haut).', 'Choisissez <strong>« Sur l\'écran d\'accueil »</strong>, puis <strong>Ajouter</strong>.']],
        ['android', '🤖 Sur Android (Chrome)', ['Touchez le bouton <strong>« Installer l\'application »</strong> ci-dessus.', 'Sinon : menu <strong>⋮</strong> en haut à droite, puis <strong>« Installer l\'application »</strong> ou <strong>« Ajouter à l\'écran d\'accueil »</strong>.']],
        ['pc', '💻 Sur ordinateur (Chrome, Edge)', ['Cliquez sur l\'icône d\'installation à droite de la barre d\'adresse.', 'Ou menu <strong>⋮</strong> → <strong>« Installer Allonsy »</strong>.']],
      ],
      perksH: 'Ce que vous y gagnez', perks: ['Ouverture en un geste depuis l\'écran d\'accueil, en plein écran', 'Vos favoris toujours sous la main', 'Les pages déjà vues restent lisibles hors connexion', 'Raccourcis : Ce week-end, Carte des sorties, Mes favoris', 'Aucune donnée personnelle demandée, rien à payer'],
      faq: [[`L'application ${config.name} est-elle gratuite ?`, 'Oui, entièrement gratuite, sans inscription et sans publicité intrusive.'],
        ['Faut-il passer par l\'App Store ou Google Play ?', 'Non. L\'application s\'installe directement depuis le site, en quelques secondes : c\'est une application web (PWA), toujours à jour.'],
        ['Combien de place prend-elle ?', 'Très peu : moins d\'un mégaoctet au départ, contre plusieurs dizaines pour une application classique.'],
        ['Comment la supprimer ?', 'Comme n\'importe quelle application : appui long sur l\'icône, puis Supprimer.']],
      faqH: 'Questions fréquentes' },
    it: { title: `Scarica l'app ${config.name}: eventi e concerti gratis su iPhone e Android`, h1: `L'app <em>${esc(config.name)}</em>`,
      desc: `Installa gratis l'app ${config.name} su iPhone, Android o computer: concerti, partite, festival ed eventi vicino a te, i tuoi preferiti e il programma del weekend, con un tocco.`,
      lead: 'Tieni l\'agenda degli eventi sulla schermata Home: apertura istantanea, schermo intero, i tuoi preferiti e le pagine già visitate anche offline. Gratis, senza registrazione, senza passare dall\'App Store.',
      btn: '📲 Installa l\'app', done: '✅ L\'app è installata su questo dispositivo.',
      inApp: 'Sei nel browser di un\'app (Instagram, Facebook…): apri questa pagina in Safari o Chrome per installare l\'app.',
      steps: [
        ['iphone', '🍏 Su iPhone e iPad (Safari)', ['Apri allonsy.live in <strong>Safari</strong>.', 'Tocca il pulsante <strong>Condividi</strong> (il quadrato con la freccia verso l\'alto).', 'Scegli <strong>«Aggiungi alla schermata Home»</strong>, poi <strong>Aggiungi</strong>.']],
        ['android', '🤖 Su Android (Chrome)', ['Tocca il pulsante <strong>«Installa l\'app»</strong> qui sopra.', 'Altrimenti: menu <strong>⋮</strong> in alto a destra, poi <strong>«Installa app»</strong> o <strong>«Aggiungi a schermata Home»</strong>.']],
        ['pc', '💻 Su computer (Chrome, Edge)', ['Clicca sull\'icona di installazione a destra della barra degli indirizzi.', 'Oppure menu <strong>⋮</strong> → <strong>«Installa Allonsy»</strong>.']],
      ],
      perksH: 'Cosa ci guadagni', perks: ['Si apre con un tocco dalla schermata Home, a schermo intero', 'I tuoi preferiti sempre a portata di mano', 'Le pagine già viste restano leggibili offline', 'Nessun dato personale richiesto, niente da pagare'],
      faq: [[`L'app ${config.name} è gratuita?`, 'Sì, completamente gratuita e senza registrazione.'],
        ['Bisogna passare dall\'App Store o da Google Play?', 'No. L\'app si installa direttamente dal sito in pochi secondi: è un\'app web (PWA), sempre aggiornata.'],
        ['Quanto spazio occupa?', 'Pochissimo: meno di un megabyte all\'inizio.'],
        ['Come si elimina?', 'Come qualsiasi app: tieni premuta l\'icona, poi Elimina.']],
      faqH: 'Domande frequenti' },
    en: { title: `Get the ${config.name} app: free events guide for iPhone and Android`, h1: `The <em>${esc(config.name)}</em> app`,
      desc: `Install the free ${config.name} app on iPhone, Android or desktop: concerts, matches, festivals and things to do near you, your favourites and the weekend programme, in one tap.`,
      lead: 'Keep the events guide on your home screen: instant launch, full screen, your favourites and pages you have already visited even offline. Free, no sign-up, no App Store needed.',
      btn: '📲 Install the app', done: '✅ The app is installed on this device.',
      inApp: 'You are in an app\'s built-in browser (Instagram, Facebook…): open this page in Safari or Chrome to install the app.',
      steps: [
        ['iphone', '🍏 On iPhone and iPad (Safari)', ['Open allonsy.live in <strong>Safari</strong>.', 'Tap the <strong>Share</strong> button (the square with an upward arrow).', 'Choose <strong>“Add to Home Screen”</strong>, then <strong>Add</strong>.']],
        ['android', '🤖 On Android (Chrome)', ['Tap the <strong>“Install the app”</strong> button above.', 'Otherwise: menu <strong>⋮</strong> at the top right, then <strong>“Install app”</strong> or <strong>“Add to Home screen”</strong>.']],
        ['pc', '💻 On desktop (Chrome, Edge)', ['Click the install icon on the right of the address bar.', 'Or menu <strong>⋮</strong> → <strong>“Install Allonsy”</strong>.']],
      ],
      perksH: 'Why install it', perks: ['Opens in one tap from your home screen, full screen', 'Your favourites always at hand', 'Pages you have viewed stay readable offline', 'No personal data required, nothing to pay'],
      faq: [[`Is the ${config.name} app free?`, 'Yes, completely free, with no sign-up.'],
        ['Do I need the App Store or Google Play?', 'No. The app installs straight from the website in seconds: it is a web app (PWA), always up to date.'],
        ['How much space does it take?', 'Very little: under one megabyte to start with.'],
        ['How do I remove it?', 'Like any app: long-press the icon, then Remove.']],
      faqH: 'Frequently asked questions' },
  };
  for (const lang of ['fr', 'it', 'en']) {
    const A = AP[lang];
    const url = APP_URLS[lang];
    write(url, layout({
      lang, pathname: url, title: pageTitle(A.title), description: A.desc, image: '/assets/logo-512.png',
      ...(lang === 'fr' && { breadcrumbs: [{ name: 'Application', url }] }),
      jsonLd: [{ '@context': 'https://schema.org', '@type': 'WebApplication', name: config.name, url: abs('/'), applicationCategory: 'LifestyleApplication', operatingSystem: 'iOS, Android, Windows, macOS', inLanguage: lang, offers: { '@type': 'Offer', price: 0, priceCurrency: 'EUR' } }, faqLd(A.faq)],
      body: `<section class="app-hero">
<img src="/assets/icon-192.png" alt="" width="96" height="96" class="app-icon">
<h1>${A.h1}</h1>
<p class="lead">${esc(A.lead)}</p>
<p><button type="button" class="btn btn-big" data-install hidden>${A.btn}</button></p>
<p class="notice" data-app-done hidden>${A.done}</p>
<p class="notice" data-app-inapp hidden>${esc(A.inApp)}</p>
</section>
<div class="app-steps">${A.steps.map(([id, h, li]) => `<section class="app-step" id="${id}" data-os="${id}"><h2>${h}</h2><ol>${li.map((x) => `<li>${x}</li>`).join('')}</ol></section>`).join('')}</div>
<section><h2>${A.perksH}</h2><ul class="tips">${A.perks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>
<section id="faq"><h2>${A.faqH}</h2>${faqHtml(A.faq)}</section>`,
    }));
  }
}
// Mettre un événement à la une : offres, formulaire de demande (Worker /api/promo), paiement convenu après validation.
{
  const eur = (n, lang) => NF(lang === 'fr' ? 'fr-FR' : UI[lang].tag, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);
  const PP = {
    fr: { title: `Mettre un événement à la une sur ${config.name} : visibilité pour les organisateurs`, h1: 'Mettez votre événement <em>à la une</em>',
      desc: `Organisateurs, salles, festivals : placez votre événement en tête des pages ville et de l'accueil de ${config.name}, avec le badge « À la une ». À partir de ${eur(Math.min(...PROMO_OFFERS.map((o) => o.price)), 'fr')}.`,
      lead: `Votre événement en tête de la page de sa ville, sur la page d'accueil et dans un encart « ⭐ À la une », vu par les personnes qui cherchent justement quoi faire. La publication de base reste gratuite.`,
      where: ['En haut de la page « Que faire à… » de la ville de l\'événement', 'Sur la page d\'accueil, dans l\'encart « À la une »', 'Sur les pages ville en italien et en anglais, quand l\'événement y figure', 'Encart signalé « Sponsorisé », comme l\'exige la loi'],
      whereH: 'Où apparaît votre événement', offersH: 'Les offres', days: (d) => `${d} jours`, ttc: 'par événement',
      howH: 'Comment ça marche', how: ['Envoyez votre demande avec le lien de la fiche de votre événement sur ' + config.name + ' (ou publiez-le d\'abord gratuitement).', 'Nous vérifions l\'événement et vous envoyons le lien de paiement par e-mail.', 'Dès le paiement reçu, l\'événement passe à la une à la mise à jour suivante du site (chaque nuit).'],
      formH: 'Demander une mise en avant', fLink: 'Lien de la fiche de l\'événement', fLinkPh: 'https://allonsy.live/evenement/…', fName: 'Organisateur ou structure', fEmail: 'E-mail de contact', fOffer: 'Offre', fMsg: 'Message (facultatif)', fBtn: 'Envoyer la demande',
      noEv: 'Votre événement n\'est pas encore sur le site ?', noEvLink: 'Publiez-le gratuitement', legal: 'Aucun paiement n\'est demandé à cette étape. Vos coordonnées servent uniquement à traiter la demande.',
      faqH: 'Questions fréquentes', faq: [['La publication est-elle payante ?', 'Non : publier un événement reste gratuit. Seule la mise à la une est payante.'],
        ['Quand mon événement apparaît-il à la une ?', 'À la mise à jour du site qui suit la validation du paiement, chaque nuit. La mise en avant s\'arrête automatiquement à la fin de la durée choisie ou à la date de l\'événement.'],
        ['Combien d\'événements sont à la une en même temps ?', 'Trois au plus par ville, pour qu\'ils restent bien visibles.'],
        ['Quels événements acceptez-vous ?', 'Les sorties ouvertes au public : concerts, spectacles, festivals, expositions, sport, soirées, marchés… Nous refusons les contenus trompeurs ou contraires à la loi.']],
      thanks: ['merci', 'Demande envoyée !', 'Merci ! Nous vérifions votre événement et vous écrivons rapidement avec le lien de paiement.'] },
    it: { title: `Metti in evidenza il tuo evento su ${config.name}: visibilità per gli organizzatori`, h1: 'Metti il tuo evento <em>in evidenza</em>',
      desc: `Organizzatori, locali, festival: porta il tuo evento in cima alle pagine città e alla home di ${config.name}, con il badge «In evidenza». Da ${eur(Math.min(...PROMO_OFFERS.map((o) => o.price)), 'it')}.`,
      lead: 'Il tuo evento in cima alla pagina della sua città, in home page e in un riquadro «⭐ In evidenza», visto da chi cerca proprio cosa fare. La pubblicazione di base resta gratuita.',
      where: ['In cima alla pagina «Cosa fare a…» della città dell\'evento', 'In home page, nel riquadro «In evidenza»', 'Riquadro segnalato «Sponsorizzato», come richiesto dalla legge'],
      whereH: 'Dove appare il tuo evento', offersH: 'Le offerte', days: (d) => `${d} giorni`, ttc: 'per evento',
      howH: 'Come funziona', how: ['Invia la richiesta con il link della scheda del tuo evento su ' + config.name + '.', 'Verifichiamo l\'evento e ti inviamo il link di pagamento via e-mail.', 'Appena ricevuto il pagamento, l\'evento va in evidenza al successivo aggiornamento del sito (ogni notte).'],
      formH: 'Richiedi la messa in evidenza', fLink: 'Link della scheda dell\'evento', fLinkPh: 'https://allonsy.live/it/evento/…', fName: 'Organizzatore o struttura', fEmail: 'E-mail di contatto', fOffer: 'Offerta', fMsg: 'Messaggio (facoltativo)', fBtn: 'Invia la richiesta',
      noEv: 'Il tuo evento non è ancora sul sito?', noEvLink: 'Pubblicalo gratis (modulo in francese)', legal: 'Nessun pagamento è richiesto in questa fase. I tuoi dati servono solo a gestire la richiesta.',
      faqH: 'Domande frequenti', faq: [['La pubblicazione è a pagamento?', 'No: pubblicare un evento è gratuito. Solo la messa in evidenza è a pagamento.'],
        ['Quando appare il mio evento in evidenza?', 'Al primo aggiornamento del sito dopo la conferma del pagamento, ogni notte. Si ferma da sola alla fine della durata scelta o alla data dell\'evento.'],
        ['Quanti eventi sono in evidenza insieme?', 'Al massimo tre per città, perché restino ben visibili.']],
      thanks: ['grazie', 'Richiesta inviata!', 'Grazie! Verifichiamo il tuo evento e ti scriviamo presto con il link di pagamento.'] },
    en: { title: `Feature your event on ${config.name}: visibility for organisers`, h1: 'Put your event <em>in the spotlight</em>',
      desc: `Organisers, venues, festivals: place your event at the top of ${config.name}'s city pages and home page, with a “Featured” badge. From ${eur(Math.min(...PROMO_OFFERS.map((o) => o.price)), 'en')}.`,
      lead: 'Your event at the top of its city page, on the home page and in a “⭐ Featured” box, seen by people looking for things to do. Basic listing stays free.',
      where: ['At the top of the “Things to do in…” page of the event\'s city', 'On the home page, in the “Featured” box', 'Box labelled “Sponsored”, as the law requires'],
      whereH: 'Where your event appears', offersH: 'Offers', days: (d) => `${d} days`, ttc: 'per event',
      howH: 'How it works', how: ['Send your request with the link to your event page on ' + config.name + '.', 'We check the event and e-mail you the payment link.', 'As soon as payment is received, the event is featured from the next site update (every night).'],
      formH: 'Request a feature', fLink: 'Link to the event page', fLinkPh: 'https://allonsy.live/en/event/…', fName: 'Organiser or company', fEmail: 'Contact e-mail', fOffer: 'Offer', fMsg: 'Message (optional)', fBtn: 'Send request',
      noEv: 'Your event is not on the site yet?', noEvLink: 'List it for free (form in French)', legal: 'No payment is taken at this stage. Your details are only used to handle the request.',
      faqH: 'Frequently asked questions', faq: [['Is listing an event paid?', 'No: listing an event is free. Only featuring it is paid.'],
        ['When does my event appear as featured?', 'From the first site update after payment is confirmed, every night. It stops automatically at the end of the chosen period or on the event date.'],
        ['How many events are featured at the same time?', 'Three at most per city, so they stay highly visible.']],
      thanks: ['thanks', 'Request sent!', 'Thank you! We are checking your event and will e-mail you shortly with the payment link.'] },
  };
  for (const lang of ['fr', 'it', 'en']) {
    const A = PP[lang];
    const url = PROMO_URLS[lang];
    if (!PROMO_ON) {
      const [h1, lead, btn] = {
        fr: ['Mise à la une : offre suspendue', 'La mise à la une payante n\'est pas proposée en ce moment. La publication de vos événements reste gratuite.', 'Publier un événement gratuitement'],
        it: ['Messa in evidenza: offerta sospesa', 'La messa in evidenza a pagamento non è disponibile al momento. Pubblicare i tuoi eventi resta gratuito.', 'Pubblica gratis il tuo evento (in francese)'],
        en: ['Featured events: offer paused', 'Paid featuring is not available at the moment. Adding your events is still free.', 'Add your event for free (in French)'],
      }[lang];
      write(url, layout({ lang, pathname: url, noindex: true, title: `${h1} | ${config.name}`, description: lead,
        body: `<h1>${h1}</h1><p class="lead">${esc(lead)}</p><p><a class="btn" href="/publier/"${lang === 'fr' ? '' : ' hreflang="fr"'}>${btn}</a></p>` }), { index: false });
      continue;
    }
    write(url, layout({
      lang, pathname: url, title: pageTitle(A.title), description: A.desc,
      ...(lang === 'fr' && { breadcrumbs: [{ name: 'Mettre à la une', url }] }),
      jsonLd: [faqLd(A.faq)],
      body: `<h1>${A.h1}</h1>
<p class="lead">${esc(A.lead)}</p>
<section><h2>${A.offersH}</h2><div class="promo-offers">${PROMO_OFFERS.map((o) => `<div class="promo-offer"><p class="promo-days">⭐ ${A.days(o.days)}</p><p class="promo-price">${eur(o.price, lang)}</p><p class="muted">${A.ttc}</p></div>`).join('')}</div></section>
<section><h2>${A.whereH}</h2><ul class="tips">${A.where.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>
<section><h2>${A.howH}</h2><ol class="promo-how">${A.how.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></section>
<section class="alert-box" id="demande">
  <h2>${A.formH}</h2>
  <form class="promo-form" method="POST" action="/api/promo">
    <p hidden><label>${ALERT_T[lang].hp} <input name="site-web" tabindex="-1" autocomplete="off"></label></p>
    <input type="hidden" name="lang" value="${lang}">
    <label>${A.fLink}<input type="url" name="lien" required placeholder="${A.fLinkPh}" data-promo-event></label>
    <label>${A.fName}<input name="nom" required maxlength="100" autocomplete="organization"></label>
    <label>${A.fEmail}<input type="email" name="email" required autocomplete="email"></label>
    <label>${A.fOffer}<select name="jours">${PROMO_OFFERS.map((o) => `<option value="${o.days}">${A.days(o.days)} — ${eur(o.price, lang)}</option>`).join('')}</select></label>
    <label>${A.fMsg}<textarea name="message" rows="3" maxlength="1000"></textarea></label>
    <button class="btn" type="submit">${A.fBtn}</button>
  </form>
  <p class="alert-legal">${esc(A.legal)} ${A.noEv} <a href="/publier/"${lang === 'fr' ? '' : ' hreflang="fr"'}>${A.noEvLink}</a>.</p>
</section>
<section id="faq"><h2>${A.faqH}</h2>${faqHtml(A.faq)}</section>`,
    }));
    const [slug, h1, lead] = A.thanks;
    write(`${url}${slug}/`, layout({ lang, pathname: `${url}${slug}/`, noindex: true, title: `${h1} | ${config.name}`, description: lead,
      body: `<h1>${h1}</h1><p class="lead">${esc(lead)}</p><p><a class="btn" href="${UI[lang].home}">${lang === 'fr' ? 'Retour à l\'accueil' : 'Home'}</a></p>` }), { index: false });
  }
}
// ---------- Ce qui distingue Allonsy ----------
// 1. Alertes « billets en vente » : fiches suivies à la main qui ont un lien d'achat (lues chaque nuit par le Worker).
{
  const onsale = {};
  for (const e of events) if (!e.source && !e.demo && !e.past && (e.ticketUrl || fnacUrl(e))) onsale[e.slug] = [e.title, e.url];
  fs.writeFileSync(path.join(DIST, 'assets/onsale.json'), JSON.stringify(onsale));
}

// 2. Concerts en France et en Italie : artistes en tournée des deux côtés des Alpes.
{
  const both = [...artists.entries()].map(([name, l]) => ({ name, ...abroadSplit(l) }))
    .filter((a) => a.fr.length && a.it.length && [...a.fr, ...a.it].some((e) => e.category !== 'sport'))
    .map((a) => ({ ...a, pf: minPrice(a.fr), pi: minPrice(a.it) }))
    .sort((a, b) => b.it.length + b.fr.length - a.it.length - a.fr.length || a.name.localeCompare(b.name));
  if (both.length >= 3) {
    const yrs = uniq([...both.flatMap((a) => [...a.fr, ...a.it])].map((e) => e.start.slice(0, 4))).sort().slice(0, 2).join('-');
    const cheaperIt = both.filter((a) => a.pf && a.pi && a.pi < a.pf);
    const itCities = Object.entries(both.flatMap((a) => a.it).reduce((m, e) => ({ ...m, [e.city]: (m[e.city] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
    const faq = [
      [`Quels artistes jouent en France et en Italie en ${yrs} ?`, `${plural(both.length, 'artiste')} ont des dates des deux côtés des Alpes, notamment ${joinFr(both.slice(0, 8).map((a) => a.name))}.`],
      ['Les concerts sont-ils moins chers en Italie ?', cheaperIt.length ? `Pas toujours. D'après les prix relevés, ${plural(cheaperIt.length, 'artiste')} sur ${both.length} ${cheaperIt.length > 1 ? 'ont' : 'a'} des places moins chères en Italie : ${joinFr(cheaperIt.slice(0, 6).map((a) => a.name))}. Comparez dans le tableau, frais de voyage compris.` : 'Pas forcément : comparez les prix relevés dans le tableau, frais de voyage compris.'],
      ['Dans quelles villes italiennes ?', `Surtout à ${joinFr(itCities.slice(0, 6).map(([c]) => c))}.`],
      ['Comment acheter des billets pour un concert en Italie ?', 'Chaque date renvoie vers sa fiche, avec le lien vers la billetterie officielle (souvent TicketOne en Italie). Les billets sont nominatifs pour les grands concerts en Italie : le nom de chaque spectateur est demandé à l\'achat.'],
    ];
    const row = (a, lang) => {
      const fmt = (n) => (lang === 'it' ? NF('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n) : euro(n));
      const cities = (l) => uniq(l.map((e) => e.city)).slice(0, 4).join(', ');
      const T = lang === 'it' ? { d: (n) => `${n} date`, from: 'da', cheap: 'meno caro' } : { d: (n) => plural(n, 'date'), from: 'dès', cheap: 'moins cher' };
      return `<tr><th scope="row"><a href="${artistUrl(a.name)}"${lang === 'it' ? ' hreflang="fr"' : ''}>${esc(a.name)}</a></th>
<td>${esc(T.d(a.fr.length))} · ${esc(cities(a.fr))}${a.pf ? `<br><small>${T.from} ${esc(fmt(a.pf))}${a.pf < (a.pi || Infinity) ? ` · <b>${T.cheap}</b>` : ''}</small>` : ''}</td>
<td>${esc(T.d(a.it.length))} · ${esc(cities(a.it))}${a.pi ? `<br><small>${T.from} ${esc(fmt(a.pi))}${a.pi < (a.pf || Infinity) ? ` · <b>${T.cheap}</b>` : ''}</small>` : ''}</td></tr>`;
    };
    write('/concerts-en-italie/', layout({
      title: pageTitle(`Concerts en Italie ${yrs} : artistes en tournée en France et en Italie`),
      description: `${plural(both.length, 'artiste')} jouent en France et en Italie : ${both.slice(0, 5).map((a) => a.name).join(', ')}… Comparez les dates et les prix des deux côtés des Alpes.`,
      pathname: '/concerts-en-italie/',
      breadcrumbs: [{ name: 'Artistes', url: '/artistes/' }, { name: 'Concerts en Italie', url: '/concerts-en-italie/' }],
      jsonLd: [faqLd(faq)],
      body: `<p class="eyebrow">France ↔ Italie</p>
<h1>Concerts en Italie&nbsp;: <em>les artistes en tournée en France et en Italie</em></h1>
<p class="lead">Date complète à Paris, trop chère ou trop loin&nbsp;? ${plural(both.length, 'artiste')} de l'agenda jouent aussi en Italie, à Milan, Rome, Turin ou Vérone. Comparez les dates et les prix relevés des deux côtés des Alpes${cheaperIt.length ? `&nbsp;: pour ${plural(cheaperIt.length, 'artiste')}, les places sont moins chères en Italie` : ''}.</p>
<table class="sheet abroad-t"><thead><tr><th scope="col">Artiste</th><th scope="col">🇫🇷 En France</th><th scope="col">🇮🇹 En Italie</th></tr></thead><tbody>${both.map((a) => row(a, 'fr')).join('')}</tbody></table>
<p class="muted">Prix des places les moins chères relevés chaque nuit sur les billetteries officielles (Fnac Spectacles, TicketOne, sites des organisateurs), hors frais. Ils peuvent évoluer.</p>
<section class="prose"><h2>Les villes italiennes où les voir</h2><p>${itCities.slice(0, 8).map(([c, n]) => `${esc(c)} (${plural(n, 'date')})`).join(' · ')}.</p>
<p>Profitez du voyage pour découvrir la ville&nbsp;: chaque fiche propose les hôtels autour de la salle et les vols depuis la France.</p></section>
<section><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>`,
    }));
    // Version italienne : les mêmes artistes, vus d'Italie (« concerti in Francia »).
    const faqIt = [
      [`Quali artisti suonano in Italia e in Francia nel ${yrs}?`, `${both.length} artisti hanno date su entrambi i lati delle Alpi, tra cui ${both.slice(0, 8).map((a) => a.name).join(', ')}.`],
      ['I concerti in Francia costano meno?', `Dipende. Secondo i prezzi rilevati, per ${both.filter((a) => a.pf && a.pi && a.pf < a.pi).length} artisti i biglietti costano meno in Francia. Confronta nella tabella, viaggio compreso.`],
    ];
    write('/it/concerti-in-francia/', layout({
      lang: 'it',
      title: pageTitle(`Concerti in Francia ${yrs}: artisti in tour in Italia e in Francia`),
      description: `${both.length} artisti suonano in Italia e in Francia: ${both.slice(0, 5).map((a) => a.name).join(', ')}… Confronta date e prezzi tra Italia e Francia.`,
      pathname: '/it/concerti-in-francia/',
      jsonLd: [faqLd(faqIt)],
      body: `<p class="eyebrow">Italia ↔ Francia</p>
<h1>Concerti in Francia: <em>gli artisti in tour in Italia e in Francia</em></h1>
<p class="lead">Data esaurita o troppo lontana? ${both.length} artisti in programma in Italia suonano anche in Francia, a Parigi, Lione o Marsiglia. Confronta date e prezzi rilevati.</p>
<table class="sheet abroad-t"><thead><tr><th scope="col">Artista</th><th scope="col">🇫🇷 In Francia</th><th scope="col">🇮🇹 In Italia</th></tr></thead><tbody>${both.map((a) => row(a, 'it')).join('')}</tbody></table>
<p class="muted">Prezzi dei posti più economici rilevati ogni notte sulle biglietterie ufficiali, commissioni escluse.</p>
<section><h2>Domande frequenti</h2>${faqHtml(faqIt)}</section>`,
    }));
    console.log(`France ↔ Italie : ${both.length} artistes en tournée des deux côtés.`);
  }
}

// 3. Baromètre mensuel des sorties : chiffres tirés de l'agenda, pour les médias et les blogs (lien et citation).
// Mémoire des mois passés : assets/barometre.json (récupéré par fetch-archive.js) → une page par mois, figée.
{
  const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const monthLabel = (k) => `${MONTHS_FR[+k.slice(5, 7) - 1]} ${k.slice(0, 4)}`;
  const cur = parisDay.slice(0, 7);
  const mem = (() => { try { const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/barometre.live.json'), 'utf8')); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; } })();
  const pool = upcoming.filter((e) => !e.demo);
  const in30 = pool.filter((e) => e.startDate - NOW < 30 * 864e5);
  const median = (v) => { const a = v.filter((x) => x > 0).sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) * 50) / 100) : null; };
  const by = (l, f) => l.reduce((m, e) => { const k = f(e); if (k) (m[k] = m[k] || []).push(e); return m; }, {});
  const country = { FR: 'France', IT: 'Italie' };
  const snap = { month: cur, day: parisDay, countries: {} };
  for (const cc of ['FR', 'IT']) {
    const l = pool.filter((e) => e.countryCode === cc);
    const l30 = in30.filter((e) => e.countryCode === cc);
    const cats = {};
    for (const c of ['concerts', 'spectacles', 'festivals', 'expositions', 'sport']) {
      const lc = l.filter((e) => e.category === c);
      cats[c] = { n: lc.length, med: median(lc.map((e) => e.price)), free: lc.filter((e) => e.price === 0).length };
    }
    const cityL = Object.entries(by(l30, (e) => e.citySlug)).map(([slug, x]) => ({ slug, name: x[0].city, n: x.length, free: x.filter((e) => e.price === 0).length }))
      .sort((a, b) => b.n - a.n).slice(0, 12);
    const priceL = Object.entries(by(l.filter((e) => e.category === 'concerts' && e.price > 0), (e) => e.citySlug)).filter(([, x]) => x.length >= 12)
      .map(([slug, x]) => ({ slug, name: x[0].city, n: x.length, med: median(x.map((e) => e.price)) })).sort((a, b) => a.med - b.med);
    const venueL = Object.entries(by(l.filter((e) => e.startDate - NOW < 90 * 864e5), (e) => (venueOf(e) ? venueOf(e).slug : null)))
      .map(([slug, x]) => ({ slug, name: x[0].venue, city: x[0].city, n: x.length })).sort((a, b) => b.n - a.n).slice(0, 10);
    const tours = [...artists.entries()].map(([name, x]) => ({ name, n: x.filter((e) => !e.past && !e.tbc && e.countryCode === cc && e.category !== 'sport').length }))
      .filter((a) => a.n >= 3).sort((a, b) => b.n - a.n).slice(0, 10);
    const fresh = l.filter((e) => (globalThis.SEEN_OF ? globalThis.SEEN_OF(e) : '').startsWith(cur));
    const months = Object.entries(by(l, (e) => e.start.slice(0, 7))).sort().slice(0, 6).map(([k, x]) => ({ k, n: x.length }));
    snap.countries[cc] = { total: l.length, in30: l30.length, free30: l30.filter((e) => e.price === 0).length, cats, cities: cityL, prices: priceL, venues: venueL, tours, fresh: fresh.length, months };
  }
  snap.sources = uniq(pool.map((e) => e.source || 'allonsy')).length;
  mem[cur] = snap;
  globalThis.BARO_SNAP = snap;
  for (const k of Object.keys(mem)) if (!/^\d{4}-\d{2}$/.test(k) || k > cur) delete mem[k];
  fs.writeFileSync(path.join(DIST, 'assets/barometre.json'), JSON.stringify(mem));
  const bar = (n, max) => `<span class="bar" style="--w:${Math.max(2, Math.round((n / max) * 100))}%"></span>`;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)} %` : '—');
  const CAT_N = { concerts: 'Concerts', spectacles: 'Spectacles', festivals: 'Festivals', expositions: 'Expositions', sport: 'Sport' };
  const render = (k, sn, isCur) => {
    const url = isCur ? '/barometre/' : `/barometre/${k}/`;
    const F = sn.countries.FR;
    const I = sn.countries.IT;
    const csvName = `allonsy-barometre-${k}.csv`;
    const csv = ['pays;ville;evenements_30_jours;gratuits_30_jours;prix_median_concert_eur',
      ...['FR', 'IT'].flatMap((cc) => sn.countries[cc].cities.map((c) => `${cc};${c.name};${c.n};${c.free};${(sn.countries[cc].prices.find((p) => p.slug === c.slug) || {}).med ?? ''}`))].join('\n');
    fs.mkdirSync(path.join(DIST, url), { recursive: true });
    fs.writeFileSync(path.join(DIST, url, csvName), `\ufeff${csv}\n`);
    const label = monthLabel(k);
    const cityTable = (C, cc) => { const max = Math.max(...C.cities.map((c) => c.n), 1); return `<table class="sheet baro-t"><thead><tr><th scope="col">Ville</th><th scope="col">Événements (30 jours)</th><th scope="col">Gratuits</th></tr></thead><tbody>${C.cities.map((c) => `<tr><th scope="row"><a href="/ville/${c.slug}/">${esc(c.name)}</a></th><td><span class="num">${c.n}</span>${bar(c.n, max)}</td><td>${pct(c.free, c.n)}</td></tr>`).join('')}</tbody></table>`; };
    const priceTable = (C) => (C.prices.length ? `<table class="sheet baro-t"><thead><tr><th scope="col">Ville</th><th scope="col">Prix médian d'un concert</th><th scope="col">Concerts relevés</th></tr></thead><tbody>${C.prices.map((c) => `<tr><th scope="row"><a href="/ville/${c.slug}/concerts/">${esc(c.name)}</a></th><td>${esc(euro(c.med))}</td><td>${c.n}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Pas assez de prix relevés ce mois-ci.</p>');
    const catTable = `<div class="tscroll"><table class="sheet baro-t"><thead><tr><th scope="col">Rubrique</th><th scope="col">🇫🇷 Dates à venir</th><th scope="col">🇫🇷 Prix médian</th><th scope="col">🇮🇹 Dates à venir</th><th scope="col">🇮🇹 Prix médian</th></tr></thead><tbody>${Object.keys(CAT_N).map((c) => `<tr><th scope="row">${CAT_N[c]}</th><td>${NF('fr-FR').format(F.cats[c].n)}</td><td>${F.cats[c].med ? esc(euro(F.cats[c].med)) : '—'}</td><td>${NF('fr-FR').format(I.cats[c].n)}</td><td>${I.cats[c].med ? esc(euro(I.cats[c].med)) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
    const key = [
      `${NF('fr-FR').format(F.in30)} événements dans les 30 prochains jours en France, ${NF('fr-FR').format(I.in30)} en Italie.`,
      ...(F.prices.length >= 2 ? [`Concert le moins cher en moyenne : ${F.prices[0].name} (prix médian ${euro(F.prices[0].med)}) ; le plus cher : ${F.prices[F.prices.length - 1].name} (${euro(F.prices[F.prices.length - 1].med)}).`] : []),
      ...(F.cats.concerts.med && I.cats.concerts.med ? [`Prix médian d'un concert : ${euro(F.cats.concerts.med)} en France, ${euro(I.cats.concerts.med)} en Italie.`] : []),
      ...(F.cities[0] ? [`Ville la plus active : ${F.cities[0].name} (${F.cities[0].n} événements en 30 jours)${I.cities[0] ? ` ; en Italie, ${I.cities[0].name} (${I.cities[0].n})` : ''}.`] : []),
      ...(F.fresh || I.fresh ? [`${NF('fr-FR').format(F.fresh + I.fresh)} nouvelles dates annoncées depuis le début du mois.`] : []),
      `${pct(F.free30, F.in30)} des sorties des 30 prochains jours sont gratuites en France.`,
    ];
    const cite = `Source : Baromètre des sorties Allonsy.live, ${label} (${abs(url)})`;
    const archive = Object.keys(mem).filter((m) => m !== cur).sort().reverse();
    write(url, layout({
      title: pageTitle(`Baromètre des sorties ${label} : concerts, prix et villes`),
      description: clipText(`Baromètre Allonsy de ${label} : ${key.slice(0, 2).join(' ')}`, 158),
      pathname: url,
      breadcrumbs: [{ name: 'Baromètre', url: '/barometre/' }, ...(isCur ? [] : [{ name: label, url }])],
      jsonLd: [{ '@context': 'https://schema.org', '@type': 'Dataset', name: `Baromètre des sorties Allonsy — ${label}`, description: key.join(' '), url: abs(url),
        temporalCoverage: `${k}`, spatialCoverage: ['France', 'Italie'], creator: { '@type': 'Organization', '@id': `${abs('/')}#organization`, name: config.name, url: abs('/') }, license: 'https://creativecommons.org/licenses/by/4.0/', isAccessibleForFree: true,
        distribution: [{ '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: abs(`${url}${csvName}`) }] }],
      body: `<p class="eyebrow">Baromètre des sorties · ${esc(label)}</p>
<h1>Le baromètre des sorties&nbsp;: <em>${esc(label)}</em></h1>
<p class="lead">Chaque mois, les chiffres de l'agenda Allonsy&nbsp;: combien d'événements, où, à quel prix, en France et en Italie. ${isCur ? `Mis à jour chaque nuit (dernière mise à jour le ${esc(DTF('fr-FR', { ...DAY, timeZone: 'UTC' }).format(new Date(`${sn.day}T12:00:00Z`)))}).` : `Chiffres arrêtés le ${esc(DTF('fr-FR', { ...DAY, timeZone: 'UTC' }).format(new Date(`${sn.day}T12:00:00Z`)))}.`}</p>
<section class="prose baro-key"><h2>Les chiffres clés</h2><ul>${key.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>
<section><h2>🇫🇷 Les villes les plus actives en France</h2>${cityTable(F)}</section>
<section><h2>🇫🇷 Prix d'un concert, ville par ville</h2><p class="muted">Prix médian des places les moins chères, villes avec au moins 12 concerts dont le prix est connu.</p>${priceTable(F)}</section>
<section><h2>France et Italie, rubrique par rubrique</h2>${catTable}</section>
<section><h2>🇮🇹 Les villes les plus actives en Italie</h2>${cityTable(I)}</section>
<section><h2>🇮🇹 Prix d'un concert en Italie</h2>${priceTable(I)}</section>
${F.venues.length ? `<section><h2>Les salles les plus programmées (90 jours)</h2><ol class="baro-l">${[...F.venues.slice(0, 5), ...I.venues.slice(0, 5)].map((v) => `<li><a href="/lieu/${v.slug}/">${esc(v.name)}</a> (${esc(v.city)}) — ${plural(v.n, 'date')}</li>`).join('')}</ol></section>` : ''}
${F.tours.length ? `<section><h2>Les plus grandes tournées</h2><ol class="baro-l">${F.tours.map((a) => `<li><a href="${artistUrl(a.name)}">${esc(a.name)}</a> — ${plural(a.n, 'date')} en France</li>`).join('')}</ol></section>` : ''}
<aside class="cite"><h2>Citer ce baromètre</h2><p>Les chiffres sont libres de reprise (licence CC BY 4.0), avec la mention et le lien&nbsp;:</p><p><code>${esc(cite)}</code></p><p class="actions"><a class="btn btn-ghost btn-small" href="${url}${csvName}" download>⬇️ Télécharger les données (CSV)</a></p></aside>
<section class="prose"><h2>Méthode</h2><p>Le baromètre compte les événements à venir publiés sur ${esc(config.name)}&nbsp;: catalogues des billetteries Fnac Spectacles et TicketOne, agendas ouverts des villes (Paris, Nantes, Bologne, Madrid…), OpenAgenda et événements suivis par la rédaction. Il ne prétend pas recenser toutes les sorties&nbsp;: il mesure l'offre visible en ligne. Prix&nbsp;: place la moins chère annoncée, hors frais. Les doublons entre sources sont écartés.</p></section>
${archive.length ? `<section><h2>Les mois précédents</h2>${chips(archive.map((m) => ({ url: `/barometre/${m}/`, label: esc(monthLabel(m)) })))}</section>` : ''}`,
    }));
  };
  for (const k of Object.keys(mem)) render(k, mem[k], k === cur);
  console.log(`Baromètre : ${monthLabel(cur)} (${Object.keys(mem).length} mois en mémoire).`);
}

// 4. Agenda à intégrer : encadré « Prochaines dates » qu'une salle, une ville ou un artiste colle sur son site,
// avec un lien vers Allonsy. Pages /integrer/… légères, non indexées.
{
  const embeds = [];
  const embedPage = (pathname, title, list, back) => {
    const l = list.filter((e) => !e.demo && !e.past && !e.tbc && !(e.endDate && e.endDate - e.startDate > 4 * 864e5) && e.startDate >= NOW - 864e5)
      .sort((a, b) => a.startDate - b.startDate).slice(0, 12);
    if (!l.length) return;
    embeds.push({ path: pathname, title });
    const items = l.map((e) => `<li><a href="${abs(e.url)}?utm_source=widget"><time>${esc(fmtDate(e, { day: 'numeric', month: 'short' }))}</time><span><b>${esc(e.title)}</b><small>${esc(e.venue)}, ${esc(e.city)}${e.price === 0 ? ' · Gratuit' : e.price > 0 ? ` · dès ${esc(euro(e.price))}` : ''}</small></span></a></li>`).join('');
    fs.mkdirSync(path.join(DIST, pathname), { recursive: true });
    fs.writeFileSync(path.join(DIST, pathname, 'index.html'), `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — ${esc(config.name)}</title><base target="_blank">
<style>*{box-sizing:border-box}body{margin:0;font:15px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#12131f;background:#fff}.dark{background:#12131f;color:#f4f4f8}h1{font-size:15px;margin:0;padding:12px 14px;border-bottom:1px solid #0001}ol{list-style:none;margin:0;padding:0}li a{display:flex;gap:12px;padding:10px 14px;border-bottom:1px solid #0001;color:inherit;text-decoration:none}li a:hover{background:#7c5cff14}time{flex:0 0 52px;font-weight:800;color:#5b3df5;text-transform:uppercase;font-size:13px}.dark time{color:#b9a8ff}span{display:flex;flex-direction:column;min-width:0}b{font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}small{color:#6b7083}.dark small{color:#a9adbd}footer{padding:10px 14px;font-size:13px}footer a{color:#5b3df5;font-weight:700}.dark footer a{color:#b9a8ff}</style></head>
<body><h1>📅 ${esc(title)}</h1><ol>${items}</ol><footer><a href="${abs(back)}?utm_source=widget">Tout le programme sur Allonsy.live →</a></footer>
<script>var q=new URLSearchParams(location.search);if(q.get('theme')==='dark')document.body.className='dark';var n=+q.get('n');if(n>0)[].slice.call(document.querySelectorAll('li')).forEach(function(li,i){if(i>=n)li.remove()});</script></body></html>`);
  };
  for (const ci of cities) embedPage(`/integrer/ville/${ci.slug}/`, `Prochaines sorties à ${ci.name}`, upcoming.filter((e) => e.citySlug === ci.slug), `/ville/${ci.slug}/`);
  for (const v of venuePages.values()) embedPage(`/integrer/lieu/${v.slug}/`, `Prochaines dates · ${v.name}`, v.list, `/lieu/${v.slug}/`);
  for (const [name, l] of artists) embedPage(`/integrer/artiste/${slugify(name)}/`, `Prochaines dates · ${name}`, l, artistUrl(name));
  fs.writeFileSync(path.join(DIST, 'assets/integrer.json'), JSON.stringify(embeds.map((x) => [x.path, x.title])));
  write('/integrer/', layout({
    title: pageTitle('Agenda gratuit à intégrer sur votre site : salle, ville, artiste'),
    description: 'Affichez gratuitement les prochaines dates de votre salle, de votre ville ou de votre artiste sur votre site : un encadré à copier-coller, mis à jour chaque nuit.',
    pathname: '/integrer/',
    breadcrumbs: [{ name: 'Espace organisateur', url: '/organisateurs/' }, { name: 'Agenda à intégrer', url: '/integrer/' }],
    body: `<p class="eyebrow">Gratuit · sans inscription</p>
<h1>Votre agenda <em>sur votre site</em></h1>
<p class="lead">Salle de concert, office de tourisme, mairie, artiste, blog&nbsp;: affichez vos prochaines dates sur votre site avec un simple copier-coller. L'encadré se met à jour tout seul chaque nuit.</p>
<section class="widget-gen">
  <h2>1. Choisissez votre agenda</h2>
  <p><label for="wg-q">Salle, ville ou artiste</label><br><input id="wg-q" type="search" placeholder="Ex. : Zénith de Nantes, Lyon, Orelsan…" autocomplete="off" list="wg-list"><datalist id="wg-list"></datalist></p>
  <p><label>Nombre de dates <select id="wg-n"><option>5</option><option selected>8</option><option>12</option></select></label> <label>Thème <select id="wg-t"><option value="">Clair</option><option value="dark">Sombre</option></select></label></p>
  <h2>2. Aperçu</h2>
  <iframe id="wg-prev" title="Aperçu de l'agenda" src="/integrer/ville/paris/?n=8" width="100%" height="460" style="border:1px solid var(--line);border-radius:12px;max-width:420px" loading="lazy"></iframe>
  <h2>3. Copiez ce code sur votre site</h2>
  <textarea id="wg-code" rows="5" readonly style="width:100%;max-width:760px;font:13px monospace"></textarea>
  <p><button class="btn" type="button" id="wg-copy">Copier le code</button></p>
</section>
<section class="prose"><h2>Questions fréquentes</h2>${faqHtml([
  ['C\'est vraiment gratuit ?', 'Oui. Seule condition : garder la ligne « Agenda par Allonsy.live » sous l\'encadré.'],
  ['Mes dates n\'apparaissent pas ?', 'L\'encadré montre les dates publiées sur Allonsy. Ajoutez les vôtres gratuitement depuis l\'espace organisateur : elles apparaissent dans l\'encadré après validation.'],
  ['Ça marche avec WordPress, Wix ou Squarespace ?', 'Oui : collez le code dans un bloc « HTML personnalisé » (WordPress), « Intégrer un code » (Wix) ou « Bloc de code » (Squarespace).'],
])}</section>
<p><a href="/organisateurs/">Espace organisateur : publier vos événements →</a></p>
<script>
(function(){var all=[],q=document.getElementById('wg-q'),dl=document.getElementById('wg-list'),n=document.getElementById('wg-n'),t=document.getElementById('wg-t'),pv=document.getElementById('wg-prev'),code=document.getElementById('wg-code'),cur=['/integrer/ville/paris/','Prochaines sorties à Paris'];
function upd(){var src=location.origin+cur[0]+'?n='+n.value+(t.value?'&theme='+t.value:'');pv.src=src;var back=cur[0].replace('/integrer/ville/','/ville/').replace('/integrer/lieu/','/lieu/').replace('/integrer/artiste/','/artiste/');code.value='<iframe src="'+src+'" width="100%" height="'+(70+64*n.value)+'" style="border:0;max-width:480px" loading="lazy" title="'+cur[1].replace(/"/g,'')+'"></iframe>\\n<p style="font:13px sans-serif;margin:4px 0">Agenda par <a href="'+location.origin+back+'">Allonsy.live</a></p>';}
fetch('/assets/integrer.json').then(function(r){return r.json()}).then(function(l){all=l;});
q.addEventListener('input',function(){var v=q.value.toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'');if(v.length<2){dl.innerHTML='';return;}var m=all.filter(function(x){return x[1].toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').indexOf(v)>=0}).slice(0,12);dl.innerHTML=m.map(function(x){return '<option value="'+x[1].replace(/"/g,'&quot;')+'">'}).join('');var hit=all.find(function(x){return x[1]===q.value});if(hit){cur=hit;upd();}});
n.addEventListener('change',upd);t.addEventListener('change',upd);document.getElementById('wg-copy').addEventListener('click',function(){code.select();navigator.clipboard&&navigator.clipboard.writeText(code.value);this.textContent='Copié ✓';});upd();})();
</script>`,
  }));
  console.log(`Agenda à intégrer : ${embeds.length} encadrés.`);
}

// 5. Guides « Y aller » des grandes salles : transports (relevés sur Wikipédia, source citée), retour après
// le concert, hôtels autour, transfert depuis l'aéroport, prochaines dates. Données : data/acces.json.
{
  const done = [];
  // « au Zénith », « à la Halle Tony Garnier », « à l'Accor Arena », « à San Siro » ; « du Zénith », « de la Halle »…
  const artOf = (n) => (/^La /.test(n) ? ['à la', 'de la', n.slice(3)] : /^Le /.test(n) ? ['au', 'du', n.slice(3)] : /^[AEIOUYÉÈ]/i.test(n) ? ["à l'", "de l'", n]
    : /^(Zénith|Stade|Stadio|Palais|Forum|Dôme)/.test(n) ? ['au', 'du', n] : /(Arena|^Halle|^Salle|^Cigale)/.test(n) ? ['à la', 'de la', n] : ['à', 'de', n]);
  const aFr = (n) => { const [a, , x] = artOf(n); return a.endsWith("'") ? `${a}${x}` : `${a} ${x}`; };
  const deV = (n) => { const [, d, x] = artOf(n); return d.endsWith("'") ? `${d}${x}` : `${d} ${x}`; };
  const YT = {
    fr: { h1: (n) => `Aller ${aFr(n)}`, short: 'accès, retour et hôtels', sub: 'transports, retour après le concert, hôtels', tr: 'En transports en commun', route: 'Calculer mon itinéraire en transports', back: 'Après le concert : rentrer', sleep: 'Dormir à côté', hotels: 'Voir les hôtels autour de la salle', air: 'Arriver de l\'aéroport', airBtn: 'Réserver un transfert', next: 'Prochains événements', src: (t, u) => `Accès d'après Wikipédia (article « <a href="${u}" target="_blank" rel="noopener">${t}</a> », licence CC BY-SA 4.0). Les lignes et horaires peuvent changer : vérifiez sur le site du réseau de transport avant de partir.`, all: 'Fiche et programme complet de la salle →' },
    it: { h1: (n) => `Come arrivare ${/^Stadio /.test(n) ? 'allo' : /^[AEIOU]/.test(n) ? "all'" : 'a'}${/^[AEIOU]/.test(n) ? '' : ' '}${n}`, short: 'trasporti e hotel', sub: 'trasporti, ritorno dopo il concerto, hotel', tr: 'Con i mezzi pubblici', route: 'Calcola il percorso con i mezzi', back: 'Dopo il concerto: tornare a casa', sleep: 'Dormire vicino', hotels: 'Vedi gli hotel vicino alla struttura', air: 'Arrivare dall\'aeroporto', airBtn: 'Prenota un transfer', next: 'Prossimi eventi', src: (t, u) => `Accesso secondo Wikipedia (voce «<a href="${u}" target="_blank" rel="noopener">${t}</a>», licenza CC BY-SA). Linee e orari possono cambiare: verifica sul sito dell'azienda di trasporto prima di partire.`, all: 'Scheda e programma completo →' },
  };
  // Bars et restaurants ouverts tard autour de la salle : données OpenStreetMap (ODbL), relevées dans data/apres.json.
  const APRES = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/apres.json'), 'utf8')); } catch { return { venues: {} }; } })();
  const DAY_FR = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'];
  const TYPE_FR = { bar: 'Bar', pub: 'Pub', restaurant: 'Restaurant', fast_food: 'Restauration rapide' };
  const hourFr = (m) => { const h = Math.floor(m / 60) % 24; const mn = m % 60; return h === 0 && !mn ? 'minuit' : `${h} h${mn ? ` ${String(mn).padStart(2, '0')}` : ''}`; };
  const daysFr = (d) => (d.length === 7 ? 'tous les jours' : `(${d.map((i) => DAY_FR[i]).join(', ')})`);
  const apresHtml = (slug, name) => {
    const l = (APRES.venues || {})[slug];
    if (!l || l.length < 3) return { html: '', faq: null };
    const rows = l.map((x) => `<li><strong>${esc(x.name)}</strong> <small class="muted">${TYPE_FR[x.type] || ''} · ${x.dist} m</small><br>Ouvert jusqu'à ${hourFr(x.end)} ${daysFr(x.days)}${x.check ? ` <small class="muted">(horaires vérifiés le ${esc(x.check.split('-').reverse().join('/'))})</small>` : ''} · <a href="https://www.openstreetmap.org/${esc(x.osm)}" target="_blank" rel="noopener nofollow">voir sur la carte</a></li>`).join('');
    const late = l.filter((x) => x.end >= 24 * 60);
    return {
      html: `<section><h2>🍻 Après le concert&nbsp;: boire un verre ou manger tard</h2>
<p>${l.length} adresses à moins de ${Math.ceil(Math.max(...l.map((x) => x.dist)) / 100) * 100} m ${deV(name)} dont les horaires vont au moins jusqu'à 23 h${late.length ? `, ${late.length} jusqu'à minuit ou plus tard` : ''}.</p>
<ul class="access-list">${rows}</ul>
<p class="muted">Données © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs OpenStreetMap</a> (licence ODbL), relevées le ${esc(String(APRES.fetched || '').split('-').reverse().join('/'))}. Les horaires peuvent changer, surtout les soirs de concert : appelez avant de vous déplacer.</p></section>`,
      faq: [`Où boire un verre après un concert ${aFr(name)} ?`, `Près ${deV(name)}, ${l.slice(0, 3).map((x) => `${x.name} (${x.dist} m, jusqu'à ${hourFr(x.end)})`).join(', ')} affichent des horaires tardifs sur OpenStreetMap. Vérifiez-les avant de partir.`],
    };
  };
  for (const [slug, a] of Object.entries(ACCESS)) {
    const v = venuePages.get(slug);
    if (!v || !a.transit || !a.transit.length) continue;
    for (const lang of a.it ? ['fr', 'it'] : ['fr']) {
      const T = YT[lang];
      const L = lang === 'it' ? { ...a, ...a.it } : a;
      const url = lang === 'it' ? `/it/come-arrivare/${slug}/` : `/y-aller/${slug}/`;
      const name = L.name || v.name;
      const city = L.city || v.city;
      const dest = encodeURIComponent(`${v.name}, ${v.address || v.city}`);
      const routeUrl = `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=transit`;
      const hotel = hotelUrl({ place: `${v.name}, ${v.city}`, lang });
      const transfer = partnerUrl('kiwitaxi', v.citySlug);
      const list = v.list.filter((e) => !e.demo && !e.tbc).slice(0, 8);
      const backTips = lang === 'it' ? [
        `Prima di partire, controlla l'orario dell'ultima corsa sull'app ${L.operator} o su Google Maps (percorso «partenza alle» con l'orario di fine del concerto).`,
        'All\'uscita dei grandi concerti le stazioni più vicine sono affollate: prevedi qualche minuto di attesa, o raggiungi a piedi la fermata successiva.',
        'Taxi e auto con conducente: meglio prenotare in anticipo, la domanda è forte all\'uscita.',
        'Concerto che finisce tardi o lontano da casa? Un hotel a pochi minuti a piedi evita la corsa all\'ultima metro.',
      ] : [
        `Avant de partir, vérifiez l'heure du dernier passage sur l'appli ${L.operator} ou sur Google Maps (itinéraire « partir à » l'heure de fin du concert).`,
        'À la sortie des grands concerts, les stations les plus proches sont saturées : comptez quelques minutes d\'attente, ou marchez jusqu\'à l\'arrêt suivant.',
        'Taxi et VTC : réservez à l\'avance, la demande est forte à la sortie.',
        'Concert qui finit tard ou loin de chez vous ? Un hôtel à quelques minutes à pied évite la course au dernier métro.',
      ];
      const faq = lang === 'it' ? [
        [`Come arrivare a ${name}?`, `${L.transit.join('. ')}.`],
        [`Qual è la fermata più vicina a ${name}?`, `${L.transit[0]}.`],
        [`Dove dormire vicino a ${name}?`, `Gli hotel intorno a ${name} sono su escale.live, con i prezzi in diretta su una mappa.`],
      ] : [
        [`Comment aller ${aFr(name)} ?`, `${L.transit.join('. ')}.`],
        [`Quelle est la station la plus proche ${deV(name)} ?`, `${L.transit[0]}.`],
        [`Comment rentrer après un concert ${aFr(name)} ?`, `${backTips[0]} ${backTips[1]}`],
        [`Où dormir près ${deV(name)} ?`, `Les hôtels autour ${deV(name)} sont comparés sur escale.live, avec les prix en direct sur une carte.`],
      ];
      const apres = lang === 'fr' ? apresHtml(slug, name) : { html: '', faq: null };
      if (apres.faq) faq.splice(3, 0, apres.faq);
      write(url, layout({
        lang,
        title: pageTitle(`${T.h1(name)} : ${T.short}`),
        description: clipText(`${T.h1(name)} (${city}) : ${L.transit.slice(0, 2).join(' ; ')}. ${lang === 'it' ? 'Ritorno dopo il concerto, hotel vicini e prossime date.' : 'Retour après le concert, hôtels à côté et prochaines dates.'}`, 158),
        pathname: url,
        breadcrumbs: lang === 'it' ? [] : [{ name: v.city, url: `/ville/${v.citySlug}/` }, { name: v.name, url: `/lieu/${slug}/` }, { name: 'Y aller', url }],
        jsonLd: [faqLd(faq)],
        body: `<p class="eyebrow">${lang === 'it' ? 'Guida pratica' : 'Guide pratique'} · ${esc(city)}</p>
<h1>${esc(T.h1(name))}&nbsp;: <em>${T.sub}</em></h1>
<p class="lead">${esc(name)}${v.address ? `, ${esc(v.address)}` : ''}. ${L.intro ? esc(L.intro) : ''}</p>
<section><h2>🚇 ${T.tr}</h2><ul class="access-list">${L.transit.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
<p><a class="btn" href="${routeUrl}" target="_blank" rel="noopener nofollow">🗺️ ${T.route}</a></p>
<p class="muted">${T.src(esc(a.sourceTitle), esc(a.source))}</p></section>
<section class="prose"><h2>🌙 ${T.back}</h2><ul>${backTips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>
${apres.html}
${hotel ? `<section><h2>🏨 ${T.sleep}</h2><p><a class="btn btn-ghost" href="${esc(hotel)}" target="_blank" rel="noopener">${T.hotels}</a></p></section>` : ''}
${transfer && transfer.local ? `<section><h2>✈️ ${T.air}</h2><p><a class="btn btn-ghost" href="${esc(transfer.url)}" target="_blank" rel="sponsored nofollow noopener">${T.airBtn}</a></p><p class="partner-note">${lang === 'it' ? 'Link partner.' : 'Lien partenaire : il peut nous valoir une commission, sans surcoût pour vous.'}</p></section>` : ''}
${list.length ? `<section><h2>🎟️ ${T.next}</h2>${ticketRows(list, { showVenue: false, showCity: false })}</section>` : ''}
<p><a href="${lang === 'it' && fs.existsSync(path.join(DIST, `it/luogo/${slug}/index.html`)) ? `/it/luogo/${slug}/` : `/lieu/${slug}/`}">${T.all}</a></p>
<section><h2>${lang === 'it' ? 'Domande frequenti' : 'Questions fréquentes'}</h2>${faqHtml(faq)}</section>`,
      }));
      if (lang === 'fr') done.push({ slug, name, city: v.city, url });
    }
  }
  if (done.length) {
    write('/y-aller/', layout({
      title: pageTitle('Aller au concert : accès aux grandes salles, retour et hôtels'),
      description: `Comment aller au concert : transports, retour après le spectacle et hôtels pour ${done.slice(0, 4).map((d) => d.name).join(', ')} et ${done.length - 4} autres grandes salles.`,
      pathname: '/y-aller/',
      breadcrumbs: [{ name: 'Y aller', url: '/y-aller/' }],
      body: `<h1>Aller au concert&nbsp;: <em>l'accès aux grandes salles</em></h1>
<p class="lead">Métro, RER, tram, dernier retour et hôtels à côté&nbsp;: tout pour aller au concert sans stress, salle par salle.</p>
${chips(done.sort((x, y) => x.city.localeCompare(y.city, 'fr') || x.name.localeCompare(y.name, 'fr')).map((d) => ({ url: d.url, label: `${esc(d.name)} <small>${esc(d.city)}</small>` })))}`,
    }));
  }
  console.log(`Guides « Y aller » : ${done.length} salles.`);
}

// 6. Idées cadeaux : offrir des places (Noël, Saint-Valentin, fête des mères et des pères), billets en vente chez les partenaires.
{
  const SEASON = GIFT_SEASON;
  const tour = (pool) => pool.reduce((m, e) => { const n = performersOf(e)[0]; if (n) m.set(n, (m.get(n) || 0) + 1); return m; }, new Map());
  const pick = (pool, n, f = () => true) => {
    const dates = tour(pool);
    const score = (e) => (BIG_HALL.test(e.venue || '') ? 5 : 0) + Math.min(4, (dates.get(performersOf(e)[0]) || 1) / 3) + (e.image ? 2 : 0) + (performersOf(e).length ? 1 : 0) + Math.min(3, (e.price || 0) / 30);
    const seen = new Set();
    const out = [];
    for (const e of pool.filter(f).sort((x, y) => score(y) - score(x))) {
      const k = slugify(performersOf(e)[0] || e.title.split(/ [—–-] | : /)[0]);
      if (seen.has(k)) continue;
      seen.add(k); out.push(e);
      if (out.length >= n) break;
    }
    return out.sort((a, b) => a.startDate - b.startDate);
  };
  for (const lang of ['fr', 'it']) {
    const IT = lang === 'it';
    const pool = giftPool(IT ? ['IT'] : ['FR', 'BE', 'CH', 'LU', 'MC']);
    if (pool.length < 20) continue;
    const url = IT ? '/it/idee-regalo/' : '/idees-cadeaux/';
    const big = pick(pool, 12, (e) => BIG_HALL.test(e.venue || '') && e.image);
    const bands = IT ? [['Meno di 30 €', (e) => e.price > 0 && e.price < 30], ['Da 30 a 60 €', (e) => e.price >= 30 && e.price <= 60], ['Più di 60 €', (e) => e.price > 60]]
      : [['Moins de 30 €', (e) => e.price > 0 && e.price < 30], ['De 30 à 60 €', (e) => e.price >= 30 && e.price <= 60], ['Plus de 60 €', (e) => e.price > 60]];
    const topCities = Object.entries(pool.reduce((m, e) => ({ ...m, [e.citySlug]: (m[e.citySlug] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c]) => c);
    const cityName = (slug) => (pool.find((e) => e.citySlug === slug) || {}).city;
    const minP = minPrice(pool);
    const faq = IT ? [
      ['Come regalare dei biglietti per un concerto?', 'Scegli lo spettacolo, acquista i biglietti sulla biglietteria ufficiale (TicketOne, sito dell\'organizzatore) e regala il biglietto elettronico stampato o inoltrato per e-mail. Per i grandi concerti in Italia i biglietti sono nominativi: inserisci il nome della persona a cui li regali.'],
      ['E se non conosco la data giusta?', 'Scegli uno spettacolo con più date o un\'esposizione: le mostre durano diverse settimane e lasciano libertà sul giorno della visita.'],
    ] : [
      ['Comment offrir des places de concert ?', 'Choisissez le spectacle, achetez les billets sur la billetterie officielle (Fnac Spectacles, site de l\'organisateur) puis offrez le billet électronique imprimé ou transféré par e-mail. Pour les grands concerts en Italie, les billets sont nominatifs : indiquez le nom de la personne à qui vous les offrez.'],
      ['Et si je ne connais pas la bonne date ?', 'Préférez un spectacle qui a plusieurs dates ou une exposition : elle dure plusieurs semaines et laisse le choix du jour de la visite.'],
      [`Quel budget pour offrir un concert ?`, `Les places des spectacles de cette sélection commencent à ${euro(minP || 0)}. Les grands concerts en stade ou en aréna dépassent souvent 60 €.`],
    ];
    const title = IT ? `Idee regalo${SEASON.it ? ` ${SEASON.it}` : ''}: biglietti per concerti e spettacoli ${parisDay.slice(0, 4) === '2026' ? '2027' : ''}`.trim()
      : `Offrir des places de concert${SEASON.fr ? ` ${SEASON.fr}` : ''} : idées cadeaux ${parisDay.slice(0, 4) === '2026' ? '2027' : ''}`.trim();
    write(url, layout({
      lang,
      title: pageTitle(title),
      description: IT ? `Idee regalo: ${pool.length} concerti, spettacoli e mostre con biglietti in vendita, da ${euro(minP || 0)}. Per budget e per città, con link diretto alla biglietteria.`
        : `Idées cadeaux : ${pool.length} concerts, spectacles et expositions avec billets en vente, dès ${euro(minP || 0)}. Par budget et par ville, avec le lien vers la billetterie.`,
      pathname: url,
      breadcrumbs: IT ? [] : [{ name: 'Idées cadeaux', url }],
      jsonLd: [itemList(big), faqLd(faq)],
      body: `<p class="eyebrow">${IT ? 'Idee regalo' : 'Idées cadeaux'}${SEASON[lang] ? ` · ${SEASON[lang].replace(/^(pour la |pour |per la |per )/, '')}` : ''}</p>
<h1>${IT ? `Regalare un concerto${SEASON.it ? ` <em>${SEASON.it}</em>` : ''}` : `Offrir des places de concert${SEASON.fr ? ` <em>${SEASON.fr}</em>` : ''}`}</h1>
<p class="lead">${IT ? `Un ricordo invece di un oggetto: ${pool.length} concerti, spettacoli e mostre con biglietti in vendita, scelti tra i grandi tour, per tutti i budget.` : `Un souvenir plutôt qu'un objet : ${pool.length} concerts, spectacles et expositions avec billets en vente, choisis parmi les grandes tournées, pour tous les budgets.`}</p>
<section><h2>${IT ? 'I grandi concerti da regalare' : 'Les grands concerts à offrir'}</h2>${grid(big, '')}</section>
${bands.map(([label, f]) => { const l = pick(pool, 10, f); return l.length ? `<section><h2>🎁 ${label}</h2>${ticketRows(l)}</section>` : ''; }).join('\n')}
${topCities.map((c) => { const l = pick(pool, 5, (e) => e.citySlug === c); return l.length >= 3 ? `<section><h2>${IT ? `Da regalare a ${esc(cityName(c))}` : `À offrir à ${esc(cityName(c))}`}</h2>${ticketRows(l)}</section>` : ''; }).join('\n')}
<section class="prose"><h2>${IT ? 'Consigli' : 'Nos conseils'}</h2><ul>${(IT ? ['Controlla la data con la persona (o scegli una mostra, più flessibile).', 'Aggiungi una notte in hotel vicino al luogo: un regalo completo, senza la corsa all\'ultima metro.', 'I biglietti elettronici si possono stampare e mettere in una busta.'] : ['Vérifiez discrètement la date avec la personne (ou choisissez une exposition, plus souple).', 'Ajoutez une nuit d\'hôtel près de la salle : un cadeau complet, sans la course au dernier métro.', 'Les billets électroniques s\'impriment et se glissent dans une enveloppe ou une carte.']).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>
<section><h2>${IT ? 'Domande frequenti' : 'Questions fréquentes'}</h2>${faqHtml(faq)}</section>
<p class="muted">${IT ? 'Link partner: possono farci guadagnare una commissione, senza costi aggiuntivi per te.' : 'Liens partenaires : ils peuvent nous valoir une commission, sans surcoût pour vous.'}</p>`,
    }));
  }
}

// 7. Week-ends concert en Italie : billet, vol depuis la France, hôtel près de la salle, visites, accès.
{
  const ORIGINS = [['PAR', 'Paris'], ['LYS', 'Lyon'], ['MRS', 'Marseille'], ['NCE', 'Nice']];
  const f = config.flights;
  for (const e of WEEKEND) {
    const url = `/week-end-concert/${e.slug}/`;
    const name = performersOf(e)[0];
    const day = startDay(e);
    const dep = addDays(day, -1);
    const ret = addDays(day, 1);
    const iata = f.iata[e.citySlug];
    const flights = ORIGINS.map(([o, n]) => ({ n, url: `${config.hotels.site}${f.search}${o}${ddmm(dep)}${iata}${ddmm(ret)}1` }));
    const hotel = hotelUrl({ place: `${e.venue}, ${e.city}`, from: dep, to: ret, lang: 'fr' });
    const acts = PARTNERS.filter(([key]) => (config.affiliates || {})[key]).map(([key, label]) => ({ label, ...partnerUrl(key, e.citySlug) })).filter((x) => x.url);
    const v = venueOf(e);
    const others = WEEKEND.filter((o) => o !== e && o.citySlug === e.citySlug).slice(0, 6);
    const dateTxt = fmtDate(e, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const faq = [
      [`Comment aller à ${e.city} pour le concert de ${name} ?`, `En avion depuis Paris, Lyon, Marseille ou Nice : les liens ci-dessus cherchent un vol aller le ${fmtDate(e, DAY, new Date(`${dep}T12:00:00Z`), dep)} et retour le ${fmtDate(e, DAY, new Date(`${ret}T12:00:00Z`), ret)}.`],
      ['Les billets de concert sont-ils nominatifs en Italie ?', 'Oui pour les grands concerts : le nom du spectateur figure sur le billet et une pièce d\'identité peut être demandée à l\'entrée. Achetez uniquement sur la billetterie officielle.'],
      [`Où dormir pour le concert de ${name} ?`, `Le plus simple est un hôtel près de ${e.venue} ou bien relié par le métro, pour rentrer à pied après le concert. Le lien hôtel est pré-rempli pour les nuits du ${fmtDate(e, { day: 'numeric', month: 'long', timeZone: 'UTC' }, new Date(`${dep}T12:00:00Z`), dep)} et du ${fmtDate(e, { day: 'numeric', month: 'long' })}.`],
    ];
    write(url, layout({
      title: pageTitle(`Week-end à ${e.city} pour ${name} (${fmtDate(e, { day: 'numeric', month: 'short', year: 'numeric' })}) : billets, vol, hôtel`),
      description: clipText(`Concert de ${name} à ${e.city} (${e.venue}) le ${dateTxt} : billets, vols depuis Paris, Lyon, Marseille et Nice, hôtel près de la salle et visites. Le week-end clé en main.`, 158),
      pathname: url,
      breadcrumbs: [{ name: 'Week-ends concert', url: '/week-end-concert/' }, { name: `${name} à ${e.city}`, url }],
      image: e.image,
      jsonLd: [faqLd(faq)],
      body: `<p class="eyebrow">Week-end concert · ${esc(e.city)}</p>
<h1>Week-end à ${esc(e.city)}&nbsp;: <em>${esc(name)} en concert</em></h1>
<p class="lead">${esc(name)} joue ${esc(e.venue.startsWith('Stadio') || e.venue.startsWith('Ippodromo') ? `au ${e.venue}` : `à ${e.venue}`)} le ${esc(dateTxt)}. Billets, vol, hôtel, visites&nbsp;: tout pour en faire un week-end, en quatre étapes.</p>
${e.image ? `<p><img src="${esc(e.image)}" alt="${esc(e.title)}" width="640" height="360" style="width:100%;max-width:640px;height:auto;border-radius:16px" loading="lazy"></p>` : ''}
<section><h2>1. 🎟️ Les billets</h2><p>${e.price > 0 ? `Places dès ${esc(euro(e.price))}. ` : ''}<a href="${e.url}">Fiche du concert</a>.</p>
<p>${fnacUrl(e) ? `<a class="btn btn-fnac" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">Acheter les billets <small>${esc(partnerName(e))} · lien partenaire</small></a>` : `<a class="btn" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">Billetterie officielle</a>`}</p></section>
<section><h2>2. ✈️ Le vol</h2><p>Aller la veille (${esc(fmtDate(e, { weekday: 'long', day: 'numeric', month: 'long' }, new Date(`${dep}T12:00:00Z`), dep))}), retour le lendemain (${esc(fmtDate(e, { weekday: 'long', day: 'numeric', month: 'long' }, new Date(`${ret}T12:00:00Z`), ret))}). Dates modifiables sur la page de recherche.</p>
<p class="actions">${flights.map((x) => `<a class="btn btn-ghost btn-small" href="${esc(x.url)}" target="_blank" rel="noopener">Depuis ${x.n}</a>`).join('')}</p></section>
${hotel ? `<section><h2>3. 🏨 L'hôtel</h2><p>Deux nuits près de ${esc(e.venue)}, pour rentrer à pied après le concert.</p><p><a class="btn btn-ghost" href="${esc(hotel)}" target="_blank" rel="noopener">Voir les hôtels autour de la salle</a></p></section>` : ''}
<section><h2>4. 🏛️ Sur place</h2>${acts.length ? `<p>Profitez de la journée pour visiter ${esc(e.city)}&nbsp;: musées, visites guidées, billets coupe-file.</p><p class="actions">${acts.map((a) => `<a class="btn btn-ghost btn-small" href="${esc(a.url)}" target="_blank" rel="sponsored nofollow noopener">${esc(a.label)}</a>`).join('')}</p>` : ''}
${v && ACCESS[v.slug] ? `<p><a href="/y-aller/${v.slug}/">🚇 Aller ${esc(e.venue.startsWith('Stadio') ? 'au' : 'à')} ${esc(e.venue)}&nbsp;: transports et retour après le concert →</a></p>` : ''}
<p><a href="/ville/${e.citySlug}/">Que faire à ${esc(e.city)}&nbsp;: tout l'agenda →</a></p></section>
<section><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>
${others.length ? `<section><h2>Autres week-ends concert à ${esc(e.city)}</h2>${chips(others.map((o) => ({ url: `/week-end-concert/${o.slug}/`, label: `${esc(performersOf(o)[0])} <small>${esc(fmtDate(o, { day: 'numeric', month: 'short' }))}</small>` })))}</section>` : ''}
<p class="muted">Liens partenaires (vols, hôtels, visites, billetterie) : ils peuvent nous valoir une commission, sans surcoût pour vous.</p>`,
    }));
  }
  if (WEEKEND.length) {
    const byCity = uniq(WEEKEND.map((e) => e.citySlug));
    write('/week-end-concert/', layout({
      title: pageTitle('Week-end concert en Italie : billets, vol et hôtel'),
      description: `${WEEKEND.length} grands concerts en Italie à transformer en week-end : ${uniq(WEEKEND.map((e) => performersOf(e)[0])).slice(0, 5).join(', ')}… Billets, vols depuis la France, hôtels près de la salle.`,
      pathname: '/week-end-concert/',
      breadcrumbs: [{ name: 'Week-ends concert', url: '/week-end-concert/' }],
      body: `<p class="eyebrow">Week-ends concert</p>
<h1>Un concert en Italie, <em>un week-end complet</em></h1>
<p class="lead">Les grands concerts de Milan, Rome ou Bologne, à une heure et demie d'avion de Paris&nbsp;: pour chacun, les billets, le vol depuis la France, l'hôtel près de la salle et les visites.</p>
${byCity.map((c) => { const l = WEEKEND.filter((e) => e.citySlug === c).sort((a, b) => a.startDate - b.startDate); return `<section><h2>${esc(l[0].city)}</h2>${chips(l.map((e) => ({ url: `/week-end-concert/${e.slug}/`, label: `${esc(performersOf(e)[0])} <small>${esc(fmtDate(e, { day: 'numeric', month: 'short', year: 'numeric' }))}</small>` })))}</section>`; }).join('\n')}`,
    }));
  }
  console.log(`Week-ends concert : ${WEEKEND.length} pages.`);
}

// 8. Espace presse : chiffres du baromètre, présentation à reprendre, logos, contact.
{
  const sn = globalThis.BARO_SNAP;
  const F = sn && sn.countries.FR;
  const I = sn && sn.countries.IT;
  const nEv = upcoming.filter((e) => !e.demo).length;
  const boiler = `${config.name} (allonsy.live) est un agenda en ligne des concerts, spectacles, festivals, expositions et matchs, en France et en Italie. Créé en novembre 2026, il réunit chaque nuit les programmes des billetteries Fnac Spectacles et TicketOne, les agendas ouverts des villes et des événements suivis par la rédaction : ${NF('fr-FR').format(nEv)} dates à venir dans ${NF('fr-FR').format(cities.length)} villes.`;
  write('/presse/', layout({
    title: pageTitle('Espace presse : chiffres, présentation et logos'),
    description: `Espace presse ${config.name} : chiffres du baromètre des sorties, présentation à reprendre, logos à télécharger et contact presse.`,
    pathname: '/presse/',
    breadcrumbs: [{ name: 'Presse', url: '/presse/' }],
    body: `<h1>Espace <em>presse</em></h1>
<p class="lead">Journalistes, blogueurs, créateurs&nbsp;: les chiffres, textes et logos d'${esc(config.name)}, libres de reprise avec un lien vers le site.</p>
<section class="prose"><h2>${esc(config.name)} en quelques mots</h2><p>${esc(boiler)}</p><p class="actions"><button class="btn btn-ghost btn-small" type="button" onclick="navigator.clipboard&&navigator.clipboard.writeText(this.closest('section').querySelector('p').textContent);this.textContent='Copié ✓'">Copier le texte</button></p></section>
${F ? `<section class="prose"><h2>Les derniers chiffres</h2><ul>
<li>${NF('fr-FR').format(F.in30)} sorties dans les 30 prochains jours en France, ${NF('fr-FR').format(I.in30)} en Italie.</li>
${F.cats.concerts.med && I.cats.concerts.med ? `<li>Prix médian d'un concert : ${esc(euro(F.cats.concerts.med))} en France, ${esc(euro(I.cats.concerts.med))} en Italie.</li>` : ''}
${F.cities[0] ? `<li>Ville la plus active : ${esc(F.cities[0].name)} (${F.cities[0].n} sorties en 30 jours).</li>` : ''}
</ul><p><a class="btn" href="/barometre/">Baromètre complet et CSV →</a></p></section>` : ''}
<section><h2>Logos</h2><p class="actions"><a class="btn btn-ghost btn-small" href="/assets/logo.svg" download>Logo SVG</a><a class="btn btn-ghost btn-small" href="/assets/logo-512.png" download>Logo PNG 512 px</a></p>
<p class="muted">Nom à écrire « Allonsy » ou « Allonsy.live » (et non « Allons-y »).</p></section>
<section class="prose"><h2>À votre disposition</h2><ul><li><a href="/barometre/">Baromètre mensuel des sorties</a> : chiffres par ville, prix, France et Italie.</li><li><a href="/integrer/">Agenda gratuit à intégrer</a> sur votre site.</li><li><a href="/a-propos/">À propos d'${esc(config.name)}</a>.</li></ul></section>
${config.legal && config.legal.email ? `<section><h2>Contact presse</h2><p><a href="mailto:${esc(config.legal.email)}">${esc(config.legal.email)}</a></p></section>` : ''}`,
  }));
}

// 9. Vacances scolaires (hiver, printemps, Toussaint) : sorties en famille par zone et par ville.
// Dates officielles dans data/vacances.json (calendrier du ministère de l'Éducation nationale) ; sans ce fichier, aucune page.
// Zones par département, d'après la répartition des académies (zone A, B, C).
{
  const VAC = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/vacances.json'), 'utf8')); } catch { return []; } })();
  const ZONE_DEP = {
    A: '25 39 70 90 24 33 40 47 64 03 15 43 63 21 58 71 89 07 26 38 73 74 19 23 87 01 42 69 16 17 79 86',
    B: '04 05 13 84 02 60 80 59 62 54 55 57 88 44 49 53 72 85 06 83 14 27 50 61 76 18 28 36 37 41 45 08 10 51 52 22 29 35 56 67 68',
    C: '77 93 94 11 30 34 48 66 75 09 12 31 32 46 65 81 82 78 91 92 95',
  };
  const depZone = {};
  for (const [z, l] of Object.entries(ZONE_DEP)) for (const d of l.split(' ')) depZone[d] = z;
  const zoneOfCity = new Map();
  for (const ci of cities) {
    const deps = upcoming.filter((e) => e.citySlug === ci.slug && e.countryCode === 'FR').map((e) => postalOf(e)).filter((p) => p.length === 5).map((p) => p.slice(0, 2));
    if (!deps.length) continue;
    const top = Object.entries(deps.reduce((m, d) => ({ ...m, [d]: (m[d] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1])[0][0];
    if (depZone[top]) zoneOfCity.set(ci.slug, depZone[top]);
  }
  const kids = (e) => isFamily(e) || (e.category === 'expositions' && !/\b(18 ans|adultes?)\b/i.test(textOf(e)));
  const MIN = 6;
  const hub = [];
  for (const p of VAC.filter((x) => x && x.slug && x.zones)) {
    const ends = Object.values(p.zones).map((d) => d[1]).sort();
    if (!ends.length || ends[ends.length - 1] < parisDay) continue;
    const dateFr = (d) => DTF('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));
    const byCity = [];
    for (const ci of cities) {
      const z = zoneOfCity.get(ci.slug);
      const span = z && p.zones[z];
      if (!span || span[1] < parisDay) continue;
      const from = Date.parse(`${span[0]}T00:00:00Z`);
      const to = Date.parse(`${span[1]}T23:59:59Z`);
      const list = upcoming.filter((e) => e.citySlug === ci.slug && !e.demo && kids(e) && e.startDate.getTime() <= to && e.until >= from
        && !(e.endDate && e.endDate - e.startDate > 200 * 864e5)).sort((a, b) => a.startDate - b.startDate);
      if (list.length >= MIN) byCity.push({ ci, z, span, list });
    }
    if (!byCity.length) continue;
    for (const { ci, z, span, list } of byCity) {
      const url = `/vacances-scolaires/${p.slug}/${ci.slug}/`;
      const free = list.filter((e) => e.price === 0).length;
      const faq = [
        [`Quand sont les ${lower(p.name)} à ${ci.name} ?`, `${ci.name} est en zone ${z} : les ${lower(p.name)} vont du ${dateFr(span[0])} au ${dateFr(span[1])}${p.year ? ` ${p.year}` : ''}.`],
        [`Que faire avec les enfants à ${ci.name} pendant les vacances ?`, `${plural(list.length, 'sortie')} en famille au programme, dont ${list.slice(0, 4).map((e) => e.title).join(', ')}.`],
        ...(free ? [[`Y a-t-il des sorties gratuites ?`, `Oui, ${plural(free, 'sortie gratuite')} : ${list.filter((e) => e.price === 0).slice(0, 3).map((e) => e.title).join(', ')}.`]] : []),
      ];
      write(url, layout({
        title: pageTitle(`${p.name} ${p.year || ''} à ${ci.name} : que faire avec les enfants ?`.replace(/\s+/g, ' ')),
        description: clipText(`${p.name} à ${ci.name} (zone ${z}, du ${dateFr(span[0])} au ${dateFr(span[1])}) : ${plural(list.length, 'sortie')} en famille, spectacles jeune public, expositions${free ? `, dont ${free} gratuites` : ''}.`, 158),
        pathname: url,
        breadcrumbs: [{ name: 'Vacances scolaires', url: '/vacances-scolaires/' }, { name: p.name, url: `/vacances-scolaires/${p.slug}/` }, { name: ci.name, url }],
        jsonLd: [itemList(list.slice(0, 30)), faqLd(faq)],
        body: `<p class="eyebrow">Zone ${z} · du ${esc(dateFr(span[0]))} au ${esc(dateFr(span[1]))}</p>
<h1>${esc(p.name)} à ${esc(ci.name)}&nbsp;: <em>que faire avec les enfants&nbsp;?</em></h1>
<p class="lead">${plural(list.length, 'sortie')} à partager en famille pendant les ${esc(lower(p.name))} à ${esc(ci.name)}&nbsp;: spectacles jeune public, cirque, contes, expositions${free ? `, dont ${plural(free, 'sortie gratuite')}` : ''}.</p>
${grid(list.filter((e) => e.image).slice(0, 12), '')}
<section><h2>Tout le programme des vacances</h2>${ticketRows(list, { showCity: false, max: 60 })}</section>
<section><h2>Questions fréquentes</h2>${faqHtml(faq)}</section>
<p><a href="/ville/${ci.slug}/en-famille/">Toutes les sorties en famille à ${esc(ci.name)} →</a></p>
${p.source ? `<p class="muted">Dates des vacances&nbsp;: <a href="${esc(p.source)}" target="_blank" rel="noopener nofollow">calendrier scolaire officiel</a>.</p>` : ''}`,
      }));
    }
    const purl = `/vacances-scolaires/${p.slug}/`;
    write(purl, layout({
      title: pageTitle(`${p.name} ${p.year || ''} : dates par zone et sorties en famille`.replace(/\s+/g, ' ')),
      description: clipText(`${p.name} : ${Object.entries(p.zones).map(([z, d]) => `zone ${z} du ${dateFr(d[0])} au ${dateFr(d[1])}`).join(', ')}. Les sorties en famille ville par ville.`, 158),
      pathname: purl,
      breadcrumbs: [{ name: 'Vacances scolaires', url: '/vacances-scolaires/' }, { name: p.name, url: purl }],
      body: `<h1>${esc(p.name)} ${esc(p.year || '')}&nbsp;: <em>que faire en famille&nbsp;?</em></h1>
<table class="sheet"><thead><tr><th scope="col">Zone</th><th scope="col">Dates</th></tr></thead><tbody>${Object.entries(p.zones).map(([z, d]) => `<tr><th scope="row">Zone ${z}</th><td>du ${esc(dateFr(d[0]))} au ${esc(dateFr(d[1]))}</td></tr>`).join('')}</tbody></table>
${['A', 'B', 'C'].map((z) => { const l = byCity.filter((x) => x.z === z); return l.length ? `<section><h2>Zone ${z}</h2>${chips(l.sort((a, b) => b.list.length - a.list.length).map((x) => ({ url: `${purl}${x.ci.slug}/`, label: `${esc(x.ci.name)} <small>${x.list.length}</small>` })))}</section>` : ''; }).join('\n')}
${p.source ? `<p class="muted">Dates&nbsp;: <a href="${esc(p.source)}" target="_blank" rel="noopener nofollow">calendrier scolaire officiel</a>.</p>` : ''}`,
    }));
    hub.push({ p, n: byCity.length, url: purl });
  }
  {
    write('/vacances-scolaires/', layout({
      noindex: !hub.length,
      title: pageTitle('Vacances scolaires : que faire en famille, ville par ville'),
      description: `Sorties en famille pendant les vacances scolaires : ${hub.map((h) => h.p.name).join(', ')}. Dates par zone et programme ville par ville.`,
      pathname: '/vacances-scolaires/',
      breadcrumbs: [{ name: 'Vacances scolaires', url: '/vacances-scolaires/' }],
      body: `<h1>Vacances scolaires&nbsp;: <em>que faire en famille&nbsp;?</em></h1>
${hub.length ? chips(hub.map((h) => ({ url: h.url, label: `${esc(h.p.name)} ${esc(h.p.year || '')} <small>${h.n} villes</small>` }))) : '<p>Le programme des prochaines vacances scolaires arrive bientôt. En attendant&nbsp;: <a href="/explorer/">toutes les sorties</a>.</p>'}`,
    }));
  }
  console.log(`Vacances scolaires : ${hub.length} période(s)${VAC.length ? '' : ' (data/vacances.json absent)'}.`);
}

// 10. Versions italiennes : barometro, stampa, agenda da incorporare, weekend concerto in Francia.
{
  const itP = (p) => fs.existsSync(path.join(DIST, p, 'index.html'));
  const NI = (n) => NF('it-IT').format(n);
  const eurI = (n) => NF('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
  const cnI = (slug, name) => cityName({ slug, name }, 'it');
  const sn = globalThis.BARO_SNAP;
  const MONTHS_IT = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  // Barometro (mois en cours, Italie d'abord).
  if (sn) {
    const I = sn.countries.IT;
    const F = sn.countries.FR;
    const label = `${MONTHS_IT[+sn.month.slice(5, 7) - 1]} ${sn.month.slice(0, 4)}`;
    const cityA = (c) => (itP(`/it/citta/${c.slug}/`) ? `<a href="/it/citta/${c.slug}/">${esc(cnI(c.slug, c.name))}</a>` : esc(cnI(c.slug, c.name)));
    const bar = (n, max) => `<span class="bar" style="--w:${Math.max(2, Math.round((n / max) * 100))}%"></span>`;
    const maxC = Math.max(...I.cities.map((c) => c.n), 1);
    const CAT_I = { concerts: 'Concerti', spectacles: 'Spettacoli', festivals: 'Festival', expositions: 'Mostre', sport: 'Sport' };
    const key = [
      `${NI(I.in30)} eventi nei prossimi 30 giorni in Italia, ${NI(F.in30)} in Francia.`,
      ...(I.cats.concerts.med && F.cats.concerts.med ? [`Prezzo mediano di un concerto: ${eurI(I.cats.concerts.med)} in Italia, ${eurI(F.cats.concerts.med)} in Francia.`] : []),
      ...(I.cities[0] ? [`Città più attiva: ${cnI(I.cities[0].slug, I.cities[0].name)} (${I.cities[0].n} eventi in 30 giorni).`] : []),
      ...(I.prices.length >= 2 ? [`Concerto meno caro in media: ${cnI(I.prices[0].slug, I.prices[0].name)} (${eurI(I.prices[0].med)}); il più caro: ${cnI(I.prices[I.prices.length - 1].slug, I.prices[I.prices.length - 1].name)} (${eurI(I.prices[I.prices.length - 1].med)}).`] : []),
      ...(I.fresh ? [`${NI(I.fresh)} nuove date annunciate in Italia dall'inizio del mese.`] : []),
    ];
    const cite = `Fonte: Barometro degli eventi Allonsy.live, ${label} (${abs('/it/barometro/')})`;
    write('/it/barometro/', layout({
      lang: 'it', pathname: '/it/barometro/',
      title: pageTitle(`Barometro degli eventi ${label}: concerti, prezzi e città`),
      description: clipText(`Barometro Allonsy di ${label}: ${key.slice(0, 2).join(' ')}`, 158),
      jsonLd: [{ '@context': 'https://schema.org', '@type': 'Dataset', name: `Barometro degli eventi Allonsy — ${label}`, description: key.join(' '), url: abs('/it/barometro/'), inLanguage: 'it',
        temporalCoverage: sn.month, spatialCoverage: ['Italia', 'Francia'], creator: { '@type': 'Organization', '@id': `${abs('/')}#organization`, name: config.name, url: abs('/') }, license: 'https://creativecommons.org/licenses/by/4.0/', isAccessibleForFree: true,
        distribution: [{ '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: abs(`/barometre/allonsy-barometre-${sn.month}.csv`) }] }],
      body: `<p class="eyebrow">Barometro degli eventi · ${esc(label)}</p>
<h1>Il barometro degli eventi: <em>${esc(label)}</em></h1>
<p class="lead">Ogni mese i numeri dell'agenda Allonsy: quanti eventi, dove e a che prezzo, in Italia e in Francia. Aggiornato ogni notte.</p>
<section class="prose baro-key"><h2>I numeri chiave</h2><ul>${key.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>
<section><h2>🇮🇹 Le città più attive in Italia</h2><div class="tscroll"><table class="sheet baro-t"><thead><tr><th scope="col">Città</th><th scope="col">Eventi (30 giorni)</th><th scope="col">Gratuiti</th></tr></thead><tbody>${I.cities.map((c) => `<tr><th scope="row">${cityA(c)}</th><td>${bar(c.n, maxC)} ${c.n}</td><td>${c.free}</td></tr>`).join('')}</tbody></table></div></section>
${I.prices.length ? `<section><h2>🇮🇹 Prezzo di un concerto, città per città</h2><p class="muted">Prezzo mediano dei posti meno cari, città con almeno 12 concerti con prezzo noto.</p><div class="tscroll"><table class="sheet baro-t"><thead><tr><th scope="col">Città</th><th scope="col">Prezzo mediano</th><th scope="col">Concerti</th></tr></thead><tbody>${I.prices.map((c) => `<tr><th scope="row">${cityA(c)}</th><td>${esc(eurI(c.med))}</td><td>${c.n}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
<section><h2>Italia e Francia, categoria per categoria</h2><div class="tscroll"><table class="sheet baro-t"><thead><tr><th scope="col">Categoria</th><th scope="col">🇮🇹 Date in arrivo</th><th scope="col">🇮🇹 Prezzo mediano</th><th scope="col">🇫🇷 Date in arrivo</th><th scope="col">🇫🇷 Prezzo mediano</th></tr></thead><tbody>${Object.keys(CAT_I).map((c) => `<tr><th scope="row">${CAT_I[c]}</th><td>${NI(I.cats[c].n)}</td><td>${I.cats[c].med ? esc(eurI(I.cats[c].med)) : '—'}</td><td>${NI(F.cats[c].n)}</td><td>${F.cats[c].med ? esc(eurI(F.cats[c].med)) : '—'}</td></tr>`).join('')}</tbody></table></div></section>
${I.venues.length ? `<section><h2>I luoghi più programmati (90 giorni)</h2><ol class="baro-l">${I.venues.slice(0, 10).map((v) => `<li>${itP(`/it/luogo/${v.slug}/`) ? `<a href="/it/luogo/${v.slug}/">${esc(v.name)}</a>` : esc(v.name)} (${esc(cnI('', v.city))}): ${v.n} date</li>`).join('')}</ol></section>` : ''}
${I.tours.length ? `<section><h2>I tour più grandi in Italia</h2><ol class="baro-l">${I.tours.map((a) => `<li>${artL('it', a.name) ? `<a href="${artL('it', a.name)}">${esc(a.name)}</a>` : esc(a.name)}: ${a.n} date</li>`).join('')}</ol></section>` : ''}
<aside class="cite"><h2>Citare il barometro</h2><p>I numeri sono liberamente riutilizzabili (licenza CC BY 4.0), con la menzione e il link:</p><p><code>${esc(cite)}</code></p><p class="actions"><a class="btn btn-ghost btn-small" href="/barometre/allonsy-barometre-${sn.month}.csv" download>⬇️ Scarica i dati (CSV)</a></p></aside>
<section class="prose"><h2>Metodo</h2><p>Il barometro conta gli eventi in arrivo pubblicati su ${esc(config.name)}: cataloghi delle biglietterie TicketOne e Fnac Spectacles, agende aperte delle città (Bologna, Parigi, Nantes…), OpenAgenda ed eventi seguiti dalla redazione. Non pretende di censire tutto, ma i metodi restano uguali da un mese all'altro.</p><p><a href="/barometre/" hreflang="fr" lang="fr">Versione francese e archivio dei mesi precedenti</a></p></section>`,
    }));
  }
  // Stampa
  {
    const I = sn && sn.countries.IT;
    const F = sn && sn.countries.FR;
    const boiler = `${config.name} (allonsy.live) è un'agenda online di concerti, spettacoli, festival, mostre e partite, in Francia e in Italia. Nata a novembre 2026, raccoglie ogni notte i programmi delle biglietterie TicketOne e Fnac Spectacles, le agende aperte delle città e gli eventi segnalati dagli organizzatori: ${NI(upcoming.filter((e) => !e.demo).length)} eventi in arrivo, con date, luoghi, prezzi e link ai biglietti ufficiali.`;
    write('/it/stampa/', layout({
      lang: 'it', pathname: '/it/stampa/',
      title: pageTitle('Area stampa: numeri, presentazione e loghi'),
      description: `Area stampa ${config.name}: numeri del barometro degli eventi, testo di presentazione, loghi da scaricare e contatto stampa.`,
      body: `<h1>Area <em>stampa</em></h1>
<p class="lead">Giornalisti, blogger, creator: numeri, testi e loghi di ${esc(config.name)}, liberamente riutilizzabili con un link al sito.</p>
<section class="prose"><h2>${esc(config.name)} in breve</h2><p>${esc(boiler)}</p></section>
${I ? `<section class="prose"><h2>Gli ultimi numeri</h2><ul>
<li>${NI(I.in30)} eventi nei prossimi 30 giorni in Italia, ${NI(F.in30)} in Francia.</li>
${I.cats.concerts.med && F.cats.concerts.med ? `<li>Prezzo mediano di un concerto: ${esc(eurI(I.cats.concerts.med))} in Italia, ${esc(eurI(F.cats.concerts.med))} in Francia.</li>` : ''}
${I.cities[0] ? `<li>Città più attiva: ${esc(cnI(I.cities[0].slug, I.cities[0].name))} (${I.cities[0].n} eventi in 30 giorni).</li>` : ''}
</ul><p><a class="btn" href="/it/barometro/">Barometro completo →</a></p></section>` : ''}
<section><h2>Loghi</h2><p class="actions"><a class="btn btn-ghost btn-small" href="/assets/logo.svg" download>Logo SVG</a><a class="btn btn-ghost btn-small" href="/assets/logo-512.png" download>Logo PNG 512 px</a></p>
<p class="muted">Il nome si scrive «Allonsy» o «Allonsy.live».</p></section>
<section class="prose"><h2>A vostra disposizione</h2><ul><li><a href="/it/barometro/">Barometro mensile degli eventi</a>: numeri per città, prezzi, Italia e Francia.</li><li><a href="/it/incorpora/">Agenda gratuita da incorporare</a> sul vostro sito.</li><li><a href="/it/notizie/">Notizie</a>: nuove date e tour, ogni giorno.</li></ul></section>
${config.legal && config.legal.email ? `<section><h2>Contatto stampa</h2><p><a href="mailto:${esc(config.legal.email)}">${esc(config.legal.email)}</a></p></section>` : ''}`,
    }));
  }
  // Agenda da incorporare (Italie : città, luoghi, artisti).
  {
    const embeds = [];
    const dI = (e) => DTF('it-IT', { timeZone: e.start.length === 10 ? 'UTC' : e.timezone || 'UTC', day: 'numeric', month: 'short' }).format(e.startDate);
    const embedIt = (pathname, title, list, back) => {
      const l = list.filter((e) => !e.demo && !e.past && !e.tbc && e.countryCode === 'IT' && !(e.endDate && e.endDate - e.startDate > 4 * 864e5) && e.startDate >= NOW - 864e5)
        .sort((a, b) => a.startDate - b.startDate).slice(0, 12);
      if (l.length < 2 || !itP(back)) return;
      embeds.push([pathname, title]);
      const items = l.map((e) => `<li><a href="${abs(UI.it.eventUrl(e.slug))}?utm_source=widget"><time>${esc(dI(e))}</time><span><b>${esc(e.title)}</b><small>${esc(e.venue)}, ${esc(cnI(e.citySlug, e.city))}${e.price === 0 ? ' · Gratis' : e.price > 0 ? ` · da ${esc(eurI(e.price))}` : ''}</small></span></a></li>`).join('');
      fs.mkdirSync(path.join(DIST, pathname), { recursive: true });
      fs.writeFileSync(path.join(DIST, pathname, 'index.html'), `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — ${esc(config.name)}</title><base target="_blank">
<style>*{box-sizing:border-box}body{margin:0;font:15px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#12131f;background:#fff}.dark{background:#12131f;color:#f4f4f8}h1{font-size:15px;margin:0;padding:12px 14px;border-bottom:1px solid #0001}ol{list-style:none;margin:0;padding:0}li a{display:flex;gap:12px;padding:10px 14px;border-bottom:1px solid #0001;color:inherit;text-decoration:none}li a:hover{background:#6c4dff12}time{flex:0 0 52px;font-weight:700;color:#6c4dff}.dark time{color:#a996ff}span{display:flex;flex-direction:column;min-width:0}b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}small{opacity:.7;font-size:13px}footer a{display:block;padding:10px 14px;font-size:13px;color:#6c4dff;text-decoration:none;font-weight:600}.dark footer a{color:#a996ff}</style></head>
<body><h1>📅 ${esc(title)}</h1><ol>${items}</ol><footer><a href="${abs(back)}?utm_source=widget">Tutto il programma su Allonsy.live →</a></footer>
<script>var q=new URLSearchParams(location.search);if(q.get('theme')==='dark')document.body.className='dark';var n=+q.get('n');if(n>0)[].slice.call(document.querySelectorAll('li')).forEach(function(li,i){if(i>=n)li.remove()});</script></body></html>`);
    };
    for (const ci of cities.filter((c) => c.countryCode === 'IT' || upcoming.some((e) => e.citySlug === c.slug && e.countryCode === 'IT'))) embedIt(`/it/incorpora/citta/${ci.slug}/`, `Prossimi eventi a ${cnI(ci.slug, ci.name)}`, upcoming.filter((e) => e.citySlug === ci.slug), `/it/citta/${ci.slug}/`);
    for (const v of venuePages.values()) embedIt(`/it/incorpora/luogo/${v.slug}/`, `Prossime date · ${v.name}`, v.list, `/it/luogo/${v.slug}/`);
    for (const [name, l] of artists) if (!TEAMS_IT.has(name)) embedIt(`/it/incorpora/artista/${slugify(name)}/`, `Prossime date · ${name}`, l, `/it/artista/${slugify(name)}/`);
    fs.writeFileSync(path.join(DIST, 'assets/incorpora.json'), JSON.stringify(embeds));
    const first = embeds.find((x) => x[0].includes('/citta/milan/')) || embeds[0] || ['/it/', 'Allonsy'];
    {
      write('/it/incorpora/', layout({
        lang: 'it', pathname: '/it/incorpora/',
        title: pageTitle('Agenda gratuita da incorporare sul tuo sito: luogo, città, artista'),
        description: 'Mostra gratis le prossime date del tuo locale, della tua città o del tuo artista sul tuo sito: un riquadro da copiare e incollare, aggiornato ogni notte.',
        body: `<p class="eyebrow">Gratis · senza registrazione</p>
<h1>La tua agenda <em>sul tuo sito</em></h1>
<p class="lead">Locale, ufficio turistico, comune, artista, blog: mostra le prossime date sul tuo sito con un semplice copia e incolla. Il riquadro si aggiorna da solo ogni notte.</p>
<section class="widget-gen">
  <h2>1. Scegli l'agenda</h2>
  <p><label for="wg-q">Luogo, città o artista</label><br><input id="wg-q" type="search" placeholder="Es.: Unipol Forum, Milano, Vasco Rossi…" autocomplete="off" list="wg-list"><datalist id="wg-list"></datalist></p>
  <p><label>Numero di date <select id="wg-n"><option>5</option><option selected>8</option><option>12</option></select></label> <label>Tema <select id="wg-t"><option value="">Chiaro</option><option value="dark">Scuro</option></select></label></p>
  <h2>2. Anteprima</h2>
  <iframe id="wg-prev" title="Anteprima dell'agenda" src="${first[0]}?n=8" width="100%" height="460" style="border:1px solid var(--line);border-radius:12px;max-width:420px" loading="lazy"></iframe>
  <h2>3. Copia questo codice sul tuo sito</h2>
  <textarea id="wg-code" rows="5" readonly style="width:100%;max-width:760px;font:13px monospace"></textarea>
  <p><button class="btn" type="button" id="wg-copy">Copia il codice</button></p>
</section>
<section class="prose"><h2>Domande frequenti</h2>${faqHtml([
  ['È davvero gratis?', 'Sì. Unica condizione: lasciare la riga «Agenda di Allonsy.live» sotto il riquadro.'],
  ['Le mie date non compaiono?', 'Il riquadro mostra le date pubblicate su Allonsy. Segnala le tue gratuitamente: compaiono nel riquadro dopo la verifica.'],
  ['Funziona con WordPress, Wix o Squarespace?', 'Sì: incolla il codice in un blocco «HTML personalizzato» (WordPress), «Incorpora codice» (Wix) o «Blocco di codice» (Squarespace).'],
])}</section>
<p><a href="${PROMO_ON ? PROMO_URLS.it : '/publier/'}"${PROMO_ON ? '' : ' hreflang="fr"'}>${PROMO_ON ? 'Per gli organizzatori' : 'Pubblica gratis il tuo evento'} →</a></p>
<script>
(function(){var all=[],q=document.getElementById('wg-q'),dl=document.getElementById('wg-list'),n=document.getElementById('wg-n'),t=document.getElementById('wg-t'),pv=document.getElementById('wg-prev'),code=document.getElementById('wg-code'),cur=${JSON.stringify(first).replace(/</g, '\\u003c')};
function upd(){var src=location.origin+cur[0]+'?n='+n.value+(t.value?'&theme='+t.value:'');pv.src=src;var back=cur[0].replace('/it/incorpora/','/it/');code.value='<iframe src="'+src+'" width="100%" height="'+(70+64*n.value)+'" style="border:0;max-width:480px" loading="lazy" title="'+cur[1].replace(/"/g,'')+'"></iframe>\\n<p style="font:13px sans-serif;margin:4px 0 0"><a href="'+location.origin+back+'">Agenda di Allonsy.live</a></p>';}
fetch('/assets/incorpora.json').then(function(r){return r.json()}).then(function(l){all=l;});
q.addEventListener('input',function(){var v=q.value.toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'');if(v.length<2){dl.innerHTML='';return;}var m=all.filter(function(x){return x[1].toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').indexOf(v)>=0}).slice(0,12);dl.innerHTML=m.map(function(x){return '<option value="'+x[1].replace(/"/g,'&quot;')+'">'}).join('');var hit=all.filter(function(x){return x[1]===q.value})[0];if(hit){cur=hit;upd();}});
n.addEventListener('change',upd);t.addEventListener('change',upd);document.getElementById('wg-copy').addEventListener('click',function(){code.select();navigator.clipboard&&navigator.clipboard.writeText(code.value);this.textContent='Copiato ✓';});upd();})();
</script>`,
      }));
    }
    console.log(`Agenda da incorporare : ${embeds.length} riquadri.`);
  }
  // Weekend concerto in Francia : grands concerts en France, vol depuis l'Italie, hôtel, visites.
  {
    const IATA_FR = { paris: 'PAR', lyon: 'LYS', marseille: 'MRS', nice: 'NCE', bordeaux: 'BOD', toulouse: 'TLS', lille: 'LIL', nantes: 'NTE', montpellier: 'MPL', strasbourg: 'SXB' };
    const ORIG = [['MIL', 'Milano'], ['ROM', 'Roma'], ['NAP', 'Napoli'], ['VCE', 'Venezia']];
    const f = config.flights;
    const cand = upcoming.filter((e) => !e.demo && !e.tbc && e.countryCode === 'FR' && ['concerts', 'festivals'].includes(e.category) && IATA_FR[e.citySlug]
      && BIG_HALL.test(e.venue || '') && !/th[ée][âa]tre|auditorium|op[ée]ra/i.test(e.venue || '') && performersOf(e).length && (fnacUrl(e) || e.ticketUrl) && e.startDate - NOW > 7 * 864e5
      && !NOT_TOP.test(`${e.title} ${performersOf(e)[0]}`));
    const sc = (e) => (/\b(stade|accor|d[ée]fense|v[ée]lodrome|groupama|parc des princes)\b/i.test(e.venue) ? 6 : 0) + (e.image ? 2 : 0) + (!e.source ? 3 : 0) + Math.min(3, (e.price || 0) / 30);
    const WK = [];
    const seen = new Set();
    for (const e of cand.sort((a, b) => sc(b) - sc(a))) { const k = `${slugify(performersOf(e)[0])}|${e.citySlug}`; if (seen.has(k)) continue; seen.add(k); WK.push(e); if (WK.length >= 30) break; }
    const dI = (e, day, o) => DTF('it-IT', { timeZone: 'UTC', ...o }).format(new Date(`${day}T12:00:00Z`));
    for (const e of WK) {
      const url = `/it/weekend-concerto/${e.slug}/`;
      const name = performersOf(e)[0];
      const day = startDay(e);
      const dep = addDays(day, -1);
      const ret = addDays(day, 1);
      const city = cnI(e.citySlug, e.city);
      const flights = ORIG.map(([o, n]) => ({ n, url: `${config.hotels.site}${f.search}${o}${ddmm(dep)}${IATA_FR[e.citySlug]}${ddmm(ret)}1` }));
      const hotel = hotelUrl({ place: `${e.venue}, ${e.city}`, from: dep, to: ret, lang: 'it' });
      const acts = PARTNERS.filter(([key]) => (config.affiliates || {})[key]).map(([key, label]) => ({ label, ...partnerUrl(key, e.citySlug) })).filter((x) => x.url);
      const dateTxt = dI(e, day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      const others = WK.filter((o) => o !== e && o.citySlug === e.citySlug).slice(0, 6);
      const faq = [
        [`Come arrivare a ${city} per il concerto di ${name}?`, `In aereo da Milano, Roma, Napoli o Venezia: i link qui sopra cercano un volo di andata il ${dI(e, dep, { day: 'numeric', month: 'long' })} e di ritorno il ${dI(e, ret, { day: 'numeric', month: 'long' })}.`],
        ['I biglietti per i concerti in Francia sono nominativi?', 'Di solito no, ma per i grandi concerti possono esserlo: acquista solo dalla biglietteria ufficiale e conserva un documento d\'identità.'],
        [`Dove dormire per il concerto di ${name}?`, `La soluzione più comoda è un hotel vicino a ${e.venue} o ben collegato con la metro, per rientrare a piedi dopo il concerto.`],
      ];
      write(url, layout({
        lang: 'it', pathname: url, image: e.image,
        title: pageTitle(`Weekend a ${city} per ${name} (${dI(e, day, { day: 'numeric', month: 'short', year: 'numeric' })}): biglietti, volo, hotel`),
        description: clipText(`Concerto di ${name} a ${city} (${e.venue}) ${dateTxt}: biglietti, voli da Milano, Roma, Napoli e Venezia, hotel vicino al luogo e visite. Il weekend chiavi in mano.`, 158),
        jsonLd: [faqLd(faq)],
        body: `<p class="eyebrow">Weekend concerto · ${esc(city)}</p>
<h1>Weekend a ${esc(city)}: <em>${esc(name)} in concerto</em></h1>
<p class="lead">${esc(name)} suona a ${esc(e.venue)} ${esc(dateTxt)}. Biglietti, volo, hotel, visite: tutto per trasformarlo in un weekend, in quattro passi.</p>
${e.image ? `<p><img src="${esc(e.image)}" alt="${esc(e.title)}" width="640" height="360" style="width:100%;max-width:640px;height:auto;border-radius:16px" loading="lazy"></p>` : ''}
<section><h2>1. 🎟️ I biglietti</h2><p>${e.price > 0 ? `Posti da ${esc(eurI(e.price))}. ` : ''}<a href="${e.url}" hreflang="fr">Scheda del concerto (in francese)</a>.</p>
<p>${fnacUrl(e) ? `<a class="btn btn-fnac" href="${esc(fnacUrl(e))}" target="_blank" rel="noopener nofollow sponsored">Acquista i biglietti <small>${esc(partnerName(e))} · link partner</small></a>` : `<a class="btn" href="${esc(e.ticketUrl)}" target="_blank" rel="noopener nofollow sponsored">Biglietteria ufficiale</a>`}</p></section>
<section><h2>2. ✈️ Il volo</h2><p>Andata il giorno prima (${esc(dI(e, dep, { weekday: 'long', day: 'numeric', month: 'long' }))}), ritorno il giorno dopo (${esc(dI(e, ret, { weekday: 'long', day: 'numeric', month: 'long' }))}). Date modificabili sul sito di ricerca.</p>
<p class="actions">${flights.map((x) => `<a class="btn btn-ghost btn-small" href="${esc(x.url)}" target="_blank" rel="noopener">Da ${x.n}</a>`).join('')}</p></section>
${hotel ? `<section><h2>3. 🏨 L'hotel</h2><p>Due notti vicino a ${esc(e.venue)}, per rientrare a piedi dopo il concerto.</p><p><a class="btn btn-ghost" href="${esc(hotel)}" target="_blank" rel="noopener">Vedi gli hotel vicino al luogo</a></p></section>` : ''}
<section><h2>4. 🏛️ Sul posto</h2>${acts.length ? `<p>Approfitta della giornata per visitare ${esc(city)}: musei, visite guidate, biglietti salta fila.</p><p class="actions">${acts.map((a) => `<a class="btn btn-ghost btn-small" href="${esc(a.url)}" target="_blank" rel="sponsored nofollow noopener">${esc(a.label)}</a>`).join('')}</p>` : ''}
${itP(`/it/citta/${e.citySlug}/`) ? `<p><a href="/it/citta/${e.citySlug}/">Cosa fare a ${esc(city)}: tutta l'agenda →</a></p>` : ''}</section>
<section><h2>Domande frequenti</h2>${faqHtml(faq)}</section>
${others.length ? `<section><h2>Altri weekend concerto a ${esc(city)}</h2>${chips(others.map((o) => ({ url: `/it/weekend-concerto/${o.slug}/`, label: `${esc(performersOf(o)[0])} <small>${esc(dI(o, startDay(o), { day: 'numeric', month: 'short' }))}</small>` })))}</section>` : ''}
<p class="muted">Link partner (voli, hotel, visite, biglietteria): possono farci guadagnare una commissione, senza costi aggiuntivi per te.</p>`,
      }));
    }
    {
      write('/it/weekend-concerto/', layout({
        lang: 'it', pathname: '/it/weekend-concerto/', noindex: !WK.length,
        title: pageTitle('Weekend concerto in Francia: biglietti, volo e hotel'),
        description: `${WK.length} grandi concerti in Francia da trasformare in un weekend: ${uniq(WK.map((e) => performersOf(e)[0])).slice(0, 5).join(', ')}… Biglietti, voli dall'Italia, hotel vicino al luogo.`,
        body: `<p class="eyebrow">Weekend concerto</p>
<h1>Un concerto in Francia, <em>un weekend completo</em></h1>
<p class="lead">I grandi concerti di Parigi, Lione o Marsiglia, a un'ora e mezza di volo da Milano o Roma: per ognuno, i biglietti, il volo dall'Italia, l'hotel vicino al luogo e le visite.</p>
${uniq(WK.map((e) => e.citySlug)).map((c) => { const l = WK.filter((e) => e.citySlug === c).sort((a, b) => a.startDate - b.startDate); return `<section><h2>${esc(cnI(c, l[0].city))}</h2>${chips(l.map((e) => ({ url: `/it/weekend-concerto/${e.slug}/`, label: `${esc(performersOf(e)[0])} <small>${esc(dI(e, startDay(e), { day: 'numeric', month: 'short' }))}</small>` })))}</section>`; }).join('\n')}
<p><a href="/it/concerti-in-francia/">Tutti i concerti in Francia degli artisti in tour in Italia →</a></p>`,
      }));
    }
    globalThis.IT_WEEKEND_N = WK.length;
    console.log(`Weekend concerto (IT) : ${WK.length} pagine.`);
  }
}

// Nombre de fichiers publiés : Cloudflare en accepte 100 000 au plus (Workers Paid). Écrit dans /assets/build-diag.json.
{
  const countFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, d) => n + (d.isDirectory() ? countFiles(path.join(dir, d.name)) : 1), 0);
  const files = countFiles(DIST) + 2;
  fs.writeFileSync(path.join(DIST, 'assets', 'build-diag.json'), JSON.stringify({ date: NOW.toISOString(), files, events: events.length, upcoming: upcoming.length, sitemap: pages.length }));
  console.log(`Fichiers publiés : ${files} (limite Cloudflare : 100 000).`);
  if (files > 95000) console.log('ATTENTION : proche de la limite de 100 000 fichiers de Cloudflare — baisser les plafonds des imports.');
}
const SW_VERSION = NOW.getTime().toString(36);
fs.writeFileSync(path.join(DIST, 'sw.js'), `// Service worker ${config.name} : pages en réseau d'abord (copie hors ligne), fichiers statiques depuis le cache.
const V = '${SW_VERSION}';
const PAGES = 'pages-' + V, ASSETS = 'assets-' + V;
const PRECACHE = ['/', '/hors-ligne/', '/favoris/', '/assets/style.css', '/assets/search.js', '/assets/app.js', '/assets/logo.svg'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(PAGES).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => !k.endsWith(V)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname === '/sw.js' || url.pathname.startsWith('/go/')) return; // /go/ : redirection vers la billetterie, jamais en cache
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(PAGES).then((c) => c.put(req, copy)).then(() => trim(PAGES, 60)); }
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match('/hors-ligne/'))));
    return;
  }
  if (url.pathname.startsWith('/assets/') && !url.pathname.endsWith('.json')) {
    e.respondWith(caches.open(ASSETS).then((c) => c.match(req).then((hit) => {
      const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()).then(() => trim(ASSETS, 200)); return res; });
      return hit || net;
    })));
  }
});
async function trim(name, max) {
  const c = await caches.open(name);
  const keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await c.delete(k);
}
`);

// Archive publiée pour la construction suivante (lue par fetch-archive.js) : événements importés,
// du jour et archivés, jusqu'à ARCHIVE_DAYS jours après leur fin.
const slugOf = new Map(events.filter((e) => e.source).map((e) => [srcKey(e), e.slug]));
if (fs.existsSync(FNAC_DIAG)) fs.copyFileSync(FNAC_DIAG, path.join(DIST, 'assets/fnac-diag.json'));
const T1_DIAG = path.join(ROOT, 'data/ticketone-diag.json');
if (fs.existsSync(T1_DIAG)) fs.copyFileSync(T1_DIAG, path.join(DIST, 'assets/ticketone-diag.json'));
fs.writeFileSync(path.join(DIST, 'assets/festivals.json'), JSON.stringify(festMemoryOut));
fs.writeFileSync(path.join(DIST, 'assets/archive.json'), JSON.stringify(apiEvents
  .filter((e) => Date.now() - Date.parse((e.end || e.start).slice(0, 10)) <= ARCHIVE_DAYS * 864e5)
  .map(({ stale, ...e }) => ({ ...e, ...(slugOf.has(srcKey(e)) && { slug: slugOf.get(srcKey(e)) }) }))));

// sitemap.xml et robots.txt
const today = NOW.toISOString().slice(0, 10);
// Titres en double (deux fiches au nom identique ou coupé au même endroit) : on ajoute ce qui les distingue
// (le lieu, sinon la date, sinon les mots propres à l'adresse de la page), pour que Google garde chaque page.
{
  const byTitle = new Map();
  const fileOf = (p) => path.join(DIST, p, p.endsWith('/') ? 'index.html' : '');
  const htmlOf = new Map();
  for (const p of pages) {
    if (!p.endsWith('/')) continue;
    const h = fs.readFileSync(fileOf(p), 'utf8');
    const t = (h.match(/<title>([\s\S]*?)<\/title>/) || [])[1];
    if (!t) continue;
    if (!byTitle.has(t)) byTitle.set(t, []);
    byTitle.get(t).push(p);
  }
  const ldEvent = (h) => {
    for (const m of h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      try { const j = JSON.parse(m[1]); const o = (Array.isArray(j) ? j : j['@graph'] || [j]).find((x) => x && x.startDate && x.location); if (o) return o; } catch { /* ignoré */ }
    }
    return null;
  };
  const langOfP = (p) => (/^\/it\//.test(p) ? 'it' : /^\/en\//.test(p) ? 'en' : 'fr');
  const words = (p) => p.split('/').filter((x) => x && !/^\d{4}$/.test(x)).pop().split('-');
  let fixed = 0;
  for (const [t, list] of byTitle) {
    if (list.length < 2) continue;
    const hs = list.map((p) => { const h = htmlOf.get(p) || fs.readFileSync(fileOf(p), 'utf8'); htmlOf.set(p, h); return h; });
    const lds = hs.map(ldEvent);
    const cands = [
      (i) => lds[i] && lds[i].location && lds[i].location.name,
      (i) => lds[i] && lds[i].startDate && DTF({ fr: 'fr-FR', it: 'it-IT', en: 'en-GB' }[langOfP(list[i])], { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${lds[i].startDate.slice(0, 10)}T12:00:00Z`)),
      (i) => { const common = words(list[(i + 1) % list.length]); const own = words(list[i]).filter((w) => !common.includes(w)); return own.length ? capF(own.join(' ')) : ''; },
    ];
    const pick = cands.find((f) => { const v = list.map((_, i) => f(i) || ''); return v.every(Boolean) && new Set(v).size === v.length; });
    if (!pick) continue;
    const base = t.replace(new RegExp(` \\| ${config.name}$`), '');
    list.forEach((p, i) => {
      const nt = `${base} · ${esc(pick(i))}`;
      const h = hs[i].replace(`<title>${t}</title>`, `<title>${nt}</title>`).replace(`<meta property="og:title" content="${t}">`, `<meta property="og:title" content="${nt}">`);
      fs.writeFileSync(fileOf(p), h);
      fixed++;
    });
  }
  console.log(`Titres en double rendus uniques : ${fixed}.`);
}
// Dates de modification gardées d'une construction à l'autre (copie publiée, récupérée par fetch-archive.js).
const prevMod = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/lastmod.live.json'), 'utf8')); } catch { return {}; } })();
const lastmod = Object.fromEntries(pages.map((p) => {
  const h = pageHash.get(p);
  const prev = prevMod[p];
  return [p, [h, prev && prev[0] === h ? prev[1] : today]];
}));
fs.writeFileSync(path.join(DIST, 'assets/lastmod.json'), JSON.stringify(lastmod));
// Sitemap « priorité » : un site jeune n'a qu'un petit budget d'exploration chez Google. Le sitemap ne lui signale donc
// que les pages qui durent et comptent : villes, artistes en tournée, salles actives, guides, et les grands événements
// (stades, arénas, festivals, matchs, grandes tournées, fiches de la rédaction) ou les expositions qui durent.
// Les autres fiches restent en ligne, indexables et liées depuis le site : Google les trouve en suivant les liens.
const SITEMAP_SKIP = new Set();
{
  const evOf = new Map();
  for (const e of events) { evOf.set(e.url, e); evOf.set(UI.it.eventUrl(e.slug), e); evOf.set(UI.en.eventUrl(e.slug), e); }
  const artN = new Map([...artists].map(([n, l]) => [artistUrl(n), l.filter((e) => !e.past && !e.tbc).length]));
  const venN = new Map([...venuePages.values()].map((v) => [`/lieu/${v.slug}/`, v.list.filter((e) => !e.past && !e.tbc).length]));
  const st = { ev: 0, evKeep: 0, art: 0, ven: 0 };
  for (const p of pages) {
    if (GSC_KEEP.has(p)) continue;
    if (/^\/(evenement|it\/evento|en\/event)\//.test(p)) {
      st.ev++;
      const e = evOf.get(p);
      if (e && keepEv(e)) st.evKeep++; else SITEMAP_SKIP.add(p);
    } else if (artN.has(p) && artN.get(p) < 2) { SITEMAP_SKIP.add(p); st.art++; }
    else if (venN.has(p) && venN.get(p) < 5) { SITEMAP_SKIP.add(p); st.ven++; }
  }
  console.log(`Sitemap priorité : ${st.evKeep} fiches d'événements gardées sur ${st.ev} ; écartées du sitemap (toujours en ligne) : ${st.ev - st.evKeep} fiches, ${st.art} artistes à une date, ${st.ven} salles peu actives.`);
}
// Petites fiches d'événements hors sitemap : noindex, follow. Elles restent en ligne
// et liées pour les visiteurs, mais Google ne les met plus dans sa file d'attente : son temps de visite va aux pages principales.
{
  const NOINDEX_RE = /^\/(evenement|it\/evento|en\/event)\//;
  const drop = new Set();
  for (const p of SITEMAP_SKIP) {
    if (!NOINDEX_RE.test(p) || GSC_KEEP.has(p)) continue;
    const f = path.join(DIST, p, 'index.html');
    const h = fs.readFileSync(f, 'utf8');
    const h2 = h.replace(/<link rel="canonical" href="[^"]*">/, '<meta name="robots" content="noindex, follow">');
    if (h2 !== h) { fs.writeFileSync(f, h2); drop.add(p); }
  }
  for (let i = pages.length - 1; i >= 0; i--) if (drop.has(pages[i])) pages.splice(i, 1);
  console.log(`Petites fiches passées en noindex : ${drop.size}.`);
}
// Pages proposées à Google (décision du 31/12/2026 : Google avait lu puis écarté plus de 10 000 pages). Seules les meilleures pages
// françaises et les trois accueils restent ouverts ; liste et règles dans data/google.json. Les autres pages restent en ligne, liées
// et visibles dans les autres moteurs (Bing, DuckDuckGo) : la consigne ne s'adresse qu'à Google. Pour revenir en arrière : supprimer data/google.json.
{
  const G = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data/google.json'), 'utf8')); } catch { return null; } })();
  if (G && G.paths && G.paths.length) {
    const open = new Set(G.paths);
    const cityOpen = new Set(G.villes || []);
    for (const [n, l] of artists) if (l.filter((e) => !e.past && !e.tbc && e.countryCode === 'FR').length >= (G.artisteMinDates || 8)) open.add(artistUrl(n));
    const isOpen = (p) => p === '/it/' || p === '/en/' || open.has(p) || (p.startsWith('/ville/') ? cityOpen.has(p.split('/')[2]) : !/^\/(it|en|evenement|lieu|artiste)\//.test(p));
    let shut = 0;
    for (const p of new Set([...pages, ...unlisted])) {
      const f = path.join(DIST, p, p.endsWith('/') ? 'index.html' : '');
      if (!fs.existsSync(f)) continue;
      const h = fs.readFileSync(f, 'utf8');
      // Versions traduites : seulement entre pages ouvertes.
      const alts = [...h.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">\n?/g)].filter((m) => m[1] !== 'x-default');
      const ok = isOpen(p);
      let h2 = !ok || alts.some((m) => !isOpen(m[2].replace(SITE_URL, ''))) ? h.replace(/<link rel="alternate" hreflang="[^"]+" href="[^"]+">\n?/g, '') : h;
      if (!ok) { h2 = h2.replace(/<link rel="canonical" href="[^"]*">/, '$&\n<meta name="googlebot" content="noindex, follow">'); SITEMAP_SKIP.add(p); shut++; }
      if (h2 !== h) fs.writeFileSync(f, h2);
    }
    console.log(`Google : ${pages.filter((p) => !SITEMAP_SKIP.has(p)).length} pages proposées, ${shut} masquées pour Google seulement.`);
  }
}
// Sitemap découpé par type (index /sitemap.xml) : Search Console montre l'indexation de chaque famille de pages.
{
  const kindOf = (p) => (/^\/actualites\//.test(p) ? 'actualites' : /^\/evenement\//.test(p) ? 'evenements' : /^\/en\/event\//.test(p) ? 'events-en' : /^\/it\/evento\//.test(p) ? 'eventi-it'
    : /^\/(artiste|en\/artist|it\/artista|it\/squadra)\//.test(p) ? 'artistes'
      : /^\/(lieu|en\/venue|it\/luogo)\//.test(p) ? 'lieux'
        : /^\/(guides|en\/guide|it\/guida)\//.test(p) ? 'guides'
          : /^\/(ville|villes|en\/city|it\/citta)\//.test(p) ? 'villes'
            : /\/20\d\d\/$|-20\d\d\/$/.test(p) ? 'periodes' : 'pages');
  const groups = new Map();
  for (const p of pages) { if (SITEMAP_SKIP.has(p)) continue; const k = kindOf(p); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  for (const f of fs.readdirSync(DIST)) if (/^sitemap-.*\.xml$/.test(f)) fs.unlinkSync(path.join(DIST, f));
  const files = [];
  for (const [k, list] of groups) {
    const name = `sitemap-${k}.xml`;
    fs.writeFileSync(path.join(DIST, name), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${list.map((p) => `  <url><loc>${abs(p)}</loc><lastmod>${lastmod[p][1]}</lastmod></url>`).join('\n')}
</urlset>
`);
    files.push({ name, mod: list.map((p) => lastmod[p][1]).sort().pop() });
  }
  fs.writeFileSync(path.join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${files.map((f) => `  <sitemap><loc>${abs(`/${f.name}`)}</loc><lastmod>${f.mod}</lastmod></sitemap>`).join('\n')}
</sitemapindex>
`);
  console.log(`Sitemaps : ${files.map((f) => `${f.name.slice(8, -4)} ${groups.get(f.name.slice(8, -4)).length}`).join(', ')}.`);
}
console.log(`Sitemap : ${pages.filter((p) => lastmod[p][1] !== today).length} pages inchangées depuis la construction précédente.`);
// Redirections (fichier _redirects lu par Cloudflare) : une fiche importée déjà publiée dont la page
// n'est plus générée (doublon écarté, catégorie ou durée hors critères) renvoie vers l'événement gardé
// le même jour, sinon vers sa ville. Plus de page introuvable pour une adresse que Google connaît.
{
  const byDay = new Map(events.map((e) => [e.dk || dayKey(e), e.url]));
  const bySrc = new Map(events.filter((e) => e.source).map((e) => [srcKey(e), e.url]));
  // Villes renommées (accents, traits d'union) : l'ancienne page ville et ses sous-pages renvoient vers la nouvelle.
  const cityLines = [];
  for (const [from, to] of CITY_RENAMED) {
    if (!cities.some((ci) => ci.slug === to) || cities.some((ci) => ci.slug === from)) continue;
    cityLines.push(`/ville/${from}/* /ville/${to}/:splat 301`);
    if (intlCities.some((ci) => ci.slug === to)) cityLines.push(`/en/city/${from}/* /en/city/${to}/:splat 301`, ...(intlCitiesIT.some((ci) => ci.slug === to) ? [`/it/citta/${from}/* /it/citta/${to}/:splat 301`] : []));
  }
  const lines = [];
  // Salle au nom corrigé (VENUE_FIX) : l'ancienne page renvoie vers la bonne.
  for (const [d, from, to] of [['lieu', 'lolympia-paris', 'l-olympia-paris'], ['en/venue', 'lolympia-paris', 'l-olympia-paris'], ['it/luogo', 'lolympia-paris', 'l-olympia-paris']]) {
    if (!fs.existsSync(path.join(DIST, d, from)) && fs.existsSync(path.join(DIST, d, to))) lines.push(`/${d}/${from}/ /${d}/${to}/ 301`);
  }
  // Salles des villes renommées : l'adresse finit par la ville (« …-st-brieuc » → « …-saint-brieuc »).
  for (const [from, to] of CITY_RENAMED) {
    for (const f of fs.existsSync(path.join(DIST, 'lieu')) ? fs.readdirSync(path.join(DIST, 'lieu')) : []) {
      if (!f.endsWith(`-${to}`)) continue;
      const old = `${f.slice(0, -to.length)}${from}`;
      if (fs.existsSync(path.join(DIST, 'lieu', old))) continue;
      lines.push(`/lieu/${old}/ /lieu/${f}/ 301`);
      if (fs.existsSync(path.join(DIST, 'en/venue', f))) lines.push(`/en/venue/${old}/ /en/venue/${f}/ 301`);
      if (fs.existsSync(path.join(DIST, 'it/luogo', f))) lines.push(`/it/luogo/${old}/ /it/luogo/${f}/ 301`);
    }
  }
  for (const e of apiEvents) {
    if (!e.slug || seen.has(e.slug)) continue;
    if (Date.now() - Date.parse((e.end || e.start).slice(0, 10)) > ARCHIVE_DAYS * 864e5) continue;
    const fc = slugify(fixCity(e.city || '', e.countryCode));
    const city = cities.find((ci) => ci.slug === fc);
    const kept = DUP_OF.get(e);
    const to = (kept && bySrc.get(srcKey(kept))) || byDay.get(dayKey(e)) || (city ? `/ville/${city.slug}/` : '/');
    lines.push(`/evenement/${e.slug}/ ${to} 301`, `/evenement/${e.slug}/agenda.ics ${to} 301`);
  }
  // Cloudflare : 100 règles dynamiques (avec *) au plus, et toute règle placée après une règle dynamique
  // compte comme dynamique. Les règles fixes d'abord, les règles « ville/* » à la fin.
  fs.writeFileSync(path.join(DIST, '_redirects'), `${[...[...newsRedirects.slice(0, 100), ...lines].slice(0, 1900), ...cityLines.slice(0, 90)].join('\n')}\n`);
  console.log(`Redirections : ${lines.length} lignes pour d'anciennes adresses, ${cityLines.length} pour ${CITY_RENAMED.size} villes renommées, ${DUP_OF.size} doublons écartés.`);
}
// Événements terminés depuis plus de 14 jours : la fiche n'est plus publiée, le Worker renvoie (301) vers la meilleure page.
{
  const exists = (u) => u && fs.existsSync(path.join(DIST, u, 'index.html'));
  const gone = {};
  for (const e of events) {
    if (hasEventPage(e) || e.demo || !e.slug) continue;
    const ne = ((x) => x && (stem(x.title) === stem(e.title) || performersOf(x).some((n) => performersOf(e).includes(n))) && x)(nextEditionOf(e));
    const perf = performersOf(e).find((n) => (artists.get(n) || []).some((o) => !o.past));
    const v = venueOf(e);
    const fr = [ne && ne.url, perf && artistUrl(perf), v && `/lieu/${v.slug}/`, cityCatHref(e), `/ville/${e.citySlug}/`].find(exists) || '/';
    const alt = ALTS.get(fr) || {};
    gone[e.slug] = [fr, exists(alt.it) ? alt.it : null, exists(alt.en) ? alt.en : null];
  }
  // Fiche anglaise retirée (catégorie hors EN_CATS) : /en/event/… renvoie vers la fiche française.
  for (const e of itEvents) if (!EN_PAGE.has(e.slug) && !gone[e.slug]) gone[e.slug] = [e.url, null, e.url];
  fs.writeFileSync(path.join(DIST, 'assets/gone.json'), JSON.stringify(gone));
  console.log(`Événements terminés redirigés : ${Object.keys(gone).length}.`);
}
// IndexNow (Bing, Yandex, Seznam…) : clé publique, et liste des pages nouvelles ou modifiées par cette construction.
// Le Worker l'envoie à la prochaine mise à jour de nuit, une fois ces pages en ligne.
const INDEXNOW_KEY = '7c1f4b9e2a6d48e5b3f0c8a1d9e2f647';
fs.writeFileSync(path.join(DIST, `${INDEXNOW_KEY}.txt`), INDEXNOW_KEY);
fs.writeFileSync(path.join(DIST, 'assets/indexnow.json'), JSON.stringify({
  key: INDEXNOW_KEY, keyLocation: abs(`/${INDEXNOW_KEY}.txt`), host: new URL(SITE_URL).host,
  urlList: pages.filter((p) => lastmod[p][1] === today).slice(0, 10000).map(abs),
}));
fs.writeFileSync(path.join(DIST, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /go/\n\nSitemap: ${abs('/sitemap.xml')}\n`);

console.log(`Site généré : ${events.length} événements, ${cities.length} villes, ${pages.length} pages dans le sitemap.`);
