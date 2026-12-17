#!/usr/bin/env node
// Lore Atlas updater. Rebuilds assets/data/*.js from public game data plus the hand-written files in content/.
//   cd tools && npm install && node update.mjs            (both games)
//   node update.mjs wuwa | genshin                        (one game)
// Environment: LORE_CACHE=<dir> keeps downloads between runs, LORE_OFFLINE=1 uses the cache only.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, OUT, readJSON, parseBuilds, verKey, fmtDate, log, warn } from './lib/util.mjs';
import { buildWuwa } from './lib/wuwa.mjs';
import { buildGenshin } from './lib/genshin.mjs';
import { buildLive, versionFacts } from './lib/live.mjs';
import { bannerHistory } from './lib/history.mjs';
import { buildTheater } from './lib/theater.mjs';
import { addProvisional } from './lib/provisional.mjs';
import { buildStory } from './lib/story.mjs';

const DAY = 864e5;
const HUES = ['#7fe3c4', '#ffc46b', '#8fc7ff', '#c9a2ff', '#ff9d7a', '#9bd45c', '#bfe6ff'];

function pullEstimate(game, now, manual) {
  const days = Math.max(1, Math.round((Date.parse(now.end) - Date.parse(now.start)) / DAY));
  const events = Math.min(5, now.events.filter(e => !/Challenge|Overflow|Double|Permanent|Login|Hologram/i.test((e.kind || '') + e.name)).length);
  const rows = game === 'genshin' ? [
    ['Daily commissions', 60 * days],
    ['Spiral Abyss, Theater and Stygian Onslaught', Math.round(2050 * days / 30)],
    ['Version events', 1000 + Math.max(0, events - 1) * 420],
    ['Update compensation and livestream codes', 900],
    ['New quests and achievements', 500],
    ['Monthly shop and free battle pass (15 fates)', 15 * 160 * Math.max(1, Math.round(days / 30))],
  ] : [
    ['Daily activity', 60 * days],
    ['Tower of Adversity and Whimpering Wastes', Math.round(800 * days / 14)],
    ['Version events', 600 + Math.max(0, events - 1) * 400],
    ['Update compensation and livestream codes', 900],
    ['New quests and exploration', 800],
    ['Monthly shop and free Pioneer Podcast (about 10 tides)', 10 * 160 * Math.max(1, Math.round(days / 30))],
  ];
  const free = rows.reduce((a, r) => a + r[1], 0);
  const pass = 90 * days + (game === 'genshin' ? 0 : 0);
  const est = {
    days, unit: game === 'genshin' ? 'Primogems' : 'Astrite', per: 160, rows,
    free, freePulls: Math.floor(free / 160), pass, passPulls: Math.floor((free + pass) / 160),
    passName: game === 'genshin' ? 'Blessing of the Welkin Moon' : 'Lunite Subscription',
    note: 'Estimate from recurring sources. One-off exploration rewards are only roughly counted.',
  };
  return Object.assign(est, manual || {});
}

