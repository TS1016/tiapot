// 即時對局：產生分析訊息、時間軸提醒、賽前預測按鈕
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const dd = require('../ddragon');
const store = require('../db');
const activities = require('../activities');
const { analyze, playerLine, queueName } = require('./analysis');
const { embed, COLORS, pct } = require('../util');
const music = require('../music');
const config = require('../config');

function clip(lines, max = 1020) {
  let out = '';
  for (const l of lines) {
    const next = out ? `${out}\n${l}` : l;
    if (next.length > max) return out + '\n…';
    out = next;
  }
  return out || '—';
}

function bar(p) {
  const n = Math.round(p * 20);
  return '🟦'.repeat(Math.round(n / 2)) + '🟥'.repeat(10 - Math.round(n / 2));
}

function buildEmbeds(r, title = '對局分析') {
  const g = r.game;
  const e1 = embed(`${title} · ${queueName(g.gameQueueConfigId)}`, COLORS.main)
    .setDescription(`${bar(r.blueWin)}\n**藍方 ${pct(r.blueWin)}** ／ **紅方 ${pct(1 - r.blueWin)}**（粗估，僅供參考）`)
    .addFields(
      { name: '🟦 藍方', value: clip(r.blue.map(playerLine)) },
      { name: '🟥 紅方', value: clip(r.red.map(playerLine)) },
    );
  const why = [];
  why.push(`個人實力：${r.playerDiff >= 0 ? '藍方' : '紅方'}較強（差 ${Math.abs(r.playerDiff).toFixed(2)} 分）`);
  why.push(`陣容：藍方魔傷 ${pct(r.bc.apShare)}、坦克 ${r.bc.tanks}；紅方魔傷 ${pct(r.rc.apShare)}、坦克 ${r.rc.tanks}`);
  if (r.laneDiff) why.push(`對線資料：${r.laneDiff > 0 ? '藍方' : '紅方'}對位較有利`);
  e1.addFields({ name: '勝率依據', value: why.join('\n') });

  const e2 = embed('戰術建議', COLORS.warn);
  if (r.threat) {
    const t = r.threat;
    const cs = t.champStats ? `本英雄 ${t.champStats.games} 場 ${pct(t.champStats.winrate)}` : t.mastery ? `熟練度 ${t.mastery.championPoints.toLocaleString()} 點` : '';
    e2.addFields({
      name: `🎯 最大威脅：${dd.champName(t.championId)}（${t.riotId}）`,
      value: `${cs}\n可以考慮：\n${r.threatTips.map((x) => `• ${x}`).join('\n') || '• 多注意他的動向'}`,
    });
  }
  const warns = [];
  for (const p of r.infos.filter((x) => x.chicken)) {
    const reasons = [...new Set(p.chicken.reasons)].slice(0, 3).join('、');
    const cs = p.champStats ? `，這隻英雄近 ${p.champStats.games} 場勝率 ${pct(p.champStats.winrate)}` : '';
    warns.push(p.teamId === r.myTeam
      ? `⚠️ **菜雞警報**：你的隊友 ${p.riotId} 在菜雞名單上（${p.chicken.count} 人回報：${reasons}）${cs}`
      : `😏 **好消息**：對面的 ${p.riotId} 在菜雞名單上（${reasons}）`);
  }
  if (warns.length) e2.addFields({ name: '菜雞名單', value: clip(warns) });
  e2.addFields({ name: '時間軸提醒', value: r.timeline.map((t) => `**${t.min} 分**：${t.text}`).join('\n').slice(0, 1024) });
  e2.setFooter({ text: '建議只是選項，怎麼打由你決定 · /stop live 可停止時間軸提醒' });
  return [e1, e2];
}

