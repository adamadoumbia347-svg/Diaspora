// Worker Allonsy : sert le site statique (dist/), relance chaque nuit la génération du site,
// reçoit les événements proposés par les organisateurs et gère les alertes e-mail.
//
// Réglages (Cloudflare → Worker « diaspora » → Settings → Variables and secrets) :
//   DEPLOY_HOOK_URL (secret)  URL du « Deploy Hook » (Settings → Builds → Deploy Hooks) : mise à jour de nuit.
//   ADMIN_KEY (secret)        Mot de passe de l'administration (tableau de bord, validations) : https://allonsy.live/api/admin
//   RESEND_API_KEY (secret)   Clé Resend pour envoyer les e-mails (confirmation, alertes, programme du jeudi).
//   MAIL_FROM (texte)         Expéditeur, ex. « Allonsy <alertes@allonsy.live> » (domaine vérifié chez Resend).
//   ADMIN_EMAIL (texte)       Adresse prévenue quand un organisateur propose un événement ou demande une mise à la une (facultatif).
//   PROMO_PAY_URL (texte)     Lien de paiement des mises à la une (ex. lien de paiement Stripe), ajouté à l'e-mail de l'organisateur (facultatif).
// Stockage : espace KV « allonsy » relié sous le nom KV (voir wrangler.jsonc).

const SITE = 'https://allonsy.live';
const WEEKLY_CRON = '7 15 * * 4'; // jeudi 15 h 07 UTC : programme du week-end

const COUNTRIES = {
  France: ['FR', 'Europe/Paris'], Belgique: ['BE', 'Europe/Brussels'], Suisse: ['CH', 'Europe/Zurich'], Luxembourg: ['LU', 'Europe/Luxembourg'],
  Italie: ['IT', 'Europe/Rome'], Espagne: ['ES', 'Europe/Madrid'], Portugal: ['PT', 'Europe/Lisbon'], Allemagne: ['DE', 'Europe/Berlin'],
  'Pays-Bas': ['NL', 'Europe/Amsterdam'], Autriche: ['AT', 'Europe/Vienna'], 'Royaume-Uni': ['GB', 'Europe/London'],
  Canada: ['CA', 'America/Toronto'], 'États-Unis': ['US', 'America/New_York'],
};
const CATEGORIES = ['concerts', 'sport', 'cinema', 'spectacles', 'festivals', 'expositions', 'soirees', 'gastronomie', 'conferences'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const isUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const isEmail = (e) => /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,}$/i.test(e);
const redirect = (path) => new Response(null, { status: 303, headers: { location: path } });
const json = (data, extra = {}) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json; charset=utf-8', 'x-robots-tag': 'noindex', ...extra } });
const html = (body, status = 200, extra = {}) => new Response(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Allonsy — administration</title>
<style>body{font:16px system-ui,sans-serif;max-width:900px;margin:30px auto;padding:0 16px;color:#12131f}article{border:1px solid #e7e8ef;border-radius:14px;padding:14px 18px;margin:14px 0}small{color:#5d6275}button{font:inherit;padding:8px 14px;border-radius:999px;border:1px solid #12131f;background:#fff;cursor:pointer;margin-right:6px}button.ok{background:#12131f;color:#fff}</style></head><body>${body}</body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', ...extra } });
const notFound = () => new Response('Not found', { status: 404 });

async function sha(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const token = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
function sameKey(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Limite simple : au plus `max` envois par adresse IP et par jour.
async function limited(env, request, kind, max) {
  const ip = request.headers.get('cf-connecting-ip') || 'x';
  const key = `rl:${kind}:${new Date().toISOString().slice(0, 10)}:${await sha(ip)}`;
  const n = +(await env.KV.get(key)) || 0;
  if (n >= max) return true;
  await env.KV.put(key, String(n + 1), { expirationTtl: 90000 });
  return false;
}

async function sendMail(env, messages) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM || !messages.length) return false;
  for (let i = 0; i < messages.length; i += 100) {
    const batch = messages.slice(i, i + 100).map((m) => ({ from: env.MAIL_FROM, ...m }));
    const res = await fetch(batch.length === 1 ? 'https://api.resend.com/emails' : 'https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(batch.length === 1 ? batch[0] : batch),
    });
    if (!res.ok) { console.log(`Envoi d'e-mails : HTTP ${res.status} ${(await res.text()).slice(0, 200)}`); return false; }
  }
  return true;
}
// Textes des alertes selon la langue de l'abonné (champ « lang » du formulaire : pages /it/ et /en/).
const ML = {
  fr: { pages: ['/alertes/', 'merci', 'confirme', 'desabonne'], why: 'Vous recevez cet e-mail car vous vous êtes inscrit sur', stop: 'Se désabonner',
    cSubject: 'Confirmez votre inscription aux alertes Allonsy', cTitle: 'Une dernière étape', cText: 'Touchez le bouton pour confirmer votre inscription', cBtn: 'Confirmer mon inscription',
    cIgnore: 'Si vous n\'êtes pas à l\'origine de cette demande, ignorez cet e-mail.', toArtist: (n) => ` aux nouvelles dates de <b>${n}</b>`, toCity: ' au programme du week-end', toTicket: (n) => ` à l'alerte de mise en vente des billets de <b>${n}</b>`,
    tSubject: (n) => `Billets en vente : ${n}`, tTitle: 'Les billets sont en vente', tText: 'Vous nous aviez demandé de vous prévenir&nbsp;: les billets sont maintenant en vente.', tBtn: 'Voir les billets',
    weekend: (n) => `${n} ce week-end`, all: 'Tout le programme du week-end →', sArtists: 'Nouvelles dates de vos artistes', pick: 'Choisissez au moins un artiste, ou écrivez son nom.', allDates: (n) => `Voir les ${n} nouvelles dates →`, sWeek: (w) => `Que faire ce week-end ? ${w || ''}`.trim(),
    bad: 'Adresse e-mail invalide.', back: 'Retour', tooMany: 'Trop d\'inscriptions aujourd\'hui depuis cette connexion. Réessayez demain.' },
  it: { pages: ['/it/avvisi/', 'grazie', 'confermato', 'disiscritto'], why: 'Ricevi questa e-mail perché ti sei iscritto su', stop: 'Disiscriviti',
    cSubject: 'Conferma la tua iscrizione agli avvisi Allonsy', cTitle: 'Un ultimo passo', cText: 'Tocca il pulsante per confermare la tua iscrizione', cBtn: 'Conferma l\'iscrizione',
    cIgnore: 'Se non hai fatto tu questa richiesta, ignora questa e-mail.', toArtist: (n) => ` alle nuove date di <b>${n}</b>`, toCity: ' al programma del weekend', toTicket: (n) => ` all'avviso di apertura delle vendite per <b>${n}</b>`,
    tSubject: (n) => `Biglietti in vendita: ${n}`, tTitle: 'I biglietti sono in vendita', tText: 'Ci avevi chiesto di avvisarti: i biglietti sono ora in vendita.', tBtn: 'Vedi i biglietti',
    weekend: (n) => `${n} questo weekend`, all: 'Tutto il programma del weekend →', sArtists: 'Nuove date dei tuoi artisti', pick: 'Scegli almeno un artista, o scrivi il suo nome.', allDates: (n) => `Vedi le ${n} nuove date →`, sWeek: () => 'Cosa fare questo weekend?',
    bad: 'Indirizzo e-mail non valido.', back: 'Indietro', tooMany: 'Troppe iscrizioni oggi da questa connessione. Riprova domani.' },
  en: { pages: ['/en/alerts/', 'thanks', 'confirmed', 'unsubscribed'], why: 'You are receiving this e-mail because you signed up on', stop: 'Unsubscribe',
    cSubject: 'Confirm your Allonsy alerts', cTitle: 'One last step', cText: 'Tap the button to confirm your subscription', cBtn: 'Confirm my subscription',
    cIgnore: 'If you did not make this request, please ignore this e-mail.', toArtist: (n) => ` to new <b>${n}</b> dates`, toCity: ' to the weekend programme', toTicket: (n) => ` to the ticket sale alert for <b>${n}</b>`,
    tSubject: (n) => `Tickets on sale: ${n}`, tTitle: 'Tickets are on sale', tText: 'You asked us to let you know: tickets are now on sale.', tBtn: 'See the tickets',
    weekend: (n) => `${n} this weekend`, all: 'The full weekend programme →', sArtists: 'New dates from your artists', pick: 'Pick at least one artist, or type a name.', allDates: (n) => `See all ${n} new dates →`, sWeek: () => 'What\'s on this weekend?',
    bad: 'Invalid e-mail address.', back: 'Back', tooMany: 'Too many sign-ups from this connection today. Please try again tomorrow.' },
};
const langOf = (l) => (l === 'it' || l === 'en' ? l : 'fr');
const alertPage = (l, i) => `${ML[langOf(l)].pages[0]}${ML[langOf(l)].pages[i]}/`;
const mailShell = (title, inner, stopUrl, l = 'fr') => `<!DOCTYPE html><html lang="${langOf(l)}"><body style="margin:0;background:#f6f6fb;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#12131f">
<div style="max-width:600px;margin:0 auto;padding:24px 16px"><p style="font-size:22px;font-weight:800;margin:0 0 16px">Allonsy<span style="color:#7c5cff">.</span></p>
<div style="background:#fff;border-radius:16px;padding:22px">${title ? `<h1 style="font-size:20px;margin:0 0 14px">${title}</h1>` : ''}${inner}</div>
<p style="font-size:12px;color:#5d6275;margin-top:18px">${ML[langOf(l)].why} ${SITE.replace('https://', '')}.${stopUrl ? ` <a href="${stopUrl}" style="color:#5d6275">${ML[langOf(l)].stop}</a>` : ''}</p></div></body></html>`;

// ---------- Événements proposés par les organisateurs ----------
async function submitEvent(request, env) {
  const f = await request.formData();
  if (clean(f.get('site-web'), 10)) return redirect('/publier/merci/'); // robot
  if (await limited(env, request, 'pub', 5)) return html('<p>Trop d\'envois aujourd\'hui. Réessayez demain.</p>', 429);
  const country = clean(f.get('pays'), 40);
  const [countryCode, timezone] = COUNTRIES[country] || [];
  const category = clean(f.get('categorie'), 20);
  const start = clean(f.get('debut'), 16);
  const end = clean(f.get('fin'), 16);
  const ticket = clean(f.get('billetterie'), 400);
  const image = clean(f.get('image'), 400);
  const email = clean(f.get('email'), 200);
  const priceRaw = clean(f.get('prix'), 20).replace(',', '.');
  const ev = {
    title: clean(f.get('titre'), 120), category, city: clean(f.get('ville'), 60), country, countryCode, timezone,
    venue: clean(f.get('lieu'), 100), address: clean(f.get('adresse'), 200),
    start: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start) ? `${start}:00` : '',
    ...(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(end) && end > start && { end: `${end}:00` }),
    ...(priceRaw !== '' && !Number.isNaN(+priceRaw) && +priceRaw >= 0 && { price: +priceRaw, currency: clean(f.get('devise'), 3).toUpperCase() || 'EUR' }),
    ...(isUrl(ticket) && { ticketUrl: ticket }),
    ...(isUrl(image) && /^https:/.test(image) && { image }),
    description: clean(f.get('description'), 2000),
    organizer: clean(f.get('organisateur'), 100),
  };
  if (!ev.title || !CATEGORIES.includes(category) || !ev.city || !countryCode || !ev.venue || !ev.start || !ev.description || !isEmail(email)
    || Date.parse(ev.start) < Date.now() - 864e5) {
    return html('<h1>Formulaire incomplet</h1><p>Vérifiez les champs obligatoires et la date, puis réessayez. <a href="/publier/">Retour au formulaire</a></p>', 400);
  }
  const id = `${Date.now().toString(36)}${token().slice(0, 6)}`;
  await env.KV.put(`pub:wait:${id}`, JSON.stringify({ id, ev, email, at: new Date().toISOString() }), { expirationTtl: 60 * 864e2 });
  if (env.ADMIN_EMAIL) {
    await sendMail(env, [{ to: env.ADMIN_EMAIL, subject: `Nouvel événement à valider : ${ev.title}`,
      html: mailShell('Nouvel événement proposé', `<p><b>${esc(ev.title)}</b><br>${esc(ev.venue)}, ${esc(ev.city)} — ${esc(ev.start.replace('T', ' à ').slice(0, 19))}</p><p><a href="${SITE}/api/admin">Ouvrir la page de validation</a></p>`) }]);
  }
  return redirect('/publier/merci/');
}

