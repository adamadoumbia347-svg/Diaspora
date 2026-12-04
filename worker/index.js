// Worker Allonsy : reçoit le formulaire « Publier un événement » et l'envoie par e-mail.
// Tout le reste du site est servi tel quel depuis dist/ (fichiers statiques).
//
// Réglages (Cloudflare → Worker → Settings → Variables and secrets) :
//   CONTACT_TO  (secret)  adresse qui reçoit les propositions ; elle doit être une
//                         « destination address » vérifiée dans Email Routing.
import { EmailMessage } from 'cloudflare:email';

const FROM = 'formulaire@allonsy.live';
const FIELDS = [
  ['titre', 'Événement', 120, true],
  ['categorie', 'Catégorie', 40, true],
  ['ville', 'Ville', 80, true],
  ['pays', 'Pays', 80, true],
  ['lieu', 'Lieu', 120, true],
  ['adresse', 'Adresse', 200, true],
  ['debut', 'Début', 40, true],
  ['fin', 'Fin', 40, false],
  ['prix', 'Prix', 40, false],
  ['devise', 'Devise', 10, false],
  ['billetterie', 'Billetterie', 300, false],
  ['organisateur', 'Organisateur', 120, true],
  ['email', 'E-mail', 200, true],
  ['description', 'Description', 4000, true],
];

const b64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const clean = (value, max) => String(value ?? '').replace(/\r/g, '').trim().slice(0, max);
const oneLine = (value) => value.replace(/\s+/g, ' ');

function page(status, title, text) {
  const html = `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} | Allonsy</title><link rel="stylesheet" href="/assets/style.css"><main class="container" style="padding:4rem 1rem"><h1>${title}</h1><p class="lead">${text}</p><p><a class="btn" href="/publier/">Retour au formulaire</a></p></main></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

export function buildMime({ from, to, replyTo, subject, body, domain = 'allonsy.live' }) {
  const lines = [
    `From: Allonsy <${from}>`,
    `To: <${to}>`,
    replyTo ? `Reply-To: <${replyTo}>` : null,
    `Subject: =?UTF-8?B?${b64(subject)}?=`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(body).replace(/(.{76})/g, '$1\r\n'),
  ];
  return lines.filter((l) => l !== null).join('\r\n');
}

async function publier(request, env) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return page(400, 'Formulaire illisible', 'Merci de réessayer depuis la page du formulaire.');
  }
  // Champ piège : rempli uniquement par les robots. On répond « merci » sans rien envoyer.
  if (clean(form.get('site-web'), 10)) return Response.redirect(new URL('/publier/merci/', request.url), 303);

  const data = {};
  for (const [name, label, max, required] of FIELDS) {
    data[name] = clean(form.get(name), max);
    if (required && !data[name]) return page(400, 'Champ manquant', `Le champ « ${label} » est obligatoire.`);
  }
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(data.email)) {
    return page(400, 'E-mail invalide', 'Vérifiez votre adresse e-mail puis renvoyez le formulaire.');
  }
  if (!env.EMAIL || !env.CONTACT_TO) {
    console.error('Formulaire : liaison EMAIL ou secret CONTACT_TO manquant.');
    return page(503, 'Envoi indisponible', 'Le formulaire est momentanément indisponible. Écrivez-nous à contact@allonsy.live.');
  }

  const body = FIELDS.map(([name, label]) => (name === 'description'
    ? `\n${label} :\n${data[name]}`
    : `${label} : ${oneLine(data[name]) || '—'}`)).join('\n');
  const raw = buildMime({
    from: FROM,
    to: env.CONTACT_TO,
    replyTo: data.email,
    subject: `Nouvel événement : ${oneLine(data.titre)} (${oneLine(data.ville)})`,
    body: `Proposition reçue via allonsy.live/publier/\n\n${body}\n`,
  });
  try {
    await env.EMAIL.send(new EmailMessage(FROM, env.CONTACT_TO, raw));
  } catch (err) {
    console.error('Formulaire : envoi impossible —', err && err.message);
    return page(502, 'Envoi impossible', 'Votre événement n\'a pas pu être envoyé. Réessayez dans un instant ou écrivez-nous à contact@allonsy.live.');
  }
  return Response.redirect(new URL('/publier/merci/', request.url), 303);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/publier') {
      if (request.method === 'POST') return publier(request, env);
      return Response.redirect(new URL('/publier/', request.url), 303);
    }
    return env.ASSETS.fetch(request);
  },
};
