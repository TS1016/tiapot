// 社群與實用：經濟、名言、生日、開黑排程、提醒、投票、匿名提問、等級、自動回應、群組寵物
const {
  SlashCommandBuilder, ContextMenuCommandBuilder, ApplicationCommandType, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const store = require('../db');
const activities = require('../activities');
const config = require('../config');
const { embed, COLORS, pick, replyError, isAdmin, dayKey, parseWhen, parseDuration } = require('../util');

const polls = new Map();
const voiceJoin = new Map(); // `${guild}:${user}` -> ts
const autoreplyCooldown = new Map();
const levelOf = (xp) => Math.floor(Math.sqrt(xp / 50));

function addXp(guild, userId, n, channel) {
  const e = store.economy(guild.id, userId);
  const xp = e.xp + n;
  const lv = levelOf(xp);
  store.run('UPDATE economy SET xp = ?, level = ?, last_xp = ? WHERE guild_id = ? AND user_id = ?', xp, lv, Date.now(), guild.id, userId);
  if (lv > e.level) {
    store.addCoins(guild.id, userId, lv * 20);
    channel?.send(`⬆️ <@${userId}> 升到 **Lv ${lv}**！獲得 ${lv * 20} 金幣。`).catch(() => {});
  }
}

const SHOP = [
  { id: 'color', name: '名字顏色', price: 500, desc: '專屬顏色身分組（用 /shop buy item:名字顏色 value:#ff66cc）' },
  { id: 'title', name: '自訂稱號', price: 300, desc: '顯示在 /me 和 /rank（value 填稱號，最多 12 字）' },
];

function pollPanel(p, ended = false) {
  const total = p.votes.size;
  const counts = p.options.map((_, k) => [...p.votes.values()].filter((v) => v === k).length);
  const lines = p.options.map((o, k) => {
    const n = counts[k];
    const bar = '█'.repeat(total ? Math.round((n / total) * 12) : 0);
    const who = !p.anonymous && ended ? ` ${[...p.votes].filter(([, v]) => v === k).map(([u]) => `<@${u}>`).join(' ')}` : '';
    return `**${k + 1}. ${o}** ${bar} ${n} 票${who}`;
  });
  return {
    embeds: [embed(`📊 ${p.question}${ended ? '（已結束）' : ''}`, COLORS.main).setDescription(lines.join('\n')).setFooter({ text: `${total} 人投票${p.anonymous ? ' · 匿名' : ''}${ended ? '' : ' · /stop poll 可提前結束'}` })],
    components: ended ? [] : [new ActionRowBuilder().addComponents(p.options.map((o, k) => new ButtonBuilder().setCustomId(`social:poll:${p.id}:${k}`).setLabel(`${k + 1}. ${o}`.slice(0, 80)).setStyle(ButtonStyle.Secondary)))],
  };
}

function schedulePanel(s) {
  const rs = store.all('SELECT * FROM schedule_rsvp WHERE schedule_id = ?', s.id);
  const by = (st) => rs.filter((r) => r.status === st).map((r) => `<@${r.user_id}>`).join(' ') || '—';
  return {
    embeds: [embed(`📅 開黑：${s.title}`, COLORS.fun).setDescription(`時間：<t:${Math.floor(s.due / 1000)}:F>（<t:${Math.floor(s.due / 1000)}:R>）\n開始前 5 分鐘會提醒「來」和「晚點」的人。`).addFields(
      { name: '✅ 來', value: by('yes'), inline: true }, { name: '⏰ 晚點', value: by('late'), inline: true }, { name: '❌ 不來', value: by('no'), inline: true })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`social:rsvp:${s.id}:yes`).setLabel('來').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`social:rsvp:${s.id}:late`).setLabel('晚點').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`social:rsvp:${s.id}:no`).setLabel('不來').setStyle(ButtonStyle.Secondary))],
  };
}

