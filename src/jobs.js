// 背景排程：開局偵測、賽後戰報、每週/每月報告、生日、提醒、暱稱還原、版本更新、健康檢查
const cron = require('node-cron');
const config = require('./config');
const store = require('./db');
const riot = require('./riot');
const dd = require('./ddragon');
const music = require('./music');
const stats = require('./lol/stats');
const live = require('./lol/live');
const postgame = require('./lol/postgame');
const { embed, COLORS, pct, kda, soloEntry, rankText, dayKey, pick, sparkline } = require('./util');

let client;
const tracked = new Map(); // puuid -> { gameId, guildId }
const posted = new Set(); // `${guildId}_${gameId}`
const pendingPost = new Map(); // `${guildId}_${gameId}` -> timer

async function guildLinks(guild) {
  const links = store.all('SELECT * FROM links');
  if (!links.length) return [];
  const members = await guild.members.fetch({ user: links.map((l) => l.user_id) }).catch(() => null);
  return links.filter((l) => members?.has(l.user_id) || guild.members.cache.has(l.user_id));
}

function reportChannel(guild) {
  const s = store.settings(guild.id);
  return s.report_channel ? guild.channels.cache.get(s.report_channel) : null;
}

// ---- 開局偵測 ----
let polling = false;
async function pollLive() {
  if (polling) return;
  polling = true;
  try {
    for (const l of store.all('SELECT * FROM links WHERE autolive = 1')) {
      const guild = client.guilds.cache.get(l.autolive_guild);
      if (!guild) continue;
      const g = await riot.activeGame(l.puuid).catch(() => undefined);
      if (g === undefined) continue; // 錯誤，下次再試
      const prev = tracked.get(l.puuid);
      if (g && g.participants?.length === 10 && g.gameQueueConfigId !== 0) {
        if (prev?.gameId === g.gameId) continue;
        tracked.set(l.puuid, { gameId: g.gameId, guildId: guild.id });
        const key = `${guild.id}_${g.gameId}`;
        if (posted.has(key)) continue;
        posted.add(key);
        const ch = reportChannel(guild);
        if (!ch) continue;
        announceGame(guild, ch, g, l).catch((e) => console.error('[autolive]', e.message));
      } else if (!g && prev) {
        tracked.delete(l.puuid);
        schedulePostgame(prev.guildId, prev.gameId);
      }
    }
  } finally {
    polling = false;
  }
}

async function announceGame(guild, ch, g, l) {
  const r = await live.analyze(g, { guildId: guild.id, focusPuuid: l.puuid });
  const key = `${guild.id}_${g.gameId}`;
  const msg = await ch.send({ content: `🎮 <@${l.user_id}> 開打了！`, embeds: live.buildEmbeds(r), components: [live.predictionRow(key)] });
  live.openPrediction(guild.id, key, msg);
  live.startTimeline(ch, guild.id, g.gameId, g.gameStartTime, r.timeline, l.user_id);
  if (l.autolive_voice) {
    const member = await guild.members.fetch(l.user_id).catch(() => null);
    if (member?.voice?.channelId) await live.speak(guild, member.voice.channelId, r);
  }
}

function schedulePostgame(guildId, gameId, attempt = 0) {
  const key = `${guildId}_${gameId}`;
  if (pendingPost.has(key) && attempt === 0) return;
  pendingPost.set(key, setTimeout(async () => {
    try {
      const guild = client.guilds.cache.get(guildId);
      const ch = guild && reportChannel(guild);
      if (!ch) return pendingPost.delete(key);
      const m = await riot.match(`${config.platform.toUpperCase()}_${gameId}`).catch(() => null);
      if (!m) {
        if (attempt < 8) return schedulePostgame(guildId, gameId, attempt + 1);
        return pendingPost.delete(key);
      }
      pendingPost.delete(key);
      const puuids = new Set(m.info.participants.map((p) => p.puuid));
      const members = (await guildLinks(guild)).filter((l) => puuids.has(l.puuid)).map((l) => ({ userId: l.user_id, puuid: l.puuid }));
      if (!members.length) return;
      const { winTeam } = await postgame.process(client, guild, m, members, ch);
      const right = live.resolvePrediction(key, winTeam);
      if (right.length) await ch.send(`🔮 預測正確：${right.map((u) => `<@${u}>`).join(' ')}（/predict 看神算排行）`);
      setTimeout(() => posted.delete(key), 6 * 3600e3);
    } catch (e) {
      console.error('[postgame]', e.message);
      pendingPost.delete(key);
    }
  }, attempt === 0 ? 90e3 : 60e3));
}

