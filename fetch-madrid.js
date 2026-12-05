#!/usr/bin/env node
// Import des événements culturels de Madrid depuis les données ouvertes de la mairie
// (datos.madrid.es, « Agenda de actividades y eventos », aucune clé nécessaire).
// Les textes de présentation sont rédigés en français à partir des champs de la source.
// Écrit data/events.madrid.json. En cas d'échec réseau, le fichier existant est conservé.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'data/events.madrid.json');
const API = 'https://datos.madrid.es/egob/catalogo/206974-0-agenda-eventos-culturales-100.json';
const SOURCE_PAGE = 'https://datos.madrid.es/portal/site/egob';

// Type de la source → [catégorie du site, description en français].
const TYPES = {
  Musica: ['concerts', 'un concert'],
  CoroGospel: ['concerts', 'un concert de chorale ou de gospel'],
  Flamenco: ['concerts', 'un spectacle de flamenco'],
  JazzSoulFunkySwingReagge: ['concerts', 'un concert de jazz, soul ou funk'],
  Zarzuela: ['concerts', 'une zarzuela, l\'opérette espagnole'],
  ClasicaEspanola: ['concerts', 'un concert de musique classique espagnole'],
  LatinaEspanola: ['concerts', 'un concert de musique latine'],
  RockPop: ['concerts', 'un concert pop-rock'],
  TeatroPerformance: ['spectacles', 'une pièce de théâtre'],
  DanzaBaile: ['spectacles', 'un spectacle de danse'],
  CircoMagia: ['spectacles', 'un spectacle de cirque ou de magie'],
  Performance: ['spectacles', 'une performance'],
  ComediaMonologo: ['spectacles', 'un spectacle d\'humour'],
  MusicalCabaret: ['spectacles', 'une comédie musicale ou un cabaret'],
  CuentacuentosTiteresMarionetas: ['spectacles', 'un spectacle de contes ou de marionnettes'],
  Exposiciones: ['expositions', 'une exposition'],
  Arte: ['expositions', 'une exposition d\'art'],
  Belenes: ['expositions', 'une crèche de Noël (belén)'],
  CineActividadesAudiovisuales: ['cinema', 'une projection'],
  CineFiccion: ['cinema', 'une projection de film'],
  ConferenciasColoquios: ['conferences', 'une conférence'],
  RecitalesPresentacionesActosLiterarios: ['conferences', 'une rencontre littéraire'],
  Literatura: ['conferences', 'une rencontre littéraire'],
  Historia: ['conferences', 'une conférence d\'histoire'],
  FiestasNavidadesReyes: ['festivals', 'une animation des fêtes de fin d\'année'],
  Navidad: ['festivals', 'une animation de Noël'],
  Cabalgatas: ['festivals', 'une cavalcade des Rois mages'],
  Fiestas: ['festivals', 'une fête populaire'],
  Festivales: ['festivals', 'un festival'],
};
const CAPS = { concerts: 45, spectacles: 40, expositions: 35, festivals: 30, cinema: 12, conferences: 15 };
const HORIZON_DAYS = 120; // on ne retient que ce qui commence dans les 4 prochains mois
const MAX_SPAN_DAYS = 150; // programmations permanentes écartées
const DISTRICTS = {
  Chamartin: 'Chamartín', Chamberi: 'Chamberí', Tetuan: 'Tetuán', Vicalvaro: 'Vicálvaro',
  'SanBlas-Canillejas': 'San Blas-Canillejas', PuenteDeVallecas: 'Puente de Vallecas', VillaDeVallecas: 'Villa de Vallecas',
  'Fuencarral-ElPardo': 'Fuencarral-El Pardo', CiudadLineal: 'Ciudad Lineal', 'Moncloa-Aravaca': 'Moncloa-Aravaca',
};
const AUDIENCE = { Niños: 'enfants', Familias: 'familles', Jovenes: 'jeunes', Mayores: 'seniors', 'PoblaciónGeneral': 'tout public', Discapacitados: 'personnes en situation de handicap', Mujeres: 'femmes' };
const DAYS = { MO: 'lundi', TU: 'mardi', WE: 'mercredi', TH: 'jeudi', FR: 'vendredi', SA: 'samedi', SU: 'dimanche' };
const ORDER = Object.keys(DAYS);

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const cut = (s, max) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`);
const https = (u) => { try { const x = new URL(u); x.protocol = 'https:'; return x.href; } catch { return null; } };

function offset(local) {
  for (const off of ['+01:00', '+02:00']) {
    const hh = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(new Date(`${local}${off}`)).slice(0, 2);
    if (hh === local.slice(11, 13)) return off;
  }
  return '+01:00';
}
const frDate = (iso) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));

function daysText(spec) {
  const d = String(spec || '').split(',').filter((x) => DAYS[x]).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  if (!d.length || d.length === 7) return 'tous les jours';
  const idx = d.map((x) => ORDER.indexOf(x));
  const run = idx.every((v, i) => !i || v === idx[i - 1] + 1);
  if (run && d.length > 2) return `du ${DAYS[d[0]]} au ${DAYS[d[d.length - 1]]}`;
  return `le ${d.map((x) => DAYS[x]).join(', le ').replace(/, le ([^,]+)$/, ' et le $1')}`;
}

function mapRecord(r, today, horizon) {
  const type = String(r['@type'] || '').split('/').pop();
  const kind = TYPES[type];
  if (!kind) return null;
  const title = clean(r.title).replace(/^"(.*)"$/, '$1');
  const venue = clean(r['event-location']);
  const loc = r.location || {};
  const addr = (r.address || {}).area || {};
  const link = https(r.link);
  if (!title || !venue || !loc.latitude || !link || /suspendid|cancelad|aplazad|anulad/i.test(title) || /^(curso|taller|club|inscripci)/i.test(title)) return null;
  const s = String(r.dtstart).slice(0, 19).replace(' ', 'T');
  const e = String(r.dtend || r.dtstart).slice(0, 19).replace(' ', 'T');
  const sDay = s.slice(0, 10);
  const eDay = e.slice(0, 10);
  if (eDay < today || sDay > horizon) return null;
  if ((Date.parse(eDay) - Date.parse(sDay)) / 864e5 > MAX_SPAN_DAYS) return null;
  const time = /^\d\d:\d\d$/.test(r.time || '') ? r.time : '';
  let when;
  if (sDay === eDay) when = time ? { start: `${sDay}T${time}:00${offset(`${sDay}T${time}:00`)}` } : { start: sDay };
  else when = { start: sDay, end: eDay };

  const [category, what] = kind;
  const districtId = String(((r.address || {}).district || {})['@id'] || '').split('/').pop();
  const district = districtId && districtId !== 'Distrito' ? (DISTRICTS[districtId] || districtId) : '';
  const street = clean(addr['street-address']).toLowerCase().replace(/(^|\s|-)\p{L}/gu, (m) => m.toUpperCase());
  const zip = clean(addr['postal-code']);
  const address = street ? `${street}, ${zip ? `${zip} ` : ''}Madrid` : `${venue}, Madrid`;
  const audience = String(r.audience || '').split(',').map((a) => AUDIENCE[a]).filter(Boolean);
  const free = r.free === 1 || /gratu|libre/i.test(r.price || '');
  const priceRaw = clean(r.price);
  const priceText = !free && priceRaw && priceRaw.length <= 60 ? priceRaw.replace(/\s*euros?/gi, ' €').replace(/^(desde|dede)\s*/i, 'Dès ').replace(/\s+por persona\.?/i, ' par personne').replace(/\.$/, '') : '';
  const original = clean(String(r.description || '').replace(/<[^>]+>/g, ' '));

  const rec = r.recurrence || {};
  const excluded = String(r['excluded-days'] || '').split(';').filter(Boolean)
    .map((d) => d.split('/').map(Number)).map(([dd, mm, yy]) => `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`)
    .filter((d) => d >= today && d <= eDay).sort();
  const schedule = [];
  if (sDay !== eDay) {
    schedule.push(`Du ${frDate(sDay)} au ${frDate(eDay)}${rec.days ? `, ${daysText(rec.days)}` : ''}`);
    if (time) schedule.push(`Horaire : ${time.replace(':', ' h ')}`);
    if (excluded.length && excluded.length <= 4) schedule.push(`Pas de séance le ${excluded.map(frDate).join(', le ')}`);
    else if (excluded.length) schedule.push('Certains jours sont sans séance : consultez le calendrier sur la page officielle');
  }

  const whenText = sDay === eDay ? `le ${frDate(sDay)}${time ? ` à ${time.replace(':', ' h ')}` : ''}` : `du ${frDate(sDay)} au ${frDate(eDay)}`;
  const where = `${venue}${district ? `, dans le district ${/^[AEIOUÁÉÍÓÚ]/i.test(district) ? 'd\'' : 'de '}${district}` : ''}`;
  const lead = `${title} : ${what} à Madrid, ${whenText}, à ${venue}.`;
  const paras = [
    `Rendez-vous à ${where}. ${free ? 'L\'entrée est gratuite (dans la limite des places disponibles).' : priceText ? `Tarif indiqué par l'organisateur : ${priceText}.` : 'Le tarif est communiqué par l\'organisateur.'}${audience.length ? ` Public visé : ${audience.join(', ')}.` : ''}`,
    `L'événement figure dans l'agenda culturel officiel de la mairie de Madrid. Les horaires et les conditions d'accès peuvent évoluer : vérifiez-les sur la page officielle avant de vous déplacer.`,
  ];
  if (original.length >= 80) paras.push(`Présentation de l'organisateur (en espagnol) : « ${cut(original, 900)} »`);

  return {
    source: 'madrid',
    sourceId: String(r.id),
    title: cut(title, 110),
    category,
    city: 'Madrid', country: 'Espagne', countryCode: 'ES', timezone: 'Europe/Madrid',
    venue,
    address,
    ...when,
    ...(free && { price: 0, currency: 'EUR' }),
    ...(priceText && { priceText }),
    ticketUrl: link,
    ...(r.organization && r.organization['organization-name'] && clean(r.organization['organization-name']) !== venue && { organizer: clean(r.organization['organization-name']) }),
    description: cut(lead, 300),
    body: paras,
    ...(schedule.length && { schedule }),
    ...(audience.length && { audience: audience.join(', ').replace(/^./, (c) => c.toUpperCase()) }),
    lat: Math.round(loc.latitude * 1e5) / 1e5,
    lon: Math.round(loc.longitude * 1e5) / 1e5,
    sourceUrl: link,
    _score: (original.length >= 150 ? 2 : 0) + (r.free === 1 ? 0 : 1),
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
    const key = `${e.title.toLowerCase()}|${e.venue.toLowerCase()}`;
    if (seen.has(key) || (count[e.category] || 0) >= (CAPS[e.category] || 0)) continue;
    seen.add(key);
    count[e.category] = (count[e.category] || 0) + 1;
    delete e._score;
    out.push(e);
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  let data;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(API, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
      break;
    } catch (err) {
      if (attempt >= 4) {
        const kept = fs.existsSync(OUT) ? 'le fichier existant est conservé' : 'aucun événement madrilène importé';
        console.log(`Agenda de Madrid : import impossible (${err.message}) — ${kept}.`);
        return;
      }
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  const records = data['@graph'] || [];
  const events = select(records, today);
  if (!events.length) {
    console.log('Agenda de Madrid : aucune fiche retenue — le fichier existant est conservé.');
    return;
  }
  fs.writeFileSync(OUT, `${JSON.stringify(events, null, 1)}\n`);
  console.log(`Agenda de Madrid : ${events.length} événements retenus sur ${records.length} fiches.`);
}

if (require.main === module) main();
module.exports = { mapRecord, select, SOURCE_PAGE };
