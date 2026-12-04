# Allonsy

Agenda d'événements international : concerts, sport, cinéma, spectacles, festivals, expositions, soirées, gastronomie, conférences.

## Générer le site

```
node build.js
```

Le site statique est produit dans `dist/` (aucune dépendance à installer).

## Ajouter un événement

Ajoutez une entrée dans `data/events.json` (titre, catégorie, ville, pays, lieu, adresse, dates avec fuseau, prix, description), puis relancez la génération. Retirez `"demo": true` pour un vrai événement : les exemples ne sont pas indexés par Google.

Les propositions envoyées par les organisateurs arrivent par e-mail : le formulaire `/publier/` est traité par `worker/index.js` (Cloudflare Worker) et envoyé via Email Routing à l'adresse du secret `CONTACT_TO` (Cloudflare → Worker → Settings → Variables and secrets). Cette adresse doit être une adresse de destination vérifiée dans Email Routing.

## Réglages

`site.config.json` : nom du site, adresse, slogan et catégories.

## Import automatique (Ticketmaster)

`node fetch-events.js` importe les événements à venir des villes listées dans `site.config.json` (`api.cities`) via l'API Ticketmaster Discovery. Il faut une clé gratuite (https://developer.ticketmaster.com) dans la variable d'environnement `TICKETMASTER_API_KEY` — sur Cloudflare : Worker → Settings → Build → Variables and secrets. Sans clé, l'import est ignoré et seul `data/events.json` est utilisé. Ne mettez jamais la clé dans le dépôt.
