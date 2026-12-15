#!/usr/bin/env node
// Contrôle de la clé AllEvents (variable AE_API_KEY, envoyée dans l'en-tête Ocp-Apim-Subscription-Key).
// N'importe encore aucun événement : interroge l'API pour une ville et publie un court rapport
// dans dist/assets/allevents-diag.json (codes de réponse, noms des champs, nombre d'événements).
// Ni la clé ni le contenu des événements n'y figurent. Ne fait jamais échouer la construction.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'dist/assets/allevents-diag.json');
const BASE = 'https://api.allevents.in';
const TRIES = [
  ['POST', '/events/list/?city=paris&state=&country=france&page=0'],
  ['GET', '/events/list/?city=paris&state=&country=france&page=0'],
];

const keysOf = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).slice(0, 40) : []);
function listIn(json) {
  if (Array.isArray(json)) return json;
  for (const k of ['data', 'events', 'items', 'results']) if (Array.isArray(json?.[k])) return json[k];
  return null;
}

async function main() {
  const key = process.env.AE_API_KEY;
  const report = { at: new Date().toISOString(), keyPresent: !!key, tries: [] };
  if (key) {
    for (const [method, url] of TRIES) {
      const t = { method, url };
      try {
        const res = await fetch(BASE + url, {
          method,
          headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'AllonsyBuild/1.0 (allonsy.live)' },
          body: method === 'POST' ? '{}' : undefined,
          signal: AbortSignal.timeout(20000),
        });
        t.status = res.status;
        t.type = res.headers.get('content-type') || '';
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* pas du JSON */ }
        if (json) {
          t.topKeys = keysOf(json);
          const list = listIn(json);
          if (list) {
            t.count = list.length;
            t.eventKeys = keysOf(list[0]);
          }
          // Message d'erreur de l'API (jamais le contenu d'un événement).
          if (res.status !== 200) t.message = String(json.message || json.error || json.statusCode || '').replace(key, '***').slice(0, 200);
        } else if (res.status !== 200) {
          t.message = text.replace(key, '***').replace(/\s+/g, ' ').slice(0, 200);
        }
      } catch (err) {
        t.error = String(err.message || err).slice(0, 200);
      }
      report.tries.push(t);
      if (t.status === 200 && t.count) break;
    }
  }
  console.log(`AllEvents : ${key ? `clé présente ; ${report.tries.map((t) => `${t.method} → ${t.status || t.error}${t.count != null ? ` (${t.count} événements)` : ''}`).join(', ')}` : 'AE_API_KEY absente de la construction.'}`);
  try {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
  } catch (e) { /* sans dist, rien à publier */ }
}

main().catch((e) => console.warn(`AllEvents : contrôle impossible (${e.message})`));
