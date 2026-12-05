#!/usr/bin/env node
// Import des événements parisiens depuis les données ouvertes de la Ville de Paris
// (jeu de données « Que faire à Paris ? », licence ODbL, aucune clé nécessaire).
// Écrit data/events.paris.json. En cas d'échec réseau, le fichier existant est conservé.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'data/events.paris.json');
const API = 'https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/que-faire-a-paris-/records';
const PAGE = 100;
const MAX_RECORDS = 6000;

// Étiquette de la source → catégorie du site (la première qui correspond l'emporte).
const TAGS = [
  ['Concert', 'concerts'],
  ['Théâtre', 'spectacles'], ['Humour', 'spectacles'], ['Danse', 'spectacles'], ['Cirque', 'spectacles'], ['Spectacle musical', 'spectacles'],
  ['Ecrans', 'cinema'],
  ['Expo', 'expositions'], ['Art contemporain', 'expositions'], ['Photo', 'expositions'], ['Peinture', 'expositions'], ['Street-art', 'expositions'], ['BD', 'expositions'], ['Salon', 'expositions'],
  ['Festival', 'festivals'],
  ['Gourmand', 'gastronomie'],
  ['Conférence', 'conferences'], ['Littérature', 'conferences'], ['Sciences', 'conferences'],
  ['Nuit', 'soirees'],
];
// Nombre maximal de fiches par catégorie, pour garder un agenda équilibré.
const CAPS = { concerts: 60, spectacles: 60, expositions: 50, festivals: 20, cinema: 15, conferences: 20, gastronomie: 10, soirees: 10 };
const SKIP_TAGS = ['Sport', 'Atelier', 'Solidarité', 'Santé', 'Prévention', 'Brocante', 'Senior', 'Balade urbaine'];
const SKIP_TITLE = /^(gagnez|remportez|participez|tentez|jeu[- ]concours)|découvrez le programme|appel à/i;
const MIN_TEXT = 400;

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô', ucirc: 'û', ugrave: 'ù', icirc: 'î', iuml: 'ï', euml: 'ë', laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', ndash: '–', mdash: '—', euro: '€', deg: '°', oelig: 'œ' };
const decode = (s) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
// HTML → lignes de texte (une par paragraphe ou retour à la ligne).
function lines(html) {
  if (!html) return [];
  return decode(String(html).replace(/<(br|\/p|\/li|\/h\d|\/div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ''))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
const text = (html) => lines(html).join(' ');
const isUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const cut = (s, max) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`);

// Décalage horaire de Paris (+01:00 ou +02:00) pour une date et une heure locales.
function parisOffset(local) {
  for (const off of ['+01:00', '+02:00']) {
    const d = new Date(`${local}${off}`);
    const hh = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' }).format(d).slice(0, 2);
    if (hh === local.slice(11, 13)) return off;
  }
  return '+01:00';
}

// Les heures de la source sont des heures locales ; son décalage horaire n'est pas fiable.
function dates(r, today) {
  const occ = (r.occurrences || '').split(';').map((o) => o.split('_').map((x) => x.slice(0, 19)))
    .filter((o) => o[0] && o[0].length === 19).sort((a, b) => a[0].localeCompare(b[0]));
  const next = occ.filter((o) => (o[1] || o[0]).slice(0, 10) >= today);
  if (next.length === 1) {
    const [s, e] = next[0];
    const out = { start: `${s}${parisOffset(s)}` };
    // Fin après minuit : la source garde parfois la date du début.
    if (e && e > s) out.end = `${e}${parisOffset(e)}`;
    return out;
  }
  if (next.length > 1) {
    const first = next[0][0].slice(0, 10);
    const last = next[next.length - 1][0].slice(0, 10);
    return last > first ? { start: first, end: last } : { start: first };
  }
  if (occ.length) return null; // toutes les séances sont passées
  const s = (r.date_start || '').slice(0, 10);
  const e = (r.date_end || '').slice(0, 10);
  if (!s || !e || e < today) return null;
  return e > s ? { start: s, end: e } : { start: s };
}

function mapRecord(r, today) {
  const tags = (r.qfap_tags || '').split(';').filter(Boolean);
  if (!tags.length || tags.some((t) => SKIP_TAGS.includes(t))) return null;
  const hit = TAGS.find(([t]) => tags.includes(t));
  if (!hit) return null;
  const title = decode(r.title || '').replace(/\s+/g, ' ').trim();
  if (!title || SKIP_TITLE.test(title)) return null;
  const zip = r.address_zipcode || '';
  if (!r.address_name || !r.address_street || !zip.startsWith('75') || !isUrl(r.cover_url) || !isUrl(r.url)) return null;
  const body = lines(r.description).filter((l) => !/^[;,\s]*cr[ée]dits?\s*:/i.test(l));
  if (body.join(' ').length < MIN_TEXT) return null;
  const when = dates(r, today);
  if (!when) return null;
  // Les « saisons » et articles thématiques sur plus de 200 jours ne sont pas des événements datés.
  if (when.end && Date.parse(when.end.slice(0, 10)) - Date.parse(when.start.slice(0, 10)) > 200 * 864e5) return null;

  const lead = text(r.lead_text) || body[0];
  const price = text(r.price_detail);
  const access = [r.pmr && 'Accessible aux personnes à mobilité réduite', r.blind && 'Adapté aux personnes malvoyantes', r.deaf && 'Adapté aux personnes malentendantes', r.sign_language && 'Langue des signes'].filter(Boolean);
  const paragraphs = [];
  let size = 0;
  for (const p of body) {
    if (size + p.length > 1800) break;
    paragraphs.push(p);
    size += p.length;
  }
  return {
    source: 'paris',
    sourceId: String(r.id),
    rank: r.rank || 0,
    title: cut(title, 110),
    category: hit[1],
    city: 'Paris', country: 'France', countryCode: 'FR', timezone: 'Europe/Paris',
    venue: decode(r.address_name).trim(),
    address: `${decode(r.address_street).trim()}, ${zip} Paris`,
    ...when,
    ...(r.price_type === 'gratuit' && { price: 0, currency: 'EUR' }),
    ...(price && { priceText: cut(price, 220) }),
    ticketUrl: [r.access_link, r.contact_url, r.url].find(isUrl),
    ...(r.contact_organisation_name && { organizer: decode(r.contact_organisation_name).trim() }),
    description: cut(lead, 300),
    body: paragraphs.length ? paragraphs : [cut(body.join(' '), 1800)],
    ...(lines(r.date_description).length && { schedule: lines(r.date_description).slice(0, 14) }),
    ...(r.audience && { audience: decode(r.audience).trim() }),
    ...(r.access_type && r.access_type !== 'non' && { booking: `Réservation ${r.access_type}` }),
    ...(access.length && { accessibility: access }),
    ...(lines(r.transport).length && { transport: lines(r.transport).slice(0, 6).map((l) => l.replace(/\s*->\s*(\d{5,}\s*:\s*)?/, ' ').replace(/\s*\(Paris\)/, '')) }),
    image: r.cover_url,
    ...(r.cover_credit && { imageCredit: `Photo : ${cut(text(r.cover_credit), 120)}` }),
    ...(r.lat_lon && r.lat_lon.lat && { lat: Math.round(r.lat_lon.lat * 1e5) / 1e5, lon: Math.round(r.lat_lon.lon * 1e5) / 1e5 }),
    sourceUrl: r.url,
  };
}

// Sélection : meilleures fiches d'abord (classement de la source), dans la limite par catégorie.
function select(records, today) {
  const seen = new Set();
  const count = {};
  const out = [];
  for (const r of [...records].sort((a, b) => (b.rank || 0) - (a.rank || 0))) {
    const e = mapRecord(r, today);
    if (!e) continue;
    const key = `${e.title.toLowerCase()}|${e.venue.toLowerCase()}`;
    if (seen.has(key) || (count[e.category] || 0) >= (CAPS[e.category] || 0)) continue;
    seen.add(key);
    count[e.category] = (count[e.category] || 0) + 1;
    delete e.rank;
    out.push(e);
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

async function getPage(offset) {
  const url = `${API}?${new URLSearchParams({ limit: PAGE, offset, where: 'date_end >= now()', order_by: 'id' })}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(40000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt >= 5) throw err;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  const records = [];
  try {
    for (let offset = 0; offset < MAX_RECORDS; offset += PAGE) {
      const page = await getPage(offset);
      records.push(...page.results);
      if (offset + PAGE >= page.total_count) break;
    }
  } catch (err) {
    const kept = fs.existsSync(OUT) ? 'le fichier existant est conservé' : 'aucun événement parisien importé';
    console.log(`Que faire à Paris : import impossible (${err.message}) — ${kept}.`);
    return;
  }
  const events = select(records, today);
  if (!events.length) {
    console.log('Que faire à Paris : aucune fiche retenue — le fichier existant est conservé.');
    return;
  }
  fs.writeFileSync(OUT, `${JSON.stringify(events, null, 1)}\n`);
  console.log(`Que faire à Paris : ${events.length} événements retenus sur ${records.length} fiches.`);
}

if (require.main === module) main();
module.exports = { mapRecord, select, dates, lines };