function ensureVersions(game, content, chars, live) {
  const arcs = content.arcs;
  const known = new Set(arcs.flatMap(a => a.versions.map(v => v.v)));
  const want = new Set(chars.map(c => c.ver).filter(v => /^\d+\.\d+$/.test(v)));
  if (live) want.add(live.v);
  const missing = [...want].filter(v => !known.has(v)).sort((a, b) => verKey(a) - verKey(b));
  for (const v of missing) {
    const facts = (live && live.v === v ? live : versionFacts(game, v)) || {};
    const debut = chars.filter(c => c.ver === v && !c.same).map(c => c.name);
    const bits = [];
    if (facts.quests?.length) bits.push('Main story: ' + facts.quests.join('; ') + '.');
    if (facts.areas?.length) bits.push('New areas: ' + facts.areas.slice(0, 4).join(', ') + '.');
    if (debut.length) bits.push(debut.join(' and ') + (debut.length > 1 ? ' debut.' : ' debuts.'));
    const entry = {
      v, name: facts.name || 'Version ' + v, date: facts.start ? fmtDate(Date.parse(facts.start) + 8 * 36e5) : 'New',
      acts: facts.quests?.length ? facts.quests.map(q => q.replace(/:.*$/, '')).join(', ') : 'New version',
      tags: (facts.areas || []).slice(0, 2), auto: true,
      text: (bits.join(' ') || 'This version has just been detected.') + ' A written summary has not been added yet.',
    };
    const last = arcs[arcs.length - 1];
    const lastMajor = last.versions[last.versions.length - 1].v.split('.')[0];
    if (v.split('.')[0] === lastMajor || last.auto) last.versions.push(entry);
    else arcs.push({ id: 'v' + v.split('.')[0], name: 'Version ' + v.split('.')[0], chapter: 'A new chapter', hue: HUES[arcs.length % HUES.length], auto: true, blurb: 'A new chapter has begun. Its story summary has not been written yet.', versions: [entry] });
    log(`${game}: added timeline entry for ${v}`);
  }
  for (const a of arcs) {
    a.versions.sort((x, y) => verKey(x.v) - verKey(y.v));
    a.range = a.versions[0].v + ' to ' + a.versions[a.versions.length - 1].v;
    for (const v of a.versions) v.chars = chars.filter(c => c.ver === v.v).sort((x, y) => y.rarity - x.rarity || x.name.localeCompare(y.name)).map(c => c.id);
  }
}

