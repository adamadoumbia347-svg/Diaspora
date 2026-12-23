#!/usr/bin/env node
// Vignettes légères (800 px de large) des photos de la Ville de Paris : l'original pèse parfois plus de 3 Mo.
// Ordre : vignette du dépôt, sinon celle déjà en ligne, sinon l'original réduit avec sharp (dépendance facultative).
// En cas d'échec, l'événement garde simplement l'image d'origine : la construction n'est jamais bloquée.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'src/img/paris');
const LIVE = 'https://allonsy.live/assets/img/paris/';
const MAX_MS = 90000;
let sharp = null;
try { sharp = require('sharp'); } catch { console.log('Vignettes de Paris : sharp absent, seules les vignettes déjà en ligne sont reprises.'); }

const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return null;
  return Buffer.from(await r.arrayBuffer());
};

(async () => {
  // Événements à venir d'abord, puis les fiches archivées.
  const all = ['events.paris.json', 'archive.live.json', 'archive.json'].flatMap((n) => {
    try { const r = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', n), 'utf8')); return Array.isArray(r) ? r : r.events || []; } catch { return []; }
  }).filter((e) => e.source === 'paris' || !e.source);
  const seen = new Set();
  const todo = all.filter((e) => !seen.has(e.sourceId) && seen.add(e.sourceId))
    .filter((e) => /^https:\/\/cdn\.paris\.fr\//.test(e.image || '') && /^[\w-]+$/.test(String(e.sourceId || '')) && !fs.existsSync(path.join(DIR, `${e.sourceId}.jpg`)));
  fs.mkdirSync(DIR, { recursive: true });
  const t0 = Date.now();
  const n = { reprises: 0, reduites: 0, echecs: 0 };
  const queue = [...todo];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length && Date.now() - t0 < MAX_MS) {
      const e = queue.shift();
      const out = path.join(DIR, `${e.sourceId}.jpg`);
      try {
        const live = await get(`${LIVE}${e.sourceId}.jpg`);
        if (live) { fs.writeFileSync(out, live); n.reprises++; continue; }
        const big = sharp && await get(e.image);
        if (!big) { n.echecs++; continue; }
        fs.writeFileSync(out, await sharp(big).rotate().resize(800, 500, { fit: 'cover' }).jpeg({ quality: 72, mozjpeg: true }).toBuffer());
        n.reduites++;
      } catch { n.echecs++; }
    }
  }));
  console.log(`Vignettes de Paris : ${n.reprises} reprises, ${n.reduites} réduites, ${n.echecs} échecs, ${queue.length} non traitées (${Math.round((Date.now() - t0) / 1000)} s).`);
})().catch((err) => console.log(`Vignettes de Paris : ${err.message}`));
