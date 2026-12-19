const { EmbedBuilder } = require('discord.js');

const TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const TIER_ZH = {
  IRON: '鐵牌', BRONZE: '銅牌', SILVER: '銀牌', GOLD: '金牌', PLATINUM: '白金', EMERALD: '翡翠',
  DIAMOND: '鑽石', MASTER: '大師', GRANDMASTER: '宗師', CHALLENGER: '菁英',
};
const DIV = { IV: 0, III: 1, II: 2, I: 3 };
const ROLE_ZH = { TOP: '上路', JUNGLE: '打野', MIDDLE: '中路', BOTTOM: '下路', UTILITY: '輔助', '': '未知' };
const QUEUE_ZH = { 420: '單雙排', 440: '彈性排位', 400: '一般選角', 430: '一般盲選', 450: '隨機單中', 490: '快速對戰', 0: '自訂', 1700: '競技場', 900: 'URF' };
const COLORS = { main: 0x2b8cff, good: 0x2ecc71, bad: 0xe74c3c, warn: 0xf1c40f, fun: 0xff66cc };

// 段位分數：鐵牌 IV = 1.0，每升一小段 +0.25，大師以上依 LP 加分；用於分隊和勝率估計（範圍約 1～10+）
function tierScore(tier, rank, lp = 0) {
  const t = TIERS.indexOf(tier);
  if (t < 0) return null;
  if (t >= 7) return 8 + (t - 7) * 0.5 + Math.min(lp, 1500) / 1000;
  return 1 + t + (DIV[rank] ?? 0) * 0.25;
}

function rankText(entry) {
  if (!entry) return '未定級';
  const t = TIER_ZH[entry.tier] || entry.tier;
  const high = ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(entry.tier);
  return `${t}${high ? '' : ' ' + entry.rank} ${entry.leaguePoints} LP`;
}

function soloEntry(entries) {
  return entries?.find((e) => e.queueType === 'RANKED_SOLO_5x5') || null;
}
function flexEntry(entries) {
  return entries?.find((e) => e.queueType === 'RANKED_FLEX_SR') || null;
}

const pct = (x) => `${Math.round(x * 100)}%`;
const winrate = (w, l) => (w + l > 0 ? w / (w + l) : 0);
const kda = (k, d, a) => ((k + a) / Math.max(1, d)).toFixed(2);

function embed(title, color = COLORS.main) {
  return new EmbedBuilder().setTitle(title).setColor(color).setTimestamp();
}

function sparkline(values) {
  const bars = '▁▂▃▄▅▆▇█';
  if (!values.length) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  return values.map((v) => bars[max === min ? 3 : Math.round(((v - min) / (max - min)) * 7)]).join('');
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 依字串產生穩定的亂數（每日運勢用：同一人同一天結果相同）
function seededRandom(seedStr) {
  let h = 2166136261;
  for (const ch of seedStr) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function riotIdText(acc) {
  return acc ? `${acc.gameName}#${acc.tagLine}` : '未知玩家';
}

// 只回覆給本人看的錯誤訊息
async function replyError(interaction, text) {
  const payload = { content: `⚠️ ${text}`, ephemeral: true };
  try {
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
    else await interaction.reply(payload);
  } catch { /* 互動已過期 */ }
}

function isAdmin(member) {
  return member?.permissions?.has('ManageGuild');
}

function dayKey(d = new Date(), tz = 'Asia/Taipei') {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

// "30m" "2h" "1d" "90" → 毫秒；純數字視為分鐘
function parseDuration(s) {
  const m = String(s).trim().match(/^(\d+(?:\.\d+)?)\s*(s|秒|m|分|分鐘|h|小時|d|天)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  const u = (m[2] || 'm').toLowerCase();
  const mult = { s: 1e3, 秒: 1e3, m: 60e3, 分: 60e3, 分鐘: 60e3, h: 3600e3, 小時: 3600e3, d: 86400e3, 天: 86400e3 }[u];
  return n * mult;
}

// "21:00"、"今晚 21:00"、"明天 20:30"、"2026-12-25 20:00" → timestamp（台北時間）
function parseWhen(text, tzOffsetHours = 8) {
  const s = String(text).trim();
  const now = new Date();
  const local = new Date(now.getTime() + tzOffsetHours * 3600e3);
  let y = local.getUTCFullYear(), mo = local.getUTCMonth(), d = local.getUTCDate();
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) { y = +m[1]; mo = +m[2] - 1; d = +m[3]; }
  else if (/明天|明晚/.test(s)) d += 1;
  else if (/後天/.test(s)) d += 2;
  const t = s.match(/(\d{1,2})[:：](\d{2})/);
  if (!t) {
    const dur = parseDuration(s.replace(/後$/, ''));
    return dur ? Date.now() + dur : null;
  }
  let hh = +t[1];
  if (/晚|下午/.test(s) && hh < 12) hh += 12;
  const ts = Date.UTC(y, mo, d, hh - tzOffsetHours, +t[2]);
  return ts < Date.now() - 60e3 && !m && !/明|後天/.test(s) ? ts + 86400e3 : ts;
}

module.exports = {
  TIERS, TIER_ZH, ROLE_ZH, QUEUE_ZH, COLORS, tierScore, rankText, soloEntry, flexEntry, pct, winrate, kda, embed,
  sparkline, pick, shuffle, seededRandom, riotIdText, replyError, isAdmin, dayKey, parseDuration, parseWhen, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};