async function run(game) {
  const dir = path.join(ROOT, 'content', game);
  const content = readJSON(path.join(dir, 'story.json'));
  if (!content) throw new Error('missing content/' + game + '/story.json');
  content.bosses = readJSON(path.join(dir, 'bosses.json'), {});
  const manualNow = readJSON(path.join(dir, 'now.json'), {});
  const prev = (() => { try { const s = fs.readFileSync(path.join(OUT, 'data', game + '.js'), 'utf8'); return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); } catch { return null; } })();

  let live = null;
  if (!process.env.LORE_NO_LIVE) live = buildLive(game, content.meta.current);
  const d = game === 'wuwa' ? await buildWuwa(content, live?.v) : await buildGenshin(content, live?.v);
  // characters on this version's banners that the game data does not have yet
  if (live) {
    const wanted = [...(live.newChars || []), ...(live.banners || []).filter(b => b.kind !== 'weapon').flatMap(b => b.chars || [])];
    try { await addProvisional(game, wanted, d, live.v); } catch (e) { warn(game, 'new character fallback failed:', e.message); }
  }
  // short names people actually use ("Kazuha", "Childe", "Traveler") work everywhere in content/
  const words = {};
  for (const c of d.chars) for (const w of c.name.split(/[ :]+/)) if (w.length > 2) (words[w] = words[w] || new Set()).add(c.same || c.id);
  for (const [w, set] of Object.entries(words)) if (set.size === 1 && !d.nameToId[w]) d.nameToId[w] = [...set][0];
  Object.assign(d.nameToId, Object.fromEntries(Object.entries({ Childe: 'tartaglia', Traveler: 'aether', Raiden: 'raiden_shogun' }).filter(([k, v]) => d.chars.some(c => c.id === v) && !d.nameToId[k])));
  const id = n => d.nameToId[n] || d.nameToId[n?.replace(/^The /, '')];
  const canon = i => (d.chars.find(c => c.id === i)?.same) || i;

  ensureVersions(game, content, d.chars, live);

  // builds and teams
  const builds = parseBuilds(path.join(dir, 'builds.txt'), d.nameToId);
  for (const c of d.chars) { const b = builds[c.id] || builds[c.same]; if (b) c.build = b; }

  // weapons: signature (hand list, plus pairs read from the live version's banners) and recommended picks
  const sigs = readJSON(path.join(dir, 'signatures.json'), {});
  const wkey = n => d.slug(String(n || '').replace(/[“”"]/g, ''));
  const weaponFor = n => d.weaponIndex[wkey(n)] ? wkey(n) : null;
  if (live) {
    for (const ph of [...new Set(live.banners.map(b => (b.start || '').slice(0, 10)))]) {
      const cs = live.banners.filter(b => b.kind === 'char' && (b.start || '').slice(0, 10) === ph);
      const ws = live.banners.filter(b => b.kind === 'weapon' && (b.start || '').slice(0, 10) === ph).flatMap(b => b.weapons);
      cs.forEach((b, i) => { const c = b.chars[0], w = ws[i]; if (c && w && !sigs[c] && (live.newWeapons || []).includes(w)) { sigs[c] = w; log(game, 'signature from banners:', c, '=', w); } });
    }
  }
  const usedW = new Set(), missingW = new Set();
  for (const c of d.chars) {
    const sig = sigs[c.name] || sigs[(d.chars.find(x => x.id === c.same) || {}).name];
    if (sig) { const k = weaponFor(sig); if (k) { c.sig = k; usedW.add(k); } else missingW.add(sig); }
    if (c.build) c.build.wk = c.build.weapons.map(n => { const k = weaponFor(n); if (k) usedW.add(k); else missingW.add(n); return k || ''; });
  }
  if (missingW.size) warn(game, 'weapons not found in game data:', [...missingW].join(', '));
  // every weapon in the game goes into the data, so the Weapons section can list them all
  const weapons = {};
  for (const k of Object.keys(d.weaponIndex).sort()) { const { _icon, id: _id, ...w } = d.weaponIndex[k]; weapons[k] = w; }
  await d.weaponImages(Object.values(d.weaponIndex));
  for (const k of Object.keys(weapons)) weapons[k].i = fs.existsSync(path.join(OUT, 'img', game, 'weapons', k + '.webp')) ? 1 : 0;

  // artifact or echo sets named in builds: match each entry to the game's set names
  const setNames = Object.entries(d.setIndex || {}).sort((a, b) => b[1].n.length - a[1].n.length);
  const usedS = new Set(), missingS = new Set();
  for (const c of d.chars) {
    if (!c.build) continue;
    c.build.sk = c.build.sets.map(label => {
      let rest = label.toLowerCase().replace(/[’']/g, "'"); const keys = [];
      for (const [k, st] of setNames) { const n = st.n.toLowerCase().replace(/[’']/g, "'"); const at = rest.indexOf(n); if (at >= 0) { keys.push([at, k]); rest = rest.slice(0, at) + ' '.repeat(n.length) + rest.slice(at + n.length); } }
      if (!keys.length) missingS.add(label);
      return keys.sort((a, b) => a[0] - b[0]).map(x => { usedS.add(x[1]); return x[1]; });
    });
  }
  if (missingS.size) warn(game, 'sets not found in game data:', [...missingS].join(', '));
  const sets = {};
  for (const k of [...usedS].sort()) { const { _icon, ...st } = d.setIndex[k]; sets[k] = st; }
  if (d.setImages) await d.setImages([...usedS].map(k => d.setIndex[k]));
  for (const k of Object.keys(sets)) sets[k].i = fs.existsSync(path.join(OUT, 'img', game, 'sets', k + '.webp')) ? 1 : 0;

  // tier list: hand ranking plus every playable character it does not mention yet
  const tierSrc = readJSON(path.join(dir, 'tiers.json'), null);
  let tiers = null;
  if (tierSrc) {
    const placed = new Set();
    const rows = tierSrc.rows.map(r => ({ tier: r.tier, label: r.label || '', cells: tierSrc.columns.map(col => (r[col] || []).map(n => { const i = id(n); if (!i) warn(game, 'tiers.json: unknown name', n); else placed.add(canon(i)); return i; }).filter(Boolean)) }));
    const unrated = d.chars.filter(c => !c.same && !placed.has(c.id)).sort((a, b) => verKey(b.ver) - verKey(a.ver)).map(c => c.id);
    tiers = { reviewed: tierSrc.reviewed, note: tierSrc.note || '', columns: tierSrc.columns, rows, unrated };
  }

  const byIdOk = n => d.chars.some(c => c.id === n);
  const teams = (readJSON(path.join(dir, 'teams.json'), []) || []).map(m => ({ ...m, teams: (m.teams || []).map(t => ({ ...t, chars: t.chars.map(n => id(n) || n), subs: t.subs ? Object.fromEntries(Object.entries(t.subs).map(([k, v]) => [id(k) || k, v.map(n => id(n)).filter(Boolean)])) : undefined })) }));

  // Imaginarium Theater: this month's rules and the best teams that fit them
  let theater = null;
  if (game === 'genshin') {
    const pool = [...teams.flatMap(m => m.teams.map(t => t.chars)), ...d.chars.flatMap(c => (c.build?.teams || []).map(t => t.map(n => byIdOk(n) ? n : id(n))))]
      .filter(t => t.every(Boolean));
    try { theater = buildTheater(d.chars, id, tiers, pool); } catch (e) { warn(game, 'theater failed:', e.message); }
    if (!theater && prev?.theater) theater = prev.theater;
  }

  // relationship notes
  const bonds = {};
  for (const [k, v] of Object.entries(content.bonds || {})) {
    const [a, b] = k.split('|').map(n => canon(id(n)));
    if (a && b) bonds[[a, b].sort().join('|')] = v; else warn(game, 'bond with unknown name:', k);
  }

  // current version
  let now = live || prev?.now || null;
  if (now) {
    const mapNames = list => (list || []).map(n => id(n) || n);
    now = { ...now };
    now.newChars = mapNames(now.newChars);
    now.banners = (now.banners || []).map(b => ({ ...b, chars: mapNames(b.chars), four: mapNames(b.four) }));
    now.outfits = (now.outfits || []).map(o => ({ ...o, char: id(o.char) || o.char }));
    if (manualNow.events) now.events = [...now.events, ...manualNow.events];
    if (manualNow.notes) now.notes = manualNow.notes;
    if (manualNow.endgame) now.endgame = manualNow.endgame;
    now.pulls = pullEstimate(game, now, manualNow.pulls);
  }

  // banner history (every limited character banner since 1.0)
  let history = prev?.history || null;
  try {
    const vs = content.arcs.flatMap(a => a.versions).map(v => ({ v: v.v, date: v.date }));
    if (live?.upcoming && !vs.some(v => v.v === live.upcoming.v)) vs.push({ v: live.upcoming.v, date: live.upcoming.start });
    history = bannerHistory(game, vs, id, i => d.chars.some(c => c.id === i && c.rarity === 5));
  } catch (e) { warn(game, 'banner history failed:', e.message); }

  const meta = { ...content.meta, current: live?.v || content.meta.current, updated: new Date().toISOString().slice(0, 10) };
  try { buildStory(game, content.arcs, d.chars, d.nameToId, meta.current); } catch (e) { warn(game, 'story detail failed:', e.message); }

  // what still needs a person to write it
  const cur = meta.current, list = [];
  const autoV = content.arcs.flatMap(a => a.versions).filter(v => v.auto).map(v => v.v);
  if (autoV.length) list.push(['Story summaries for versions', autoV]);
  const noBuild = d.chars.filter(c => !c.same && !c.build).map(c => c.name);
  if (noBuild.length) list.push(['Builds for', noBuild]);
  if (tiers && tiers.unrated.length) list.push(['Tier placements for', tiers.unrated.map(i => d.chars.find(c => c.id === i).name)]);
  if (tiers && verKey(tiers.reviewed) < verKey(cur)) list.push(['Tier list review (last reviewed for ' + tiers.reviewed + ')', [cur]]);
  const autoLore = d.chars.filter(c => c.auto).map(c => c.name);
  if (autoLore.length) list.push(['Profiles (lore) for', autoLore]);
  const noSig = d.chars.filter(c => !c.same && c.rarity === 5 && !c.sig && verKey(c.ver) >= verKey(cur)).map(c => c.name);
  if (noSig.length) list.push(['Signature weapon for', noSig]);
  CHECK[game] = list;
  for (const c of d.chars) { for (const k of Object.keys(c)) if (c[k] === undefined || c[k] === '') delete c[k]; }
  const data = { meta, arcs: content.arcs, chars: d.chars, lines: d.lines, bonds, items: d.items, bosses: d.bosses, outfits: d.outfits, weapons, sets, setWord: d.setWord, tiers, now, history, teams, theater, elements: d.elements, regions: d.regions, labels: d.labels };

  // only touch the file when something other than timestamps changed
  const strip = o => JSON.stringify(o, (k, v) => (k === 'updated' || k === 'fetched' ? undefined : v));
  const file = path.join(OUT, 'data', game + '.js');
  if (prev && strip(prev) === strip(data)) { log(game, 'no changes'); return prev; }
  fs.writeFileSync(file, 'window.LORE_DATA = ' + JSON.stringify(data) + ';\n');
  log(game, 'wrote', path.relative(ROOT, file), (fs.statSync(file).size / 1024).toFixed(0) + ' KB');
  return data;
}

const FACES = {
  wuwa: ['jinhsi', 'shorekeeper', 'cartethyia', 'camellya', 'changli', 'phrolova', 'aemeath', 'rover', 'jiyan', 'carlotta', 'lynae', 'qingxiao', 'zani', 'yinlin', 'iuno', 'lily'],
  genshin: ['furina', 'zhongli', 'raiden_shogun', 'nahida', 'venti', 'mavuika', 'hu_tao', 'columbina', 'arlecchino', 'kaedehara_kazuha', 'neuvillette', 'xiao', 'ganyu', 'klee', 'varka', 'lumine'],
};
const CHECK = {};
const games = process.argv.slice(2).filter(a => !a.startsWith('-'));
const todo = games.length ? games : ['wuwa', 'genshin'];
// what the gateway page shows live for each world: the version, its character banners and splash art
function gateInfo(d) {
  const N = d.now; if (!N) return {};
  const five = id => d.chars.find(c => c.id === id && c.rarity === 5);
  const banners = (N.banners || []).filter(b => b.kind !== 'weapon' && b.chars?.some(five))
    .map(b => ({ name: b.name, kind: b.kind, start: b.start, end: b.end, chars: b.chars.filter(five) }));
  const art = [...new Set(banners.flatMap(b => b.chars))].filter(id => five(id)?.art);
  const T = d.theater?.current;
  return {
    now: { v: N.v, name: N.name || '', start: N.start, end: N.end, next: N.upcoming || null, banners },
    art, names: Object.fromEntries([...new Set(banners.flatMap(b => b.chars))].map(id => [id, five(id).name])),
    theater: T ? { season: T.season, key: T.key, elements: T.elements, end: T.end } : null,
  };
}
const summary = readJSON(path.join(OUT, 'data', 'summary.json'), {});
let failed = 0;
for (const g of todo) {
  try {
    const d = await run(g);
    summary[g] = {
      title: d.meta.title, world: d.meta.world, current: d.meta.current, name: d.now?.name || '',
      chars: d.chars.length, lines: d.lines.length, versions: d.arcs.reduce((a, x) => a + x.versions.length, 0),
      faces: FACES[g].filter(i => d.chars.some(c => c.id === i)),
      ...gateInfo(d),
    };
  } catch (e) { failed++; console.error('[update] FAILED', g, e); }
}
fs.writeFileSync(path.join(OUT, 'data', 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
fs.writeFileSync(path.join(OUT, 'data', 'summary.js'), 'window.LORE_SUMMARY = ' + JSON.stringify(summary) + ';\n');

// checklist for the GitHub issue that the daily workflow keeps up to date
const NAMES = { wuwa: 'Wuthering Waves', genshin: 'Genshin Impact' };
let md = '';
for (const [g, list] of Object.entries(CHECK)) {
  if (!list.length) continue;
  md += `### ${NAMES[g]}\n\n`;
  for (const [what, items] of list) md += `- [ ] **${what}:** ${items.join(', ')}\n`;
  md += '\n';
}
fs.mkdirSync(path.join(ROOT, '.cache'), { recursive: true });
fs.writeFileSync(path.join(ROOT, '.cache', 'checklist.md'), md ? 'The daily update found things that only a person can write. Each file to edit is listed in the README under "How the site updates by itself".\n\n' + md : '');
log(md ? 'checklist written to .cache/checklist.md' : 'checklist: nothing to write');
process.exit(failed === todo.length ? 1 : 0);
