// 播歌：透過 Lavalink 串流。bot 只負責下指令，音訊由 Lavalink 處理。
const { Shoukaku, Connectors, Constants } = require('shoukaku');
const config = require('./config');
const activities = require('./activities');

let shoukaku = null;
let client = null;
const queues = new Map(); // guildId -> state

function init(discordClient) {
  client = discordClient;
  shoukaku = new Shoukaku(new Connectors.DiscordJS(discordClient), [
    { name: 'main', url: config.lavalink.url, auth: config.lavalink.auth, secure: config.lavalink.secure },
  ], { resume: false, reconnectTries: 100, reconnectInterval: 10, restTimeout: 20, moveOnDisconnect: false });
  shoukaku.on('error', (name, err) => console.error(`[lavalink ${name}]`, err?.message || err));
  shoukaku.on('ready', (name) => console.log(`[lavalink ${name}] 已連線`));
  return shoukaku;
}

const ready = () => !!shoukaku && [...shoukaku.nodes.values()].some((n) => n.state === Constants.State.CONNECTED);

function state(guildId) {
  return queues.get(guildId);
}

async function ensurePlayer(guild, voiceChannelId, textChannelId) {
  let q = queues.get(guild.id);
  if (q?.player && q.voiceChannelId === voiceChannelId) return q;
  if (q?.player && q.voiceChannelId !== voiceChannelId) {
    if (q.current) throw new Error('我正在別的語音頻道播歌，請到那個頻道或先 /stop music。');
    await leave(guild.id);
  }
  if (!shoukaku) throw new Error('音樂伺服器未啟動');
  const player = await shoukaku.joinVoiceChannel({ guildId: guild.id, channelId: voiceChannelId, shardId: guild.shardId ?? 0, deaf: true });
  q = { player, guildId: guild.id, voiceChannelId, textChannelId, tracks: [], current: null, loop: 'off', volume: 80, votes: new Set(), idleTimer: null, sfx: false };
  queues.set(guild.id, q);
  await player.setGlobalVolume(q.volume);
  player.on('end', (e) => { if (e.reason !== 'replaced') next(guild.id).catch(console.error); });
  player.on('stuck', () => next(guild.id, true).catch(console.error));
  player.on('exception', (e) => {
    announce(q, `⚠️ 這首播不了：${e.exception?.message || '未知錯誤'}，跳下一首。`);
    next(guild.id, true).catch(console.error);
  });
  player.on('closed', () => leave(guild.id).catch(() => {}));
  return q;
}

function announce(q, text) {
  const ch = client?.channels.cache.get(q.textChannelId);
  ch?.send(text).catch(() => {});
}

async function resolve(query) {
  const node = shoukaku.getIdealNode();
  if (!node) throw new Error('音樂伺服器（Lavalink）未連線，請檢查它有沒有在跑。');
  const isUrl = /^https?:\/\//i.test(query) || query.startsWith('/');
  const res = await node.rest.resolve(isUrl ? query : `${config.searchPrefix}:${query}`);
  if (!res) return { tracks: [] };
  switch (res.loadType) {
    case 'track': return { tracks: [res.data] };
    case 'playlist': return { tracks: res.data.tracks, playlistName: res.data.info.name };
    case 'search': return { tracks: res.data.slice(0, 1) };
    case 'error': throw new Error(`找不到：${res.data?.message || '載入失敗'}`);
    default: return { tracks: [] };
  }
}

function registerActivity(guildId, ownerId) {
  if (activities.get(guildId, 'music')) return;
  activities.register(guildId, {
    id: 'music', type: 'music', label: '播歌', ownerId, channelId: queues.get(guildId)?.textChannelId,
    stop: async () => leave(guildId),
  });
}

async function add(guild, voiceChannelId, textChannelId, query, userId) {
  const q = await ensurePlayer(guild, voiceChannelId, textChannelId);
  q.textChannelId = textChannelId;
  if (q.sfx) throw new Error('音效播放中，等一下再點歌。');
  const { tracks, playlistName } = await resolve(query);
  if (!tracks.length) throw new Error('找不到這首歌。');
  for (const t of tracks) q.tracks.push({ ...t, requester: userId });
  clearTimeout(q.idleTimer);
  registerActivity(guild.id, userId);
  if (!q.current) await next(guild.id);
  return { added: tracks, playlistName, position: q.tracks.length };
}

async function next(guildId, skipLoop = false) {
  const q = queues.get(guildId);
  if (!q) return;
  if (q.sfx) {
    q.sfx = false;
    if (!q.tracks.length && !q.current) return scheduleIdle(q);
  }
  if (q.current && !skipLoop) {
    if (q.loop === 'track') q.tracks.unshift(q.current);
    else if (q.loop === 'queue') q.tracks.push(q.current);
  }
  q.votes.clear();
  const t = q.tracks.shift();
  q.current = t || null;
  if (!t) {
    announce(q, '🎵 歌單播完了。');
    return scheduleIdle(q);
  }
  await q.player.playTrack({ track: { encoded: t.encoded } });
}

function scheduleIdle(q) {
  clearTimeout(q.idleTimer);
  q.idleTimer = setTimeout(() => leave(q.guildId).catch(() => {}), 3 * 60e3);
}

async function leave(guildId) {
  const q = queues.get(guildId);
  queues.delete(guildId);
  activities.unregister(guildId, 'music');
  if (q) clearTimeout(q.idleTimer);
  if (shoukaku) await shoukaku.leaveVoiceChannel(guildId).catch(() => {});
}

async function skip(guildId) {
  const q = queues.get(guildId);
  if (!q?.current) return false;
  await q.player.stopTrack(); // 觸發 end → next
  return true;
}

// 播一段音效或語音（喇叭突襲、語音播報）。播歌中不打斷。
async function playUrl(guild, voiceChannelId, url) {
  const existing = queues.get(guild.id);
  if (existing?.current) return false;
  const q = await ensurePlayer(guild, voiceChannelId, existing?.textChannelId);
  const { tracks } = await resolve(url);
  if (!tracks.length) throw new Error('音效檔讀不到');
  clearTimeout(q.idleTimer);
  q.sfx = true;
  await q.player.playTrack({ track: { encoded: tracks[0].encoded } });
  return true;
}

function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// 語音頻道只剩 bot 時，3 分鐘後離開
function checkEmpty(guild) {
  const q = queues.get(guild.id);
  if (!q) return;
  const ch = guild.channels.cache.get(q.voiceChannelId);
  const humans = ch?.members?.filter((m) => !m.user.bot).size || 0;
  if (humans === 0) scheduleIdle(q);
  else if (q.current) clearTimeout(q.idleTimer);
}

module.exports = { init, ready, state, add, next, skip, leave, playUrl, resolve, fmtTime, checkEmpty, queues };
