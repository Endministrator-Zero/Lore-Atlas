// Brand-new characters, before the game-data library has them.
// On release day a character is already on the banners, but genshin-db (or the WuWa dump) can take days to catch up.
// Until then, build a basic entry from the wiki's character page and its icon, so banners and the roster show a portrait.
// As soon as the real data arrives, the real entry replaces this one automatically (it is only added when missing).
import fs from 'node:fs';
import path from 'node:path';
import { wikitext, field } from './live.mjs';
import { get, getJSON, toWebp, OUT, log, warn, gslug, wslug } from './util.mjs';

const WIKI = { wuwa: 'wutheringwaves', genshin: 'genshin-impact' };
const ICON_FILES = { genshin: n => [`File:${n} Icon.png`], wuwa: n => [`File:Resonator ${n}.png`, `File:${n} Icon.png`] };
const plain = s => String(s || '').replace(/<!--.*?-->/g, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\{\{[^{}]*\}\}/g, '').replace(/'''?/g, '').trim();

function iconUrl(game, name) {
  for (const title of ICON_FILES[game](name)) {
    const j = getJSON(`https://${WIKI[game]}.fandom.com/api.php?action=query&format=json&prop=imageinfo&iiprop=url&titles=` + encodeURIComponent(title),
      `wiki/${game}/icon_${title.replace(/[^\w.-]+/g, '_')}.json`, { optional: true, maxAgeH: 12 });
    const page = j && Object.values(j.query?.pages || {})[0];
    const url = page?.imageinfo?.[0]?.url;
    if (url) return url;
  }
  return null;
}

/** Adds missing characters to d.chars / d.nameToId. names: names the live version page or its banners mention. */
export async function addProvisional(game, names, d, ver) {
  const added = [];
  for (const name of [...new Set(names)]) {
    if (!name || d.nameToId[name] || d.chars.some(c => c.name === name)) continue;
    const t = wikitext(game, name, 12);
    if (!t || !/Infobox/.test(t) || !/Playable|quality|rarity/i.test(t)) continue;
    const f = k => plain(field(t, k));
    const id = game === 'genshin' ? gslug(name) : wslug(name);
    const icon = path.join(OUT, 'img', game, 'icons', id + '.webp');
    if (!fs.existsSync(icon)) {
      const url = iconUrl(game, name);
      const tmp = url && get(url, `img/${game}/provisional_${id}.png`, { optional: true, maxAgeH: 24 * 30 });
      if (tmp) await toWebp(tmp, icon, { w: 256, q: 90 });
    }
    // without a portrait the entry would show a broken image, so wait for the next run instead
    if (!fs.existsSync(icon)) { warn(game, 'new character', name, 'has no icon yet; skipped for now'); continue; }
    const rarity = +(f('quality') || f('rarity')) || 5;
    d.chars.push({
      id, name, tag: '', title: f('title'), el: f('element') || f('attribute'), weapon: f('weapon'), rarity,
      region: f('region') || (game === 'genshin' ? 'Beyond' : 'Unknown'), faction: f('affiliation'),
      birthday: f('birthday').replace(/(\d)(st|nd|rd|th)\b/, '$1'), extra: game === 'genshin' ? f('constellation') : '',
      ver: ver || '?', art: false, mats: { a: [], s: [] }, auto: true, provisional: true,
      lore: `${name} arrived in version ${ver}. A fuller profile, farming materials and voice lines appear here once the game data for this version is published.`,
    });
    d.nameToId[name] = id;
    added.push(name);
  }
  if (added.length) log(`${game}: added from the wiki until the game data catches up: ${added.join(', ')}`);
  return added;
}
