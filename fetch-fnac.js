#!/usr/bin/env node
// Import des catalogues de billetterie diffusés par Awin (flux produits, même format CTS Eventim) :
//   node fetch-fnac.js             → Fnac Spectacles (FR, BE, CH, LU), programme 12494, variable FNAC_FEED_URL
//   node fetch-fnac.js --ticketone → TicketOne (Italie), programme 9567, variable TICKETONE_FEED_URL
// L'adresse d'un flux contient la clé Awin : elle est lue uniquement dans la variable secrète
// (Cloudflare → Build variables), jamais écrite dans le dépôt.
// Chaque ligne du flux est une séance ; les séances d'un même spectacle dans une même salle sont
// regroupées en une fiche. Le lien de réservation est le lien d'affiliation Awin du flux.
// Écrit data/events.fnac.json (ou events.ticketone.json). Sans variable ou en cas d'échec, le fichier existant est conservé.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const ARGS = process.argv.slice(2);
// Plafonds : le site doit rester sous la limite de fichiers de Cloudflare (100 000 avec Workers Paid).
const PROFILES = {
  fnac: {
    name: 'Fnac Spectacles', source: 'fnac', env: 'FNAC_FEED_URL', out: 'events.fnac.json', diag: 'fnac-diag.json',
    country: 'FR', countries: ['FR', 'BE', 'CH', 'LU'], max: 6000,
    caps: { concerts: 2600, spectacles: 2600, sport: 400, festivals: 250, expositions: 150 },
  },
  ticketone: {
    name: 'TicketOne', source: 'ticketone', env: 'TICKETONE_FEED_URL', out: 'events.ticketone.json', diag: 'ticketone-diag.json',
    country: 'IT', countries: ['IT'], max: 5500,
    caps: { concerts: 2800, spectacles: 1800, sport: 450, festivals: 250, expositions: 200 },
  },
};
const P = PROFILES[ARGS.includes('--ticketone') ? 'ticketone' : 'fnac'];
const OUT = path.join(ROOT, 'data', P.out);
const HORIZON_DAYS = 300;
const MAX_EVENTS = P.max;
const MIN_CITY_EVENTS = 3; // une ville n'est gardée que si elle a assez de spectacles
const CAPS = P.caps;

const COUNTRIES = {
  france: ['France', 'FR', 'Europe/Paris'], fr: ['France', 'FR', 'Europe/Paris'],
  belgique: ['Belgique', 'BE', 'Europe/Brussels'], be: ['Belgique', 'BE', 'Europe/Brussels'], belgium: ['Belgique', 'BE', 'Europe/Brussels'],
  suisse: ['Suisse', 'CH', 'Europe/Zurich'], ch: ['Suisse', 'CH', 'Europe/Zurich'], switzerland: ['Suisse', 'CH', 'Europe/Zurich'],
  luxembourg: ['Luxembourg', 'LU', 'Europe/Luxembourg'], lu: ['Luxembourg', 'LU', 'Europe/Luxembourg'],
  italia: ['Italie', 'IT', 'Europe/Rome'], italy: ['Italie', 'IT', 'Europe/Rome'], italie: ['Italie', 'IT', 'Europe/Rome'], it: ['Italie', 'IT', 'Europe/Rome'],
};

// Genre / catégorie Fnac → catégorie du site (le premier motif reconnu l'emporte).
const CATS = [
  [/festival/i, 'festivals'],
  [/football|rugby|basket|handball|tennis|hockey|volley|boxe|\bcatch\b|\bmoto(gp|cross)?\b|automobil|motorsport|\bauto\b|cyclis|athl[ée]tisme|sport|match|equitation|équitation|golf|ufc|mma|natation|ski\b|patinage|nba|nfl|calcio|pallavolo|pallacanestro|ciclismo|motori|equitazione|pugilato|atletica|wrestling/i, 'sport'],
  [/expo|mus[ée]e|mostr[ae]\b|museo|musei/i, 'expositions'],
  [/humour|one.(wo)?man|stand.?up|th[ée][âa]tre|com[ée]die|danse|ballet|cirque|magie|spectacle|op[ée]ra|op[ée]rette|cabaret|jeune public|enfant|famille|marionnette|revue|music.?hall|com[ée]die musicale|conte|show|teatro|commedia|cabaret|danza|balletto|circo|spettacol|musical|lirica|bambini|famiglia|prosa|comic/i, 'spectacles'],
  [/concert|musique|rap|hip.?hop|rock|pop|jazz|blues|soul|funk|r&b|reggae|electro|[ée]lectro|techno|house|dj|chanson|vari[ée]t[ée]|classique|symphon|orchestre|lyrique|m[ée]tal|metal|punk|folk|country|gospel|world|afro|latino|salsa|k-?pop|tribute|r[ée]cital|piano|chorale|zouk|kompa|ra[iï]\b|concerti|musica|cantautor|classica|sinfonic|indie|elettronica|leggera/i, 'concerts'],
];
// Produits qui ne sont pas des sorties : bons cadeaux, parkings, pass, visites de parcs, hôtels…
// Familles Fnac hors agenda de sorties (visites guidées, parcs, croisières…), testées sur la catégorie seule.
const SKIP_CAT = /visite|tour guid|croisi[èe]re|parc|attraction|loisir|escape|mus[ée]es?, monuments|h[ôo]tel|transport|visit[ae] guidat|crocier|tempo libero|trasport|musei e monumenti/i;
const SKIP = /\b(tour guid[ée]|parking|carte cadeau|e-?carte|bon cadeau|ch[èe]que cadeau|pass annuel|abonnement|h[ôo]tel|navette|vestiaire|merch|t-?shirt|coffret|bracelet cashless|upgrade|consigne)\b/i;
const PARK = /disneyland|parc ast[ée]rix|futuroscope|puy du fou|zoo|aquarium|walibi|parc d'attractions|grand rex visite/i;