// ---- 每 30 分鐘同步綁定成員的比賽（給週報、成就、/nemesis 等用）----
async function syncAll() {
  for (const l of store.all('SELECT * FROM links')) {
    await stats.syncMatches(l.puuid, 5).catch(() => {});
  }
}

// ---- 每日記錄段位（/lpgraph 用）----
async function snapshotRanks() {
  for (const l of store.all('SELECT * FROM links')) {
    const solo = soloEntry(await riot.leagueByPuuid(l.puuid, 0).catch(() => null));
    if (solo) store.run('INSERT INTO lp_history (puuid, ts, tier, rank, lp) VALUES (?,?,?,?,?)', l.puuid, Date.now(), solo.tier, solo.rank, solo.leaguePoints);
  }
}

// ---- 每週報告（週一 10:00）＋ 本週菜雞頭銜 ----
async function weekly() {
  const since = Date.now() - 7 * 86400e3;
  for (const guild of client.guilds.cache.values()) {
    const ch = reportChannel(guild);
    if (!ch) continue;
    const links = await guildLinks(guild);
    const rowsBy = links.map((l) => ({ l, rows: stats.rows(l.puuid, 500, { sinceTs: since }) })).filter((x) => x.rows.length);
    if (!rowsBy.length) continue;
    const lines = rowsBy.sort((a, b) => b.rows.length - a.rows.length).map(({ l, rows }) => {
      const s = stats.summarize(rows);
      const top = s.champs[0] ? dd.champName(s.champs[0].champ_id) : '—';
      return `<@${l.user_id}> ${s.games} 場 · 勝率 ${pct(s.winrate)} · KDA ${kda(s.k, s.d, s.a)} · 最常用 ${top}`;
    });
    const deaths = rowsBy.map(({ l, rows }) => ({ l, d: rows.reduce((t, r) => t + r.deaths, 0), avg: rows.reduce((t, r) => t + r.deaths, 0) / rows.length, n: rows.length }));
    const worst = deaths.filter((x) => x.n >= 5).sort((a, b) => b.avg - a.avg)[0];
    const e = embed('📅 每週報告', COLORS.main).setDescription(lines.join('\n').slice(0, 4000));
    if (worst) e.addFields({ name: '🐔 本週最坑', value: `<@${worst.l.user_id}>：平均每場死 ${worst.avg.toFixed(1)} 次` });
    const goals = store.all('SELECT * FROM goals WHERE guild_id = ? AND achieved = 0', guild.id);
    if (goals.length) e.addFields({ name: '🎯 目標進度', value: goals.map((g) => `<@${g.user_id}> → ${g.tier}`).join('\n').slice(0, 1024) });
    await ch.send({ embeds: [e] }).catch(() => {});
    await chickenCrown(guild, ch, deaths).catch(() => {});
  }
}

async function chickenCrown(guild, ch, deaths) {
  const s = store.settings(guild.id);
  if (!s.pranks_enabled) return;
  const cand = deaths.filter((x) => store.optedIn(guild.id, x.l.user_id)).sort((a, b) => b.d - a.d)[0];
  let role = s.chicken_role && guild.roles.cache.get(s.chicken_role);
  if (!role) {
    role = await guild.roles.create({ name: '本週菜雞', color: 0xf1c40f, reason: 'tiapot 菜雞頭銜' }).catch(() => null);
    if (!role) return;
    store.setSetting(guild.id, 'chicken_role', role.id);
  }
  for (const m of role.members.values()) await m.roles.remove(role).catch(() => {});
  if (!cand) return;
  const member = await guild.members.fetch(cand.l.user_id).catch(() => null);
  if (member) {
    await member.roles.add(role).catch(() => {});
    await ch.send(`👑 本週菜雞頭銜頒給 <@${cand.l.user_id}>（本週共陣亡 ${cand.d} 次），頭銜保留一週！`).catch(() => {});
  }
}

