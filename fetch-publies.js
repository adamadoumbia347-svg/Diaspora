#!/usr/bin/env node
// Événements proposés par les organisateurs (formulaire /publier/) et validés sur https://allonsy.live/api/admin.
// Le Worker les sert sur /api/publies.json ; ils sont écrits dans data/events.publies.json.
// En cas d'échec, le fichier existant est conservé.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'data/events.publies.json');
const URL_ = 'https://allonsy.live/api/publies.json';
const CATS = new Set(require('./site.config.json').categories.map((c) => c.slug));

(async () => {
  try {
    const res = await fetch(URL_, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'AllonsyBuild/1.0 (allonsy.live)' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error('réponse inattendue');
    const events = list.filter((e) => e && e.title && CATS.has(e.category) && e.city && e.countryCode && e.venue && /^\d{4}-\d{2}-\d{2}/.test(e.start || ''))
      .map((e) => ({ ...e, body: String(e.description || '').split(/\n{2,}|\n/).map((p) => p.trim()).filter(Boolean), description: String(e.description || '').replace(/\s+/g, ' ').slice(0, 300) }));
    fs.writeFileSync(OUT, `${JSON.stringify(events, null, 1)}\n`);
    console.log(`Événements publiés par les organisateurs : ${events.length}.`);
  } catch (err) {
    console.log(`Événements publiés par les organisateurs : échec (${err.message}) — le fichier existant est conservé.`);
  }
  // Mises à la une actives (payantes, activées sur /api/admin) : data/promos.json.
  try {
    const res = await fetch('https://allonsy.live/api/promos.json', { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'AllonsyBuild/1.0 (allonsy.live)' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error('réponse inattendue');
    const ok = list.filter((x) => x && /^\/evenement\/[a-z0-9-]+\/$/.test(x.path) && /^\d{4}-\d{2}-\d{2}$/.test(x.until));
    fs.writeFileSync(path.join(__dirname, 'data/promos.json'), `${JSON.stringify(ok)}\n`);
    console.log(`Événements à la une : ${ok.length}.`);
  } catch (err) {
    console.log(`Événements à la une : échec (${err.message}) — le fichier existant est conservé.`);
  }
})();
