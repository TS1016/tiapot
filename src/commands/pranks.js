// 整人功能：只對「自己加入整人名單」的成員生效；被整的人隨時可用 /stop prank 解除
const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder,
} = require('discord.js');
const store = require('../db');
const music = require('../music');
const activities = require('../activities');
const stats = require('../lol/stats');
const dd = require('../ddragon');
const config = require('../config');
const { embed, COLORS, pick, replyError, kda, pct } = require('../util');

const parrots = new Map(); // `${guildId}:${userId}` -> expires
const roulettes = new Map(); // id -> state
const giveaways = new Map();
const airhornCooldown = new Map();

function gate(i, target) {
  if (!store.settings(i.guild.id).pranks_enabled) return '這個伺服器關閉了整人功能。';
  if (target?.bot) return '不能整 bot。';
  if (target && !store.optedIn(i.guild.id, target.id)) return `<@${target.id}> 沒有加入整人名單（/prank optin），不能整他。`;
  return null;
}

function mock(text) {
  let n = 0;
  const latin = text.replace(/[a-z]/gi, (c) => (n++ % 2 ? c.toUpperCase() : c.toLowerCase()));
  return /[\u4e00-\u9fff]/.test(latin) ? [...latin].join('～') : latin;
}

const ROASTS = {
  generic: ['你的存在讓敵方勝率提高了 10%。', '你玩遊戲的樣子，像在幫對面帶新手教學。', '連小兵都比你會走位。', '你的 Wi-Fi 不是問題，問題是你。'],
  deaths: (s) => `平均每場死 ${s.d.toFixed(1)} 次，你是在跟泉水約會嗎？`,
  kda: (s) => `KDA ${kda(s.k, s.d, s.a)}，比我的電費單數字還低。`,
  vision: (s) => `平均視野分 ${s.vision.toFixed(0)}，你的眼睛跟你的眼石一樣都沒在用。`,
  winrate: (s) => `近期勝率 ${pct(s.winrate)}，敵方都想跟你雙排。`,
  cs: (s) => `每分鐘補兵 ${s.csPerMin.toFixed(1)}，小兵們都說你是牠們的守護神。`,
};
const MINDREADS = ['他現在在想：「這波是隊友的錯。」', '他正在思考晚餐要吃雞排還是鹹酥雞。', '他在想：「我再一場就睡。」（第七次）', '他在想怎麼假裝剛剛那波不是他送的。', '他在偷偷練一隻絕活英雄，準備嚇死大家。', '腦袋一片空白，就跟他上路的視野一樣。'];