// ---- 每月頒獎（每月 1 日 10:00）----
async function monthly() {
  const now = new Date();
  const since = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1) - 8 * 3600e3;
  const until = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 8 * 3600e3;
  for (const guild of client.guilds.cache.values()) {
    const ch = reportChannel(guild);
    if (!ch) continue;
    const links = await guildLinks(guild);
    const data = links.map((l) => ({ l, rows: store.all('SELECT * FROM user_matches WHERE puuid = ? AND ts >= ? AND ts < ?', l.puuid, since, until) })).filter((x) => x.rows.length >= 10);
    if (!data.length) continue;
    const sum = data.map(({ l, rows }) => ({ l, s: stats.summarize(rows) }));
    const mvp = [...sum].sort((a, b) => (b.s.k + b.s.a) / Math.max(1, b.s.d) - (a.s.k + a.s.a) / Math.max(1, a.s.d))[0];
    const dead = [...sum].sort((a, b) => b.s.d - a.s.d)[0];
    const loyal = [...sum].sort((a, b) => b.s.champs[0].games / b.s.games - a.s.champs[0].games / a.s.games)[0];
    const grind = [...sum].sort((a, b) => b.s.games - a.s.games)[0];
    const duo = bestDuo(links, since, until);
    const e = embed('🏆 每月頒獎典禮', COLORS.fun).addFields(
      { name: '本月 MVP（KDA 最高）', value: `<@${mvp.l.user_id}> KDA ${kda(mvp.s.k, mvp.s.d, mvp.s.a)}` },
      { name: '最強雙排', value: duo ? `<@${duo.a}> + <@${duo.b}>：${duo.n} 場勝率 ${pct(duo.wr)}` : '樣本不足' },
      { name: '最多陣亡', value: `<@${dead.l.user_id}> 平均 ${dead.s.d.toFixed(1)} 次` },
      { name: '專一獎', value: `<@${loyal.l.user_id}>：${pct(loyal.s.champs[0].games / loyal.s.games)} 的場次都玩 ${dd.champName(loyal.s.champs[0].champ_id)}` },
      { name: '肝帝獎', value: `<@${grind.l.user_id}> ${grind.s.games} 場` },
    );
    await ch.send({ embeds: [e] }).catch(() => {});
  }
}

function bestDuo(links, since, until) {
  let best = null;
  for (let i = 0; i < links.length; i++) {
    for (let j = i + 1; j < links.length; j++) {
      const r = store.get(`SELECT COUNT(*) n, SUM(a.win) w FROM user_matches a JOIN user_matches b ON a.match_id = b.match_id AND a.team_id = b.team_id
        WHERE a.puuid = ? AND b.puuid = ? AND a.ts >= ? AND a.ts < ?`, links[i].puuid, links[j].puuid, since, until ?? Date.now() + 1);
      if (r.n >= 5 && (!best || r.w / r.n > best.wr)) best = { a: links[i].user_id, b: links[j].user_id, n: r.n, wr: r.w / r.n };
    }
  }
  return best;
}

// ---- 每分鐘：提醒、開黑排程、暱稱還原 ----
async function minutely() {
  const now = Date.now();
  for (const r of store.all('SELECT * FROM reminders WHERE done = 0 AND due <= ?', now)) {
    store.run('UPDATE reminders SET done = 1 WHERE id = ?', r.id);
    const ch = client.channels.cache.get(r.channel_id);
    if (ch) await ch.send(`⏰ <@${r.user_id}> 提醒你：${r.text}`).catch(() => {});
    else await client.users.send(r.user_id, `⏰ 提醒你：${r.text}`).catch(() => {});
  }
  for (const s of store.all('SELECT * FROM schedules WHERE reminded = 0 AND due <= ?', now + 5 * 60e3)) {
    store.run('UPDATE schedules SET reminded = 1 WHERE id = ?', s.id);
    const ch = client.channels.cache.get(s.channel_id);
    const yes = store.all("SELECT user_id FROM schedule_rsvp WHERE schedule_id = ? AND status IN ('yes', 'late')", s.id);
    if (ch) await ch.send(`📣 開黑「${s.title}」5 分鐘後開始！${yes.map((y) => `<@${y.user_id}>`).join(' ')}`).catch(() => {});
  }
  for (const n of store.all('SELECT * FROM nick_restore WHERE expires <= ?', now)) {
    store.run('DELETE FROM nick_restore WHERE guild_id = ? AND user_id = ?', n.guild_id, n.user_id);
    const guild = client.guilds.cache.get(n.guild_id);
    const m = await guild?.members.fetch(n.user_id).catch(() => null);
    if (m) await m.setNickname(n.original || null, '暱稱輪盤到期').catch(() => {});
  }
}

// ---- 每日：生日、寵物飢餓 ----
async function daily() {
  const today = dayKey(new Date(), config.timezone).slice(5); // MM-DD
  for (const guild of client.guilds.cache.values()) {
    const s = store.settings(guild.id);
    const ch = reportChannel(guild) || guild.systemChannel;
    let role = s.birthday_role && guild.roles.cache.get(s.birthday_role);
    if (role) for (const m of role.members.values()) await m.roles.remove(role).catch(() => {});
    const bdays = store.all('SELECT * FROM birthdays WHERE guild_id = ? AND mmdd = ?', guild.id, today);
    if (bdays.length) {
      if (!role) {
        role = await guild.roles.create({ name: '壽星', color: 0xff66cc, reason: 'tiapot 生日' }).catch(() => null);
        if (role) store.setSetting(guild.id, 'birthday_role', role.id);
      }
      for (const b of bdays) {
        const m = await guild.members.fetch(b.user_id).catch(() => null);
        if (m && role) await m.roles.add(role).catch(() => {});
        store.addCoins(guild.id, b.user_id, 200);
      }
      if (ch) await ch.send(`🎂 今天是 ${bdays.map((b) => `<@${b.user_id}>`).join('、')} 的生日！生日快樂！（送你 200 金幣）`).catch(() => {});
    }
    const pet = store.get('SELECT * FROM pet WHERE guild_id = ?', guild.id);
    if (pet) {
      const hunger = Math.min(100, pet.hunger + 10);
      store.run('UPDATE pet SET hunger = ?, sick = CASE WHEN ? >= 100 THEN 1 ELSE sick END WHERE guild_id = ?', hunger, hunger, guild.id);
    }
  }
}