module.exports = {
  name: 'social',
  commands: [
    {
      data: new SlashCommandBuilder().setName('daily').setDescription('每日簽到領金幣'),
      async execute(i) {
        const today = dayKey(new Date(), config.timezone);
        const e = store.economy(i.guild.id, i.user.id);
        if (e.last_daily === today) return replyError(i, '今天已經簽到過了，明天再來！');
        const n = 50 + Math.floor(Math.random() * 51);
        store.run('UPDATE economy SET last_daily = ?, coins = coins + ? WHERE guild_id = ? AND user_id = ?', today, n, i.guild.id, i.user.id);
        return i.reply(`💰 <@${i.user.id}> 簽到成功，獲得 **${n}** 金幣！目前 ${e.coins + n} 金幣。`);
      },
    },
    {
      data: new SlashCommandBuilder().setName('shop').setDescription('群內商店')
        .addSubcommand((c) => c.setName('list').setDescription('看商品'))
        .addSubcommand((c) => c.setName('buy').setDescription('購買')
          .addStringOption((o) => o.setName('item').setDescription('商品').setRequired(true).addChoices(...SHOP.map((s) => ({ name: `${s.name}（${s.price}）`, value: s.id }))))
          .addStringOption((o) => o.setName('value').setDescription('顏色 #RRGGBB 或稱號文字').setRequired(true).setMaxLength(12))),
      async execute(i) {
        const e = store.economy(i.guild.id, i.user.id);
        if (i.options.getSubcommand() === 'list') {
          return i.reply({ embeds: [embed('🛒 群內商店', COLORS.fun).setDescription(SHOP.map((s) => `**${s.name}** · ${s.price} 金幣\n${s.desc}`).join('\n\n')).setFooter({ text: `你有 ${e.coins} 金幣 · /daily 簽到、問答、猜英雄都能賺` })] });
        }
        const item = SHOP.find((s) => s.id === i.options.getString('item'));
        const value = i.options.getString('value').trim();
        if (e.coins < item.price) return replyError(i, `金幣不夠（需要 ${item.price}，你有 ${e.coins}）。`);
        if (item.id === 'title') {
          if (/@|https?:/i.test(value)) return replyError(i, '稱號不能有提及或連結。');
          store.run('UPDATE economy SET title = ?, coins = coins - ? WHERE guild_id = ? AND user_id = ?', value, item.price, i.guild.id, i.user.id);
          return i.reply(`🏷️ <@${i.user.id}> 的新稱號：「${value}」`);
        }
        if (!/^#?[0-9a-f]{6}$/i.test(value)) return replyError(i, '顏色格式要像 #ff66cc。');
        const color = parseInt(value.replace('#', ''), 16);
        let role = e.color_role && i.guild.roles.cache.get(e.color_role);
        try {
          if (role) await role.setColor(color);
          else {
            role = await i.guild.roles.create({ name: `🎨 ${i.member.displayName}`.slice(0, 32), color, reason: 'tiapot 商店' });
            await i.member.roles.add(role);
          }
        } catch {
          return replyError(i, '建立身分組失敗：bot 需要「管理身分組」權限。沒有扣你的錢。');
        }
        store.run('UPDATE economy SET color_role = ?, coins = coins - ? WHERE guild_id = ? AND user_id = ?', role.id, item.price, i.guild.id, i.user.id);
        return i.reply(`🎨 名字顏色已換成 ${value}！`);
      },
    },
    {
      data: new SlashCommandBuilder().setName('quote').setDescription('隨機抽一句群內名言').addUserOption((o) => o.setName('member').setDescription('只抽這個人的')),
      async execute(i) {
        const u = i.options.getUser('member');
        const rows = u ? store.all('SELECT * FROM quotes WHERE guild_id = ? AND author_id = ?', i.guild.id, u.id) : store.all('SELECT * FROM quotes WHERE guild_id = ?', i.guild.id);
        if (!rows.length) return replyError(i, '還沒有名言。對訊息按右鍵 → 應用程式 →「加入名言」。');
        const q = pick(rows);
        return i.reply({ content: `💬「${q.content}」\n—— <@${q.author_id}>，<t:${Math.floor(q.ts / 1000)}:D>`, allowedMentions: { parse: [] } });
      },
    },
    {
      data: new ContextMenuCommandBuilder().setName('加入名言').setType(ApplicationCommandType.Message),
      async execute(i) {
        const m = i.targetMessage;
        if (!m.content) return replyError(i, '這則訊息沒有文字。');
        store.run('INSERT INTO quotes (guild_id, author_id, content, added_by, ts) VALUES (?,?,?,?,?)', i.guild.id, m.author.id, m.content.slice(0, 500), i.user.id, m.createdTimestamp);
        return i.reply({ content: `📌 已把 <@${m.author.id}> 的發言加入名言牆。`, allowedMentions: { parse: [] } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('birthday').setDescription('生日祝福')
        .addSubcommand((c) => c.setName('set').setDescription('設定你的生日').addStringOption((o) => o.setName('date').setDescription('月-日，例如 03-15').setRequired(true)))
        .addSubcommand((c) => c.setName('remove').setDescription('移除生日'))
        .addSubcommand((c) => c.setName('list').setDescription('近期生日')),
      async execute(i) {
        const sub = i.options.getSubcommand();
        if (sub === 'set') {
          const m = i.options.getString('date').match(/^(\d{1,2})[-/.](\d{1,2})$/);
          if (!m || +m[1] > 12 || +m[2] > 31 || +m[1] < 1 || +m[2] < 1) return replyError(i, '格式要像 03-15。');
          const mmdd = `${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
          store.run('INSERT OR REPLACE INTO birthdays (guild_id, user_id, mmdd) VALUES (?,?,?)', i.guild.id, i.user.id, mmdd);
          return i.reply({ content: `🎂 已記下 <@${i.user.id}> 的生日 ${mmdd}，當天會公告並給壽星身分組。`, allowedMentions: { parse: [] } });
        }
        if (sub === 'remove') {
          store.run('DELETE FROM birthdays WHERE guild_id = ? AND user_id = ?', i.guild.id, i.user.id);
          return i.reply({ content: `<@${i.user.id}> 移除了自己的生日。`, allowedMentions: { parse: [] } });
        }
        const today = dayKey(new Date(), config.timezone).slice(5);
        const rows = store.all('SELECT * FROM birthdays WHERE guild_id = ? ORDER BY CASE WHEN mmdd >= ? THEN 0 ELSE 1 END, mmdd LIMIT 15', i.guild.id, today);
        return i.reply({ embeds: [embed('🎂 近期生日').setDescription(rows.map((r) => `${r.mmdd} <@${r.user_id}>`).join('\n') || '還沒有人設定')], allowedMentions: { parse: [] } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('schedule').setDescription('開黑排程：大家按來不來，時間到自動提醒')
        .addStringOption((o) => o.setName('when').setDescription('例如 21:00、今晚 9:30、明天 20:00、2026-12-25 20:00').setRequired(true))
        .addStringOption((o) => o.setName('title').setDescription('要打什麼').setRequired(true).setMaxLength(50)),
      async execute(i) {
        const due = parseWhen(i.options.getString('when'));
        if (!due || due < Date.now()) return replyError(i, '看不懂時間，請用 21:00 或 明天 20:00 這類格式。');
        const r = store.run('INSERT INTO schedules (guild_id, channel_id, title, due, creator) VALUES (?,?,?,?,?)', i.guild.id, i.channelId, i.options.getString('title'), due, i.user.id);
        const s = store.get('SELECT * FROM schedules WHERE id = ?', r.lastInsertRowid);
        store.run('INSERT OR REPLACE INTO schedule_rsvp (schedule_id, user_id, status) VALUES (?,?,?)', s.id, i.user.id, 'yes');
        await i.reply(schedulePanel(s));
        const msg = await i.fetchReply();
        store.run('UPDATE schedules SET message_id = ? WHERE id = ?', msg.id, s.id);
      },
    },
    {
      data: new SlashCommandBuilder().setName('remind').setDescription('提醒我')
        .addStringOption((o) => o.setName('when').setDescription('30m、2h、21:00、明天 9:00').setRequired(true))
        .addStringOption((o) => o.setName('text').setDescription('提醒內容').setRequired(true).setMaxLength(200)),
      async execute(i) {
        const due = parseWhen(i.options.getString('when'));
        if (!due || due < Date.now()) return replyError(i, '看不懂時間，例如 30m、2h、21:00。');
        store.run('INSERT INTO reminders (guild_id, channel_id, user_id, text, due) VALUES (?,?,?,?,?)', i.guild.id, i.channelId, i.user.id, i.options.getString('text'), due);
        return i.reply({ content: `⏰ 好，<t:${Math.floor(due / 1000)}:R>提醒你。`, ephemeral: true });
      },
    },
    {
      data: new SlashCommandBuilder().setName('poll').setDescription('發起投票')
        .addStringOption((o) => o.setName('question').setDescription('問題').setRequired(true).setMaxLength(100))
        .addStringOption((o) => o.setName('options').setDescription('選項，用逗號分隔（2～5 個）').setRequired(true))
        .addStringOption((o) => o.setName('duration').setDescription('多久後結束，例如 10m、1h（預設 10m）'))
        .addBooleanOption((o) => o.setName('anonymous').setDescription('匿名（結束時不顯示誰投什麼）')),
      async execute(i) {
        const options = i.options.getString('options').split(/[,，、]/).map((s) => s.trim()).filter(Boolean).slice(0, 5);
        if (options.length < 2) return replyError(i, '至少要 2 個選項，用逗號分隔。');
        const ms = Math.min(parseDuration(i.options.getString('duration') || '10m') || 600e3, 7 * 86400e3);
        const p = { id: Date.now().toString(36), question: i.options.getString('question'), options, votes: new Map(), anonymous: !!i.options.getBoolean('anonymous') };
        polls.set(p.id, p);
        await i.reply(pollPanel(p));
        const msg = await i.fetchReply();
        const timer = setTimeout(() => activities.stop(i.guild.id, `poll-${p.id}`, 'timeout'), ms);
        activities.register(i.guild.id, { id: `poll-${p.id}`, type: 'poll', label: `投票：${p.question}`, ownerId: i.user.id, channelId: i.channelId, stop: async () => {
          clearTimeout(timer); polls.delete(p.id);
          await msg.edit(pollPanel(p, true)).catch(() => {});
        } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('ask').setDescription('匿名提問箱')
        .addSubcommand((c) => c.setName('send').setDescription('匿名發問（管理員可查發問者以防濫用）').addStringOption((o) => o.setName('question').setDescription('問題').setRequired(true).setMaxLength(300)))
        .addSubcommand((c) => c.setName('reveal').setDescription('（管理員）查某則提問的發問者').addIntegerOption((o) => o.setName('id').setDescription('提問編號').setRequired(true))),
      async execute(i) {
        if (i.options.getSubcommand() === 'reveal') {
          if (!isAdmin(i.member)) return replyError(i, '只有管理員可以查看。');
          const a = store.get('SELECT * FROM asks WHERE id = ? AND guild_id = ?', i.options.getInteger('id'), i.guild.id);
          return i.reply({ content: a ? `提問 #${a.id} 的發問者是 <@${a.user_id}>。` : '找不到。', ephemeral: true });
        }
        const q = i.options.getString('question');
        if (/@everyone|@here/.test(q)) return replyError(i, '不能用全體提及。');
        const r = store.run('INSERT INTO asks (guild_id, user_id, question, ts) VALUES (?,?,?,?)', i.guild.id, i.user.id, q, Date.now());
        await i.channel.send({ embeds: [embed(`📮 匿名提問 #${r.lastInsertRowid}`, COLORS.fun).setDescription(q)], allowedMentions: { parse: [] } });
        return i.reply({ content: '已匿名送出。', ephemeral: true });
      },
    },
    {
      data: new SlashCommandBuilder().setName('rank').setDescription('聊天與語音等級')
        .addUserOption((o) => o.setName('member').setDescription('成員'))
        .addBooleanOption((o) => o.setName('top').setDescription('顯示排行榜')),
      async execute(i) {
        if (i.options.getBoolean('top')) {
          const rows = store.all('SELECT * FROM economy WHERE guild_id = ? ORDER BY xp DESC LIMIT 15', i.guild.id);
          return i.reply({ embeds: [embed('🏆 等級排行').setDescription(rows.map((r, n) => `${n + 1}. <@${r.user_id}> Lv ${r.level}（${r.xp} XP）${r.title ? `「${r.title}」` : ''}`).join('\n') || '—')], allowedMentions: { parse: [] } });
        }
        const u = i.options.getUser('member') || i.user;
        const e = store.economy(i.guild.id, u.id);
        const next = 50 * (e.level + 1) ** 2;
        return i.reply(`📈 <@${u.id}>${e.title ? `「${e.title}」` : ''}：**Lv ${e.level}** · ${e.xp}/${next} XP · ${e.coins} 金幣`);
      },
    },
    {
      data: new SlashCommandBuilder().setName('autoreply').setDescription('關鍵字自動回應')
        .addSubcommand((c) => c.setName('add').setDescription('新增').addStringOption((o) => o.setName('keyword').setDescription('關鍵字').setRequired(true).setMaxLength(30)).addStringOption((o) => o.setName('response').setDescription('回應內容').setRequired(true).setMaxLength(300)))
        .addSubcommand((c) => c.setName('remove').setDescription('移除').addStringOption((o) => o.setName('keyword').setDescription('關鍵字').setRequired(true)))
        .addSubcommand((c) => c.setName('list').setDescription('列出')),
      async execute(i) {
        const sub = i.options.getSubcommand();
        if (sub === 'list') {
          const rows = store.all('SELECT * FROM autoreplies WHERE guild_id = ?', i.guild.id);
          return i.reply({ content: rows.map((r) => `「${r.keyword}」→ ${r.response}`).join('\n') || '沒有設定自動回應。', allowedMentions: { parse: [] } });
        }
        if (!i.member.permissions.has('ManageMessages')) return replyError(i, '需要「管理訊息」權限。');
        const kw = i.options.getString('keyword').toLowerCase();
        if (sub === 'add') {
          const resp = i.options.getString('response');
          if (/@everyone|@here/.test(resp)) return replyError(i, '回應不能有全體提及。');
          store.run('INSERT OR REPLACE INTO autoreplies (guild_id, keyword, response) VALUES (?,?,?)', i.guild.id, kw, resp);
          return i.reply({ content: `🤖 已新增自動回應：有人說「${kw}」就回「${resp}」。`, allowedMentions: { parse: [] } });
        }
        store.run('DELETE FROM autoreplies WHERE guild_id = ? AND keyword = ?', i.guild.id, kw);
        return i.reply(`已移除自動回應「${kw}」。`);
      },
    },
    {
      data: new SlashCommandBuilder().setName('pet').setDescription('群組共養寵物：大家贏排位牠就升級')
        .addSubcommand((c) => c.setName('adopt').setDescription('領養（每個伺服器一隻）').addStringOption((o) => o.setName('name').setDescription('名字').setRequired(true).setMaxLength(20)))
        .addSubcommand((c) => c.setName('status').setDescription('看牠的狀況'))
        .addSubcommand((c) => c.setName('feed').setDescription('餵食（50 金幣，治病、降飢餓）')),
      async execute(i) {
        const sub = i.options.getSubcommand();
        const pet = store.get('SELECT * FROM pet WHERE guild_id = ?', i.guild.id);
        if (sub === 'adopt') {
          if (pet) return replyError(i, `已經有寵物「${pet.name}」了。`);
          store.run('INSERT INTO pet (guild_id, name) VALUES (?, ?)', i.guild.id, i.options.getString('name'));
          return i.reply(`🐣 群組領養了小魔法師「**${i.options.getString('name')}**」！大家贏排位牠就會長大，連輸會生病。`);
        }
        if (!pet) return replyError(i, '還沒有寵物，用 /pet adopt 領養。');
        if (sub === 'feed') {
          const e = store.economy(i.guild.id, i.user.id);
          if (e.coins < 50) return replyError(i, '需要 50 金幣。');
          store.addCoins(i.guild.id, i.user.id, -50);
          store.run('UPDATE pet SET hunger = MAX(0, hunger - 40), sick = 0, loss_streak = 0 WHERE guild_id = ?', i.guild.id);
          return i.reply(`🍖 <@${i.user.id}> 餵了 ${pet.name}，牠${pet.sick ? '病好了，' : ''}吃得很開心！`);
        }
        const mood = pet.sick ? '🤒 生病中' : pet.hunger >= 70 ? '😫 很餓' : pet.hunger >= 40 ? '🙂 還好' : '😄 很開心';
        return i.reply({ embeds: [embed(`🐾 ${pet.name}`, COLORS.fun).addFields(
          { name: '等級', value: `Lv ${pet.level}（${pet.xp}/${pet.level * 100}）`, inline: true },
          { name: '飢餓', value: `${pet.hunger}/100`, inline: true },
          { name: '狀態', value: mood, inline: true },
        ).setFooter({ text: '成員贏一場 +10 經驗；連輸 3 場會生病；每天飢餓 +10' })] });
      },
    },
  ],
  async onComponent(i, [action, id, val]) {
    if (action === 'poll') {
      const p = polls.get(id);
      if (!p) return i.reply({ content: '投票已結束。', ephemeral: true });
      p.votes.set(i.user.id, Number(val));
      return i.update(pollPanel(p));
    }
    if (action === 'rsvp') {
      const s = store.get('SELECT * FROM schedules WHERE id = ?', Number(id));
      if (!s) return i.reply({ content: '找不到這個排程。', ephemeral: true });
      store.run('INSERT OR REPLACE INTO schedule_rsvp (schedule_id, user_id, status) VALUES (?,?,?)', s.id, i.user.id, val);
      return i.update(schedulePanel(s));
    }
  },
  async onMessage(message) {
    if (!message.guild || message.author.bot) return;
    const e = store.economy(message.guild.id, message.author.id);
    if (Date.now() - (e.last_xp || 0) > 60e3) {
      store.addCoins(message.guild.id, message.author.id, 2);
      addXp(message.guild, message.author.id, 15 + Math.floor(Math.random() * 11), message.channel);
    }
    const text = message.content.toLowerCase();
    if (!text) return;
    for (const r of store.all('SELECT * FROM autoreplies WHERE guild_id = ?', message.guild.id)) {
      if (!text.includes(r.keyword)) continue;
      const key = `${message.channelId}:${r.keyword}`;
      if (Date.now() - (autoreplyCooldown.get(key) || 0) < 30e3) continue;
      autoreplyCooldown.set(key, Date.now());
      await message.reply({ content: r.response, allowedMentions: { parse: [] } }).catch(() => {});
      break;
    }
  },
  // 語音時長 → 經驗（每分鐘 3 XP，單次最多 4 小時）
  async onVoiceState(oldState, newState) {
    const member = newState.member || oldState.member;
    if (!member || member.user.bot) return;
    const key = `${member.guild.id}:${member.id}`;
    if (!oldState.channelId && newState.channelId) voiceJoin.set(key, Date.now());
    if (oldState.channelId && !newState.channelId && voiceJoin.has(key)) {
      const mins = Math.min(240, (Date.now() - voiceJoin.get(key)) / 60e3);
      voiceJoin.delete(key);
      if (mins >= 1) addXp(member.guild, member.id, Math.floor(mins * 3), null);
    }
  },
};