// Adresse de la fiche, calculée comme dans build.js (titre + ville + jour).
const slugify = (x) => String(x).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// E-mail à l'organisateur quand sa proposition est validée ou refusée.
function pubMail(p, ok) {
  const ev = p.ev;
  const slug = slugify(`${ev.title} ${ev.city} ${ev.start.slice(0, 10)}`);
  const url = `${SITE}/evenement/${slug}/`;
  const btn = (href, label) => `<p><a href="${href}" style="display:inline-block;background:#12131f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">${label}</a></p>`;
  return ok
    ? { to: p.email, subject: `✅ Votre événement est validé : ${ev.title}`,
      html: mailShell('Votre événement est validé', `<p>Bonne nouvelle : <b>${esc(ev.title)}</b> (${esc(ev.venue)}, ${esc(ev.city)}) a été relu et validé.</p><p>Il sera en ligne <b>demain matin</b> à cette adresse, et apparaîtra dans l'agenda de ${esc(ev.city)}, de sa catégorie et du mois, dans la recherche et sur la carte :</p><p><a href="${url}">${url}</a></p><p>Partagez ce lien sur vos réseaux : il donne la date, le lieu, le plan et votre billetterie.</p>${PROMO_PAUSED ? '' : `<hr style="border:0;border-top:1px solid #e7e8ef;margin:20px 0"><p><b>⭐ Envie de plus de visibilité ?</b> Mettez votre événement à la une, en tête de la page de ${esc(ev.city)}, signalé « Sponsorisé ».</p>${btn(`${SITE}/mettre-en-avant/?e=${slug}`, 'Mettre mon événement à la une')}`}<p style="color:#5d6275;font-size:14px">Retrouvez tous vos événements et vos demandes dans votre <a href="${SITE}/organisateurs/">espace organisateur</a>.</p>`, '') }
    : { to: p.email, subject: `Votre proposition d'événement : ${ev.title}`,
      html: mailShell('Votre proposition n\'a pas été retenue', `<p>Merci d'avoir proposé <b>${esc(ev.title)}</b>. Après relecture, nous ne pouvons pas la publier telle quelle.</p><p>Nous publions les événements ouverts au public, avec une date, un lieu et une adresse précis, et une description claire de ce qui s'y passe. Les annonces purement commerciales, les événements privés ou les doublons ne sont pas retenus.</p><p>Vous pouvez proposer à nouveau votre événement avec ces informations :</p>${btn(`${SITE}/publier/`, 'Proposer à nouveau')}<p style="color:#5d6275;font-size:14px">Retrouvez tous vos événements et vos demandes dans votre <a href="${SITE}/organisateurs/">espace organisateur</a>.</p>`, '') };
}

// ---------- Mises en avant « À la une » (payantes, signalées « Sponsorisé ») ----------
// Demande : promo:wait:<id>. Après paiement, « Activer » sur /api/admin : promo:ok:<id> jusqu'à la date de fin.
const PROMO_BACK = { fr: '/mettre-en-avant/merci/', it: '/it/promuovi/grazie/', en: '/en/promote/thanks/' };
// Offre payante suspendue : aucune demande acceptée, aucun lien de paiement affiché ni envoyé (voir aussi « promoPaused » dans site.config.json).
const PROMO_PAUSED = true;
const PROMO_ACK = {
  fr: { s: 'Votre demande de mise à la une', t: 'Demande bien reçue', p: (ev, d) => `Merci ! Nous avons bien reçu votre demande de mise à la une de <a href="${ev}">${ev}</a> pour ${d} jours. Nous vérifions l'événement et revenons vers vous rapidement`, pay: 'Vous pouvez aussi régler dès maintenant', amount: 'Montant', note: (ev) => `Dans la note du paiement, indiquez le lien de votre événement : ${ev}`, btn: 'Payer la mise en avant' },
  it: { s: 'La tua richiesta di messa in evidenza', t: 'Richiesta ricevuta', p: (ev, d) => `Grazie! Abbiamo ricevuto la tua richiesta di mettere in evidenza <a href="${ev}">${ev}</a> per ${d} giorni. Verifichiamo l'evento e ti ricontattiamo presto`, pay: 'Puoi anche pagare subito', amount: 'Importo', note: (ev) => `Nella nota del pagamento, indica il link del tuo evento: ${ev}`, btn: 'Paga la messa in evidenza' },
  en: { s: 'Your feature request', t: 'Request received', p: (ev, d) => `Thank you! We have received your request to feature <a href="${ev}">${ev}</a> for ${d} days. We are checking the event and will get back to you shortly`, pay: 'You can also pay right away', amount: 'Amount', note: (ev) => `In the payment note, please add the link to your event: ${ev}`, btn: 'Pay for the feature' },
};
// Tarifs des offres (les mêmes que « promoOffers » dans site.config.json) : jours → euros.
const PROMO_PRICE = { 7: 15, 30: 30 };
// Lien PayPal.me : le montant de l'offre est ajouté au lien (…/30EUR), l'organisateur n'a rien à taper.
function payLink(base, price) {
  if (!price) return base;
  try {
    const u = new URL(base);
    const me = /(^|\.)paypal\.me$/.test(u.hostname) ? u.pathname : /(^|\.)paypal\.com$/.test(u.hostname) && /^\/paypalme\//.test(u.pathname) ? u.pathname : null;
    if (me === null) return base;
    const parts = me.split('/').filter(Boolean);
    const handleAt = parts[0] === 'paypalme' ? 2 : 1;
    if (parts.length !== handleAt) return base; // un montant figure déjà dans le lien
    u.pathname = `/${parts.join('/')}/${price}EUR`;
    return u.toString();
  } catch { return base; }
}
async function submitPromo(request, env) {
  if (PROMO_PAUSED) return redirect('/mettre-en-avant/');
  const f = await request.formData();
  const l = langOf(clean(f.get('lang'), 2));
  if (clean(f.get('site-web'), 10)) return redirect(PROMO_BACK[l]);
  if (await limited(env, request, 'promo', 5)) return html('<p>Trop de demandes aujourd\'hui. Réessayez demain.</p>', 429);
  const email = clean(f.get('email'), 200).toLowerCase();
  const name = clean(f.get('nom'), 100);
  const days = Math.min(90, Math.max(1, parseInt(clean(f.get('jours'), 3), 10) || 0));
  let p = '';
  try { const u = new URL(clean(f.get('lien'), 400)); if (/(^|\.)allonsy\.live$/.test(u.hostname)) p = u.pathname; } catch { /* lien invalide */ }
  const m = p.match(/^\/(?:evenement|it\/evento|en\/event)\/([a-z0-9-]{3,200})\/?$/);
  if (!m || !isEmail(email) || !name || !days) {
    return html('<h1>Demande incomplète</h1><p>Indiquez le lien de la fiche de l\'événement sur allonsy.live (par exemple https://allonsy.live/evenement/…), votre nom et votre e-mail. <a href="javascript:history.back()">Retour</a></p>', 400);
  }
  const path = `/evenement/${m[1]}/`;
  const id = `${Date.now().toString(36)}${token().slice(0, 6)}`;
  await env.KV.put(`promo:wait:${id}`, JSON.stringify({ id, path, name, email, days, lang: l, msg: clean(f.get('message'), 1000), at: new Date().toISOString() }), { expirationTtl: 60 * 864e2 });
  const T = PROMO_ACK[l];
  const price = PROMO_PRICE[days];
  const evUrl = `${SITE}${path}`;
  const eur = price ? (l === 'en' ? `€${price}` : `${price} €`) : '';
  const payUrl = isUrl(env.PROMO_PAY_URL || '') ? payLink(env.PROMO_PAY_URL, price) : '';
  const mails = [{ to: email, subject: T.s, html: mailShell(T.t, `<p>${T.p(evUrl, days)}.</p>${payUrl ? `<p>${T.pay}${price ? ` (${T.amount}${l === 'fr' ? ' :' : ':'} <b>${eur}</b>)` : ''}${l === 'fr' ? ' :' : ':'}</p><p><a href="${esc(payUrl)}" style="display:inline-block;background:#12131f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">${T.btn}${price ? ` · ${eur}` : ''}</a></p><p style="color:#5d6275;font-size:14px">${esc(T.note(evUrl))}</p>` : ''}${l === 'fr' ? '<p style="color:#5d6275;font-size:14px">Retrouvez tous vos événements et vos demandes dans votre <a href="'+SITE+'/organisateurs/">espace organisateur</a>.</p>' : ''}`, '', l) }];
  if (env.ADMIN_EMAIL) mails.push({ to: env.ADMIN_EMAIL, subject: `Demande de mise à la une : ${path}${price ? ` (${price} €)` : ''}`, html: mailShell('Nouvelle demande « À la une »', `<p><a href="${SITE}${path}">${SITE}${path}</a><br>${esc(name)} · ${esc(email)} · ${days} jours${price ? ` · ${price} €` : ''}</p><p>${esc(clean(f.get('message'), 1000))}</p><p><a href="${SITE}/api/admin">Ouvrir la page de validation</a></p>`) });
  await sendMail(env, mails);
  return redirect(PROMO_BACK[l]);
}
async function promos(env) {
  const today = new Date().toISOString().slice(0, 10);
  const ok = await Promise.all((await list(env, 'promo:ok:')).map(async (k) => JSON.parse(await env.KV.get(k.name) || 'null')));
  return json(ok.filter((x) => x && x.until >= today).map((x) => ({ path: x.path, until: x.until })), { 'cache-control': 'public, max-age=300' });
}

