# Sortir Ici

Agenda d'événements international : concerts, sport, cinéma, spectacles, festivals, expositions, soirées, gastronomie, conférences.

## Générer le site

```
node build.js
```

Le site statique est produit dans `dist/` (aucune dépendance à installer).

## Ajouter un événement

Ajoutez une entrée dans `data/events.json` (titre, catégorie, ville, pays, lieu, adresse, dates avec fuseau, prix, description), puis relancez la génération. Retirez `"demo": true` pour un vrai événement : les exemples ne sont pas indexés par Google.

Les propositions envoyées par les organisateurs arrivent via le formulaire `/publier/` (Netlify Forms).

## Réglages

`site.config.json` : nom du site, adresse, slogan et catégories.
