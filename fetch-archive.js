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
  // Fiches festivals : liste publiée par la construction précédente, pour garder la fiche d'un festival entre deux éditions.
  try {
    const res = await fetch(`${SITE}/assets/festivals.json`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error('format inattendu');
    fs.writeFileSync(path.join(__dirname, 'data/festivals.live.json'), JSON.stringify(list));
    console.log(`Festivals : ${list.length} fiches récupérées de la construction précédente.`);
  } catch (err) {
    console.log(`Festivals : liste précédente indisponible (${err.message}).`);
  }
  // Actualités : premier jour où chaque événement a été vu et dates de publication des articles.
  try {
    const res = await fetch(`${SITE}/assets/news.json`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const mem = await res.json();
    if (!mem || typeof mem !== 'object' || !mem.seen) throw new Error('format inattendu');
    fs.writeFileSync(path.join(__dirname, 'data/news.live.json'), JSON.stringify(mem));
    console.log(`Actualités : mémoire de ${Object.keys(mem.articles || {}).length} articles récupérée.`);
  } catch (err) {
    console.log(`Actualités : mémoire précédente indisponible (${err.message}).`);
  }
  // Baromètre des sorties : chiffres des mois précédents (une page figée par mois).
  try {
    const res = await fetch(`${SITE}/assets/barometre.json`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const mem = await res.json();
    if (!mem || typeof mem !== 'object' || Array.isArray(mem)) throw new Error('format inattendu');
    fs.writeFileSync(path.join(__dirname, 'data/barometre.live.json'), JSON.stringify(mem));
    console.log(`Baromètre : ${Object.keys(mem).length} mois récupérés.`);
  } catch (err) {
    console.log(`Baromètre : mémoire précédente indisponible (${err.message}).`);
  }
  // Dates de modification des pages (pour le sitemap) : seulement si la copie publiée est lisible.
  try {
    const res = await fetch(`${SITE}/assets/lastmod.json`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const map = await res.json();
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('format inattendu');
    fs.writeFileSync(path.join(__dirname, 'data/lastmod.live.json'), JSON.stringify(map));
    console.log(`Sitemap : dates de modification de ${Object.keys(map).length} pages récupérées.`);
  } catch (err) {
    console.log(`Sitemap : dates précédentes indisponibles (${err.message}) — date du jour partout.`);
  }
}

main();