module.exports = {
  name: 'pranks',
  commands: [
    {
      data: new SlashCommandBuilder().setName('prank').setDescription('整人名單：加入才會被整，隨時可退出')
        .addSubcommand((c) => c.setName('optin').setDescription('加入整人名單'))
        .addSubcommand((c) => c.setName('optout').setDescription('退出整人名單（會立即解除身上所有整人效果）'))
        .addSubcommand((c) => c.setName('list').setDescription('誰加入了整人名單')),
      async execute(i) {
        const sub = i.options.getSubcommand();
        if (sub === 'optin') {
          store.run('INSERT OR IGNORE INTO prank_optin (guild_id, user_id) VALUES (?, ?)', i.guild.id, i.user.id);
          return i.reply('😈 你加入了整人名單。想退出隨時用 `/prank optout`，被整時用 `/stop prank` 立即解除。');
        }
        if (sub === 'optout') {
          store.run('DELETE FROM prank_optin WHERE guild_id = ? AND user_id = ?', i.guild.id, i.user.id);
          for (const a of activities.list(i.guild.id, 'prank').filter((x) => x.targetId === i.user.id)) await activities.stop(i.guild.id, a.id);
          return i.reply({ content: `<@${i.user.id}> 退出了整人名單，身上的整人效果都解除了。`, allowedMentions: { parse: [] } });
        }
        const rows = store.all('SELECT user_id FROM prank_optin WHERE guild_id = ?', i.guild.id);
        return i.reply({ content: `😈 整人名單：${rows.map((r) => `<@${r.user_id}>`).join(' ') || '還沒有人加入。'}`, allowedMentions: { parse: [] } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('nickroulette').setDescription('暱稱輪盤：大家提名、投票，替他取一個 24 小時暱稱')
        .addUserOption((o) => o.setName('member').setDescription('要被取暱稱的人').setRequired(true)),
      async execute(i) {
        const target = i.options.getMember('member');
        const err = gate(i, target.user);
        if (err) return replyError(i, err);
        if (!target.manageable) return replyError(i, '我的身分組比他低（或他是伺服器擁有者），改不了他的暱稱。');
        const id = Date.now().toString(36);
        const st = { id, guildId: i.guild.id, targetId: target.id, noms: new Map(), phase: 'nominate', votes: new Map(), timers: [] };
        roulettes.set(id, st);
        await i.reply({
          content: `🎡 **暱稱輪盤**：替 <@${target.id}> 取一個 24 小時暱稱！60 秒內按按鈕提名。`,
          components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`pranks:nom:${id}`).setLabel('提名暱稱').setStyle(ButtonStyle.Primary))],
        });
        const msg = await i.fetchReply();
        st.timers.push(setTimeout(() => startVote(i, st, msg), 60e3));
        activities.register(i.guild.id, {
          id: `nick-${id}`, type: 'prank', label: `暱稱輪盤：${target.displayName}`, ownerId: i.user.id, targetId: target.id, channelId: i.channelId,
          stop: async () => {
            st.timers.forEach(clearTimeout);
            roulettes.delete(id);
            const row = store.get('SELECT * FROM nick_restore WHERE guild_id = ? AND user_id = ?', i.guild.id, target.id);
            if (row) {
              store.run('DELETE FROM nick_restore WHERE guild_id = ? AND user_id = ?', i.guild.id, target.id);
              await target.setNickname(row.original || null, '暱稱輪盤被停止').catch(() => {});
            }
            await msg.edit({ components: [] }).catch(() => {});
          },
        });
      },
    },
    {
      data: new SlashCommandBuilder().setName('parrot').setDescription('鸚鵡模式：10 分鐘內用怪腔怪調重複他說的話')
        .addUserOption((o) => o.setName('member').setDescription('對象').setRequired(true)),
      async execute(i) {
        const target = i.options.getUser('member');
        const err = gate(i, target);
        if (err) return replyError(i, err);
        const key = `${i.guild.id}:${target.id}`;
        parrots.set(key, Date.now() + 10 * 60e3);
        const timer = setTimeout(() => activities.stop(i.guild.id, `parrot-${target.id}`, 'timeout'), 10 * 60e3);
        activities.register(i.guild.id, {
          id: `parrot-${target.id}`, type: 'prank', label: `鸚鵡模式：${target.username}`, ownerId: i.user.id, targetId: target.id, channelId: i.channelId,
          stop: async () => { clearTimeout(timer); parrots.delete(key); },
        });
        return i.reply(`🦜 <@${target.id}> 進入鸚鵡模式 10 分鐘！（他本人可用 /stop prank 解除）`);
      },
    },
    {
      data: new SlashCommandBuilder().setName('airhorn').setDescription('語音突襲：在你所在的語音頻道放一聲喇叭（冷卻 5 分鐘）'),
      async execute(i) {
        const err = gate(i);
        if (err) return replyError(i, err);
        const vc = i.member.voice?.channelId;
        if (!vc) return replyError(i, '你要先在語音頻道裡。');
        const last = airhornCooldown.get(i.guild.id) || 0;
        if (Date.now() - last < 5 * 60e3) return replyError(i, `冷卻中，<t:${Math.floor((last + 5 * 60e3) / 1000)}:R>再試。`);
        await i.deferReply();
        try {
          const ok = await music.playUrl(i.guild, vc, config.airhornFile);
          if (!ok) return i.editReply('正在播歌，不突襲了。');
          airhornCooldown.set(i.guild.id, Date.now());
          return i.editReply('📯 叭——！');
        } catch (e) {
          return i.editReply(`⚠️ ${e.message}`);
        }
      },
    },
    {
      data: new SlashCommandBuilder().setName('giveaway').setDescription('抽獎（嘿嘿）')
        .addStringOption((o) => o.setName('prize').setDescription('獎品').setRequired(true).setMaxLength(50))
        .addIntegerOption((o) => o.setName('minutes').setDescription('幾分鐘後開獎（1～30）').setMinValue(1).setMaxValue(30)),
      async execute(i) {
        const err = gate(i);
        if (err) return replyError(i, err);
        const id = Date.now().toString(36);
        const mins = i.options.getInteger('minutes') || 2;
        const g = { id, prize: i.options.getString('prize'), people: new Set() };
        giveaways.set(id, g);
        await i.reply({
          embeds: [embed(`🎁 抽獎：${g.prize}`, COLORS.fun).setDescription(`按下面按鈕參加！<t:${Math.floor((Date.now() + mins * 60e3) / 1000)}:R>開獎`)],
          components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`pranks:gjoin:${id}`).setLabel('參加').setStyle(ButtonStyle.Success))],
        });
        const msg = await i.fetchReply();
        const draw = async (reason) => {
          giveaways.delete(id);
          await msg.edit({ components: [] }).catch(() => {});
          if (reason !== 'draw') return;
          const arr = [...g.people];
          if (!arr.length) return i.channel.send('🎁 沒人參加，獎品我自己收下了。');
          const w = pick(arr);
          return i.channel.send(`🎉 恭喜 <@${w}> 抽中！\n……獎品內容更新：**請大家吃雞排** 🍗 謝謝 <@${w}> 招待！`);
        };
        const timer = setTimeout(() => activities.stop(i.guild.id, `give-${id}`, 'draw'), mins * 60e3);
        activities.register(i.guild.id, { id: `give-${id}`, type: 'game', label: `抽獎：${g.prize}`, ownerId: i.user.id, channelId: i.channelId, stop: async (r) => { clearTimeout(timer); await draw(r); } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('roast').setDescription('根據戰績吐槽一位成員（玩笑性質）')
        .addUserOption((o) => o.setName('member').setDescription('對象').setRequired(true)),
      async execute(i) {
        const target = i.options.getUser('member');
        const err = gate(i, target);
        if (err) return replyError(i, err);
        const l = store.link(target.id);
        const s = l ? stats.summarize(stats.rows(l.puuid, 20)) : null;
        const options = [...ROASTS.generic];
        if (s) {
          if (s.d >= 6) options.push(ROASTS.deaths(s));
          if ((s.k + s.a) / Math.max(1, s.d) < 2) options.push(ROASTS.kda(s));
          if (s.vision < 15) options.push(ROASTS.vision(s));
          if (s.winrate < 0.45) options.push(ROASTS.winrate(s));
          if (s.csPerMin < 5) options.push(ROASTS.cs(s));
          if (s.champs[0]) { await dd.load(); options.push(`玩了 ${s.champs[0].games} 場 ${dd.champName(s.champs[0].champ_id)}，還是沒學會怎麼玩。`); }
        }
        return i.reply(`🔥 <@${target.id}>：${pick(options)}`);
      },
    },
    {
      data: new SlashCommandBuilder().setName('mindread').setDescription('讀心術：他現在在想什麼？')
        .addUserOption((o) => o.setName('member').setDescription('對象').setRequired(true)),
      async execute(i) {
        const target = i.options.getUser('member');
        const err = gate(i, target);
        if (err) return replyError(i, err);
        return i.reply(`🔮 讀取 <@${target.id}> 的腦波中…\n${pick(MINDREADS)}`);
      },
    },
  ],
  async onComponent(i, [action, id]) {
    if (action === 'gjoin') {
      const g = giveaways.get(id);
      if (!g) return i.reply({ content: '抽獎已結束。', ephemeral: true });
      g.people.add(i.user.id);
      return i.reply({ content: `已參加（目前 ${g.people.size} 人）。`, ephemeral: true });
    }
    const st = roulettes.get(id);
    if (!st) return i.reply({ content: '輪盤已結束。', ephemeral: true });
    if (action === 'nom') {
      if (i.user.id === st.targetId) return i.reply({ content: '你不能幫自己取，乖乖等著吧。', ephemeral: true });
      const modal = new ModalBuilder().setCustomId(`pranks:nommodal:${id}`).setTitle('提名暱稱')
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('nick').setLabel('暱稱（最多 32 字）').setStyle(TextInputStyle.Short).setMaxLength(32).setRequired(true)));
      return i.showModal(modal);
    }
    if (action === 'vote') {
      st.votes.set(i.user.id, i.values[0]);
      return i.reply({ content: '已投票。', ephemeral: true });
    }
  },
  async onModal(i, [action, id]) {
    const st = roulettes.get(id);
    if (!st || st.phase !== 'nominate') return i.reply({ content: '提名時間已過。', ephemeral: true });
    const nick = i.fields.getTextInputValue('nick').trim();
    if (/@everyone|@here|https?:\/\//i.test(nick)) return i.reply({ content: '暱稱不能有連結或全體提及。', ephemeral: true });
    if (st.noms.size >= 10 && !st.noms.has(i.user.id)) return i.reply({ content: '提名已滿 10 個。', ephemeral: true });
    st.noms.set(i.user.id, nick);
    return i.reply({ content: `已提名「${nick}」。`, ephemeral: true });
  },
  async onMessage(message) {
    if (!message.guild || message.author.bot) return;
    const key = `${message.guild.id}:${message.author.id}`;
    const exp = parrots.get(key);
    if (exp && exp > Date.now() && message.content) {
      await message.reply({ content: `🦜 ${mock(message.content).slice(0, 1900)}`, allowedMentions: { parse: [] } }).catch(() => {});
    }
  },
};

