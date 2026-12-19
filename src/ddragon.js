// Riot Data Dragon：官方英雄名稱、標籤、圖示、物品資料（免金鑰）
const config = require('./config');

const BASE = 'https://ddragon.leagueoflegends.com';
const state = { version: null, champs: new Map(), byName: new Map(), items: new Map(), loadedAt: 0 };

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Data Dragon ${res.status}`);
  return res.json();
}

async function load(force = false) {
  if (!force && state.version && Date.now() - state.loadedAt < 6 * 3600e3) return state;
  const versions = await getJson(`${BASE}/api/versions.json`);
  const v = versions[0];
  const lang = config.ddragonLang;
  const [champs, items] = await Promise.all([
    getJson(`${BASE}/cdn/${v}/data/${lang}/champion.json`),
    getJson(`${BASE}/cdn/${v}/data/${lang}/item.json`),
  ]);
  state.champs.clear();
  state.byName.clear();
  for (const c of Object.values(champs.data)) {
    const champ = { id: Number(c.key), key: c.id, name: c.name, title: c.title, tags: c.tags, info: c.info, blurb: c.blurb };
    state.champs.set(champ.id, champ);
    state.byName.set(c.name.toLowerCase(), champ);
    state.byName.set(c.id.toLowerCase(), champ);
  }
  state.items.clear();
  for (const [id, it] of Object.entries(items.data)) {
    state.items.set(Number(id), { id: Number(id), name: it.name, gold: it.gold?.total || 0, purchasable: it.gold?.purchasable, maps: it.maps });
  }
  state.version = v;
  state.loadedAt = Date.now();
  return state;
}

module.exports = {
  load,
  state,
  version: () => state.version,
  champ: (id) => state.champs.get(Number(id)) || { id, key: 'Unknown', name: `英雄#${id}`, title: '', tags: [], info: { attack: 5, magic: 5, defense: 5 } },
  champName: (id) => state.champs.get(Number(id))?.name || `英雄#${id}`,
  findChamp(text) {
    const t = String(text || '').trim().toLowerCase();
    if (!t) return null;
    if (state.byName.has(t)) return state.byName.get(t);
    return [...state.champs.values()].find((c) => c.name.toLowerCase().includes(t) || c.key.toLowerCase().includes(t)) || null;
  },
  allChamps: () => [...state.champs.values()],
  item: (id) => state.items.get(Number(id)),
  allItems: () => [...state.items.values()],
  champIcon: (id) => `${BASE}/cdn/${state.version}/img/champion/${state.champs.get(Number(id))?.key || 'Aatrox'}.png`,
  splash: (id, skin = 0) => `${BASE}/cdn/img/champion/splash/${state.champs.get(Number(id))?.key || 'Aatrox'}_${skin}.jpg`,
  profileIcon: (iconId) => `${BASE}/cdn/${state.version}/img/profileicon/${iconId}.png`,
};
