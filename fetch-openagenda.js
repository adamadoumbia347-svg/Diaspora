#!/usr/bin/env node
// Import des agendas officiels de grandes villes françaises publiés sur OpenAgenda
// (Toulouse, Bordeaux, Lille, Rennes, Marseille, Dijon…). Seuls les événements sous licence ouverte
// (Licence Ouverte Etalab, CC BY, CC BY-SA, CC0) sont repris, avec le nom de l'agenda source.
// Nécessite la variable OPENAGENDA_API_KEY (clé publique, lecture seule), envoyée dans l'en-tête « key ».
// Écrit data/events.openagenda.json. Sans clé ou en cas d'échec réseau, le fichier existant est conservé.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'data/events.openagenda.json');
const API = 'https://api.openagenda.com/v2';
const HORIZON_DAYS = 120;
const MAX_SPAN_DAYS = 150;
const MIN_TEXT = 120;
const PAGES = 6; // 100 événements par page

// Agendas officiels repris : seuls les événements situés dans la ville elle-même sont gardés.
const AGENDAS = [
  { uid: 42448083, city: 'Toulouse' },
  { uid: 83392987, city: 'Bordeaux' },
  { uid: 57621068, city: 'Lille' },
  { uid: 20500020, city: 'Rennes' },
  { uid: 6850878, city: 'Marseille' }, // Office de tourisme de Marseille
  { uid: 46688663, city: 'Marseille' }, // Bibliothèques de Marseille
  { uid: 21769447, city: 'Marseille' }, // Aix-Marseille-Provence Métropole
  { uid: 42109814, city: 'Dijon' }, // Dijon Web Agenda (ville de Dijon)
  { uid: 68587339, city: 'Strasbourg' }, // POLE-SUD, centre de développement chorégraphique national
  { uid: 65401129, city: 'Montpellier' }, // Ville de Montpellier
];

// Libellé de catégorie de l'agenda → catégorie du site (le premier motif reconnu l'emporte).
const CATS = [
  [/concert|musique/i, 'concerts'],
  [/festival|fête/i, 'festivals'],
  [/spectacle|théâtre|danse|cirque|humour/i, 'spectacles'],
  [/exposition/i, 'expositions'],
  [/cinéma|projection/i, 'cinema'],
  [/sport/i, 'sport'],
  [/conférence|rencontre|débat|lecture/i, 'conferences'],
];
// Ateliers, marchés, visites, réunions publiques… : hors du périmètre d'un agenda de sorties.
const SKIP = /atelier|stage|marché|braderie|brocante|vide.grenier|visite|réunion|conseil|cérémonie|inauguration|loto|salon|foire|solidarité|nature/i;
const SKIP_TITLE = /\b(ateliers?|permanences?|initiation|stages?|cours|soluces|club de lecture|heure du conte|accompagnement numérique|visites? guidées?|portes ouvertes|colis|distribution|inscriptions?)\b/i;
const MUSIC = /concert|orchestre|jazz|chanson|chorale|choeur|chœur|récital|rap\b|rock|électro|musique|symphon|quatuor|piano|dj\b|orchestr|violon|violoncell|altiste|baroque|lyrique|gospel/i;
// Agendas sans champ « type » : catégorie déduite des mots-clés, du titre et du résumé.
const GUESS = [
  [/^expo(sition)?\b|\bexposition\b|\bvernissage\b/i, 'expositions'],
  [/\bfestival\b/i, 'festivals'],
  [/\b(concert|récital|live)\b/i, 'concerts'],
  [/\b(théâtre|spectacle|danse|cirque|humour|stand.up|one.(wo)?man.show|opéra|ballet|marionnettes?)\b/i, 'spectacles'],
  [/\b(cinéma|projection|ciné.club|film|documentaire)\b/i, 'cinema'],
  [/\b(match|course|marathon|tournoi|championnat)\b/i, 'sport'],
  [/\b(conférence|rencontre|débat|table.ronde|séminaire)\b/i, 'conferences'],
];
const CAPS = { concerts: 60, spectacles: 60, expositions: 35, festivals: 25, cinema: 12, conferences: 25, sport: 10 };
const OPEN_LICENSE = /^(etalab|cc-by(-sa)?(-\d|$)|cc0|odbl|lo-)/i;

