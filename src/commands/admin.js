// 管理與說明：/setup /help /stop
const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const store = require('../db');
const activities = require('../activities');
const music = require('../music');
const { embed, COLORS, replyError, isAdmin } = require('../util');

const TYPE_ZH = { music: '播歌', live: '對局時間軸提醒', prank: '整人效果', game: '遊戲', team: '自訂分隊', poll: '投票/預測/揪團' };

function canStop(i, a) {
  if (isAdmin(i.member)) return true;
  if (a.ownerId === i.user.id) return true;
  if (a.type === 'prank' && a.targetId === i.user.id) return true; // 被整的人隨時可以停
  if (a.type === 'music') {
    const s = store.settings(i.guild.id);
    if (s.dj_role && i.member.roles.cache.has(s.dj_role)) return true;
    if (music.state(i.guild.id)?.current?.requester === i.user.id) return true;
  }
  return false;
}

// 播歌：沒權限的人改成投票，語音頻道過半同意就停
async function musicStopVote(i) {
  const q = music.state(i.guild.id);
  if (!q || i.member.voice?.channelId !== q.voiceChannelId) return '你要在同一個語音頻道才能投票停止。';
  q.stopVotes ||= new Set();
  q.stopVotes.add(i.user.id);
  const ch = i.guild.channels.cache.get(q.voiceChannelId);
  const need = Math.ceil(ch.members.filter((m) => !m.user.bot).size / 2);
  if (q.stopVotes.size >= need) {
    await activities.stop(i.guild.id, 'music', 'vote');
    return `⏹️ 停止投票通過（${q.stopVotes.size}/${need}），已停止播歌。`;
  }
  return `🗳️ 停止播歌投票 ${q.stopVotes.size}/${need}`;
}

async function stopOne(i, a) {
  if (!canStop(i, a)) {
    if (a.type === 'music') return musicStopVote(i);
    return `你不能停止「${a.label}」（只有發起人${a.type === 'prank' ? '、被整的人' : ''}或管理員可以）。`;
  }
  await activities.stop(i.guild.id, a.id, 'stopped');
  await i.channel?.send({ content: `⏹️ <@${i.user.id}> 停止了「${a.label}」`, allowedMentions: { parse: [] } }).catch(() => {});
  return `已停止「${a.label}」。`;
}

const HELP = {
  start: ['新手上路', '1. `/link riot_id:名字#TW2` 綁定帳號（依指示換頭像驗證）\n2. `/autolive state:開啟` 開局自動推送分析\n3. 任何進行中的功能都能用 `/stop` 停止\n\n管理員先用 `/setup` 設定戰報頻道、語音頻道、DJ 身分組。'],
  lol: ['英雄聯盟', '`/live` 對局分析（讀取畫面後）· `/autolive` 自動推送\n`/player` 玩家檔案 · `/history` 近期對局 · `/compare` 比較兩人\n`/leaderboard` 群內排行 · `/duo` 雙排速配 · `/pool` 英雄池建議\n`/build` 出裝 · `/counter` 克制 · `/nemesis` 剋星苦主\n`/lpgraph` 段位走勢 · `/goal` 段位目標 · `/achievements` 成就\n`/rotation` 免費英雄 · `/status` 伺服器狀態 · `/predict` 神算排行\n右鍵成員 → 應用程式 →「查看 LoL 戰績」'],
  team: ['自訂與揪團', '`/team start` 開報名面板 → 按鈕加入、選位置 → 分隊 → 開打\n模式：平衡、位置、隊長選人、隨機\n`/team result` 記錄勝方（群內 Elo）· `/team elo` 排名 · `/team setscore` 手動實力分\n`/customrule` 自訂局特殊規則 · `/lfg` 揪團（滿人開臨時語音）· `/schedule` 開黑排程'],
  chicken: ['菜雞名單', '`/chicken add riot_id reason` 加入 · `/chicken vote` +1 · `/chicken list` · `/chicken info` · `/chicken remove`\n排到名單上的人，進入讀取畫面後會在戰報發警告（選角時 Riot 規定不能查）。'],
  music: ['播歌', '`/play` 點歌 · `/skip` · `/voteskip` · `/queue` · `/nowplaying`\n`/pause` `/resume` `/loop` `/shuffle` `/volume` · `/lyrics` 歌詞連結\n`/playlist save|load|list|delete`（存成「開打」= 自訂開打時自動播）\n`/stop music` 停止並離開'],
  fun: ['趣味與整人', '整人只對 `/prank optin` 的人有效，被整的人隨時 `/stop prank` 解除\n`/nickroulette` 暱稱輪盤 · `/parrot` 鸚鵡模式 · `/airhorn` 喇叭突襲\n`/roast` 戰績吐槽 · `/mindread` 讀心術 · `/giveaway` 抽獎（嘿嘿）\n`/fortune` 運勢 · `/duel` 決鬥 · `/guess` 猜英雄 · `/trivia` 問答\n`/random` 隨機英雄挑戰 · `/undercover` 誰是臥底'],
  social: ['社群', '`/daily` 簽到 · `/shop` 商店（名字顏色、稱號）· `/rank` 等級\n`/quote` 名言（右鍵訊息 →「加入名言」）· `/birthday` 生日\n`/remind` 提醒 · `/poll` 投票 · `/ask` 匿名提問 · `/autoreply` 自動回應 · `/pet` 群組寵物\n`/me` 我的資料'],
  stop: ['停止指令', '`/stop` 列出所有進行中的活動，按鈕逐項停止\n`/stop target:播歌` 等直接停止某類\n`/stop target:我的開局推播` 關掉自己的自動推播\n`/stop target:全部` 管理員緊急停止所有活動'],
};

