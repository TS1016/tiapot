// 趣味遊戲：/fortune /duel /guess /random /trivia /undercover
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const dd = require('../ddragon');
const store = require('../db');
const activities = require('../activities');
const config = require('../config');
const { embed, COLORS, pick, shuffle, seededRandom, dayKey, ROLE_ZH, replyError } = require('../util');

const duels = new Map();
const guesses = new Map(); // channelId -> { champ, timer, guildId }
const trivias = new Map();
const undercovers = new Map();

const RULES = ['只能出輔助裝', '不准買鞋', '全場不能用閃現', '每次回家都要打字說「我回來了」', '一定要拿到一次助攻才可以擊殺', '只能走河道移動', '全場不准開商店直到 5 分鐘'];
const FORTUNE = ['大吉', '中吉', '小吉', '吉', '末吉', '凶', '大凶'];
const GOOD = ['排位', '雙排', '玩新英雄', '打野入侵', '早點睡', '開團', '買眼'];
const BAD = ['單排', '玩絕活', '罵隊友', '熬夜', '亂開大龍', '投降', '追殺殘血'];

const row = (...btns) => new ActionRowBuilder().addComponents(...btns);
const btn = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

module.exports = {
  name: 'games',
  commands: [
    {
      data: new SlashCommandBuilder().setName('fortune').setDescription('今日排位運勢'),
      async execute(i) {
        await dd.load();
        const r = seededRandom(`${i.user.id}:${dayKey(new Date(), config.timezone)}`);
        const champs = dd.allChamps();
        const champ = champs[Math.floor(r() * champs.length)];
        const roles = Object.keys(ROLE_ZH).filter(Boolean);
        const luck = FORTUNE[Math.floor(r() * FORTUNE.length)];
        const e = embed(`🔮 ${i.member.displayName} 的今日運勢：${luck}`, COLORS.fun).setThumbnail(dd.champIcon(champ.id)).addFields(
          { name: '幸運英雄', value: champ.name, inline: true },
          { name: '幸運位置', value: ROLE_ZH[roles[Math.floor(r() * roles.length)]], inline: true },
          { name: '幸運數字', value: String(1 + Math.floor(r() * 10)), inline: true },
          { name: '宜', value: GOOD[Math.floor(r() * GOOD.length)], inline: true },
          { name: '忌', value: BAD[Math.floor(r() * BAD.length)], inline: true },
        );
        return i.reply({ embeds: [e] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('duel').setDescription('決鬥：回合制對戰，輸的人禁言 1 分鐘（雙方同意才開始）')
        .addUserOption((o) => o.setName('member').setDescription('對手').setRequired(true)),
      async execute(i) {
        const t = i.options.getUser('member');
        if (t.bot || t.id === i.user.id) return replyError(i, '找個真人對手吧。');
        const id = Date.now().toString(36);
        const d = { id, a: i.user.id, b: t.id, hp: { [i.user.id]: 100, [t.id]: 100 }, guard: {}, ult: {}, turn: i.user.id, started: false, log: [] };
        duels.set(id, d);
        await i.reply({ content: `⚔️ <@${i.user.id}> 向 <@${t.id}> 發起決鬥！輸的人會被禁言 1 分鐘。接受嗎？`, components: [row(btn(`games:dacc:${id}`, '接受', ButtonStyle.Success), btn(`games:ddec:${id}`, '拒絕', ButtonStyle.Danger))] });
        const msg = await i.fetchReply();
        d.msg = msg;
        d.timer = setTimeout(() => activities.stop(i.guild.id, `duel-${id}`, 'timeout'), 60e3);
        activities.register(i.guild.id, { id: `duel-${id}`, type: 'game', label: '決鬥', ownerId: i.user.id, channelId: i.channelId, stop: async (r) => {
          clearTimeout(d.timer); duels.delete(id);
          await msg.edit({ content: `${msg.content}\n（決鬥${r === 'timeout' ? '逾時' : '已停止'}）`, components: [] }).catch(() => {});
        } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('guess').setDescription('猜英雄：看提示，第一個在頻道打出英雄名字的人得分'),
      async execute(i) {
        if (guesses.has(i.channelId)) return replyError(i, '這個頻道已經有一題了。');
        await dd.load();
        const c = pick(dd.allChamps());
        const masked = (c.blurb || '').replaceAll(c.name, '〇〇').slice(0, 180);
        const e = embed('❓ 猜英雄（45 秒）', COLORS.fun).addFields(
          { name: '稱號', value: c.title || '—', inline: true },
          { name: '類型', value: c.tags.join('、') || '—', inline: true },
          { name: '背景', value: `${masked}…` },
        ).setFooter({ text: '直接在頻道打英雄名字作答' });
        await i.reply({ embeds: [e] });
        const timer = setTimeout(() => activities.stop(i.guild.id, `guess-${i.channelId}`, 'timeout'), 45e3);
        guesses.set(i.channelId, { champ: c, guildId: i.guild.id });
        activities.register(i.guild.id, { id: `guess-${i.channelId}`, type: 'game', label: '猜英雄', ownerId: i.user.id, channelId: i.channelId, stop: async (r) => {
          clearTimeout(timer);
          if (guesses.delete(i.channelId) && r !== 'solved') await i.channel.send(`⌛ 沒人猜到，答案是 **${c.name}**（${c.title}）。`).catch(() => {});
        } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('random').setDescription('隨機英雄挑戰：英雄＋位置＋特殊條件'),
      async execute(i) {
        await dd.load();
        const c = pick(dd.allChamps());
        const role = pick(Object.keys(ROLE_ZH).filter(Boolean));
        return i.reply({ embeds: [embed(`🎲 挑戰：${c.name} · ${ROLE_ZH[role]}`, COLORS.fun).setThumbnail(dd.champIcon(c.id)).setDescription(`條件：**${pick(RULES)}**\n贏了截圖回來炫耀！`)] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('trivia').setDescription('英雄聯盟問答（20 秒，答對得分）'),
      async execute(i) {
        await dd.load();
        const q = makeQuestion();
        const id = Date.now().toString(36);
        const t = { id, q, answered: new Map(), guildId: i.guild.id };
        trivias.set(id, t);
        await i.reply({
          embeds: [embed(`🧠 ${q.text}`, COLORS.fun).setFooter({ text: '20 秒內作答，每人一次' })],
          components: [row(...q.options.map((o, k) => btn(`games:ans:${id}:${k}`, o.slice(0, 80), ButtonStyle.Primary)))],
        });
        const msg = await i.fetchReply();
        const timer = setTimeout(() => activities.stop(i.guild.id, `trivia-${id}`, 'timeout'), 20e3);
        activities.register(i.guild.id, { id: `trivia-${id}`, type: 'game', label: '問答', ownerId: i.user.id, channelId: i.channelId, stop: async () => {
          clearTimeout(timer); trivias.delete(id);
          const right = [...t.answered].filter(([, k]) => k === q.answer).map(([u]) => u);
          right.forEach((u, n) => { store.addPoints(i.guild.id, u, n === 0 ? 15 : 10); store.addCoins(i.guild.id, u, 10); });
          await msg.edit({ components: [], content: `答案：**${q.options[q.answer]}**${q.explain ? `（${q.explain}）` : ''}\n答對：${right.map((u) => `<@${u}>`).join(' ') || '沒有人'}` }).catch(() => {});
        } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('undercover').setDescription('誰是臥底（LoL 版）：4～10 人'),
      async execute(i) {
        if ([...undercovers.values()].some((u) => u.channelId === i.channelId)) return replyError(i, '這個頻道已經有一局了。');
        const id = Date.now().toString(36);
        const u = { id, channelId: i.channelId, host: i.user.id, players: [i.user.id], alive: [], phase: 'lobby', votes: new Map(), guildId: i.guild.id };
        undercovers.set(id, u);
        await i.reply(ucPanel(u));
        u.msg = await i.fetchReply();
        activities.register(i.guild.id, { id: `uc-${id}`, type: 'game', label: '誰是臥底', ownerId: i.user.id, channelId: i.channelId, stop: async () => {
          undercovers.delete(id);
          await u.msg.edit({ components: [] }).catch(() => {});
        } });
      },
    },
  ],
  async onComponent(i, [action, id, extra]) {
    if (action === 'dacc' || action === 'ddec' || action === 'datk' || action === 'ddef' || action === 'dult') return duelAction(i, action, id);
    if (action === 'ans') {
      const t = trivias.get(id);
      if (!t) return i.reply({ content: '這題已經結束。', ephemeral: true });
      if (t.answered.has(i.user.id)) return i.reply({ content: '你已經答過了。', ephemeral: true });
      t.answered.set(i.user.id, Number(extra));
      return i.reply({ content: '已作答，等公布答案！', ephemeral: true });
    }
    if (action.startsWith('uc')) return ucAction(i, action, id);
  },
  async onMessage(message) {
    if (!message.guild || message.author.bot) return;
    const g = guesses.get(message.channelId);
    if (!g) return;
    const text = message.content.trim().toLowerCase();
    if (text && (text === g.champ.name.toLowerCase() || text === g.champ.key.toLowerCase())) {
      store.addPoints(g.guildId, message.author.id, 10);
      store.addCoins(g.guildId, message.author.id, 20);
      await message.reply(`🎉 答對了！就是 **${g.champ.name}**。+10 分、+20 金幣`).catch(() => {});
      await activities.stop(g.guildId, `guess-${message.channelId}`, 'solved');
    }
  },
};

function makeQuestion() {
  const champs = shuffle(dd.allChamps());
  const type = pick(['title', 'price', 'tag']);
  if (type === 'title') {
    const opts = champs.slice(0, 4);
    const ans = Math.floor(Math.random() * 4);
    return { text: `哪一隻英雄的稱號是「${opts[ans].title}」？`, options: opts.map((c) => c.name), answer: ans };
  }
  if (type === 'tag') {
    const tag = pick(['Marksman', 'Support', 'Tank', 'Assassin', 'Mage']);
    const zh = { Marksman: '射手', Support: '輔助', Tank: '坦克', Assassin: '刺客', Mage: '法師' }[tag];
    const right = champs.find((c) => c.tags[0] === tag);
    const wrong = champs.filter((c) => !c.tags.includes(tag)).slice(0, 3);
    const options = shuffle([right, ...wrong]);
    return { text: `以下哪一隻英雄的主要類型是「${zh}」？`, options: options.map((c) => c.name), answer: options.indexOf(right) };
  }
  const items = shuffle(dd.allItems().filter((it) => it.purchasable && it.gold >= 2000 && it.maps?.['11']));
  const uniq = [];
  for (const it of items) if (!uniq.some((u) => u.gold === it.gold || u.name === it.name)) uniq.push(it);
  const four = uniq.slice(0, 4);
  const max = four.reduce((m, it, k) => (it.gold > four[m].gold ? k : m), 0);
  return { text: '以下哪件裝備最貴？', options: four.map((it) => it.name), answer: max, explain: four.map((it) => `${it.name} ${it.gold}`).join('、') };
}

async function duelAction(i, action, id) {
  const d = duels.get(id);
  if (!d) return i.reply({ content: '這場決鬥已經結束。', ephemeral: true });
  if (action === 'dacc' || action === 'ddec') {
    if (i.user.id !== d.b) return i.reply({ content: '只有被挑戰的人可以回應。', ephemeral: true });
    if (action === 'ddec') {
      await i.update({ content: `🏳️ <@${d.b}> 拒絕了決鬥。`, components: [] });
      return activities.stop(i.guild.id, `duel-${id}`, 'declined');
    }
    d.started = true;
    clearTimeout(d.timer);
    d.timer = setTimeout(() => forfeit(i, d), 60e3);
    return i.update(duelPanel(d));
  }
  if (i.user.id !== d.turn) return i.reply({ content: '還沒輪到你。', ephemeral: true });
  const me = d.turn;
  const op = me === d.a ? d.b : d.a;
  let dmg = 0;
  if (action === 'datk') dmg = 10 + Math.floor(Math.random() * 11);
  if (action === 'dult') {
    if (d.ult[me]) return i.reply({ content: '大招已經用過了。', ephemeral: true });
    d.ult[me] = true;
    dmg = Math.random() < 0.5 ? 25 + Math.floor(Math.random() * 16) : 0;
  }
  if (action === 'ddef') { d.guard[me] = true; d.log.push(`🛡️ <@${me}> 架起防禦`); }
  else {
    if (d.guard[op]) { dmg = Math.floor(dmg / 2); d.guard[op] = false; }
    d.hp[op] = Math.max(0, d.hp[op] - dmg);
    d.log.push(action === 'dult' && dmg === 0 ? `💨 <@${me}> 的大招打空了！` : `${action === 'dult' ? '💥' : '🗡️'} <@${me}> 造成 ${dmg} 傷害`);
  }
  d.turn = op;
  clearTimeout(d.timer);
  if (d.hp[op] <= 0) return endDuel(i, d, me, op);
  d.timer = setTimeout(() => forfeit(i, d), 60e3);
  return i.update(duelPanel(d));
}

function duelPanel(d) {
  const hpBar = (u) => `<@${u}> ${'❤️'.repeat(Math.ceil(d.hp[u] / 20))}${'🖤'.repeat(5 - Math.ceil(d.hp[u] / 20))} ${d.hp[u]}`;
  return {
    content: `⚔️ 決鬥中\n${hpBar(d.a)}\n${hpBar(d.b)}\n${d.log.slice(-3).join('\n')}\n\n輪到 <@${d.turn}>（60 秒內沒動作判輸）`,
    components: [row(btn(`games:datk:${d.id}`, '攻擊', ButtonStyle.Danger), btn(`games:ddef:${d.id}`, '防禦', ButtonStyle.Primary), btn(`games:dult:${d.id}`, d.ult[d.turn] ? '大招（已用）' : '大招（50% 命中）', ButtonStyle.Success))],
  };
}

async function forfeit(i, d) {
  const loser = d.turn;
  const winner = loser === d.a ? d.b : d.a;
  return endDuel(i, d, winner, loser, true);
}

async function endDuel(i, d, winner, loser, timeout = false) {
  clearTimeout(d.timer);
  duels.delete(d.id);
  activities.unregister(i.guild.id, `duel-${d.id}`);
  const m = await i.guild.members.fetch(loser).catch(() => null);
  const muted = m ? await m.timeout(60e3, '決鬥落敗').then(() => true).catch(() => false) : false;
  store.addPoints(i.guild.id, winner, 5);
  const text = `🏆 <@${winner}> 贏得決鬥！${timeout ? '（對手逾時）' : ''}${muted ? `<@${loser}> 禁言 1 分鐘。` : `（沒權限禁言 <@${loser}>，放他一馬）`}`;
  if (i.isMessageComponent?.() && !i.replied && !i.deferred) return i.update({ content: text, components: [] });
  return d.msg.edit({ content: text, components: [] }).catch(() => {});
}

// ---- 誰是臥底 ----
function ucPanel(u) {
  if (u.phase === 'lobby') {
    return {
      embeds: [embed(`🕵️ 誰是臥底（${u.players.length} 人，至少 4 人）`, COLORS.fun).setDescription(`${u.players.map((p) => `<@${p}>`).join('\n')}\n\n規則：大家拿到同一隻英雄，只有臥底拿到相似但不同的英雄。輪流描述（不能直接說名字），再投票找臥底。`)],
      components: [row(btn(`games:ucjoin:${u.id}`, '加入', ButtonStyle.Success), btn(`games:ucstart:${u.id}`, '開始（房主）', ButtonStyle.Primary))],
    };
  }
  const alive = u.alive.map((p) => `<@${p}>`).join('、');
  if (u.phase === 'talk') {
    return {
      embeds: [embed(`🕵️ 第 ${u.round} 輪：描述時間`, COLORS.fun).setDescription(`存活：${alive}\n先按「查看我的英雄」，然後在頻道裡輪流描述。描述完由房主按「開始投票」。`)],
      components: [row(btn(`games:ucword:${u.id}`, '查看我的英雄'), btn(`games:ucvote:${u.id}`, '開始投票（房主）', ButtonStyle.Primary))],
    };
  }
  return {
    embeds: [embed(`🕵️ 第 ${u.round} 輪：投票（${u.votes.size}/${u.alive.length}）`, COLORS.fun).setDescription(`存活：${alive}\n全部投完或房主按「結算」。`)],
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`games:ucpick:${u.id}`).setPlaceholder('投給誰是臥底').addOptions(u.alive.map((p) => ({ label: u.names.get(p) || p, value: p })))),
      row(btn(`games:uctally:${u.id}`, '結算（房主）', ButtonStyle.Danger)),
    ],
  };
}

async function ucAction(i, action, id) {
  const u = undercovers.get(id);
  if (!u) return i.reply({ content: '這局已經結束。', ephemeral: true });
  const host = i.user.id === u.host;
  if (action === 'ucjoin') {
    if (u.phase !== 'lobby') return i.reply({ content: '已經開始了。', ephemeral: true });
    if (!u.players.includes(i.user.id) && u.players.length < 10) u.players.push(i.user.id);
    return i.update(ucPanel(u));
  }
  if (action === 'ucstart') {
    if (!host) return i.reply({ content: '只有房主可以開始。', ephemeral: true });
    if (u.players.length < 4) return i.reply({ content: '至少要 4 個人。', ephemeral: true });
    await dd.load();
    const all = dd.allChamps();
    const civ = pick(all);
    const spy = pick(all.filter((c) => c.id !== civ.id && c.tags[0] === civ.tags[0])) || pick(all.filter((c) => c.id !== civ.id));
    u.civ = civ; u.spy = spy;
    u.spyId = pick(u.players);
    u.alive = [...u.players];
    u.round = 1;
    u.phase = 'talk';
    u.names = new Map();
    for (const p of u.players) u.names.set(p, (await i.guild.members.fetch(p).catch(() => null))?.displayName || p);
    return i.update(ucPanel(u));
  }
  if (action === 'ucword') {
    if (!u.players.includes(i.user.id)) return i.reply({ content: '你不在這局裡。', ephemeral: true });
    const c = i.user.id === u.spyId ? u.spy : u.civ;
    return i.reply({ content: `你的英雄是：**${c.name}**（${c.title}）\n記得不要直接說出名字！`, ephemeral: true });
  }
  if (action === 'ucvote') {
    if (!host) return i.reply({ content: '只有房主可以開始投票。', ephemeral: true });
    u.phase = 'vote';
    u.votes.clear();
    return i.update(ucPanel(u));
  }
  if (action === 'ucpick') {
    if (!u.alive.includes(i.user.id)) return i.reply({ content: '你已經出局或不在這局，不能投票。', ephemeral: true });
    u.votes.set(i.user.id, i.values[0]);
    if (u.votes.size < u.alive.length) return i.update(ucPanel(u));
  }
  if (action === 'uctally' && !host) return i.reply({ content: '只有房主可以結算。', ephemeral: true });
  if (action === 'uctally' || action === 'ucpick') {
    const tally = new Map();
    for (const v of u.votes.values()) tally.set(v, (tally.get(v) || 0) + 1);
    const out = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!out) return i.reply({ content: '還沒有人投票。', ephemeral: true });
    u.alive = u.alive.filter((p) => p !== out);
    if (out === u.spyId || u.alive.length <= 2) {
      const spyWin = out !== u.spyId;
      for (const p of u.players) if ((p === u.spyId) === spyWin) store.addPoints(i.guild.id, p, spyWin ? 20 : 5);
      await i.update({ embeds: [embed(spyWin ? '🕵️ 臥底獲勝！' : '🎉 平民獲勝！', COLORS.fun).setDescription(`<@${out}> 被投出。\n臥底是 <@${u.spyId}>（${u.spy.name}），平民是 ${u.civ.name}。`)], components: [] });
      return activities.stop(i.guild.id, `uc-${u.id}`, 'done');
    }
    u.round++;
    u.phase = 'talk';
    await i.update(ucPanel(u));
    return i.followUp(`<@${out}> 被投出了，但他不是臥底！繼續第 ${u.round} 輪。`);
  }
}
