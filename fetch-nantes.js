#!/usr/bin/env node
// Import des événements de Nantes depuis les données ouvertes de Nantes Métropole
// (data.nantesmetropole.fr, « Agenda des événements de Nantes Métropole », Licence Ouverte, sans clé).
// Une ligne de la source = une date ; les dates d'un même événement sont regroupées en une fiche.
// Écrit data/events.nantes.json. En cas d'échec réseau, le fichier existant est conservé.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'data/events.nantes.json');
const API = 'https://data.nantesmetropole.fr/api/explore/v2.1/catalog/datasets/244400404_agenda-evenements-nantes-metropole_v3/exports/json';
const HORIZON_DAYS = 120;
const MAX_SPAN_DAYS = 150;
const MIN_TEXT = 120;

// Type de la source → catégorie du site (le premier type reconnu l'emporte).
const TYPES = [
  ['Concert - Musique', 'concerts'],
  ['Fête - Festival', 'festivals'],
  ['Défilé - Parade', 'festivals'],
  ['Théâtre - Humour', 'spectacles'],
  ['Cirque - Magie - Marionnettes', 'spectacles'],
  ['Danse - Performance - Bal', 'spectacles'],
  ['Exposition', 'expositions'],
  ['Projection', 'cinema'],
  ['Événement sportif', 'sport'],
  ['Conférence - Débat - Réunion publique', 'conferences'],
  ['Rencontre - Forum', 'conferences'],
  ['Contes - Lecture - Poésie', 'conferences'],
];
// Ateliers, stages, visites guidées, brocantes, jeux : hors du périmètre d'un agenda de sorties.
const SKIP_TYPES = ['Stage - Atelier - Activité à partager', 'Marchés - Vide-grenier - Brocante'];
const CAPS = { concerts: 70, spectacles: 70, expositions: 40, festivals: 30, cinema: 15, conferences: 30, sport: 10 };