// 依開局時間排程時間軸提醒；登記成活動，/stop live 可停
function startTimeline(channel, guildId, gameId, gameStartTime, timeline, ownerId) {
  const actId = `live-${gameId}`;
  if (activities.get(guildId, actId)) return;
  const start = gameStartTime > 0 ? gameStartTime : Date.now();
  const timers = [];
  for (const t of timeline) {
    const delay = start + t.min * 60e3 - Date.now();
    if (delay < 0) continue;
    timers.push(setTimeout(() => {
      channel.send(`⏱️ **第 ${t.min} 分鐘提醒**：${t.text}`).catch(() => {});
    }, delay));
  }
  if (!timers.length) return;
  timers.push(setTimeout(() => activities.unregister(guildId, actId), 25 * 60e3 + Math.max(0, start - Date.now())));
  activities.register(guildId, {
    id: actId, type: 'live', label: `對局時間軸提醒（遊戲 ${gameId}）`, ownerId, channelId: channel.id,
    stop: async () => timers.forEach(clearTimeout),
  });
}

// ---- 賽前預測 ----
const predictions = new Map(); // gameKey -> { guildId, picks: Map(userId -> teamId), open }

function predictionRow(gameKey, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`lolinfo:pred:${gameKey}:100`).setLabel('預測藍方贏').setStyle(ButtonStyle.Primary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`lolinfo:pred:${gameKey}:200`).setLabel('預測紅方贏').setStyle(ButtonStyle.Danger).setDisabled(disabled),
  );
}

function openPrediction(guildId, gameKey, message) {
  const pred = { guildId, picks: new Map(), open: true };
  predictions.set(gameKey, pred);
  const close = async () => {
    pred.open = false;
    await message.edit({ components: [predictionRow(gameKey, true)] }).catch(() => {});
  };
  const timer = setTimeout(() => activities.stop(guildId, `pred-${gameKey}`, 'timeout'), 5 * 60e3);
  activities.register(guildId, {
    id: `pred-${gameKey}`, type: 'poll', label: '賽前預測（開放 5 分鐘）', channelId: message.channelId,
    stop: async () => { clearTimeout(timer); await close(); },
  });
}

function resolvePrediction(gameKey, winningTeam) {
  const pred = predictions.get(gameKey);
  if (!pred) return [];
  predictions.delete(gameKey);
  const right = [];
  for (const [userId, team] of pred.picks) {
    const ok = team === winningTeam ? 1 : 0;
    store.run(`INSERT INTO prediction_stats (guild_id, user_id, total, correct) VALUES (?, ?, 1, ?)
      ON CONFLICT(guild_id, user_id) DO UPDATE SET total = total + 1, correct = correct + excluded.correct`, pred.guildId, userId, ok);
    if (ok) right.push(userId);
  }
  return right;
}

async function onComponent(i, [action, gameKey, team]) {
  if (action !== 'pred') return;
  const pred = predictions.get(gameKey);
  if (!pred || !pred.open) return i.reply({ content: '這場預測已經截止。', ephemeral: true });
  pred.picks.set(i.user.id, Number(team));
  return i.reply({ content: `你預測 **${team === '100' ? '藍方' : '紅方'}** 贏，賽後公布結果！`, ephemeral: true });
}

// 用語音念出重點（需設定 TTS_URL_TEMPLATE）
async function speak(guild, voiceChannelId, r) {
  if (!config.ttsUrlTemplate || !voiceChannelId) return;
  const myWin = r.myTeam === 100 ? r.blueWin : 1 - r.blueWin;
  let text = `本局預估勝率 ${Math.round(myWin * 100)}%。`;
  if (r.threat) text += `最需要注意的是對面的${dd.champName(r.threat.championId)}。`;
  if (r.infos.some((p) => p.chicken && p.teamId === r.myTeam)) text += '注意，隊友有人在菜雞名單上。';
  await music.playUrl(guild, voiceChannelId, config.ttsUrlTemplate.replace('{text}', encodeURIComponent(text)), { interrupt: true }).catch(() => {});
}

module.exports = { analyze, buildEmbeds, startTimeline, openPrediction, resolvePrediction, predictionRow, onComponent, speak };