async function list(env, prefix) {
  const out = [];
  let cursor;
  do {
    const r = await env.KV.list({ prefix, cursor });
    out.push(...r.keys);
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  return out;
}

async function admin(request, env) {
  const url = new URL(request.url);
  if (!env.ADMIN_KEY) return notFound();
  let key = url.searchParams.get('k') || '';
  let f = null;
  if (request.method === 'POST') { f = await request.formData(); key = clean(f.get('k'), 200); }
  // Session « rester connecté » (cookie réservé à /api/admin, 30 jours) : pas besoin de retaper le mot de passe sur le téléphone.
  const sess = await sha(`allonsy:adm:${env.ADMIN_KEY}`);
  const COOKIE = 'allonsy_adm';
  const cookieOf = (v, age) => ({ 'set-cookie': `${COOKIE}=${v}; Path=/api/admin; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict` });
  if (url.searchParams.has('sortir')) return html('<h1>Administration Allonsy</h1><p>Vous êtes déconnecté. <a href="/api/admin">Se reconnecter</a></p>', 200, cookieOf('', 0));
  const hasSess = (request.headers.get('cookie') || '').split(/;\s*/).some((c) => sameKey(c, `${COOKIE}=${sess}`));
  // Claviers de téléphone : apostrophes et tirets « typographiques », espaces insécables, formes Unicode différentes.
  const norm = (x) => String(x || '').normalize('NFKC').replace(/[\u2018\u2019\u201b\u2032\u00b4`]/g, "'").replace(/[\u201c\u201d\u201e\u00ab\u00bb]/g, '"').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\s\u00a0\u202f]+/g, ' ').trim();
  const typedOk = !!key && sameKey(norm(key), norm(env.ADMIN_KEY));
  if (!typedOk && !hasSess) {
    if (key && await limited(env, request, 'adm', 20)) return html('<p>Trop d\'essais aujourd\'hui depuis cette connexion. Réessayez demain (ou depuis un autre réseau : Wi-Fi ↔ 4G).</p>', 429);
    return html(`<h1>Administration Allonsy</h1>${key ? '<p style="color:#b42318">Mot de passe incorrect. Sur téléphone, vérifiez la majuscule automatique de la première lettre : cochez « Afficher » pour voir ce qui est tapé.</p>' : ''}<form method="post"><p><label>Mot de passe <input id="k" name="k" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" required></label></p>
<p><label><input type="checkbox" onchange="document.getElementById('k').type=this.checked?'text':'password'"> Afficher</label> &nbsp; <label><input type="checkbox" name="rester" value="1" checked> Rester connecté sur cet appareil (30 jours)</label></p><p><button class="ok">Entrer</button></p></form>`, key ? 403 : 200);
  }
  key = env.ADMIN_KEY;
  const setSess = typedOk && f && f.get('rester') ? cookieOf(sess, 30 * 86400) : {};
  if (f) {
    const id = clean(f.get('id'), 40);
    const action = f.get('action');
    if (action === 'ok') {
      const v = await env.KV.get(`pub:wait:${id}`);
      if (v) {
        await env.KV.put(`pub:ok:${id}`, v); await env.KV.delete(`pub:wait:${id}`);
        await sendMail(env, [pubMail(JSON.parse(v), true)]);
      }
    } else if (action === 'non') {
      const v = await env.KV.get(`pub:wait:${id}`);
      await env.KV.delete(`pub:wait:${id}`);
      if (v) await env.KV.put(`pub:no:${id}`, v, { expirationTtl: 90 * 86400 }); // visible « non retenu » dans l'espace organisateur
      if (v) await sendMail(env, [pubMail(JSON.parse(v), false)]);
    }
    else if (action === 'retirer') await env.KV.delete(`pub:ok:${id}`);
    else if (action === 'pok') {
      const v = JSON.parse(await env.KV.get(`promo:wait:${id}`) || 'null');
      if (v) {
        const until = new Date(Date.now() + v.days * 864e5).toISOString().slice(0, 10);
        await env.KV.put(`promo:ok:${id}`, JSON.stringify({ ...v, until }), { expirationTtl: (v.days + 3) * 86400 });
        await env.KV.delete(`promo:wait:${id}`);
      }
    } else if (action === 'pnon') await env.KV.delete(`promo:wait:${id}`);
    else if (action === 'pretirer') await env.KV.delete(`promo:ok:${id}`);
  }
  const pWait = (await Promise.all((await list(env, 'promo:wait:')).map(async (k) => JSON.parse(await env.KV.get(k.name) || 'null')))).filter(Boolean);
  const pOk = (await Promise.all((await list(env, 'promo:ok:')).map(async (k) => JSON.parse(await env.KV.get(k.name) || 'null')))).filter(Boolean);
  const pCard = (p, actions) => `<article><a href="${SITE}${esc(p.path)}" target="_blank" rel="noopener"><b>${esc(p.path)}</b></a> <small>(${p.days} jours${PROMO_PRICE[p.days] ? ` · ${PROMO_PRICE[p.days]} €` : ''}${p.until ? `, à la une jusqu'au ${esc(p.until)}` : ''})</small><br>
<small>${esc(p.name)} · ${esc(p.email)} · langue ${esc(p.lang || 'fr')} · reçu le ${esc(p.at.slice(0, 10))}</small>${p.msg ? `<p>${esc(p.msg)}</p>` : ''}
<form method="post">${actions.map(([a, label, cls]) => `<input type="hidden" name="k" value="${esc(key)}"><input type="hidden" name="id" value="${esc(p.id)}"><button name="action" value="${a}"${cls ? ` class="${cls}"` : ''}>${label}</button>`).join('')}</form></article>`;
  const wait = await Promise.all((await list(env, 'pub:wait:')).map(async (k) => JSON.parse(await env.KV.get(k.name) || 'null')));
  const ok = await Promise.all((await list(env, 'pub:ok:')).map(async (k) => JSON.parse(await env.KV.get(k.name) || 'null')));
  const subs = (await list(env, 'sub:')).length;
  const card = (p, actions) => `<article><b>${esc(p.ev.title)}</b> <small>(${esc(p.ev.category)})</small><br>
<small>${esc(p.ev.venue)}, ${esc(p.ev.address)} — ${esc(p.ev.city)}, ${esc(p.ev.country)}<br>Du ${esc(p.ev.start)}${p.ev.end ? ` au ${esc(p.ev.end)}` : ''} · ${p.ev.price != null ? `${esc(p.ev.price)} ${esc(p.ev.currency)}` : 'prix non indiqué'}${p.ev.ticketUrl ? ` · <a href="${esc(p.ev.ticketUrl)}" rel="noopener nofollow" target="_blank">billetterie</a>` : ''}<br>
Organisateur : ${esc(p.ev.organizer)} · contact : ${esc(p.email)} · reçu le ${esc(p.at.slice(0, 10))}</small>
<p>${esc(p.ev.description).replace(/\n/g, '<br>')}</p>
<form method="post">${actions.map(([a, label, cls]) => `<input type="hidden" name="k" value="${esc(key)}"><input type="hidden" name="id" value="${esc(p.id)}"><button name="action" value="${a}"${cls ? ` class="${cls}"` : ''}>${label}</button>`).join('')}</form></article>`;
  // Tableau de bord : état du site, sources, abonnés, rappels, festivals, clé AllEvents.
  const asset = async (u) => { try { const r = await env.ASSETS.fetch(new Request(`${SITE}${u}`)); return r.ok ? r : null; } catch { return null; } };
  let built = '?', bySrc = {}, fests = 0, ae = null;
  try { const t = await (await asset('/sw.js')).text(); const v = /const V = '([^']+)'/.exec(t); if (v) built = new Date(parseInt(v[1], 36)).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'; } catch { /* inconnu */ }
  try { for (const e of await (await asset('/assets/archive.json')).json()) bySrc[e.source || '?'] = (bySrc[e.source || '?'] || 0) + 1; } catch { /* inconnu */ }
  try { fests = (await (await asset('/assets/festivals.json')).json()).length; } catch { /* inconnu */ }
  try { ae = await (await asset('/assets/allevents-diag.json')).json(); } catch { /* inconnu */ }
  const subKeys = await list(env, 'sub:');
  const remKeys = await list(env, 'rem:');
  const aeTxt = !ae ? 'pas encore testée' : !ae.keyPresent ? 'AE_API_KEY absente de la construction' : (ae.tries || []).some((t) => t.status === 200) ? '✅ clé acceptée' : `❌ refusée (${esc((ae.tries || [])[0]?.message || (ae.tries || [])[0]?.status || '')})`;
  const cfg = [['RESEND_API_KEY + MAIL_FROM (envoi des e-mails)', env.RESEND_API_KEY && env.MAIL_FROM], ['DEPLOY_HOOK_URL (mise à jour de nuit)', env.DEPLOY_HOOK_URL], ['ADMIN_EMAIL (prévenu des demandes)', env.ADMIN_EMAIL], ['PROMO_PAY_URL (lien de paiement des mises à la une)', env.PROMO_PAY_URL]];
  const days = [...Array(7)].map((_, i) => new Date(Date.now() - i * 864e5).toISOString().slice(0, 10));
  const clk = await Promise.all(days.map(async (d) => [d, JSON.parse(await env.KV.get(`clk:${d}`) || '{}')]));
  const clkTot = (k) => clk.reduce((s, [, v]) => s + (v[k] || 0), 0);
  const dash = `<h1>📊 Tableau de bord</h1>
<article><b>Dernière construction du site :</b> ${esc(built)}<br>
<b>Événements importés :</b> ${Object.entries(bySrc).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${esc(k)} ${n}`).join(' · ') || '?'}<br>
<b>Fiches festivals :</b> ${fests} · <b>Clé AllEvents :</b> ${aeTxt}<br>
<b>Alertes e-mail :</b> ${subKeys.filter((k) => k.metadata && k.metadata.ok).length} confirmées / ${subKeys.length} inscrites · <b>Rappels la veille :</b> ${remKeys.filter((k) => k.metadata && k.metadata.ok).length} confirmés / ${remKeys.length}</article>
<article><b>Clics « Acheter les billets » (visiteurs, robots exclus), 7 derniers jours :</b> Fnac Spectacles ${clkTot('fnac')} · TicketOne ${clkTot('ticketone')}<br>
<small>${clk.map(([d, v]) => `${d.slice(5)} : ${(v.fnac || 0) + (v.ticketone || 0) + (v.autre || 0)}`).join(' · ')}</small><br>
<small>À comparer avec les clics et ventes du tableau de bord Awin.</small></article>
<article><b>Réglages Cloudflare</b><br>${cfg.map(([n, ok]) => `${ok ? '✅' : '⚪'} ${n}`).join('<br>')}</article>
<p><small>Liens utiles : <a href="${SITE}/sitemap.xml" target="_blank" rel="noopener">sitemap</a> · <a href="https://search.google.com/search-console" target="_blank" rel="noopener">Google Search Console</a> · <a href="https://www.bing.com/webmasters" target="_blank" rel="noopener">Bing Webmaster Tools</a> · <a href="https://dash.cloudflare.com/" target="_blank" rel="noopener">Cloudflare</a></small></p>`;
  return html(`${dash}
<h1>Validation des événements</h1>
<p><small>${subs} abonné${subs > 1 ? 's' : ''} aux alertes. Les événements validés apparaissent sur le site à la prochaine mise à jour (chaque nuit).</small></p>
<h2>À valider (${wait.filter(Boolean).length})</h2>${wait.filter(Boolean).map((p) => card(p, [['ok', 'Valider', 'ok'], ['non', 'Refuser']])).join('') || '<p>Rien à valider.</p>'}
<h2>En ligne (${ok.filter(Boolean).length})</h2>${ok.filter(Boolean).map((p) => card(p, [['retirer', 'Retirer du site']])).join('') || '<p>Aucun.</p>'}
<h1>⭐ Mises à la une</h1>
<p><small>Activez une demande une fois le paiement reçu : l'événement passe à la une à la prochaine mise à jour (chaque nuit), pour la durée demandée.</small></p>
<h2>Demandes (${pWait.length})</h2>${pWait.map((p) => pCard(p, [['pok', 'Paiement reçu : activer', 'ok'], ['pnon', 'Refuser']])).join('') || '<p>Aucune demande.</p>'}
<h2>À la une (${pOk.length})</h2>${pOk.map((p) => pCard(p, [['pretirer', 'Retirer']])).join('') || '<p>Aucune.</p>'}
<p><small><a href="/api/admin?sortir=1">Se déconnecter de cet appareil</a></small></p>`, 200, setSess);
}

// ---------- Espace organisateur ----------
// Connexion sans mot de passe : un lien envoyé par e-mail (valable 30 minutes, une seule fois), puis une session de 30 jours
// (cookie réservé à /api/orga). L'organisateur y retrouve, pour son adresse e-mail : ses événements proposés (en attente, en ligne,
// non retenus), ses demandes de mise à la une (paiement, dates), et peut annuler une proposition ou retirer un événement.
const ORG_COOKIE = 'allonsy_org';
const orgCookie = (v, age) => ({ 'set-cookie': `${ORG_COOKIE}=${v}; Path=/api/orga; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax` });
async function orgSession(request, env) {
  const c = (request.headers.get('cookie') || '').split(/;\s*/).find((x) => x.startsWith(`${ORG_COOKIE}=`));
  const s = c && c.slice(ORG_COOKIE.length + 1);
  if (!s || !/^[0-9a-f]{32}$/.test(s)) return null;
  const v = await env.KV.get(`orgs:${await sha(s)}`);
  return v ? { email: v, token: s } : null;
}
async function orgLink(request, env) {
  const f = await request.formData();
  if (clean(f.get('site-web'), 10)) return redirect('/organisateurs/envoye/');
  if (await limited(env, request, 'orga', 6)) return html('<p>Trop de demandes aujourd\'hui. Réessayez demain.</p>', 429);
  const email = clean(f.get('email'), 200).toLowerCase();
  if (!isEmail(email)) return html('<p>Adresse e-mail invalide. <a href="/organisateurs/">Retour</a></p>', 400);
  const t = token();
  await env.KV.put(`orgl:${await sha(t)}`, email, { expirationTtl: 1800 });
  const link = `${SITE}/api/orga/entrer?t=${t}`;
  await sendMail(env, [{ to: email, subject: 'Votre lien de connexion à l\'espace organisateur', html: mailShell('Connexion à votre espace organisateur', `<p>Cliquez sur le bouton ci-dessous pour ouvrir votre espace organisateur ${esc(SITE.replace('https://', ''))}. Le lien est valable 30 minutes et ne sert qu'une fois.</p><p><a href="${link}" style="display:inline-block;background:#12131f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">Ouvrir mon espace</a></p><p style="color:#5d6275;font-size:14px">Vous n'avez rien demandé ? Ignorez simplement ce message : personne ne peut se connecter sans ce lien.</p>`, '') }]);
  return redirect('/organisateurs/envoye/');
}
async function orgEnter(url, env) {
  const t = url.searchParams.get('t') || '';
  if (!/^[0-9a-f]{32}$/.test(t)) return redirect('/organisateurs/?lien=expire');
  const k = `orgl:${await sha(t)}`;
  const email = await env.KV.get(k);
  if (!email) return redirect('/organisateurs/?lien=expire');
  await env.KV.delete(k);
  const s = token();
  await env.KV.put(`orgs:${await sha(s)}`, email, { expirationTtl: 30 * 86400 });
  return new Response(null, { status: 303, headers: { location: '/api/orga', ...orgCookie(s, 30 * 86400) } });
}
const PROMO_LABEL = { 7: '7 jours', 30: '30 jours' };
async function orga(request, env) {
  const url = new URL(request.url);
  const sess = await orgSession(request, env);
  if (url.searchParams.has('sortir')) {
    if (sess) await env.KV.delete(`orgs:${await sha(sess.token)}`);
    return new Response(null, { status: 303, headers: { location: '/organisateurs/', ...orgCookie('', 0) } });
  }
  if (!sess) return redirect('/organisateurs/');
  const me = sess.email;
  const mine = async (prefix) => (await Promise.all((await list(env, prefix)).map(async (k) => { const v = JSON.parse(await env.KV.get(k.name) || 'null'); return v && String(v.email || '').toLowerCase() === me ? { ...v, key: k.name } : null; }))).filter(Boolean);
  let msg = '';
  if (request.method === 'POST') {
    const f = await request.formData();
    const id = clean(f.get('id'), 40);
    const action = f.get('action');
    const own = async (k) => { const v = JSON.parse(await env.KV.get(k) || 'null'); return v && String(v.email || '').toLowerCase() === me ? v : null; };
    if (action === 'annuler' && await own(`pub:wait:${id}`)) { await env.KV.delete(`pub:wait:${id}`); msg = 'Votre proposition a été annulée.'; }
    if (action === 'retirer') {
      const v = await own(`pub:ok:${id}`);
      if (v) {
        await env.KV.delete(`pub:ok:${id}`);
        msg = 'Votre événement sera retiré de l\'agenda lors de la prochaine mise à jour (cette nuit).';
        if (env.ADMIN_EMAIL) await sendMail(env, [{ to: env.ADMIN_EMAIL, subject: `Événement retiré par son organisateur : ${v.ev.title}`, html: mailShell('Événement retiré par son organisateur', `<p><b>${esc(v.ev.title)}</b> (${esc(v.ev.city)}, ${esc(v.ev.start.slice(0, 10))}) a été retiré par ${esc(me)}.</p>`) }]);
      }
    }
    if (action === 'pannuler' && await own(`promo:wait:${id}`)) { await env.KV.delete(`promo:wait:${id}`); msg = 'Votre demande de mise à la une a été annulée.'; }
  }
  const [wait, ok, no, pWait, pOk] = await Promise.all(['pub:wait:', 'pub:ok:', 'pub:no:', 'promo:wait:', 'promo:ok:'].map(mine));
  const today = new Date().toISOString().slice(0, 10);
  const fiche = (ev) => `/evenement/${slugify(`${ev.title} ${ev.city} ${ev.start.slice(0, 10)}`)}/`;
  const dateFr = (iso) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
  const badge = (txt, bg) => `<span style="display:inline-block;font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;background:${bg}">${txt}</span>`;
  const form = (id, action, label, confirmTxt) => `<form method="post" style="display:inline" onsubmit="return confirm('${confirmTxt}')"><input type="hidden" name="id" value="${esc(id)}"><button name="action" value="${action}">${label}</button></form>`;
  const evCard = (p, status) => {
    const ev = p.ev;
    const past = (ev.end || ev.start).slice(0, 10) < today;
    const slug = fiche(ev).split('/')[2];
    return `<article><p style="margin:0 0 6px">${status === 'ok' ? badge(past ? 'Terminé' : '✅ En ligne', past ? '#eef0f7' : '#dcfce7') : status === 'wait' ? badge('⏳ En attente de validation', '#fef3c7') : badge('Non retenu', '#fee2e2')}</p>
<b>${esc(ev.title)}</b><br><small>${esc(dateFr(ev.start))} · ${esc(ev.venue)}, ${esc(ev.city)}</small>
<p>${status === 'ok' && !past ? `<a href="${fiche(ev)}" target="_blank" rel="noopener">Voir la fiche</a>${PROMO_PAUSED ? '' : ` · <a href="/mettre-en-avant/?e=${esc(slug)}">⭐ Mettre à la une</a>`} · ${form(p.id, 'retirer', 'Retirer de l\'agenda', 'Retirer cet événement de l\\\'agenda ?')}` : ''}${status === 'wait' ? `<small>Nous le relisons sous 48 h environ. Vous recevrez un e-mail dès qu'il sera validé.</small><br>${form(p.id, 'annuler', 'Annuler ma proposition', 'Annuler cette proposition ?')}` : ''}${status === 'no' ? `<small>Il manquait sans doute une date, un lieu ou une description précise.</small> <a href="/publier/">Proposer à nouveau</a>` : ''}</p></article>`;
  };
  const price = (d) => PROMO_PRICE[d];
  const pCard = (p, active) => {
    const pay = !PROMO_PAUSED && isUrl(env.PROMO_PAY_URL || '') ? payLink(env.PROMO_PAY_URL, price(p.days)) : '';
    return `<article><p style="margin:0 0 6px">${active ? badge(`⭐ À la une jusqu'au ${esc(dateFr(p.until))}`, '#ede9fe') : badge(PROMO_PAUSED ? '⏸️ Offre suspendue' : '⏳ En attente de paiement', '#fef3c7')}</p>
<a href="${esc(p.path)}" target="_blank" rel="noopener"><b>${esc(p.path)}</b></a><br><small>Offre ${esc(PROMO_LABEL[p.days] || `${p.days} jours`)}${price(p.days) ? ` · ${price(p.days)} €` : ''} · demandée le ${esc(dateFr(p.at))}</small>
${active ? '' : `<p>${pay ? `<a href="${esc(pay)}" class="pay" target="_blank" rel="noopener">Payer ${price(p.days) ? `${price(p.days)} €` : ''}</a> <small>Indiquez le lien de l'événement dans la note du paiement.</small><br>` : ''}<small>${PROMO_PAUSED ? 'La mise à la une payante est suspendue : ne réglez rien.' : 'La mise à la une démarre dès réception du paiement.'}</small> ${form(p.id, 'pannuler', 'Annuler la demande', 'Annuler cette demande ?')}</p>`}</article>`;
  };
  const sec = (title, items, empty) => `<h2>${title}</h2>${items.length ? items.join('') : `<p><small>${empty}</small></p>`}`;
  const sortEv = (l) => l.sort((a, b) => b.ev.start.localeCompare(a.ev.start));
  return html(`<p><a href="/" style="font-weight:800;font-size:20px;color:#12131f;text-decoration:none">Allonsy<span style="color:#7c5cff">.</span></a></p>
<h1>Mon espace organisateur</h1>
<p><small>Connecté avec <b>${esc(me)}</b> · <a href="/api/orga?sortir=1">Se déconnecter</a></small></p>
${msg ? `<p style="background:#dcfce7;padding:10px 14px;border-radius:12px">${esc(msg)}</p>` : ''}
<p><a class="cta" href="/publier/">➕ Publier un nouvel événement (gratuit)</a>${PROMO_PAUSED ? '' : ' <a class="cta cta2" href="/mettre-en-avant/">⭐ Mettre un événement à la une</a>'}</p>
${sec(`Mes événements (${wait.length + ok.length + no.length})`, [...sortEv(wait).map((p) => evCard(p, 'wait')), ...sortEv(ok).map((p) => evCard(p, 'ok')), ...sortEv(no).map((p) => evCard(p, 'no'))], 'Aucun événement proposé avec cette adresse pour le moment. Les événements sont rattachés à l\'adresse e-mail saisie dans le formulaire « Publier un événement ».')}
${PROMO_PAUSED && !(pWait.length + pOk.length) ? '' : sec(`Mes mises à la une (${pWait.length + pOk.length})`, [...pOk.filter((p) => p.until >= today).map((p) => pCard(p, true)), ...pWait.map((p) => pCard(p, false))], 'Aucune demande en cours. Une mise à la une place votre événement en tête de sa ville et de sa catégorie, avec la mention « Sponsorisé ».')}
<h2>Besoin d'aide ?</h2><p><small>Pour modifier un événement déjà publié (horaire, prix, image…), écrivez à <a href="mailto:contact@allonsy.live">contact@allonsy.live</a> en indiquant le lien de sa fiche.</small></p>
<style>a.cta{display:inline-block;background:#12131f;color:#fff;padding:10px 16px;border-radius:999px;text-decoration:none;font-weight:700;margin:4px 6px 4px 0}a.cta2{background:#fff;color:#12131f;border:1px solid #12131f}a.pay{display:inline-block;background:#ffd23f;color:#12131f;padding:8px 14px;border-radius:999px;text-decoration:none;font-weight:700;margin:4px 0}</style>`);
}

async function published(env) {
  const ok = await Promise.all((await list(env, 'pub:ok:')).map(async (k) => JSON.parse(await env.KV.get(k.name) || 'null')));
  const events = ok.filter(Boolean).map((p) => ({ ...p.ev, source: 'publie', sourceId: p.id, sourceName: p.ev.organizer }));
  return json(events, { 'cache-control': 'public, max-age=300' });
}

// ---------- Alertes e-mail ----------
// Abonné : clé sub:<empreinte de l'adresse>, données dans les métadonnées (lues sans requête supplémentaire).
async function subscribe(request, env) {
  const f = await request.formData();
  const l = langOf(clean(f.get('lang'), 2));
  const T = ML[l];
  const back = (q) => redirect(`${alertPage(l, 1)}?${q}`);
  if (clean(f.get('site-web'), 10)) return back('ok=1');
  if (await limited(env, request, 'sub', 10)) return html(`<p>${T.tooMany}</p>`, 429);
  const email = clean(f.get('email'), 200).toLowerCase();
  if (!isEmail(email)) return html(`<p>${T.bad} <a href="javascript:history.back()">${T.back}</a></p>`, 400);
  const city = clean(f.get('ville'), 40).replace(/[^a-z0-9-]/g, '');
  const artist = clean(f.get('artiste'), 80).replace(/[^a-z0-9-]/g, '');
  // Rubrique « Alertes billets » : plusieurs artistes cochés, et un nom libre (artiste pas encore au programme : l'alerte part à sa première date).
  const free = clean(f.get('artiste-libre'), 60);
  const picks = [...new Set([artist, ...f.getAll('artistes').slice(0, 15).map((x) => clean(x, 80).replace(/[^a-z0-9-]/g, '')), slugify(free).slice(0, 60)])].filter(Boolean);
  const multi = f.has('alerte-billets');
  if (multi && !picks.length) return html(`<p>${T.pick} <a href="javascript:history.back()">${T.back}</a></p>`, 400);
  // Alerte « billets en vente » : fiche sans billetterie pour l'instant (assets/onsale.json, vérifié chaque nuit).
  const billet = clean(f.get('billet'), 140).replace(/[^a-z0-9-]/g, '');
  const billetName = clean(f.get('billet-nom'), 140);
  const id = await sha(`allonsy:${email}`);
  const cur = await env.KV.getWithMetadata(`sub:${id}`);
  const m = cur.metadata || { e: email, c: [], a: [], ok: 0, t: token(), d: new Date().toISOString().slice(0, 10) };
  if (city && !m.c.includes(city)) m.c = [...m.c, city].slice(-5);
  m.a = [...new Set([...m.a.filter((x) => !picks.includes(x)), ...picks])].slice(-15);
  // Fiches suivies dans une clé à part (bil:<id>) : les métadonnées KV sont limitées à 1 024 octets.
  if (billet) {
    const cur = JSON.parse((await env.KV.get(`bil:${id}`)) || '[]');
    if (!cur.some((x) => x.s === billet)) await env.KV.put(`bil:${id}`, JSON.stringify([...cur, { s: billet, n: billetName || billet }].slice(-20)));
  }
  m.l = l; // langue de la dernière inscription : e-mails et pages de retour dans cette langue
  // Dates déjà annoncées de l'artiste : seules les nouvelles seront envoyées.
  let seen = JSON.parse(cur.value || '[]');
  const names = [clean(f.get('artiste-nom'), 80)].filter(Boolean);
  if (picks.length) {
    try {
      const r = await env.ASSETS.fetch(new Request(`${SITE}/assets/newsletter.json`));
      const all = r.ok ? (await r.json()).artists : {};
      for (const a of picks) {
        const ar = Object.hasOwn(all, a) ? all[a] : null;
        if (ar) seen = [...new Set([...seen, ...ar.events.map((e) => e.u)])].slice(-2000);
        if (multi) names.push(ar ? ar.name : a === slugify(free).slice(0, 60) ? free : a);
      }
    } catch { /* sans données, toutes les dates seront envoyées */ }
  }
  if (!m.ok) m.cs = (await sendMail(env, [confirmMail(id, m, names.length ? T.toArtist(esc(names.join(', '))) : billet ? T.toTicket(esc(billetName || billet)) : city ? T.toCity : '')])) ? 1 : 0;
  while (m.a.length > 1 && new TextEncoder().encode(JSON.stringify(m)).length > 1000) m.a.shift(); // métadonnées KV : 1 024 octets au plus
  await env.KV.put(`sub:${id}`, JSON.stringify(seen), { metadata: m });
  return back(m.ok ? 'deja=1' : 'ok=1');
}
function confirmMail(id, m, what = '') {
  const link = `${SITE}/api/alerte/confirmer?id=${id}&t=${m.t}`;
  const T = ML[langOf(m.l)];
  return { to: m.e, subject: T.cSubject,
    html: mailShell(T.cTitle, `<p>${T.cText}${what}.</p><p><a href="${link}" style="display:inline-block;background:#12131f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">${T.cBtn}</a></p><p style="font-size:13px;color:#5d6275">${T.cIgnore}</p>`, '', m.l) };
}
async function confirm(url, env, stop) {
  const id = clean(url.searchParams.get('id'), 64);
  const t = clean(url.searchParams.get('t'), 64);
  const cur = await env.KV.getWithMetadata(`sub:${id}`);
  if (!cur.metadata || !sameKey(t, cur.metadata.t)) return redirect('/alertes/');
  if (stop) { await env.KV.delete(`sub:${id}`); await env.KV.delete(`bil:${id}`); return redirect(alertPage(cur.metadata.l, 3)); }
  await env.KV.put(`sub:${id}`, cur.value || '[]', { metadata: { ...cur.metadata, ok: 1 } });
  return redirect(alertPage(cur.metadata.l, 2));
}

// ---------- Rappels la veille (page « Mon calendrier ») ----------
// rem:<id> → valeur : liste [{ s, a, t, u }] (fiche, jour, titre, adresse) ; métadonnées : { e, ok, t, cs }.
const REM_BACK = (q) => redirect(`/favoris/?rappel=${q}#rappel`);
const dayAdd = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
function remItems(raw) {
  let list;
  try { list = JSON.parse(String(raw || '[]')); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const min = dayAdd(1);
  return list.slice(0, 30).map((x) => ({
    s: clean(x && x.s, 140).replace(/[^a-z0-9-]/g, ''),
    a: clean(x && x.a, 10),
    t: clean(x && x.t, 140),
    u: clean(x && x.u, 200),
  })).filter((x) => x.s && /^\d{4}-\d{2}-\d{2}$/.test(x.a) && x.a >= min && x.a <= dayAdd(400) && x.t && /^\/[a-z0-9/-]+\/$/.test(x.u));
}
async function remind(request, env) {
  const f = await request.formData();
  if (clean(f.get('site-web'), 10)) return REM_BACK('ok');
  if (await limited(env, request, 'rem', 10)) return html(`<p>${ML.fr.tooMany}</p>`, 429);
  const email = clean(f.get('email'), 200).toLowerCase();
  if (!isEmail(email)) return html(`<p>${ML.fr.bad} <a href="javascript:history.back()">${ML.fr.back}</a></p>`, 400);
  const items = remItems(f.get('items'));
  const id = await sha(`allonsy:rappel:${email}`);
  const cur = await env.KV.getWithMetadata(`rem:${id}`);
  const m = cur.metadata || { e: email, ok: 0, t: token() };
  const old = JSON.parse(cur.value || '[]');
  const merged = [...new Map([...old, ...items].filter((x) => x.a >= dayAdd(1)).map((x) => [`${x.s}|${x.a}`, x])).values()].slice(-60);
  if (!m.ok) {
    const link = `${SITE}/api/rappel/confirmer?id=${id}&t=${m.t}`;
    m.cs = (await sendMail(env, [{ to: email, subject: 'Confirmez vos rappels Allonsy',
      html: mailShell('Une dernière étape', `<p>Touchez le bouton pour recevoir un e-mail la veille de chaque événement de votre calendrier${merged.length ? ` (${merged.length} pour l'instant)` : ''}.</p><p><a href="${link}" style="display:inline-block;background:#12131f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">Activer mes rappels</a></p><p style="font-size:13px;color:#5d6275">${ML.fr.cIgnore}</p>`, '') }])) ? 1 : 0;
  }
  await env.KV.put(`rem:${id}`, JSON.stringify(merged), { metadata: m });
  return REM_BACK(m.ok ? 'deja' : 'ok');
}
async function remindConfirm(url, env, stop) {
  const id = clean(url.searchParams.get('id'), 64);
  const t = clean(url.searchParams.get('t'), 64);
  const cur = await env.KV.getWithMetadata(`rem:${id}`);
  if (!cur.metadata || !sameKey(t, cur.metadata.t)) return REM_BACK('stop');
  if (stop) { await env.KV.delete(`rem:${id}`); return REM_BACK('stop'); }
  await env.KV.put(`rem:${id}`, cur.value || '[]', { metadata: { ...cur.metadata, ok: 1 } });
  return REM_BACK('confirme');
}
// Chaque nuit : e-mail pour les événements du lendemain, puis on retire les dates passées.
async function reminders(env) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return;
  const tomorrow = dayAdd(1);
  const fmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const out = [];
  const keep = [];
  for (const k of await list(env, 'rem:')) {
    const m = k.metadata;
    if (!m || !m.ok) continue;
    const items = JSON.parse((await env.KV.get(k.name)) || '[]');
    const due = items.filter((x) => x.a === tomorrow);
    const rest = items.filter((x) => x.a > tomorrow);
    if (due.length) {
      const stopUrl = `${SITE}/api/rappel/stop?id=${k.name.slice(4)}&t=${m.t}`;
      out.push({ to: m.e, subject: due.length === 1 ? `C'est demain : ${due[0].t}` : `C'est demain : ${due.length} événements`,
        html: mailShell(`C'est demain, ${fmt.format(new Date(`${tomorrow}T12:00:00Z`))}`, `<ul style="padding-left:18px">${due.map((x) => `<li style="margin:0 0 10px"><a href="${SITE}${x.u}" style="color:#12131f;font-weight:700">${esc(x.t)}</a></li>`).join('')}</ul><p>Horaires, accès et billets sur la fiche de chaque événement. Bonne sortie&nbsp;!</p><p><a href="${SITE}/favoris/" style="color:#5b3df5">Mon calendrier →</a></p>`, stopUrl) });
    }
    keep.push([k.name, rest, m, items.length !== rest.length]);
  }
  if (out.length) await sendMail(env, out);
  for (const [name, rest, m, changed] of keep) {
    if (!changed) continue;
    if (rest.length) await env.KV.put(name, JSON.stringify(rest), { metadata: m });
    else await env.KV.delete(name);
  }
  console.log(`Rappels : ${out.length} e-mail(s) pour le ${tomorrow}.`);
}

// Chaque nuit : billets mis en vente pour une fiche suivie (« Prévenez-moi quand les billets sont en vente »).
async function ticketAlerts(env) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return;
  const r = await env.ASSETS.fetch(new Request(`${SITE}/assets/onsale.json`));
  if (!r.ok) return;
  const onsale = await r.json();
  const out = [];
  const upd = [];
  for (const k of await list(env, 'bil:')) {
    const id = k.name.slice(4);
    const items = JSON.parse((await env.KV.get(k.name)) || '[]');
    const due = items.filter((x) => onsale[x.s]);
    if (!due.length) continue;
    const sub = await env.KV.getWithMetadata(`sub:${id}`);
    const m = sub.metadata;
    if (!m) { await env.KV.delete(k.name); continue; } // désabonné
    if (!m.ok) continue; // pas encore confirmé : on attend
    const T = ML[langOf(m.l)];
    const stop = `${SITE}/api/alerte/stop?id=${id}&t=${m.t}`;
    for (const x of due) {
      const [t, u] = onsale[x.s];
      out.push({ to: m.e, subject: T.tSubject(t), headers: { 'List-Unsubscribe': `<${stop}>` },
        html: mailShell(`🎟️ ${T.tTitle}`, `<p>${T.tText}</p><p style="font-size:17px;font-weight:700">${esc(t)}</p><p><a href="${SITE}${u}" style="display:inline-block;background:#12131f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">${T.tBtn}</a></p>`, stop, m.l) });
    }
    upd.push([k.name, items.filter((x) => !onsale[x.s])]);
  }
  if (out.length && !(await sendMail(env, out))) return;
  for (const [name, rest] of upd) { if (rest.length) await env.KV.put(name, JSON.stringify(rest)); else await env.KV.delete(name); }
  console.log(`Billets en vente : ${out.length} e-mail(s).`);
}

// Nouvelles dates des artistes suivis, absentes de « seen » (complété au passage).
function freshDates(m, data, T, seen) {
  const out = [];
  for (const a of m.a || []) {
    const ar = Object.hasOwn(data.artists, a) ? data.artists[a] : null;
    if (!ar) continue;
    const nw = ar.events.filter((e) => !seen.has(e.u));
    if (nw.length) out.push(`<h2 style="font-size:17px;margin:18px 0 8px">🔔 ${esc(ar.name)}</h2>${nw.slice(0, 12).map((e) => `<p style="margin:0 0 10px"><a href="${SITE}${e.h || e.u}" style="color:#12131f;font-weight:700">${esc(e.t)}</a><br><span style="color:#5d6275;font-size:14px">${esc(e.d)} · ${esc(e.c)}</span></p>`).join('')}${nw.length > 12 ? `<p><a href="${SITE}/artiste/${a}/">${T.allDates(nw.length)}</a></p>` : ''}`);
    nw.forEach((e) => seen.add(e.u));
  }
  return out;
}
async function mailData(env) {
  const res = await env.ASSETS.fetch(new Request(`${SITE}/assets/newsletter.json`));
  if (!res.ok) return null;
  const byLang = { fr: await res.json() };
  for (const l of ['it', 'en']) {
    try { const r = await env.ASSETS.fetch(new Request(`${SITE}/assets/newsletter-${l}.json`)); byLang[l] = r.ok ? await r.json() : null; } catch { byLang[l] = null; }
  }
  return byLang;
}
// Chaque nuit : un e-mail aux abonnés dont un artiste suivi a une nouvelle date (sans attendre le jeudi).
async function artistAlerts(env) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return;
  const subs = (await list(env, 'sub:')).filter((k) => k.metadata && k.metadata.ok && (k.metadata.a || []).length);
  if (!subs.length) return;
  const byLang = await mailData(env);
  if (!byLang) return;
  const out = [];
  const upd = [];
  for (const k of subs) {
    const m = k.metadata;
    const l = byLang[langOf(m.l)] ? langOf(m.l) : 'fr';
    const seen = new Set(JSON.parse((await env.KV.get(k.name)) || '[]'));
    const fresh = freshDates(m, byLang[l], ML[l], seen);
    if (!fresh.length) continue;
    const stop = `${SITE}/api/alerte/stop?id=${k.name.slice(4)}&t=${m.t}`;
    out.push({ to: m.e, subject: ML[l].sArtists, html: mailShell('', fresh.join(''), stop, l), headers: { 'List-Unsubscribe': `<${stop}>` } });
    upd.push([k.name, seen, m]);
  }
  if (!out.length || !(await sendMail(env, out))) return;
  for (const [name, seen, m] of upd) await env.KV.put(name, JSON.stringify([...seen].slice(-2000)), { metadata: m });
  console.log(`Nouvelles dates : ${out.length} e-mail(s).`);
}

// Programme du jeudi : week-end de chaque ville suivie et nouvelles dates des artistes suivis.
async function weekly(env) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) { console.log('Alertes : RESEND_API_KEY ou MAIL_FROM absent, rien à envoyer.'); return; }
  const byLang = await mailData(env);
  if (!byLang) return;
  const all = await list(env, 'sub:');
  // Inscriptions faites avant que l'envoi d'e-mails soit configuré : la confirmation part maintenant.
  const late = all.filter((k) => k.metadata && !k.metadata.ok && !k.metadata.cs).slice(0, 200);
  if (late.length && await sendMail(env, late.map((k) => confirmMail(k.name.slice(4), k.metadata)))) {
    for (const k of late) await env.KV.put(k.name, (await env.KV.get(k.name)) || '[]', { metadata: { ...k.metadata, cs: 1 } });
  }
  const subs = all.filter((k) => k.metadata && k.metadata.ok);
  const messages = [];
  for (const k of subs) {
    const m = k.metadata;
    const l = byLang[langOf(m.l)] ? langOf(m.l) : 'fr';
    const data = byLang[l];
    const T = ML[l];
    const stop = `${SITE}/api/alerte/stop?id=${k.name.slice(4)}&t=${m.t}`;
    const blocks = [];
    for (const c of m.c) {
      const ci = data.cities[c];
      if (!ci || !ci.events.length) continue;
      blocks.push(`<h2 style="font-size:17px;margin:18px 0 8px">${esc(T.weekend(ci.name))}</h2>${ci.events.map((e) => `<p style="margin:0 0 10px"><a href="${SITE}${e.h || e.u}" style="color:#12131f;font-weight:700">${esc(e.t)}</a><br><span style="color:#5d6275;font-size:14px">${esc(e.d)} · ${esc(e.v)}${e.p ? ` · ${esc(e.p)}` : ''}</span></p>`).join('')}<p><a href="${SITE}${ci.url}">${T.all}</a></p>`);
    }
    const seen = new Set(JSON.parse((await env.KV.get(k.name)) || '[]'));
    const fresh = freshDates(m, data, T, seen);
    if (fresh.length) await env.KV.put(k.name, JSON.stringify([...seen].slice(-2000)), { metadata: m });
    if (!blocks.length && !fresh.length) continue;
    messages.push({ to: m.e, subject: fresh.length && !blocks.length ? T.sArtists : T.sWeek(byLang.fr.weekend),
      html: mailShell('', [...fresh, ...blocks].join(''), stop, l), headers: { 'List-Unsubscribe': `<${stop}>` } });
  }
  await sendMail(env, messages);
  console.log(`Alertes : ${messages.length} e-mails envoyés sur ${subs.length} abonnés confirmés.`);
}

// Ancienne adresse italienne → page française équivalente.
let goneMap = null;
async function goneTarget(env, url, slug, i) {
  if (!goneMap) {
    const r = await env.ASSETS.fetch(new Request(new URL('/assets/gone.json', url.origin)));
    goneMap = r.ok ? await r.json() : {};
  }
  const t = goneMap[slug];
  return t ? t[i] || t[0] : null;
}
// IndexNow : la liste des pages nouvelles ou modifiées par la dernière construction (déjà en ligne) est envoyée à Bing & co.
async function indexNow(env) {
  const r = await env.ASSETS.fetch(new Request('https://allonsy.live/assets/indexnow.json'));
  if (!r.ok) return;
  const body = await r.json();
  if (!body.urlList || !body.urlList.length) return;
  const res = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
  console.log(`IndexNow : ${body.urlList.length} adresses, HTTP ${res.status}`);
}
// Clubs passés des pages artiste aux pages squadra.
const TEAM_MOVED = { 'inter-milan': 'inter', 'ac-milan': 'milan', 'as-roma': 'roma', 'ss-lazio': 'lazio', 'ssc-napoli': 'napoli' };
function itParents(p) {
  const seg = p.split('/').filter(Boolean);
  if (seg[1] === 'artista' && TEAM_MOVED[seg[2]]) return [`/it/squadra/${TEAM_MOVED[seg[2]]}/`];
  if (['evento', 'luogo', 'artista', 'squadra'].includes(seg[1])) return [];
  const out = [];
  for (let n = seg.length - 1; n >= 2; n--) {
    const c = `/${seg.slice(0, n).join('/')}/`;
    if (c === '/it/citta/') break;
    out.push(c);
  }
  return out;
}
function itToFr(p) {
  let m;
  if ((m = p.match(/^\/it\/evento\/([a-z0-9-]+)\/?$/))) return `/evenement/${m[1]}/`;
  if ((m = p.match(/^\/it\/luogo\/([a-z0-9-]+)\/?$/))) return `/lieu/${m[1]}/`;
  if ((m = p.match(/^\/it\/artista\/([a-z0-9-]+)\/?$/))) return `/artiste/${m[1]}/`;
  if ((m = p.match(/^\/it\/citta\/([a-z0-9-]+)(\/|$)/))) return `/ville/${m[1]}/`;
  if (/^\/it\/gratis\//.test(p)) return '/gratuit/';
  return null;
}

// ---------- Liens de billetterie affiliés (/go/) ----------
// Les boutons « Acheter les billets » pointent vers /go/?u=<lien Awin>. Un visiteur est redirigé aussitôt ; un robot
// (moteur, IA, outil SEO, script) est refusé, pour ne pas fausser les clics comptés par Awin. Seuls les liens Awin sont acceptés
// (pas de redirection ouverte). Les clics des visiteurs sont comptés par jour et par billetterie (tableau de bord).
const BOT_UA = /bot\b|bot\/|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|discord|curl|wget|python|java\/|go-http|httpclient|okhttp|axios|node-fetch|undici|headless|phantom|puppeteer|playwright|lighthouse|pagespeed|gptbot|chatgpt|oai-search|claude|anthropic|perplexity|bytespider|semrush|ahrefs|mj12|dotbot|dataforseo|petal|yandex|baidu|sogou|seznam|ccbot|amazonbot|applebot|duckduck|qwant|ia_archiver|archive\.org|scrapy|monitor|uptime|validator|feedfetcher/i;
const MERCHANTS = { 12494: 'fnac', 9567: 'ticketone' };
async function goOut(request, env, ctx, url) {
  const noIdx = { 'x-robots-tag': 'noindex, nofollow', 'cache-control': 'private, no-store' };
  let dest = null;
  try { dest = new URL(url.searchParams.get('u') || ''); } catch { /* adresse invalide */ }
  if (!dest || dest.protocol !== 'https:' || dest.hostname !== 'www.awin1.com') return new Response('Lien inconnu.', { status: 404, headers: noIdx });
  const ua = request.headers.get('user-agent') || '';
  if (!ua || BOT_UA.test(ua) || !['GET', 'POST'].includes(request.method)) {
    return new Response('Ce lien de billetterie est réservé aux visiteurs.', { status: 403, headers: { ...noIdx, 'content-type': 'text/plain; charset=utf-8' } });
  }
  // Robots déguisés en navigateur : ils suivent les liens sans toucher l'écran. Le lien n'est ouvert directement qu'après un vrai
  // clic (« h=1 », ajouté par la page). Sinon, petite page avec un bouton : un visiteur continue en un geste, rien n'est compté.
  if (request.method === 'GET' && url.searchParams.get('h') !== '1') return goConfirm(request, url, noIdx);
  const m = MERCHANTS[dest.searchParams.get('m') || dest.searchParams.get('awinmid')] || 'autre';
  if (env.KV && ctx) ctx.waitUntil((async () => {
    const k = `clk:${new Date().toISOString().slice(0, 10)}`;
    const v = JSON.parse(await env.KV.get(k) || '{}');
    v[m] = (v[m] || 0) + 1;
    await env.KV.put(k, JSON.stringify(v), { expirationTtl: 120 * 86400 });
  })().catch(() => {}));
  return new Response(null, { status: request.method === 'POST' ? 303 : 302, headers: { ...noIdx, location: withClickref(dest, request, url) } });
}
function goConfirm(request, url, noIdx) {
  let from = '';
  try { const r = new URL(request.headers.get('referer') || ''); if (r.host === url.host) from = r.pathname; } catch { /* pas de page d'origine */ }
  const l = from.startsWith('/it/') ? 'it' : from.startsWith('/en/') ? 'en' : 'fr';
  const T = { fr: ['Vers la billetterie', 'Touchez le bouton pour ouvrir la billetterie partenaire. Le prix ne change pas pour vous.', 'Continuer', 'Retour'], it: ['Verso la biglietteria', 'Tocca il pulsante per aprire la biglietteria partner. Il prezzo per te non cambia.', 'Continua', 'Indietro'], en: ['To the ticket office', 'Tap the button to open our ticket partner. The price is the same for you.', 'Continue', 'Back'] }[l];
  const action = `/go/?u=${encodeURIComponent(url.searchParams.get('u'))}${from ? `&r=${encodeURIComponent(from)}` : ''}`;
  return new Response(`<!doctype html><html lang="${l}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${T[0]} | Allonsy</title><link rel="stylesheet" href="/assets/style.css"><main class="wrap"><h1>${T[0]}</h1><p class="lead">${T[1]}</p><form method="post" action="${esc(action)}"><button class="btn" type="submit">${T[2]}</button></form><p><a href="${esc(from || '/')}">${T[3]}</a></p></main></html>`, { headers: { ...noIdx, 'content-type': 'text/html; charset=utf-8' } });
}
// Marquage Awin : la page d'où part le clic (clickref = fin de l'adresse de la page) et son type (clickref2 = evenement, artiste,
// ville, lieu, accueil, it-evento…). Visible dans Awin (rapports de transactions et de clics) pour savoir quelles pages rapportent.
// Liens des flux (pclick.php) : ajoutés à la fin ; liens profonds (cread.php) : juste après « cread.php? », avant ued.
function withClickref(dest, request, url) {
  const raw = dest.toString();
  if (!['/cread.php', '/pclick.php'].includes(dest.pathname) || dest.searchParams.has('clickref')) return raw;
  let ref = null;
  try { const r = new URL(request.headers.get('referer') || ''); if (r.host === url.host && !r.pathname.startsWith('/go')) ref = r.pathname; } catch { /* pas de page d'origine */ }
  if (ref === null && request.method === 'POST' && /^\/[a-z0-9/-]*$/i.test(url.searchParams.get('r') || '')) ref = url.searchParams.get('r');
  const seg = (ref || '').split('/').filter(Boolean);
  const type = ref === null ? 'direct' : !seg.length ? 'accueil' : ['it', 'en'].includes(seg[0]) ? (seg[1] ? `${seg[0]}-${seg[1]}` : `${seg[0]}-accueil`) : seg[0];
  const page = seg.length > 1 ? seg.slice(['it', 'en'].includes(seg[0]) ? 2 : 1).join('-') || type : type;
  const clean = (v) => encodeURIComponent(v.replace(/[^a-z0-9-]/gi, '').slice(0, 50));
  const tag = `clickref=${clean(page)}&clickref2=${clean(type)}`;
  return dest.pathname === '/cread.php' ? raw.replace('/cread.php?', `/cread.php?${tag}&`) : `${raw}${raw.includes('?') ? '&' : '?'}${tag}`;
}

export default {
  // Les fichiers existants sont servis directement ; seules les adresses /api/ et inconnues arrivent ici.
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    // Adresse en http:// : redirection définitive vers https://, pour que Google n'indexe pas deux fois la même page
    // (la Search Console listait des fiches en http://). Le réglage « Always Use HTTPS » de Cloudflare couvre les autres adresses.
    if (url.protocol === 'http:' && !p.startsWith('/api/')) {
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    if (p === '/go/' || p === '/go') return goOut(request, env, ctx, url);
    // Position approximative du visiteur (ville), déduite par Cloudflare de sa connexion, sans rien enregistrer.
    if (p === '/api/geo') {
      const cf = request.cf || {};
      const body = cf.latitude ? { lat: +cf.latitude, lon: +cf.longitude, city: cf.city || '', country: cf.country || '' } : {};
      return json(body, { 'cache-control': 'private, no-store' });
    }
    if (p.startsWith('/api/') && !env.KV) return html('<p>Service momentanément indisponible.</p>', 503);
    try {
      if (p === '/api/publier' && request.method === 'POST') return await submitEvent(request, env);
      if (p === '/api/admin') return await admin(request, env);
      if (p === '/api/orga/lien' && request.method === 'POST') return await orgLink(request, env);
      if (p === '/api/orga/entrer') return await orgEnter(url, env);
      if (p === '/api/orga') return await orga(request, env);
      if (p === '/api/publies.json') return await published(env);
      if (p === '/api/promo' && request.method === 'POST') return await submitPromo(request, env);
      if (p === '/api/promos.json') return await promos(env);
      if (p === '/api/alerte' && request.method === 'POST') return await subscribe(request, env);
      if (p === '/api/rappel' && request.method === 'POST') return await remind(request, env);
      if (p === '/api/rappel/confirmer') return await remindConfirm(url, env, false);
      if (p === '/api/rappel/stop') return await remindConfirm(url, env, true);
      if (p === '/api/alerte/confirmer') return await confirm(url, env, false);
      if (p === '/api/alerte/stop') return await confirm(url, env, true);
    } catch (err) {
      console.log(`Erreur ${p} : ${err.message}`);
      return html('<p>Une erreur est survenue. Réessayez dans un instant.</p>', 500);
    }
    if (p.startsWith('/api/')) return notFound();
    const res = await env.ASSETS.fetch(request);
    // Partie italienne limitée à l'Italie : une ancienne page retirée renvoie (301) vers sa version française, si elle existe.
    // Événement terminé depuis plus de 14 jours : redirection vers la prochaine édition, l'artiste, la salle ou la ville (assets/gone.json).
    const ev = res.status === 404 && /^\/(evenement|en\/event|it\/evento)\/([^/]+)\//.exec(p);
    if (ev) {
      const to = await goneTarget(env, url, ev[2], ev[1] === 'it/evento' ? 1 : ev[1] === 'en/event' ? 2 : 0);
      if (to) return new Response(null, { status: 301, headers: { location: to, 'cache-control': 'public, max-age=86400' } });
    }
    // Page de salle : la ville n'est plus répétée dans l'adresse (« comedie-de-metz-metz » → « comedie-de-metz ») : 301.
    const ven = res.status === 404 && /^\/(lieu|en\/venue|it\/luogo)\/([a-z0-9-]+)\/(.*)$/.exec(p);
    if (ven) {
      const seg = ven[2].split('-');
      for (let k = 1; k <= 4 && 2 * k <= seg.length; k++) {
        if (seg.slice(-k).join('-') !== seg.slice(-2 * k, -k).join('-')) continue;
        const to = `/${ven[1]}/${seg.slice(0, -k).join('-')}/${ven[3]}`;
        const chk = await env.ASSETS.fetch(new Request(new URL(to, url.origin), { method: 'GET' }));
        if (chk.ok) return new Response(null, { status: 301, headers: { location: to, 'cache-control': 'public, max-age=86400' } });
      }
      // Salle sans page (plus assez de dates) : l'adresse finit par la ville, renvoi vers la page de la ville.
      const cityBase = { lieu: '/ville/', 'en/venue': '/en/city/', 'it/luogo': '/it/citta/' }[ven[1]];
      for (let k = 1; k <= 4 && k < seg.length; k++) {
        const to = `${cityBase}${seg.slice(-k).join('-')}/`;
        const chk = await env.ASSETS.fetch(new Request(new URL(to, url.origin), { method: 'GET' }));
        if (chk.ok) return new Response(null, { status: 301, headers: { location: to, 'cache-control': 'public, max-age=86400' } });
      }
    }
    // Une page italienne expirée (mois passé, guide terminé, ville trop peu fournie) renvoie d'abord vers sa page parente en italien.
    if (res.status === 404 && p.startsWith('/it/')) {
      for (const to of [...itParents(p), itToFr(p)].filter(Boolean)) {
        const chk = await env.ASSETS.fetch(new Request(new URL(to, url.origin), { method: 'GET' }));
        if (chk.ok) return new Response(null, { status: 301, headers: { location: to, 'cache-control': 'public, max-age=86400' } });
      }
    }
    return res;
  },
  async scheduled(event, env, ctx) {
    if (event.cron === WEEKLY_CRON) { ctx.waitUntil(weekly(env)); return; }
    ctx.waitUntil(indexNow(env).catch((err) => console.log(`IndexNow : ${err.message}`)));
    ctx.waitUntil(reminders(env).catch((err) => console.log(`Rappels : ${err.message}`)));
    ctx.waitUntil(artistAlerts(env).catch((err) => console.log(`Nouvelles dates : ${err.message}`)));
    ctx.waitUntil(ticketAlerts(env).catch((err) => console.log(`Billets en vente : ${err.message}`)));
    if (!env.DEPLOY_HOOK_URL) {
      console.log('Mise à jour de nuit : secret DEPLOY_HOOK_URL absent, rien à faire.');
      return;
    }
    ctx.waitUntil(fetch(env.DEPLOY_HOOK_URL, { method: 'POST' }).then(async (res) => {
      console.log(`Mise à jour de nuit : HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    }));
  },
};
