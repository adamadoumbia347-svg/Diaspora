#!/usr/bin/env node
// Archive des événements importés : récupère la copie publiée par la construction précédente
// (https://allonsy.live/assets/archive.json) et l'écrit dans data/archive.live.json.
// build.js s'en sert pour garder la page d'un événement qui a disparu de sa source (terminé,
// ou retiré par la sélection du jour) au lieu de renvoyer une page introuvable.
// En cas d'échec, rien n'est écrit : seule l'archive du dépôt (data/archive.json) est utilisée.
const fs = require('fs');
const path = require('path');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'site.config.json'), 'utf8'));
const SITE = (process.env.URL || config.url).replace(/\/$/, '');
const OUT = path.join(__dirname, 'data/archive.live.json');

async function main() {
  try {
    const res = await fetch(`${SITE}/assets/archive.json`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error('format inattendu');
    fs.writeFileSync(OUT, JSON.stringify(list));
    console.log(`Archive : ${list.length} événements récupérés de la construction précédente.`);
  } catch (err) {
    console.log(`Archive : récupération impossible (${err.message}) — archive du dépôt seule.`);
  }
}

main();
