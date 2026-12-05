#!/usr/bin/env node
// Récupère les événements à venir depuis l'API Ticketmaster Discovery
// et les écrit dans data/events.api.json (fusionné ensuite par build.js).
//
// Nécessite la variable d'environnement TICKETMASTER_API_KEY.
// Sans clé, le script ne fait rien et le site se génère avec data/events.json seul.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'data/events.api.json');
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'site.config.json'), 'utf8'));
const API = 'https://app.ticketmaster.com/discovery/v2/events.json';
const MAX_PER_CITY = config.api?.maxPerCity ?? 40;

// Rubrique Ticketmaster -> catégorie du site. Les autres rubriques sont ignorées.
const SEGMENTS = { Music: 'concerts', Sports: 'sport', Film: 'cinema', 'Arts & Theatre': 'spectacles' };

function bestImage(images = []) {
  const wide = images.filter((i) => i.ratio === '16_9' && i.width >= 600).sort((a, b) => a.width - b.width);
  return (wide[0] || images[0])?.url;
}

// Transforme un événement Ticketmaster en événement du site (ou null s'il est inutilisable).
function mapEvent(tm, city) {
  const category = SEGMENTS[tm.classifications?.[0]?.segment?.name];
  const venue = tm._embedded?.venues?.[0];
  const d = tm.dates?.start;
  const status = tm.dates?.status?.code;
  if (!category || !venue?.name || !d?.localDate || d.dateTBD) return null;
  if (status === 'cancelled' || status === 'postponed') return null;
  const hasTime = d.dateTime && !d.timeTBA && !d.noSpecificTime;
  const price = tm.priceRanges?.find((p) => p.type === 'standard') || tm.priceRanges?.[0];
  const genre = tm.classifications[0].genre?.name;
  const address = [venue.address?.line1, [venue.postalCode, venue.city?.name].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const e = {
    source: 'ticketmaster',
    sourceId: tm.id,
    title: tm.name,
    category,
    city: city.name,
    country: city.country,
    countryCode: city.countryCode,
    timezone: tm.dates.timezone || venue.timezone || city.timezone,
    venue: venue.name,
    address: address || city.name,
    start: hasTime ? d.dateTime : d.localDate,
    ticketUrl: tm.url,
    description: (tm.description || tm.info || '').trim() ||
      `${tm.name} à ${venue.name} (${city.name})${genre && genre !== 'Undefined' ? `, ${genre.toLowerCase()}` : ''}. Billets et informations pratiques sur Ticketmaster.`,
  };
  if (price?.min != null && price.currency) { e.price = price.min; e.currency = price.currency; }
  const image = bestImage(tm.images);
  if (image) e.image = image;
  if (tm.promoter?.name) e.organizer = tm.promoter.name;
  const lat = Number(venue.location?.latitude), lon = Number(venue.location?.longitude);
  if (lat && lon) { e.lat = Math.round(lat * 1e5) / 1e5; e.lon = Math.round(lon * 1e5) / 1e5; }
  return e;
}

// Un spectacle joué tous les soirs ne doit pas remplir la page : on garde la première date par titre et par lieu.
function dedupe(list) {
  const seen = new Set();
  return list.filter((e) => {
    const k = `${e.title}|${e.venue}`.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function fetchCity(city, key) {
  const params = new URLSearchParams({
    apikey: key, city: city.apiCity || city.name, countryCode: city.countryCode,
    size: '200', sort: 'date,asc', locale: '*',
    startDateTime: new Date().toISOString().slice(0, 19) + 'Z',
  });
  const res = await fetch(`${API}?${params}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const mapped = (json._embedded?.events || []).map((tm) => mapEvent(tm, city)).filter(Boolean);
  return dedupe(mapped).slice(0, MAX_PER_CITY);
}

async function main() {
  const key = process.env.TICKETMASTER_API_KEY;
  if (!key) {
    console.log('TICKETMASTER_API_KEY absente : aucun événement importé depuis Ticketmaster.');
    return;
  }
  const all = [];
  for (const city of config.api?.cities || []) {
    try {
      const list = await fetchCity(city, key);
      all.push(...list);
      console.log(`${city.name} : ${list.length} événements`);
    } catch (err) {
      // Une ville en échec ne doit pas empêcher la mise en ligne du site.
      console.warn(`${city.name} : import impossible (${err.message})`);
    }
    await new Promise((r) => setTimeout(r, 250)); // limite : 5 requêtes par seconde
  }
  if (!all.length && fs.existsSync(OUT)) {
    console.warn('Aucun événement reçu : le fichier précédent est conservé.');
    return;
  }
  fs.writeFileSync(OUT, JSON.stringify(all, null, 1));
  console.log(`Ticketmaster : ${all.length} événements enregistrés.`);
}

module.exports = { mapEvent, dedupe };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