module.exports = {
  name: 'admin',
  commands: [
    {
      data: new SlashCommandBuilder().setName('setup').setDescription('（管理員）設定 tiapot')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addChannelOption((o) => o.setName('report_channel').setDescription('戰報頻道（開局分析、賽後戰報、週報）').addChannelTypes(ChannelType.GuildText))
        .addChannelOption((o) => o.setName('voice_blue').setDescription('自訂藍隊語音頻道').addChannelTypes(ChannelType.GuildVoice))
        .addChannelOption((o) => o.setName('voice_red').setDescription('自訂紅隊語音頻道').addChannelTypes(ChannelType.GuildVoice))
        .addChannelOption((o) => o.setName('voice_lobby').setDescription('大廳語音頻道（結束後拉回）').addChannelTypes(ChannelType.GuildVoice))
        .addRoleOption((o) => o.setName('dj_role').setDescription('DJ 身分組（可直接跳歌、停歌）'))
        .addBooleanOption((o) => o.setName('pranks').setDescription('開啟整人功能'))
        .addIntegerOption((o) => o.setName('chicken_limit').setDescription('每人每天最多新增幾筆菜雞').setMinValue(1).setMaxValue(50))
        .addBooleanOption((o) => o.setName('daily_image').setDescription('每天中午貼一張英雄原畫')),
      async execute(i) {
        const map = { report_channel: 'channel', voice_blue: 'channel', voice_red: 'channel', voice_lobby: 'channel', dj_role: 'role' };
        for (const [k, t] of Object.entries(map)) {
          const v = t === 'channel' ? i.options.getChannel(k) : i.options.getRole(k);
          if (v) store.setSetting(i.guild.id, k, v.id);
        }
        if (i.options.getBoolean('pranks') !== null) store.setSetting(i.guild.id, 'pranks_enabled', i.options.getBoolean('pranks') ? 1 : 0);
        if (i.options.getBoolean('daily_image') !== null) store.setSetting(i.guild.id, 'daily_image', i.options.getBoolean('daily_image') ? 1 : 0);
        if (i.options.getInteger('chicken_limit')) store.setSetting(i.guild.id, 'chicken_daily_limit', i.options.getInteger('chicken_limit'));
        const s = store.settings(i.guild.id);
        const ch = (id) => (id ? `<#${id}>` : '未設定');
        return i.reply({ embeds: [embed('⚙️ tiapot 設定', COLORS.main).addFields(
          { name: '戰報頻道', value: ch(s.report_channel), inline: true },
          { name: '藍隊語音', value: ch(s.voice_blue), inline: true },
          { name: '紅隊語音', value: ch(s.voice_red), inline: true },
          { name: '大廳語音', value: ch(s.voice_lobby), inline: true },
          { name: 'DJ 身分組', value: s.dj_role ? `<@&${s.dj_role}>` : '未設定', inline: true },
          { name: '整人功能', value: s.pranks_enabled ? '開' : '關', inline: true },
          { name: '菜雞每日上限', value: String(s.chicken_daily_limit), inline: true },
          { name: '每日一圖', value: s.daily_image ? '開' : '關', inline: true },
        )] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('help').setDescription('tiapot 使用說明'),
      async execute(i) {
        return i.reply(helpPayload('start'));
      },
    },
    {
      data: new SlashCommandBuilder().setName('stop').setDescription('停止正在進行的功能（不填 = 列出全部）')
        .addStringOption((o) => o.setName('target').setDescription('要停止的類型').addChoices(
          { name: '播歌', value: 'music' }, { name: '對局時間軸提醒', value: 'live' }, { name: '我身上的整人效果', value: 'prank' },
          { name: '遊戲（決鬥、猜英雄、問答、臥底、抽獎）', value: 'game' }, { name: '自訂分隊', value: 'team' },
          { name: '投票、預測、揪團', value: 'poll' }, { name: '我的開局推播', value: 'autolive' }, { name: '全部（管理員）', value: 'all' })),
      async execute(i) {
        const t = i.options.getString('target');
        if (t === 'autolive') {
          store.run('UPDATE links SET autolive = 0 WHERE user_id = ?', i.user.id);
          return i.reply({ content: `<@${i.user.id}> 已關閉自己的開局自動推播。`, allowedMentions: { parse: [] } });
        }
        if (t === 'all') {
          if (!isAdmin(i.member)) return replyError(i, '只有管理員可以停止全部。');
          const all = activities.list(i.guild.id);
          for (const a of all) await activities.stop(i.guild.id, a.id, 'stopped');
          return i.reply(`⏹️ 已停止全部 ${all.length} 個活動。`);
        }
        let list = activities.list(i.guild.id, t || undefined);
        if (t === 'prank' && !isAdmin(i.member)) list = list.filter((a) => a.targetId === i.user.id || a.ownerId === i.user.id);
        if (!list.length) return i.reply({ content: t ? `目前沒有進行中的${TYPE_ZH[t]}。` : '目前沒有進行中的活動。', ephemeral: true });
        if (t && list.length === 1) return i.reply({ content: await stopOne(i, list[0]), allowedMentions: { parse: [] } });
        if (t === 'prank') {
          const msgs = [];
          for (const a of list) msgs.push(await stopOne(i, a));
          return i.reply({ content: msgs.join('\n'), allowedMentions: { parse: [] } });
        }
        const shown = list.slice(0, 20);
        const rows = [];
        for (let k = 0; k < shown.length; k += 5) {
          rows.push(new ActionRowBuilder().addComponents(shown.slice(k, k + 5).map((a) => new ButtonBuilder().setCustomId(`admin:stop:${a.id}`).setLabel(`停止：${a.label}`.slice(0, 80)).setStyle(ButtonStyle.Danger))));
        }
        const lines = shown.map((a) => `• **${a.label}**（${TYPE_ZH[a.type]}）${a.ownerId ? ` · 發起：<@${a.ownerId}>` : ''} · <t:${Math.floor(a.startedAt / 1000)}:R>`);
        return i.reply({ embeds: [embed('進行中的活動', COLORS.warn).setDescription(lines.join('\n'))], components: rows, allowedMentions: { parse: [] } });
      },
    },
  ],
  async onComponent(i, [action, id]) {
    if (action === 'help') return i.update(helpPayload(i.values[0]));
    if (action === 'stop') {
      const a = activities.get(i.guild.id, id);
      if (!a) return i.reply({ content: '這個活動已經結束了。', ephemeral: true });
      return i.reply({ content: await stopOne(i, a), allowedMentions: { parse: [] } });
    }
  },
};

function helpPayload(key) {
  const [title, body] = HELP[key];
  return {
    embeds: [embed(`📖 tiapot 說明：${title}`, COLORS.main).setDescription(body).setFooter({ text: '輸入 / 就會跳出所有指令與參數提示' })],
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('admin:help').setPlaceholder('選擇分類')
      .addOptions(Object.entries(HELP).map(([value, [label]]) => ({ label, value, default: value === key }))))],
  };
}
