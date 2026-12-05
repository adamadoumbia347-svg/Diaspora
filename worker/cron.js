// Worker Allonsy : sert le site statique (dist/) et relance chaque nuit la génération du site,
// pour importer les nouveaux événements et retirer ceux qui sont passés.
//
// Réglage (Cloudflare → Worker « diaspora » → Settings → Variables and secrets) :
//   DEPLOY_HOOK_URL (secret)  URL du « Deploy Hook » créé dans Settings → Builds → Deploy Hooks,
//                             pour la branche de production. Sans lui, la tâche de nuit ne fait rien.
export default {
  // Les fichiers existants sont servis directement ; seules les adresses inconnues arrivent ici.
  fetch(request, env) {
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