const clean = (s) => String(s || '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, '\'')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&eacute;/g, 'é').replace(/&egrave;/g, 'è').replace(/&agrave;/g, 'à')
  .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
const cut = (s, max) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`);
const isUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const num = (v) => { const n = parseFloat(String(v || '').replace(',', '.').replace(/[^\d.]/g, '')); return Number.isFinite(n) ? n : null; };

// Titres souvent en capitales dans le flux : « NINHO » → « Ninho », sauf sigles courts (« PNL », « AC/DC »).
const SMALL = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'et', 'à', 'au', 'aux', 'en', 'sur', 'pour', 'par', 'avec', 'd', 'l', 'un', 'une', 'vs',
  ...(P.country === 'IT' ? ['di', 'del', 'della', 'dei', 'delle', 'degli', 'e', 'il', 'lo', 'gli', 'al', 'alla', 'ai', 'con', 'per', 'tra', 'da', 'nel', 'nella'] : [])]);
// Segments majoritairement en capitales (« "MARADONA EL DIEGO" OPERA MUSICAL CON… ») : remis en casse normale,
// en gardant les sigles isolés (« MIAC - Museo… », « JAGO. Corpi esposti »).
const SMALL_IT = new Set(['con', 'e', 'di', 'del', 'della', 'dei', 'delle', 'il', 'la', 'le', 'lo', 'gli', 'a', 'al', 'alla', 'in', 'per', 'da', 'su', 'tra', 'the', 'of', 'and', 'in', 'on']);
function smartCase(s) {
  return String(s).split(/(\s+-\s+)/).map((seg) => {
    const words = seg.split(/\s+/).filter((w) => /\p{L}/u.test(w));
    const caps = words.filter((w) => /\p{Lu}{2}/u.test(w) && w === w.toUpperCase());
    if (caps.length < 2 || caps.length / words.length < 0.5) return seg;
    return seg.split(/(\s+)/).map((w, i) => {
      if (!(/\p{Lu}/u.test(w) && w === w.toUpperCase())) return w;
      const lw = w.toLowerCase();
      if (i > 0 && SMALL_IT.has(lw)) return lw;
      return lw.replace(/^([^\p{L}]*)(\p{L})/u, (m, a, b) => a + b.toUpperCase()).replace(/(['’])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    }).join('');
  }).join('');
}
function niceCase(s) {
  s = clean(s).replace(/\s+/g, ' ');
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (!letters || letters !== letters.toUpperCase()) return s;
  return s.toLowerCase().split(/(\s+|-|')/).map((w, i) => {
    if (!/\p{L}/u.test(w)) return w;
    if (i > 0 && SMALL.has(w)) return w;
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join('').replace(/\b(Dj|Mc|Ac\/dc|Pnl|Iam|Ntm|Psg|Om|Ol|Rc|Fc|Asm|Losc|Ufc|Nba|Nfl|Wwe|Ii|Iii|Iv)\b/g, (w) => w.toUpperCase());
}

// « PARIS 08 », « Paris 8e Arrondissement », « LYON CEDEX 03 » → « Paris », « Lyon ».
function niceCity(s) {
  let c = clean(s).replace(/\b(cedex|arr(ondissement)?\.?)\b.*$/i, '').replace(/\s+\d{1,2}(e|er|ème|eme)?$/i, '').replace(/^\d{5}\s+/, '').trim();
  if (!c) return '';
  c = c.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase())
    .replace(/\b(Sur|Sous|Les|La|Le|De|Du|Des|En|Et|Lès|Lez)\b(?=[\s-])/g, (w) => w.toLowerCase())
    .replace(/^(\p{L})/u, (m) => m.toUpperCase());
  return c.replace(/^Saint /, 'Saint-').replace(/ Saint /, '-Saint-');
}

// Dates du flux : « 2027-03-14 20:00:00 », « 2027-03-14T20:00:00+01:00 », « 14/03/2027 20:00 »…
function parseDate(v) {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (m) return { day: `${m[1]}-${m[2]}-${m[3]}`, time: m[4] ? `${m[4]}:${m[5]}` : '' };
  m = s.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})(?:[ T](\d{2})[:h](\d{2}))?/);
  if (m) return { day: `${m[3]}-${m[2]}-${m[1]}`, time: m[4] ? `${m[4]}:${m[5]}` : '' };
  return null;
}
const localDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(d);
const frDay = (day) => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  .format(new Date(`${day}T12:00:00Z`)).replace(/^./, (c) => c.toUpperCase());

// Lecteur CSV (RFC 4180) incrémental : guillemets, virgules et retours à la ligne dans les champs.
// Le flux complet pèse plusieurs centaines de Mo : il est lu morceau par morceau, chaque ligne est
// transmise à onRow dès qu'elle est complète, et rien d'autre n'est gardé en mémoire.
function csvParser(onRow) {
  let row = [];
  let field = '';
  let q = false;
  let pendingQuote = false; // guillemet en fin de morceau : fin de champ ou guillemet doublé ?
  let skipLf = false;
  const emit = () => { if (row.length > 1 || row[0] !== '') onRow(row); row = []; };
  return {
    push(text) {
      let start = 0;
      let i = 0;
      if (skipLf && text.charCodeAt(0) === 10) { i = 1; start = 1; }
      skipLf = false;
      if (pendingQuote) {
        pendingQuote = false;
        if (text.charCodeAt(i) === 34) { field += '"'; i++; start = i; } else q = false;
      }
      for (; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (q) {
          if (c !== 34) continue;
          field += text.slice(start, i);
          if (i + 1 >= text.length) { pendingQuote = true; start = i + 1; break; }
          if (text.charCodeAt(i + 1) === 34) { field += '"'; i++; } else q = false;
          start = i + 1;
        } else if (c === 34) { field += text.slice(start, i); q = true; start = i + 1; }
        else if (c === 44) { row.push(field + text.slice(start, i)); field = ''; start = i + 1; }
        else if (c === 10 || c === 13) {
          row.push(field + text.slice(start, i)); field = '';
          if (c === 13) { if (i + 1 >= text.length) skipLf = true; else if (text.charCodeAt(i + 1) === 10) i++; }
          start = i + 1;
          emit();
        }
      }
      if (start < text.length) field += text.slice(start);
    },
    end() { if (field || row.length) { row.push(field); field = ''; emit(); } },
  };
}
function parseCsv(text) { const rows = []; const p = csvParser((r) => rows.push(r)); p.push(text); p.end(); return rows; }

const KEEP = /^(aw_deep_link|product_name|aw_product_id|merchant_product_id|merchant_image_url|aw_image_url|large_image|alternate_image|description|product_short_description|merchant_category|merchant_product_category_path|merchant_product_second_category|category_name|product_type|search_price|display_price|in_stock|is_for_sale|valid_from|valid_to|merchant_deep_link|delivery_restrictions|parent_product_id|custom_[1-9]|tk_.*)$/;

const DIAG = { header: [], samples: [], abroad: [] };
const ABROAD = {};

// Lit un flux d'octets (gzip ou non) et appelle onRecord pour chaque ligne, sous forme d'objet
// limité aux colonnes utiles.
async function readFeed(stream, onRecord) {
  const { Readable } = require('stream');
  let idx = null;
  const parser = csvParser((r) => {
    if (!idx) {
      DIAG.header = r.map((h) => h.replace(/^\uFEFF/, '').trim());
      idx = r.map((h, i) => [h.replace(/^\uFEFF/, '').trim().replace(/^Tickets(:|%3A)/i, 'tk_').replace(/^tickets_/i, 'tk_'), i]).filter(([h]) => KEEP.test(h));
      return;
    }
    if (DIAG.samples.length < 3) DIAG.samples.push(DIAG.header.map((h, i) => [h, (r[i] || '').trim()]).filter(([, v]) => v));
    const o = {};
    for (const [h, i] of idx) o[h] = (r[i] || '').trim();
    onRecord(o);
  });
  const it = stream[Symbol.asyncIterator]();
  const first = await it.next();
  if (first.done) return;
  const head = Buffer.from(first.value);
  const rest = Readable.from((async function* () { yield head; for (let n = await it.next(); !n.done; n = await it.next()) yield n.value; })());
  const src = head[0] === 0x1f && head[1] === 0x8b ? rest.pipe(zlib.createGunzip()) : rest;
  const dec = new TextDecoder('utf-8');
  for await (const chunk of src) parser.push(dec.decode(chunk, { stream: true }));
  parser.push(dec.decode());
  parser.end();
}

function category(r) {
  // Du plus précis au plus général : « Rap, Hip-Hop » l'emporte sur la famille Awin « Theatre ».
  const fields = [r.merchant_product_second_category, r.merchant_product_category_path, r.merchant_category, r.tk_genre, r.product_type, r.category_name];
  for (const f of fields) {
    if (!f) continue;
    for (const [re, cat] of CATS) if (re.test(f)) return cat;
  }
  const title = `${r.tk_event_name || ''} ${r.product_name || ''}`;
  for (const [re, cat] of CATS) if (re.test(title)) return cat;
  return null;
}

// Copie indépendante d'un texte : sans elle, V8 garde en mémoire tout le morceau de fichier
// dont la chaîne est extraite (plusieurs Mo par fiche conservée).
const own = (v) => (typeof v === 'string' ? Buffer.from(v, 'utf8').toString('utf8') : v);

const REJECT = {};
let LAST_REJECT = '';
const rej = (why) => { REJECT[why] = (REJECT[why] || 0) + 1; LAST_REJECT = why; return null; };

// Grandes villes et leurs communes de salles (Stade de France, La Défense Arena, LDLC Arena…) :
// code postal → ville affichée. Les autres codes postaux passent par le nom de ville du produit.
const CP_CITY = [
  [/^75\d{3}$|^93(200|210)$|^92(000|100)$/, 'Paris'], [/^6900\d$|^69(100|150|300|500|120|130)$/, 'Lyon'], [/^130(0\d|1[0-6])$/, 'Marseille'],
  [/^31(000|100|200|300|400|500|520|130|700|770)$/, 'Toulouse'], [/^33(000|100|200|300|800|270|700|600|150)$/, 'Bordeaux'], [/^59(000|160|260|777|800|650)$/, 'Lille'],
  [/^44(000|100|200|300|800|400)$/, 'Nantes'], [/^35(000|200|700|510)$/, 'Rennes'], [/^21000$/, 'Dijon'], [/^67(000|100|200)$/, 'Strasbourg'],
  [/^06(000|100|200|300)$/, 'Nice'], [/^34(000|070|080|090|970)$/, 'Montpellier'], [/^38(000|100)$/, 'Grenoble'], [/^76(000|100)$/, 'Rouen'],
  [/^37(000|100|200)$/, 'Tours'], [/^49(000|100)$/, 'Angers'], [/^63(000|100)$/, 'Clermont-Ferrand'], [/^51100$/, 'Reims'],
  [/^57(000|050|070)$/, 'Metz'], [/^54(000|100)$/, 'Nancy'], [/^14000$/, 'Caen'], [/^29200$/, 'Brest'], [/^84000$/, 'Avignon'],
  [/^30(000|900)$/, 'Nîmes'], [/^42(000|100)$/, 'Saint-Étienne'], [/^45(000|100)$/, 'Orléans'], [/^83(000|100|200)$/, 'Toulon'],
  [/^13(080|090|100|290)$/, 'Aix-en-Provence'], [/^72(000|100)$/, 'Le Mans'], [/^87(000|100|280)$/, 'Limoges'], [/^80(000|080|090)$/, 'Amiens'],
  [/^66(000|100)$/, 'Perpignan'], [/^25000$/, 'Besançon'], [/^64000$/, 'Pau'], [/^86(000|360|180)$/, 'Poitiers'], [/^17000$/, 'La Rochelle'],
  [/^74000$/, 'Annecy'], [/^76(600|610|620)$/, 'Le Havre'], [/^68(100|200)$/, 'Mulhouse']
];
// Belgique, Suisse, Luxembourg : codes postaux à 4 chiffres, propres à chaque pays.
const CP_ABROAD = {
  BE: [[/^1(0[0-9]0|1[0-9]0|200|210)$/, 'Bruxelles'], [/^2(000|018|020|030|040|050|060|100|140|170|180|600|610|660)$/, 'Anvers'],
    [/^40[0-3]0$/, 'Liège'], [/^9000$|^90(30|31|32|40|41|42|50|51|52)$/, 'Gand'], [/^6000$|^60(01|10|20|30|31|32|40|41|42|43|44|60|61)$/, 'Charleroi'],
    [/^5000$|^50(01|02|03|04|20|21|22|24)$/, 'Namur'], [/^1348$|^1340$/, 'Louvain-la-Neuve'], [/^7000$/, 'Mons'], [/^8000$/, 'Bruges']],
  CH: [[/^12(0[0-9]|1[0-9])$/, 'Genève'], [/^10(0[0-9]|1[0-8])$/, 'Lausanne'], [/^80[0-9]{2}$/, 'Zurich'], [/^40[0-5][0-9]$/, 'Bâle'],
    [/^30[0-2][0-9]$/, 'Berne'], [/^170[0-9]$/, 'Fribourg'], [/^20(00|06|07|08)$/, 'Neuchâtel'], [/^18(15|20)$/, 'Montreux'], [/^1950$/, 'Sion']],
  LU: [[/^[12][0-9]{3}$/, 'Luxembourg'], [/^4[0-4][0-9]{2}$/, 'Esch-sur-Alzette'], [/^56[0-9]{2}$/, 'Mondorf-les-Bains']],
  // Italie (CAP) : grandes villes et communes de leurs salles (Unipol Forum à Assago, Unipol Arena à Casalecchio…).
  IT: [[/^201[0-9]{2}$|^20(057|090|017|099)$/, 'Milan'], [/^001[0-9]{2}$/, 'Rome'], [/^401[0-9]{2}$|^40033$/, 'Bologne'],
    [/^101[0-9]{2}$/, 'Turin'], [/^801[0-9]{2}$/, 'Naples'], [/^501[0-9]{2}$/, 'Florence'], [/^371[0-9]{2}$/, 'Vérone'],
    [/^161[0-9]{2}$/, 'Gênes'], [/^351[0-9]{2}$/, 'Padoue'], [/^701[0-9]{2}$/, 'Bari'], [/^901[0-9]{2}$/, 'Palerme'],
    [/^301[0-9]{2}$/, 'Venise'], [/^951[0-9]{2}$/, 'Catane'], [/^341[0-9]{2}$/, 'Trieste'], [/^251[0-9]{2}$/, 'Brescia']],
};
// Noms italiens → noms français du site (quand le code postal ne suffit pas).
const CITY_FR = { milano: 'Milan', roma: 'Rome', bologna: 'Bologne', torino: 'Turin', napoli: 'Naples', firenze: 'Florence', verona: 'Vérone',
  genova: 'Gênes', padova: 'Padoue', palermo: 'Palerme', venezia: 'Venise', catania: 'Catane', assago: 'Milan', 'casalecchio-di-reno': 'Bologne',
  mantova: 'Mantoue', 'reggio-emilia': 'Reggio d\'Émilie', 'la-spezia': 'La Spezia', siracusa: 'Syracuse' };
const unslug = (s) => s.split('-').map((w) => (SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ').replace(/^./, (c) => c.toUpperCase()).replace(/\b([LDld]) (?=\p{L})/gu, "$1'");

function rowToShow(r, today, horizon) {
  const cc = COUNTRIES[String(r.custom_5 || r.tk_event_location_country || P.country).trim().toLowerCase()];
  if (!cc || !P.countries.includes(cc[1])) return rej('pays non couvert');
  const full = clean(r.product_name || '');
  // « Titre - Salle, Ville » / « Titre - Tournée » / « Titre »
  const dash = full.indexOf(' - ');
  let name = dash > 0 ? full.slice(0, dash) : full;
  const tail = dash > 0 ? full.slice(dash + 3) : '';
  let venue = '';
  let cityName = '';
  const m = tail.match(/^(.+),\s*([^,]+)$/);
  // Sans « , Ville », la suite est un sous-titre (« 30th Anniversary Tour », « Tournée ») : seul le nom est gardé.
  if (m) { venue = m[1]; cityName = m[2]; } else if (name.length < 3) name = full;
  name = smartCase(niceCase(r.tk_event_name || name))
    .replace(/\s+-\s+(biglietto|biglietti|ingresso|open ticket|ticket|abbonamento)\b.*$/i, '').trim();
  if (SKIP_CAT.test(`${r.merchant_category} | ${r.merchant_product_category_path} | ${r.merchant_product_second_category}`)) return rej('famille hors agenda');
  if (!name || SKIP.test(full) || PARK.test(full)) return rej('titre');
  // Salle : nom du produit, sinon lien Fnac vers la salle (…/city/nantes-2034/venue/theatre-de-jeanne-nantes-78454/
  // ou …/venue/den-atelier-81127/).
  const vu = String(r.delivery_restrictions || '').match(/(?:\/city\/([a-z0-9-]+?)-\d+)?\/venue\/([a-z0-9-]+?)-\d+\//);
  const cp = String(r.custom_3 || r.tk_event_location_zipcode || '').trim().replace(/^(L|I|IT)-?(?=\d{4,5}$)/i, '');
  const mapped = (cc[1] === 'FR' ? CP_CITY : CP_ABROAD[cc[1]] || []).find(([re]) => re.test(cp));
  const rawCity = niceCity(cityName || (vu && vu[1] ? unslug(vu[1]) : '') || String(r.tk_event_location_city || '').split('/').pop().trim());
  // TicketOne écrit les accents finaux avec une apostrophe : « Cantu' » → « Cantù », « Forli' » → « Forlì ».
  const GRAVE = { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù' };
  const city = ((mapped && mapped[1]) || CITY_FR[slug(rawCity)] || rawCity).replace(/([aeiou])'(?=\s|$)/g, (_, v) => GRAVE[v]);
  // Clé de dédoublonnage : calculée comme avant (ville retirée), pour garder l'identifiant et donc l'adresse des fiches déjà publiées.
  let venueKey = '';
  // « Spectacle - Sous-titre - Salle, Ville » (« Alicia Ligi - Les Gens l'Adorent - La Nouvelle Seine, Paris ») : la salle est le dernier
  // morceau, le sous-titre rejoint le nom du spectacle. La clé garde l'ancien texte : même identifiant, même adresse de fiche.
  if (venue && / - /.test(venue)) {
    const parts = venue.split(' - ');
    const last = parts[parts.length - 1].trim();
    const ls = slug(last);
    const byLink = vu && ls.length >= 4 && vu[2].includes(ls);
    const looksVenue = cc[1] === 'FR' && /^(th[ée][âa]tre|com[ée]die|le|la|les|l'|salle|espace|caf[ée]|cirque|palais|z[ée]nith|casino|bobino|olympia)\b/i.test(last)
      && !/^(th[ée][âa]tre|salle|espace|caf[ée]|palais|z[ée]nith|auditorium|teatro|sala|arena|stade|stadio)\b/i.test(parts[0].trim());
    if (byLink || looksVenue) { venueKey = venue; name = `${name} - ${smartCase(niceCase(parts.slice(0, -1).join(' - ')))}`; venue = last; }
  }
  // Nom de salle coupé dans le titre du produit (« Zénith de, Dijon ») : refait à partir du lien de la salle, la clé ne change pas.
  if (venue && vu && /\s(de|du|des|d'|la|le|les|à|au|aux|en|et)$/i.test(venue.trim())) { venueKey = venueKey || venue; venue = ''; }
  if (!venue && vu) {
    let vs = vu[2];
    let vk = vu[2];
    for (const c of [vu[1], slug(city), slug(rawCity), 'belgium', 'belgique', 'luxembourg', 'suisse', 'geneve', 'lausanne', 'bruxelles', 'paris', 'milano', 'roma', 'bologna', 'torino', 'napoli', 'firenze', 'assago']) {
      if (c && vk.endsWith(`-${c}`) && vk.length > c.length + 3) vk = vk.slice(0, -c.length - 1);
      // La ville n'est retirée que si le nom reste entier : « zenith-arena-de-lille » garde « Lille », pas « Zénith Arena de ».
      if (c && vs.endsWith(`-${c}`) && vs.length > c.length + 3 && !/-(de|du|des|d|la|le|les|l|a|au|aux|en|et|sur|di|del|della|dei|delle)$/.test(vs.slice(0, -c.length - 1))) vs = vs.slice(0, -c.length - 1);
    }
    venue = unslug(vs);
    venueKey = venueKey || unslug(vk);
  }
  // Toujours coupé et sans lien de salle (« Zénith de », Dijon) : la ville complète le nom.
  if (/\sde$/i.test(venue.trim()) && city) { venueKey = venueKey || venue; venue = `${venue.trim()} ${city}`; }
  // TicketOne met le nom de la salle dans « venue_address » (la rue est dans event_location_address).
  const va = clean(r.tk_venue_address || '');
  if (!venue) venue = r.tk_venue_name || (va && va !== clean(r.tk_event_location_address || '') && !/^\d|^(via|viale|piazza|piazzale|corso|largo|vicolo|strada|rue|avenue|boulevard)\b/i.test(va) ? va : '');
  // Noms bilingues du Haut-Adige : « Stadttheater/Teatro Puccini » → « Teatro Puccini ».
  if (/\S\/\S/.test(venue) && !/https?:/.test(venue)) venue = venue.split('/').pop().trim();
  venue = niceCase(venue);
  const d = parseDate(r.tk_event_date) || parseDate(r.valid_from);
  if (!d) return rej('date absente');
  const end = parseDate(r.valid_to);
  if ((end ? end.day : d.day) < today || d.day > horizon) return rej('date hors période');
  if (end && (Date.parse(end.day) - Date.parse(d.day)) / 864e5 > 400) return rej('période trop longue');
  const time = /^\d{2}:\d{2}$/.test(r.custom_7 || '') && r.custom_7 !== '00:00' ? r.custom_7 : d.time;
  if (!city || /^(tourn[ée]e|tour|tournee)$/i.test(city)) return rej('ville absente');
  if (!venue) return rej('salle absente');
  const link = r.aw_deep_link;
  if (!isUrl(link)) return rej('lien absent');
  let cat = category(r);
  if (!cat) return rej('catégorie inconnue');
  // Un « sport » dans un théâtre ou un auditorium est en fait un spectacle (familles du catalogue parfois trompeuses).
  if (cat === 'sport' && /teatr|th[ée][âa]tre|auditorium|cin[ée]ma|cabaret|com[ée]die/i.test(venue)) cat = 'spectacles';
  const image = [r.large_image, r.merchant_image_url, r.aw_image_url, r.alternate_image].find((u) => isUrl(u) && !/no[-_]?image|placeholder|blank\.gif/i.test(u));
  const isArtist = cat === 'concerts' || /humour|one man|woman show/i.test(`${r.merchant_category} ${r.merchant_product_category_path}`);
  return {
    key: `${r.parent_product_id || slug(name)}|${slug(venueKey || venue)}|${slug(city)}`,
    name, venue, city, cat, cc, day: d.day < today ? today : d.day, time, link, image,
    ...(end && end.day > d.day && { endDay: end.day }),
    ...(parseDate(r.tk_event_date) && { perfDate: true }),
    artist: niceCase(r.tk_primary_artist || (isArtist && name.length <= 40 && !/[:«»"]/.test(name) ? name.split(/ se | en | - /)[0] : '')),
    artist2: niceCase(r.tk_second_artist || ''),
    address: niceCase(clean(r.custom_4 || r.tk_event_location_address || r.tk_venue_address || '')),
    zip: cp,
    lat: num(r.tk_latitude), lon: num(r.tk_longitude),
    min: num(r.tk_min_price) ?? num(r.search_price) ?? num(r.display_price),
    max: num(r.tk_max_price),
    desc: clean(r.description || r.product_short_description || '').replace(/\s{2,}/g, ' ').replace(/([a-zà-ü.!?»)])([A-ZÀ-Ü«])/g, '$1 $2'),
    genre: clean(r.merchant_product_second_category || r.tk_genre || r.merchant_category || ''),
    soldOut: /^(0|false|no|non|n|out of stock|épuisé)$/i.test(r.in_stock || '') || /^(0|false|no)$/i.test(r.is_for_sale || ''),
    id: r.merchant_product_id || r.aw_product_id,
    // Rayon « jeune public / famille » du catalogue : repris tel quel pour les pages « en famille ».
    kids: /jeune public|enfant|famille|kids|bambini|famiglia|ragazzi/i.test(`${r.merchant_category} | ${r.merchant_product_category_path} | ${r.merchant_product_second_category} | ${r.tk_genre || ''}`),
  };
}
function rowToShowOwned(r, today, horizon) {
  const s = rowToShow(r, today, horizon);
  if (!s) return null;
  if (s.desc.length > 1600) s.desc = s.desc.slice(0, 1600);
  for (const k of Object.keys(s)) s[k] = own(s[k]);
  return s;
}

const VERB = { concerts: 'en concert', spectacles: 'sur scène', sport: '', festivals: '', expositions: '' };

function toEvent(group) {
  group.sort((a, b) => `${a.day} ${a.time}`.localeCompare(`${b.day} ${b.time}`));
  const f = group[0];
  const last = group[group.length - 1];
  const days = [...new Set(group.map((s) => s.day))];
  // Hors expositions, « valid_to » peut être la fin de toute la tournée : on s'en tient alors aux dates des séances.
  const perfDated = f.cat !== 'expositions' && group.some((s) => s.perfDate);
  const lastDay = perfDated ? last.day : group.reduce((m, s) => (s.endDay && s.endDay > m ? s.endDay : m), last.day);
  const [country, countryCode, timezone] = f.cc;
  // Titre court : sans le sous-titre d'un nom trop long, et sans la salle si l'ensemble dépasse 85 caractères.
  const short = f.name.length > 60 && / - /.test(f.name) && f.name.split(' - ')[0].length >= 8 ? f.name.split(' - ')[0] : f.name;
  const vIn = slug(short).includes(slug(f.venue)) || slug(f.venue).includes(slug(short));
  const title = vIn || short.length + f.venue.length > 82 ? `${short} à ${f.city}` : `${short} — ${f.venue}`;
  const mins = group.map((s) => s.min).filter((n) => n > 0);
  const maxs = group.map((s) => s.max || s.min).filter((n) => n > 0);
  const min = mins.length ? Math.min(...mins) : null;
  const max = maxs.length ? Math.max(...maxs) : null;
  const dates = days.length === 1 && lastDay > f.day
    ? `du ${frDay(f.day).replace(/^./, (c) => c.toLowerCase())} au ${frDay(lastDay).replace(/^./, (c) => c.toLowerCase())}`
    : days.length === 1
    ? `le ${frDay(f.day).replace(/^./, (c) => c.toLowerCase())}${f.time ? ` à ${f.time.replace(':', 'h')}` : ''}`
    : `${days.length} dates, du ${frDay(f.day).replace(/^./, (c) => c.toLowerCase())} au ${frDay(last.day).replace(/^./, (c) => c.toLowerCase())}`;
  // Le texte de présentation du catalogue n'est pas repris : la fiche est rédigée par build.js à partir des données.
  const lead = `${f.name}${VERB[f.cat] ? ` ${VERB[f.cat]}` : ''} à ${f.city} (${f.venue}) : ${dates}.${min ? ` Billets à partir de ${String(min).replace('.', ',')} € sur ${P.name}.` : ''}`;
  const performers = [f.artist, f.artist2].filter((a) => a && a.length > 1 && !/^(divers|various|artistes? divers)/i.test(a));
  const address = [f.address.replace(new RegExp(`,?\\s*${f.zip}.*$`), '').trim(), `${f.zip ? `${f.zip} ` : ''}${f.city}`].filter(Boolean).join(', ');
  return {
    source: P.source,
    sourceId: slug(f.key).slice(0, 120),
    title: cut(title, 110),
    category: f.cat,
    city: f.city, country, countryCode, timezone,
    venue: cut(f.venue, 80),
    address,
    start: f.time ? `${f.day}T${f.time}:00` : f.day,
    ...(lastDay > f.day && { end: lastDay }),
    ...(min && { price: min, currency: 'EUR', priceText: max && max > min ? `De ${String(min).replace('.', ',')} € à ${String(max).replace('.', ',')} €` : `À partir de ${String(min).replace('.', ',')} €` }),
    ticketUrl: f.link,
    fnacUrl: f.link,
    ...(P.source !== 'fnac' && { partnerName: P.name }),
    organizer: P.name,
    description: cut(lead, 300),
    ...(days.length > 1 && group.length <= 20 && { schedule: group.map((s) => `${frDay(s.day)}${s.time ? ` à ${s.time.replace(':', 'h')}` : ''}`) }),
    ...(performers.length && { performers }),
    ...(group.every((s) => s.soldOut) && { booking: `Complet sur ${P.name}` }),
    ...(f.genre && { genre: cut(f.genre, 60) }),
    ...(group.some((s) => s.kids) && { audience: 'Jeune public et familles' }),
    ...(f.image && { image: f.image, imageCredit: `Visuel : ${f.name}, via ${P.name}` }),
    ...(f.lat && f.lon && Math.abs(f.lat) <= 90 && { lat: Math.round(f.lat * 1e5) / 1e5, lon: Math.round(f.lon * 1e5) / 1e5 }),
    sourceUrl: f.link,
    sourceName: P.name,
    _score: (f.image ? 2 : 0) + (group.some((x) => (x.desc || '').length >= 60) ? 1 : 0) + Math.min(group.length, 6) / 3,
  };
}

// Événements déjà présents sur le site (saisis à la main ou importés ailleurs) : pas de doublon.
function existingKeys() {
  const keys = new Set();
  for (const f of fs.readdirSync(path.join(ROOT, 'data')).filter((n) => /^events(\.[a-z]+)?\.json$/.test(n) && n !== P.out)) {
    const p = path.join(ROOT, 'data', f);
    for (const e of JSON.parse(fs.readFileSync(p, 'utf8'))) {
      if (!e || !e.title || !e.city || !e.start) continue;
      const words = slug(e.title).split('-').filter((w) => w.length >= 4);
      for (const w of words.slice(0, 3)) keys.add(`${slug(e.city)}|${e.start.slice(0, 10)}|${w}`);
      // Expositions et événements sur plusieurs jours : doublon si la date importée tombe pendant la période.
      if (e.end && e.end.slice(0, 10) > e.start.slice(0, 10)) for (const w of words.slice(0, 3)) keys.add(`${slug(e.city)}|run|${w}|${e.start.slice(0, 10)}|${e.end.slice(0, 10)}`);
    }
  }
  return keys;
}
const isDuplicate = (e, keys) => {
  const words = slug(e.title).split('-').filter((w) => w.length >= 4).slice(0, 2);
  const day = e.start.slice(0, 10);
  if (words.some((w) => keys.has(`${slug(e.city)}|${day}|${w}`))) return true;
  if (!keys.runs) keys.runs = [...keys].filter((k) => k.includes('|run|')).map((k) => k.split('|'));
  return keys.runs.some(([c, , w, from, to]) => c === slug(e.city) && words.includes(w) && day >= from && day <= to);
};

function collector(today = localDay(new Date())) {
  const horizon = new Date(Date.parse(today) + HORIZON_DAYS * 864e5).toISOString().slice(0, 10);
  const groups = new Map();
  const st = { rows: 0, records: 0, groups };
  st.add = (r) => {
    st.records++;
    LAST_REJECT = '';
    const s = rowToShowOwned(r, today, horizon);
    const ccode = String(r.custom_5 || '').trim().toUpperCase().slice(0, 12);
    if (ccode !== 'FR' || P.country !== 'FR') {
      ABROAD[ccode] = ABROAD[ccode] || { kept: 0, rejected: {} };
      if (s) ABROAD[ccode].kept++; else ABROAD[ccode].rejected[LAST_REJECT] = (ABROAD[ccode].rejected[LAST_REJECT] || 0) + 1;
      if (!s && LAST_REJECT !== 'date hors période' && DIAG.abroad.length < 12) DIAG.abroad.push({ why: LAST_REJECT, product_name: r.product_name, cp: r.custom_3, street: r.custom_4, country: r.custom_5, venueLink: String(r.delivery_restrictions || '').slice(0, 140), cat: `${r.merchant_product_category_path} / ${r.merchant_product_second_category}`, from: r.valid_from, to: r.valid_to });
    }
    if (!s) return;
    st.rows++;
    const g = groups.get(s.key);
    if (g) { delete s.desc; g.push(s); } else groups.set(s.key, [s]); // la description n'est gardée qu'une fois
  };
  return st;
}

function build(st) {
  const { groups, rows, records } = st;
  const keys = existingKeys();
  let events = [...groups.values()].map(toEvent).filter((e) => !isDuplicate(e, keys));
  const perCity = {};
  events.forEach((e) => { perCity[e.city] = (perCity[e.city] || 0) + 1; });
  events = events.filter((e) => perCity[e.city] >= MIN_CITY_EVENTS);
  events.sort((a, b) => b._score - a._score || a.start.localeCompare(b.start));
  const count = {};
  const out = [];
  for (const e of events) {
    // Belgique, Suisse, Luxembourg : peu nombreux, gardés hors des plafonds par catégorie.
    if (out.length >= MAX_EVENTS || (e.countryCode === P.country && (count[e.category] || 0) >= (CAPS[e.category] || 0))) continue;
    count[e.category] = (count[e.category] || 0) + 1;
    delete e._score;
    out.push(e);
  }
  return { events: out.sort((a, b) => a.start.localeCompare(b.start)), rows, groups: groups.size, records };
}

async function main() {
  const file = ARGS.find((a) => !a.startsWith('--')); // test local : node fetch-fnac.js [--ticketone] flux.csv.gz
  const url = process.env[P.env];
  if (!file && !url) {
    console.log(`${P.name} : pas de variable ${P.env} — le fichier existant est conservé.`);
    return;
  }
  try {
    const st = collector();
    if (file) await readFeed(fs.createReadStream(file), st.add);
    else {
      const res = await fetch(url, { signal: AbortSignal.timeout(600000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await readFeed(res.body, st.add);
    }
    const { events, rows, groups, records } = build(st);
    // Diagnostic publié avec le site (dist/assets/fnac-diag.json) : compteurs, colonnes et 3 lignes d'exemple
    // du catalogue public, sans l'adresse du flux.
    const mask = (v) => String(v).replace(/https?:\/\/\S+/g, (u) => (/productdata|apikey/i.test(u) ? '[flux]' : u.slice(0, 120))).slice(0, 300);
    fs.writeFileSync(path.join(ROOT, 'data', P.diag), JSON.stringify({
      date: new Date().toISOString(), records, rows, groups, kept: events.length, rejected: REJECT, abroad: ABROAD, abroadSamples: DIAG.abroad,
      columns: DIAG.header, samples: DIAG.samples.map((smp) => Object.fromEntries(smp.map(([h, v]) => [h, mask(v)]))),
    }, null, 1));
    console.log(`${P.name} : lignes écartées — ${Object.entries(REJECT).map(([k, n]) => `${k} ${n}`).join(', ') || 'aucune'}.`);
    if (!events.length) {
      // Diagnostic (données publiques du catalogue, sans la clé) : colonnes et premières lignes.
      const show = (v) => String(v).replace(/https?:\/\/\S+/g, (u) => (/productdata|apikey/i.test(u) ? '[flux]' : u.slice(0, 90))).slice(0, 140);
      console.log(`${P.name} : colonnes du flux — ${DIAG.header.join(' | ')}`);
      DIAG.samples.forEach((smp, k) => console.log(`${P.name} : exemple ${k + 1} — ${smp.map(([h, v]) => `${h}=${show(v)}`).join(' ; ')}`));
      console.log(`${P.name} : aucune fiche retenue (${records} lignes, ${rows} séances utilisables) — le fichier existant est conservé.`);
      return;
    }
    fs.writeFileSync(OUT, `${JSON.stringify(events, null, 1)}\n`);
    const byCat = {};
    events.forEach((e) => { byCat[e.category] = (byCat[e.category] || 0) + 1; });
    const cities = new Set(events.map((e) => e.city)).size;
    console.log(`${P.name} : ${events.length} spectacles retenus dans ${cities} villes (${Object.entries(byCat).map(([c, n]) => `${c} ${n}`).join(', ')}) — ${records} lignes, ${rows} séances, ${groups} spectacles distincts.`);
  } catch (err) {
    // Le message d'erreur ne doit jamais contenir l'adresse du flux (elle contient la clé).
    console.log(`${P.name} : échec (${String(err.message).replace(/https?:\S+/g, '[flux]')}) — le fichier existant est conservé.`);
  }
}

if (require.main === module) main();
module.exports = { parseCsv, csvParser, readFeed, collector, build, niceCase, niceCity, parseDate };
