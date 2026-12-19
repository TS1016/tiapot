// tiapot 主程式
const { Client, GatewayIntentBits, Partials, Events, ActivityType } = require('discord.js');
const config = require('./config');
const store = require('./db');
const dd = require('./ddragon');
const music = require('./music');
const jobs = require('./jobs');
const { modules, commands, byName } = require('./modules');
const { replyError } = require('./util');

if (!config.discordToken) {
  console.error('缺少 DISCORD_TOKEN，請複製 .env.example 成 .env 並填好。');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // 需在開發者後台開啟 Server Members Intent
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // 需開啟 Message Content Intent（鸚鵡、猜英雄、自動回應、等級）
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.GuildMember],
});

music.init(client);

client.once(Events.ClientReady, async (c) => {
  console.log(`✅ tiapot 已上線：${c.user.tag}，在 ${c.guilds.cache.size} 個伺服器`);
  c.user.setActivity('/help 看說明', { type: ActivityType.Playing });
  await dd.load().catch((e) => console.error('Data Dragon 載入失敗：', e.message));
  jobs.start(client);
});

function friendly(e) {
  if (e?.status === 401 || e?.status === 403) return 'Riot API 金鑰失效了，請管理員更新 .env 裡的 RIOT_API_KEY。';
  if (e?.status === 429) return 'Riot API 太忙了，等一下再試。';
  if (e?.code === 50013) return 'bot 權限不足，請管理員檢查 bot 的身分組權限。';
  return `出了點問題：${e?.message || e}`;
}

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isAutocomplete()) {
      const c = commands.get(i.commandName);
      return await c?.autocomplete?.(i);
    }
    if (i.isChatInputCommand() || i.isContextMenuCommand()) {
      if (!i.guild) return i.reply({ content: 'tiapot 只能在伺服器裡使用。', ephemeral: true });
      const c = commands.get(i.commandName);
      if (!c) return;
      return await c.execute(i);
    }
    if (i.isMessageComponent() || i.isModalSubmit()) {
      const [prefix, ...args] = i.customId.split(':');
      const m = byName.get(prefix);
      if (!m) return;
      if (i.isModalSubmit()) return await m.onModal?.(i, args);
      return await m.onComponent?.(i, args);
    }
  } catch (e) {
    console.error(`[interaction ${i.commandName || i.customId}]`, e);
    if (!i.isAutocomplete()) await replyError(i, friendly(e));
  }
});

client.on(Events.MessageCreate, async (message) => {
  for (const m of modules) {
    if (m.onMessage) await m.onMessage(message).catch((e) => console.error('[message]', m.name, e.message));
  }
});

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  for (const m of modules) {
    if (m.onVoiceState) await m.onVoiceState(oldState, newState).catch((e) => console.error('[voice]', m.name, e.message));
  }
  music.checkEmpty(newState.guild);
});

client.on(Events.Error, (e) => console.error('[discord]', e.message));
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));

function shutdown() {
  console.log('tiapot 關閉中…');
  client.destroy();
  store.db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(config.discordToken);
