// 向 Discord 註冊斜線指令。第一次安裝、或指令有修改時執行：npm run deploy
const { REST, Routes } = require('discord.js');
const config = require('./config');
const { commands } = require('./modules');

(async () => {
  if (!config.discordToken || !config.clientId) {
    console.error('請先在 .env 填好 DISCORD_TOKEN 和 DISCORD_CLIENT_ID');
    process.exit(1);
  }
  const body = [...commands.values()].map((c) => c.data.toJSON());
  const rest = new REST().setToken(config.discordToken);
  const route = config.guildId
    ? Routes.applicationGuildCommands(config.clientId, config.guildId)
    : Routes.applicationCommands(config.clientId);
  const res = await rest.put(route, { body });
  console.log(`✅ 已註冊 ${res.length} 個指令到${config.guildId ? `伺服器 ${config.guildId}（立即生效）` : '全域（最多 1 小時內生效）'}`);
})().catch((e) => {
  console.error('註冊失敗：', e.message);
  process.exit(1);
});
