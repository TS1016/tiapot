// 讀取 .env 設定。所有金鑰都放在 .env，不寫在程式碼裡（Riot 政策要求）。
require('dotenv').config();

function parseRate(str) {
  // 格式 "20:1,100:120" = 每 1 秒 20 次、每 120 秒 100 次
  return (str || '20:1,100:120').split(',').map((p) => {
    const [count, sec] = p.split(':').map(Number);
    return { count, ms: sec * 1000 };
  });
}

const config = {
  discordToken: process.env.DISCORD_TOKEN,
  clientId: process.env.DISCORD_CLIENT_ID,
  guildId: process.env.DISCORD_GUILD_ID || null, // 有填就只註冊到這個伺服器（指令即時生效）
  riotKey: process.env.RIOT_API_KEY,
  riotRate: parseRate(process.env.RIOT_RATE_LIMIT),
  platform: (process.env.RIOT_PLATFORM || 'tw2').toLowerCase(), // 台港澳 = tw2
  region: (process.env.RIOT_REGION || 'sea').toLowerCase(), // Match-V5 用 sea
  accountRegion: (process.env.RIOT_ACCOUNT_REGION || 'asia').toLowerCase(),
  defaultTag: process.env.DEFAULT_TAG || 'TW2',
  ddragonLang: process.env.DDRAGON_LANG || 'zh_TW',
  dbPath: process.env.DB_PATH || './data/tiapot.db',
  lavalink: {
    url: process.env.LAVALINK_URL || 'localhost:2333',
    auth: process.env.LAVALINK_PASSWORD || 'youshallnotpass',
    secure: process.env.LAVALINK_SECURE === 'true',
  },
  searchPrefix: process.env.MUSIC_SEARCH_PREFIX || 'scsearch', // 預設 SoundCloud 搜尋
  airhornFile: process.env.AIRHORN_FILE || '/sounds/airhorn.wav', // Lavalink 讀得到的路徑
  ttsUrlTemplate: process.env.TTS_URL_TEMPLATE || '', // 例：https://你的tts服務/speak?text={text}，空白 = 關閉語音播報
  pollSeconds: Number(process.env.LIVE_POLL_SECONDS || 60),
  timezone: process.env.TZ || 'Asia/Taipei',
};

module.exports = config;