async function startVote(i, st, msg) {
  if (!roulettes.has(st.id)) return;
  const noms = [...new Set(st.noms.values())];
  if (!noms.length) {
    await msg.edit({ content: '🎡 沒有人提名，輪盤取消。', components: [] }).catch(() => {});
    return activities.stop(st.guildId, `nick-${st.id}`, 'empty');
  }
  st.phase = 'vote';
  await msg.edit({
    content: `🎡 投票時間（45 秒）！替 <@${st.targetId}> 選一個暱稱：`,
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`pranks:vote:${st.id}`).setPlaceholder('投給…')
      .addOptions(noms.map((n, k) => ({ label: n, value: String(k) }))))],
  }).catch(() => {});
  st.timers.push(setTimeout(async () => {
    const tally = new Map();
    for (const v of st.votes.values()) tally.set(v, (tally.get(v) || 0) + 1);
    const winIdx = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? String(Math.floor(Math.random() * noms.length));
    const nick = noms[Number(winIdx)];
    const target = await i.guild.members.fetch(st.targetId).catch(() => null);
    if (!target) return activities.stop(st.guildId, `nick-${st.id}`);
    const prev = store.get('SELECT original FROM nick_restore WHERE guild_id = ? AND user_id = ?', st.guildId, st.targetId);
    store.run('INSERT OR REPLACE INTO nick_restore (guild_id, user_id, original, expires) VALUES (?,?,?,?)', st.guildId, st.targetId, prev ? prev.original : target.nickname, Date.now() + 86400e3);
    const ok = await target.setNickname(nick, '暱稱輪盤').then(() => true).catch(() => false);
    await msg.edit({ content: ok ? `🎡 <@${st.targetId}> 的新暱稱是「**${nick}**」，維持 24 小時！` : '改暱稱失敗（權限不足）。', components: [] }).catch(() => {});
    roulettes.delete(st.id);
    st.timers.push(setTimeout(() => activities.unregister(st.guildId, `nick-${st.id}`), 86400e3));
  }, 45e3));
}