const tr = (v, lang = 'fr') => (v && typeof v === 'object' ? v[lang] || '' : lang === 'fr' ? String(v || '') : '');
const clean = (s) => String(s || '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/[*_#>`]+/g, '').replace(/\\/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/[ \t]+/g, ' ').trim();
const paras = (s) => String(s || '').split(/\n\s*\n|\s{2}\n|\n(?=-{3,})/).map(clean).filter((p) => /\p{L}{2}/u.test(p));
const cut = (s, max) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`);
const isUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const frDay = (iso) => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Paris' }).format(new Date(iso));
const localDay = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(iso));
const localTime = (iso) => new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' }).format(new Date(iso));

function body(text, max = 1800) {
  const out = [];
  let size = 0;
  for (const p of text) {
    if (size + p.length > max) break;
    out.push(p);
    size += p.length;
  }
  return out.length ? out : text.length ? [cut(text.join(' '), max)] : [];
}

// Libellés des options choisies pour un événement, d'après le formulaire de l'agenda.
function labels(e, schema) {
  const out = [];
  for (const f of schema) {
    if (!/type|categ|tarif|participation|entree/i.test(f.field)) continue;
    const vals = [].concat(e[f.field] ?? []);
    for (const v of vals) {
      const o = f.options.find((x) => x.id === v);
      if (o) out.push({ field: f.field, label: tr(o.label) || String(o.label || '') });
    }
  }
  return out;
}

function category(e, labs) {
  // Catégories des médiathèques (« Café musique », « Conférence musicale »…) : trop fines, ignorées.
  const types = labs.filter((l) => /type|categ/i.test(l.field) && !/mediatheque/i.test(l.field)).map((l) => l.label);
  const words = `${tr(e.title)} ${tr(e.description)} ${tr(e.longDescription).slice(0, 400)}`;
  if (!types.length) {
    const kw = [].concat((e.keywords && (e.keywords.fr || e.keywords)) || []).join(' ');
    const hay = `${kw} ${tr(e.title)} ${tr(e.description)}`;
    const g = GUESS.find(([re]) => re.test(hay));
    if (!g) return MUSIC.test(`${kw} ${tr(e.title)}`) ? 'concerts' : null;
    return g[1] === 'spectacles' && MUSIC.test(tr(e.title)) ? 'concerts' : g[1];
  }
  if (/^expo(sition)?\b/i.test(tr(e.title).trim())) return 'expositions';
  for (const [re, cat] of CATS) {
    const hit = types.find((t) => re.test(t));
    if (!hit) continue;
    // Une fiche classée « concert » par l'agenda doit parler de musique ; sinon on essaie la catégorie suivante.
    if (cat === 'concerts' && !MUSIC.test(words)) {
      if (/spectacle/i.test(hit)) return 'spectacles';
      continue;
    }
    // Un « spectacle » dont le titre annonce de la musique (symphonie, récital, concert…) est un concert.
    if (cat === 'spectacles' && MUSIC.test(tr(e.title))) return 'concerts';
    return cat;
  }
  return null;
}

function mapEvent(e, ag, schema, today, horizon) {
  const loc = e.location;
  if (!loc || e.attendanceMode === 2 || [4, 6].includes(e.status)) return null;
  if (String(loc.city || '').toLowerCase() !== ag.city.toLowerCase()) return null;
  const lic = (e.rights && e.rights.license) || {};
  if (!OPEN_LICENSE.test(lic.id || '')) return null;
  const labs = labels(e, schema);
  const cat = category(e, labs);
  if (!cat) return null;

  const timings = (e.timings || []).filter((t) => localDay(t.end || t.begin) >= today)
    .sort((a, b) => a.begin.localeCompare(b.begin));
  if (!timings.length || localDay(timings[0].begin) > horizon) return null;
  const first = timings[0];
  const last = timings[timings.length - 1];
  const d0 = localDay(first.begin) < today ? today : localDay(first.begin);
  const d1 = localDay(last.end || last.begin);
  if ((Date.parse(d1) - Date.parse(d0)) / 864e5 > MAX_SPAN_DAYS) return null;

  const title = clean(tr(e.title));
  if (SKIP_TITLE.test(title)) return null;
  const short = clean(tr(e.description));
  const long = paras(tr(e.longDescription));
  const text = long.length ? long : short ? [short] : [];
  if (!title || !loc.name || text.join(' ').length < MIN_TEXT) return null;
  if (!e.image || !e.image.base || !e.image.filename) return null;
  const image = `${e.image.base}${e.image.filename}`;
  if (!isUrl(image)) return null;

  const days = [...new Set(timings.map((t) => localDay(t.begin)))];
  const when = days.length > 1
    ? { start: d0, end: d1 }
    : { start: first.begin.replace(/\.000(?=[+-])/, '') };
  const schedule = days.length > 1 && timings.length <= 14
    ? timings.map((t) => `${frDay(t.begin).replace(/^./, (c) => c.toUpperCase())} à ${localTime(t.begin).replace(':', 'h')}`)
    : [];

  const price = clean(tr(e.conditions) || e.tarifs || '');
  const paid = labs.some((l) => /payant/i.test(l.label)) || /\d\s*(€|euros?)/i.test(price);
  const free = !paid && (labs.some((l) => /gratuit|entrée libre/i.test(l.label)) || /^(gratuit|entrée (libre|gratuite)|accès libre)/i.test(price));
  const reg = (e.registration || []).find((r) => r.type === 'link' && isUrl(r.value));
  const ticket = reg ? reg.value : isUrl(e.billetterie) ? e.billetterie : isUrl(loc.website) ? loc.website : e.canonicalUrl;
  const licensor = (e.rights && e.rights.licensor && e.rights.licensor.name) || ag.city;
  const address = clean(loc.address).replace(/,\s*France$/i, '');
  const street = address.replace(new RegExp(`(^|,\\s*)${ag.city}(?=,|$)`, 'gi'), '').replace(/^,\s*|,\s*$/g, '').trim();
  const it = paras(tr(e.longDescription, 'it'));
  const out = {
    source: 'openagenda',
    sourceId: String(e.uid),
    title: cut(title, 110),
    category: cat,
    city: ag.city, country: 'France', countryCode: 'FR', timezone: 'Europe/Paris',
    venue: cut(clean(loc.name), 80),
    address: /\d{5}/.test(address) ? address
      : [street, `${loc.postalCode ? `${loc.postalCode} ` : ''}${ag.city}`].filter(Boolean).join(', '),
    ...when,
    ...(free && { price: 0, currency: 'EUR' }),
    ...(price && { priceText: cut(price, 220) }),
    ticketUrl: ticket,
    organizer: cut(licensor, 100),
    description: cut(short.length >= 40 ? short : text[0], 300),
    body: body(text),
    ...(schedule.length && { schedule }),
    ...(e.age && e.age.min != null && { audience: e.age.max != null && e.age.max < 99 ? `De ${e.age.min} à ${e.age.max} ans` : `À partir de ${e.age.min} ans` }),
    ...(e.status === 5 && { booking: 'Complet selon l\'organisateur' }),
    ...(it.join(' ').length >= 30 && { textIt: cut(it.join('\n\n'), 1200) }),
    image,
    imageCredit: `Photo : ${e.imageCredits ? cut(clean(e.imageCredits), 80) : licensor}, via OpenAgenda (${licensor})`,
    ...(loc.latitude && { lat: Math.round(loc.latitude * 1e5) / 1e5, lon: Math.round(loc.longitude * 1e5) / 1e5 }),
    sourceUrl: e.canonicalUrl,
    sourceName: licensor,
    sourceLicense: lic.name || lic.id,
    _score: (text.join(' ').length >= 400 ? 2 : 0) + (free ? 1 : 0) + (reg || e.billetterie ? 1 : 0),
  };
  return out;
}

function select(mapped) {
  mapped.sort((a, b) => b._score - a._score || a.start.localeCompare(b.start));
  const seen = new Set();
  const count = {};
  const out = [];
  for (const e of mapped) {
    const key = `${e.city}|${e.title.toLowerCase()}`;
    const ck = `${e.city}|${e.category}`;
    if (seen.has(key) || (count[ck] || 0) >= (CAPS[e.category] || 0)) continue;
    seen.add(key);
    count[ck] = (count[ck] || 0) + 1;
    delete e._score;
    out.push(e);
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

async function get(url, key) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { key }, signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function agendaEvents(ag, key) {
  const meta = await get(`${API}/agendas/${ag.uid}?detailed=1`, key);
  const schema = ((meta.schema && meta.schema.fields) || []).filter((f) => Array.isArray(f.options) && f.options.length);
  const events = [];
  let after = null;
  for (let page = 0; page < PAGES; page++) {
    const q = new URLSearchParams({ size: '100', detailed: '1' });
    q.append('relative[]', 'current');
    q.append('relative[]', 'upcoming');
    if (after) after.forEach((a) => q.append('after[]', a));
    const d = await get(`${API}/agendas/${ag.uid}/events?${q}`, key);
    events.push(...(d.events || []));
    if (!d.after || !(d.events || []).length) break;
    after = d.after;
  }
  return { schema, events };
}

async function main() {
  const key = process.env.OPENAGENDA_API_KEY;
  if (!key) {
    console.log('OpenAgenda : pas de clé OPENAGENDA_API_KEY — le fichier existant est conservé.');
    return;
  }
  const today = localDay(new Date().toISOString());
  const horizon = new Date(Date.parse(today) + HORIZON_DAYS * 864e5).toISOString().slice(0, 10);
  const mapped = [];
  const report = [];
  const seenUid = new Set();
  for (const ag of AGENDAS) {
    try {
      const { schema, events } = await agendaEvents(ag, key);
      const kept = events.filter((e) => !seenUid.has(e.uid) && seenUid.add(e.uid))
        .map((e) => mapEvent(e, ag, schema, today, horizon)).filter(Boolean);
      mapped.push(...kept);
      report.push(`${ag.city} ${kept.length}/${events.length}`);
    } catch (err) {
      report.push(`${ag.city} échec (${err.message})`);
    }
  }
  const events = select(mapped);
  if (!events.length) {
    console.log(`OpenAgenda : aucune fiche retenue (${report.join(', ')}) — le fichier existant est conservé.`);
    return;
  }
  fs.writeFileSync(OUT, `${JSON.stringify(events, null, 1)}\n`);
  const byCity = {};
  events.forEach((e) => { byCity[e.city] = (byCity[e.city] || 0) + 1; });
  console.log(`OpenAgenda : ${events.length} événements retenus (${Object.entries(byCity).map(([c, n]) => `${c} ${n}`).join(', ')}) — candidats : ${report.join(', ')}.`);
}

if (require.main === module) main();
module.exports = { mapEvent, select };