// ---- 每日一圖（12:00）----
async function dailyImage() {
  await dd.load();
  for (const guild of client.guilds.cache.values()) {
    const s = store.settings(guild.id);
    const ch = reportChannel(guild);
    if (!ch || !s.daily_image) continue;
    const c = pick(dd.allChamps());
    const e = embed(`🖼️ 每日一圖：${c.name}・${c.title}`, COLORS.fun).setImage(dd.splash(c.id)).setFooter({ text: '圖片來源：Riot Games 官方 Data Dragon' });
    await ch.send({ embeds: [e] }).catch(() => {});
  }
}

// ---- 版本更新（每 6 小時檢查）----
async function patchCheck() {
  const old = store.meta('ddragon_version');
  await dd.load(true);
  const v = dd.version();
  if (!old) return store.meta('ddragon_version', v);
  if (old === v) return;
  store.meta('ddragon_version', v);
  for (const guild of client.guilds.cache.values()) {
    const ch = reportChannel(guild);
    if (!ch) continue;
    const links = await guildLinks(guild);
    const mains = new Map();
    for (const l of links) {
      const s = stats.summarize(stats.rows(l.puuid, 30));
      if (s?.champs[0]) mains.set(l.user_id, s.champs.slice(0, 2).map((c) => dd.champName(c.champ_id)).join('、'));
    }
    const lines = [...mains].map(([u, c]) => `<@${u}> 你常用的 ${c}，記得看看有沒有被改動`);
    await ch.send({
      embeds: [embed(`📰 新版本上線：${v}`, COLORS.main)
        .setDescription(`[查看官方版本更新說明](https://www.leagueoflegends.com/zh-tw/news/tags/patch-notes/)\n\n${lines.join('\n')}`.slice(0, 4000))],
    }).catch(() => {});
  }
}

// ---- 健康檢查（每 5 分鐘）：Riot 金鑰失效或 Lavalink 斷線時通知 ----
let lastWarn = 0;
async function health() {
  const problems = [];
  try {
    await riot.rotation();
  } catch (e) {
    if (e.status === 401 || e.status === 403 || e.status === 0) problems.push(`Riot API：${e.message}`);
  }
  if (!music.ready()) problems.push('音樂伺服器 Lavalink 未連線');
  if (!problems.length || Date.now() - lastWarn < 6 * 3600e3) return;
  lastWarn = Date.now();
  console.warn('[health]', problems.join('；'));
  for (const guild of client.guilds.cache.values()) {
    const ch = reportChannel(guild);
    if (ch) await ch.send(`🩺 tiapot 健康檢查發現問題：\n• ${problems.join('\n• ')}\n請管理員處理（說明見 README 的「常見問題」）。`).catch(() => {});
  }
}

function start(discordClient) {
  client = discordClient;
  const tz = { timezone: config.timezone };
  setInterval(() => pollLive().catch((e) => console.error('[poll]', e.message)), config.pollSeconds * 1000);
  cron.schedule('* * * * *', () => minutely().catch(console.error), tz);
  cron.schedule('*/30 * * * *', () => syncAll().catch(console.error), tz);
  cron.schedule('*/5 * * * *', () => health().catch(console.error), tz);
  cron.schedule('0 */6 * * *', () => patchCheck().catch(console.error), tz);
  cron.schedule('0 4 * * *', () => snapshotRanks().catch(console.error), tz);
  cron.schedule('5 0 * * *', () => daily().catch(console.error), tz);
  cron.schedule('0 12 * * *', () => dailyImage().catch(console.error), tz);
  cron.schedule('0 10 * * 1', () => weekly().catch(console.error), tz);
  cron.schedule('0 10 1 * *', () => monthly().catch(console.error), tz);
  patchCheck().catch(() => {});
}

module.exports = { start, guildLinks, bestDuo, weekly, monthly, sparkline };