const clean = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').trim();
const cut = (s, max) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`);
const isUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const frDay = (iso) => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
const hhmm = (t) => (/^\d\d:\d\d/.test(t || '') && !/^00:00/.test(t) ? t.slice(0, 5) : '');

// Décalage horaire de Paris à une date donnée (+01:00 l'hiver, +02:00 l'été).
function offset(day) {
  const d = new Date(`${day}T12:00:00Z`);
  const local = new Date(d.toLocaleString('en-US', { timeZone: 'Europe/Paris' }));
  const h = Math.round((local - new Date(d.toLocaleString('en-US', { timeZone: 'UTC' }))) / 36e5);
  return `+0${h}:00`;
}

function mapGroup(rows, today) {
  const r = rows[0];
  if (!/^nantes$/i.test(r.ville || '')) return null;
  const types = r.types_libelles || [];
  if (types.some((t) => SKIP_TYPES.includes(t))) return null;
  const hit = TYPES.find(([t]) => types.includes(t));
  if (!hit) return null;
  const live = rows.filter((x) => x.annule !== 'oui' && x.reporte !== 'oui' && x.date >= today)
    .sort((a, b) => (a.date + hhmm(a.heure_debut)).localeCompare(b.date + hhmm(b.heure_debut)));
  if (!live.length) return null;
  const title = clean(r.nom);
  const text = String(r.description_evt || '').split(/\n+/).map(clean).filter(Boolean);
  if (!title || !r.lieu || !/[a-z]{3}/i.test(r.adresse || '') || text.join(' ').length < MIN_TEXT) return null;
  // Événements sans lieu précis (« dans toute la métropole », « plusieurs lieux ») : pas de fiche.
  if (/communes|métropole|plusieurs lieux|divers lieux/i.test(r.lieu)) return null;
  if (!isUrl(r.media_url) || !isUrl(r.lien_agenda)) return null;

  const first = live[0];
  const last = live[live.length - 1];
  if ((Date.parse(last.date) - Date.parse(first.date)) / 864e5 > MAX_SPAN_DAYS) return null;
  const t0 = hhmm(first.heure_debut);
  const days = [...new Set(live.map((x) => x.date))];
  const when = days.length > 1
    ? { start: first.date, end: last.date }
    : { start: t0 ? `${first.date}T${t0}:00${offset(first.date)}` : first.date };
  const schedule = days.length > 1 && live.length <= 14
    ? live.map((x) => `${frDay(x.date).replace(/^./, (c) => c.toUpperCase())}${hhmm(x.heure_debut) ? ` à ${hhmm(x.heure_debut).replace(':', 'h')}` : ''}`)
    : [];

  const paragraphs = [];
  let size = 0;
  for (const p of text) {
    if (size + p.length > 1800) break;
    paragraphs.push(p);
    size += p.length;
  }
  const price = clean(r.precisions_tarifs_evt || r.precisions_tarifs);
  const address = `${clean(r.adresse).replace(/,?\s*(\d{5}\s*)?Nantes\s*$/i, '')}, ${r.code_postal || '44000'} Nantes`;
  const c = r.location_latlong || {};
  const free = r.gratuit === 'oui';
  return {
    source: 'nantes',
    sourceId: String(r.id_manif),
    title: cut(title, 110),
    category: hit[1],
    city: 'Nantes', country: 'France', countryCode: 'FR', timezone: 'Europe/Paris',
    venue: cut(clean(r.lieu), 80),
    address,
    ...when,
    ...(free && { price: 0, currency: 'EUR' }),
    ...(price && { priceText: cut(price, 220) }),
    ticketUrl: isUrl(r.url_site) ? r.url_site : r.lien_agenda,
    ...(r.organisateurs && { organizer: cut(clean(r.organisateurs), 100) }),
    description: cut(paragraphs[0] || text[0], 300),
    body: paragraphs.length ? paragraphs : [cut(text.join(' '), 1800)],
    ...(schedule.length && { schedule }),
    ...(r.precisions_public && { audience: cut(clean(r.precisions_public), 120) }),
    ...(r.complet === 'oui' && { booking: 'Complet selon l\'organisateur' }),
    image: r.media_url,
    imageCredit: `Photo : ${r.organisateurs ? cut(clean(r.organisateurs), 80) : 'organisateur'}, via l'agenda de Nantes Métropole`,
    ...(c.lat && { lat: Math.round(c.lat * 1e5) / 1e5, lon: Math.round(c.lon * 1e5) / 1e5 }),
    sourceUrl: r.lien_agenda,
    _score: (paragraphs.join(' ').length >= 400 ? 2 : 0) + (free ? 1 : 0) + (isUrl(r.url_site) ? 1 : 0),
  };
}

function select(records, today) {
  const groups = new Map();
  for (const r of records) {
    if (!groups.has(r.id_manif)) groups.set(r.id_manif, []);
    groups.get(r.id_manif).push(r);
  }
  const mapped = [...groups.values()].map((rows) => mapGroup(rows, today)).filter(Boolean)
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

async function download(today, horizon) {
  const url = `${API}?${new URLSearchParams({ where: `date >= date'${today}' and date <= date'${horizon}' and ville = 'Nantes'` })}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt >= 5) throw err;
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
}

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  const horizon = new Date(Date.parse(today) + HORIZON_DAYS * 864e5).toISOString().slice(0, 10);
  let records;
  try {
    records = await download(today, horizon);
  } catch (err) {
    const kept = fs.existsSync(OUT) ? 'le fichier existant est conservé' : 'aucun événement de Nantes importé';
    console.log(`Agenda de Nantes : import impossible (${err.message}) — ${kept}.`);
    return;
  }
  const events = select(records, today);
  if (!events.length) {
    console.log('Agenda de Nantes : aucune fiche retenue — le fichier existant est conservé.');
    return;
  }
  fs.writeFileSync(OUT, `${JSON.stringify(events, null, 1)}\n`);
  console.log(`Agenda de Nantes : ${events.length} événements retenus sur ${records.length} dates.`);
}

if (require.main === module) main();
module.exports = { mapGroup, select };
