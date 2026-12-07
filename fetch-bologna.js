#!/usr/bin/env node
// Import des événements culturels de Bologne depuis les données ouvertes de la commune
// (opendata.comune.bologna.it, « Eventi - Bologna Agenda Cultura », licence CC BY 4.0, sans clé).
// Les présentations sont rédigées en français à partir des champs de la source.
// Écrit data/events.bologna.json. En cas d'échec réseau, le fichier existant est conservé.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'data/events.bologna.json');
const API = 'https://opendata.comune.bologna.it/api/explore/v2.1/catalog/datasets/eventi-bologna-agenda-cultura/records';
const PAGE = 100;
const MAX_RECORDS = 3000;

// Catégorie de la source → [catégorie du site, description en français].
const TYPES = {
  musica: ['concerts', 'un concert'],
  spettacoli: ['spectacles', 'un spectacle'],
  mostre: ['expositions', 'une exposition'],
  cinema: ['cinema', 'une projection'],
  incontri: ['conferences', 'une rencontre'],
  festival: ['festivals', 'un festival'],
};
const CAPS = { concerts: 40, spectacles: 35, expositions: 25, cinema: 10, conferences: 12, festivals: 10 };
const HORIZON_DAYS = 120;
const MAX_SPAN_DAYS = 150;
// Lieux reconnus dans le titre ou la présentation de la source.
const VENUE_RE = /\b((?:Teatro|Cinema|Cineteca|Museo|Pinacoteca|Biblioteca|Palazzo|Auditorium|Oratorio|Chiesa|Basilica|Fondazione|Galleria|Arena)\s+[A-ZÀ-Ý][\wÀ-ÿ'’ ]{1,40}?|Locomotiv(?: Club)?|Estragon|Salaborsa|MAMbo|Unipol Arena|Bologna Fiere|Arena del Sole|Teatro Duse|Link)(?=\s*(?:[|\-–.,:;@(]|stagione|Stagione|presenta|$))/;

const clean = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const cut = (s, max) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`);
const frDate = (iso) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
const isUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };

function mapRecord(r, today, horizon) {
  const kind = TYPES[r.categories_1];
  if (!kind || r.online === 'SI' || r.area_metropolitana === 'SI') return null;
  const title = clean(r.title);
  const desc = clean(r.description);
  const address = clean(r.address).replace(/\s*,?\s*Italy$/i, '');
  const c = r.coordinate || {};
  if (!title || !address || !c.lat || !isUrl(r.url) || /annullat|rinviat|sospes/i.test(`${title} ${desc}`)) return null;
  const sDay = String(r.start || '').slice(0, 10);
  const eDay = String(r.end || r.start || '').slice(0, 10);
  if (!sDay || eDay < today || sDay > horizon) return null;
  if ((Date.parse(eDay) - Date.parse(sDay)) / 864e5 > MAX_SPAN_DAYS) return null;
  const dates = String(r.date_multiple || '').split(',').map((d) => d.trim()).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d) && d >= today).sort();

  const [category, what] = kind;
  const m = `${title} | ${desc}`.match(VENUE_RE);
  const found = m && !/\d/.test(m[1]) ? m : null;
  const street = address.replace(/\s*-?\s*\d{5}\s*Bologna(\s*BO)?/i, '').replace(/[-,]?\s*Bologna(\s*BO)?\s*$/i, '').replace(/[,\s-]+$/, '');
  const venue = found ? found[1].trim() : street;
  const fullAddress = /bologna/i.test(address) ? address : `${address}, Bologna`;
  const district = clean(r.quartiere);
  const whenText = eDay > sDay ? `du ${frDate(sDay)} au ${frDate(eDay)}` : `le ${frDate(sDay)}`;
  const schedule = dates.length > 1 && dates.length <= 12 ? [`Dates : le ${dates.map(frDate).join(', le ')}`] : [];
  const paras = [
    `Rendez-vous ${found ? `à ${venue}${street && street !== venue ? ` (${street})` : ''}` : `à l'adresse ${street}`}${district ? `, dans le quartier ${district}` : ''}, à Bologne. ${what.charAt(0).toUpperCase() + what.slice(1)} inscrit${/^une /.test(what) ? 'e' : ''} à l'agenda culturel officiel de la ville.`,
    'Les horaires, les tarifs et les conditions de réservation sont indiqués sur la page officielle de l\'événement : vérifiez-les avant de vous déplacer.',
  ];
  if (desc.length >= 30) paras.push(`Présentation de l'organisateur (en italien) : « ${cut(desc, 900)} »`);
  return {
    source: 'bologna',
    sourceId: String(r.id),
    title: cut(title, 110),
    category,
    city: 'Bologne', country: 'Italie', countryCode: 'IT', timezone: 'Europe/Rome',
    venue: cut(venue, 80),
    address: fullAddress,
    ...(eDay > sDay ? { start: sDay, end: eDay } : { start: sDay }),
    ticketUrl: r.url,
    description: cut(`${title} : ${what} à Bologne, ${whenText}${found ? `, à ${venue}` : ''}.`, 300),
    body: paras,
    // Présentation d'origine, en italien : affichée telle quelle sur la version italienne du site.
    ...(desc.length >= 30 && { textIt: cut(desc, 1200) }),
    ...(schedule.length && { schedule }),
    lat: Math.round(c.lat * 1e5) / 1e5,
    lon: Math.round(c.lon * 1e5) / 1e5,
    sourceUrl: r.url,
    _score: (found ? 2 : 0) + (desc.length >= 80 ? 1 : 0),
  };
}

function select(records, today) {
  const horizon = new Date(Date.parse(today) + HORIZON_DAYS * 864e5).toISOString().slice(0, 10);
  const mapped = records.map((r) => mapRecord(r, today, horizon)).filter(Boolean)
    .sort((a, b) => b._score - a._score || a.start.localeCompare(b.start));
  const seen = new Set();
  const count = {};
  const out = [];
  for (const e of mapped) {
    const key = e.title.toLowerCase();
    if (seen.has(key) || (count[e.category] || 0) >= (CAPS[e.category] || 0)) continue;
    seen.add(key);
    count[e.category] = (count[e.category] || 0) + 1;
    delete e._score;
    out.push(e);
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

async function getPage(offset, today) {
  const url = `${API}?${new URLSearchParams({ limit: PAGE, offset, where: `end >= '${today}' or (end is null and start >= '${today}')`, order_by: 'start' })}`;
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
      const page = await getPage(offset, today);
      records.push(...page.results);
      if (offset + PAGE >= page.total_count) break;
    }
  } catch (err) {
    const kept = fs.existsSync(OUT) ? 'le fichier existant est conservé' : 'aucun événement de Bologne importé';
    console.log(`Agenda de Bologne : import impossible (${err.message}) — ${kept}.`);
    return;
  }
  const events = select(records, today);
  if (!events.length) {
    console.log('Agenda de Bologne : aucune fiche retenue — le fichier existant est conservé.');
    return;
  }
  fs.writeFileSync(OUT, `${JSON.stringify(events, null, 1)}\n`);
  console.log(`Agenda de Bologne : ${events.length} événements retenus sur ${records.length} fiches.`);
}

if (require.main === module) main();
module.exports = { mapRecord, select };
