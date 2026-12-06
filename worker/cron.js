// Worker Allonsy : sert le site statique (dist/) et relance chaque nuit la génération du site,
// pour importer les nouveaux événements et retirer ceux qui sont passés.
//
// Réglage (Cloudflare → Worker « diaspora » → Settings → Variables and secrets) :
//   DEPLOY_HOOK_URL (secret)  URL du « Deploy Hook » créé dans Settings → Builds → Deploy Hooks,
//                             pour la branche de production. Sans lui, la tâche de nuit ne fait rien.
export default {
  // Les fichiers existants sont servis directement ; seules les adresses inconnues arrivent ici.
  fetch(request, env) {
    // Position approximative du visiteur (ville), déduite par Cloudflare de sa connexion :
    // sert à proposer l'aéroport de départ le plus proche, sans rien enregistrer.
    if (new URL(request.url).pathname === '/api/geo') {
      const cf = request.cf || {};
      const body = cf.latitude ? { lat: +cf.latitude, lon: +cf.longitude, city: cf.city || '', country: cf.country || '' } : {};
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' },
      });
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(event, env, ctx) {
    if (!env.DEPLOY_HOOK_URL) {
      console.log('Mise à jour de nuit : secret DEPLOY_HOOK_URL absent, rien à faire.');
      return;
    }
    ctx.waitUntil(fetch(env.DEPLOY_HOOK_URL, { method: 'POST' }).then(async (res) => {
      console.log(`Mise à jour de nuit : HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    }));
  },
};
