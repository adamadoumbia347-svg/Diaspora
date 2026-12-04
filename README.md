# Allonsy

Agenda d'événements international : concerts, sport, cinéma, spectacles, festivals, expositions, soirées, gastronomie, conférences.

## Générer le site

```
node build.js
```

Le site statique est produit dans `dist/` (aucune dépendance à installer).

## Ajouter un événement

Ajoutez une entrée dans `data/events.json` (titre, catégorie, ville, pays, lieu, adresse, dates avec fuseau, prix, description), puis relancez la génération. Retirez `"demo": true` pour un vrai événement : les exemples ne sont pas indexés par Google.

Le formulaire « Publier un événement » est désactivé pour l'instant (`"publish": false` dans `site.config.json`). Pour le réactiver : passer `publish` à `true`, puis remettre dans `wrangler.jsonc` les lignes `"main": "worker/index.js"`, `"send_email": [{ "name": "EMAIL" }]` et, dans `assets`, `"binding": "ASSETS"` et `"run_worker_first": ["/api/*"]`. Les propositions sont alors envoyées par e-mail à l'adresse du secret `CONTACT_TO` (Cloudflare → Worker → Settings → Variables and secrets), qui doit être une adresse de destination vérifiée dans Email Routing.

## Réglages

`site.config.json` : nom du site, adresse, slogan et catégories.

## Import automatique (Ticketmaster)

`node fetch-events.js` importe les événements à venir des villes listées dans `site.config.json` (`api.cities`) via l'API Ticketmaster Discovery. Il faut une clé gratuite (https://developer.ticketmaster.com) dans la variable d'environnement `TICKETMASTER_API_KEY` — sur Cloudflare : Worker → Settings → Build → Variables and secrets. Sans clé, l'import est ignoré et seul `data/events.json` est utilisé. Ne mettez jamais la clé dans le dépôt.
