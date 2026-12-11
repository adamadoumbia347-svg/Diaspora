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

## Événements de Paris (données ouvertes)

`node fetch-paris.js` importe une sélection d'événements du jeu de données « Que faire à Paris ? » de la Ville de Paris (licence ODbL, sans clé) dans `data/events.paris.json`. Seules les fiches complètes (lieu, adresse, photo, description) sont retenues, dans la limite fixée par catégorie en tête du script. Si l'import échoue pendant la construction, le fichier présent dans le dépôt est utilisé. Les vignettes des photos sont dans `src/img/paris/` ; une fiche sans vignette affiche l'image d'origine.

`node fetch-madrid.js` importe l'agenda culturel de la mairie de Madrid (datos.madrid.es, sans clé) dans `data/events.madrid.json`. Les présentations sont rédigées en français à partir des champs de la source ; les plafonds par catégorie sont en tête du script.

`node fetch-bologna.js` fait de même avec l'agenda culturel de la commune de Bologne (opendata.comune.bologna.it, licence CC BY 4.0) dans `data/events.bologna.json`.
`node fetch-nantes.js` importe l'agenda des événements de Nantes Métropole (data.nantesmetropole.fr, Licence Ouverte) dans `data/events.nantes.json` : une fiche par événement, dates regroupées, photos de l'organisateur.
`node fetch-openagenda.js` importe les agendas officiels de Toulouse, Bordeaux, Lille, Rennes, Marseille et Dijon publiés sur OpenAgenda (événements sous licence ouverte uniquement) dans `data/events.openagenda.json`. Il faut une clé publique OpenAgenda dans la variable `OPENAGENDA_API_KEY` (Cloudflare → Settings → Build → Variables and secrets) ; sans clé, le fichier existant est conservé.

`node fetch-archive.js` récupère l'archive publiée par la construction précédente (`/assets/archive.json`). `build.js` s'en sert, avec `data/archive.json`, pour que chaque fiche importée garde la même adresse d'un jour à l'autre et que sa page reste en ligne quand elle disparaît de la source : « Terminé » si elle est passée, sinon non indexée avec un avertissement. Durée de conservation : 120 jours après la fin.

## Mentions légales

Les informations de l'éditeur se renseignent dans `site.config.json`, rubrique `legal` ; les champs vides ne sont pas affichés.

## Polices

Les titres utilisent Fraunces (SIL Open Font License 1.1), servie depuis `src/fonts/`.

## Catalogue Fnac Spectacles (Awin)

`fetch-fnac.js` télécharge chaque nuit le flux produits Awin de Fnac Spectacles FR (programme 12494) et
écrit `data/events.fnac.json` (jusqu'à 2 000 spectacles, regroupés par spectacle et par salle, villes d'au
moins 3 spectacles). L'adresse du flux contient la clé Awin : elle est lue uniquement dans le secret
Cloudflare `FNAC_FEED_URL` et n'est jamais écrite dans le dépôt. Test local : `node fetch-fnac.js flux.csv.gz`.

## Catalogue TicketOne (Awin, Italie)

`node fetch-fnac.js --ticketone` importe de la même façon le flux produits Awin de TicketOne (programme 9567)
dans `data/events.ticketone.json` (jusqu'à 700 spectacles en Italie). L'adresse du flux est lue uniquement
dans la variable de build Cloudflare `TICKETONE_FEED_URL`. Diagnostic publié : `/assets/ticketone-diag.json`.
Test local : `node fetch-fnac.js --ticketone flux.csv.gz`.
Le flux doit inclure les colonnes « Tickets » (event_name, venue_name, event_location_city, event_date…) :
sans elles, les lignes n'ont ni ville ni salle et sont écartées.
