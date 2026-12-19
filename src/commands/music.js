// 播歌指令
const { SlashCommandBuilder } = require('discord.js');
const music = require('../music');
const store = require('../db');
const { embed, COLORS, replyError, shuffle } = require('../util');

function canControl(i, q) {
  const s = store.settings(i.guild.id);
  return i.member.permissions.has('ManageGuild') || (s.dj_role && i.member.roles.cache.has(s.dj_role)) || q?.current?.requester === i.user.id;
}

function inSameVoice(i, q) {
  return i.member.voice?.channelId && (!q || q.voiceChannelId === i.member.voice.channelId);
}

const simple = (name, desc, fn) => ({
  data: new SlashCommandBuilder().setName(name).setDescription(desc),
  async execute(i) {
    const q = music.state(i.guild.id);
    if (!q) return replyError(i, '現在沒有在播歌。');
    return fn(i, q);
  },
});

module.exports = {
  name: 'music',
  commands: [
    {
      data: new SlashCommandBuilder().setName('play').setDescription('點歌（歌名或連結）')
        .addStringOption((o) => o.setName('query').setDescription('歌名、SoundCloud/Bandcamp 連結或音檔網址').setRequired(true)),
      async execute(i) {
        const vc = i.member.voice?.channelId;
        if (!vc) return replyError(i, '先進一個語音頻道再點歌。');
        await i.deferReply();
        try {
          const r = await music.add(i.guild, vc, i.channelId, i.options.getString('query'), i.user.id);
          const t = r.added[0];
          return i.editReply(r.playlistName ? `📃 已加入歌單「${r.playlistName}」共 ${r.added.length} 首。` : `🎵 已加入：**${t.info.title}**（${music.fmtTime(t.info.length)}）· 佇列第 ${r.position} 首`);
        } catch (e) {
          return i.editReply(`⚠️ ${e.message}`);
        }
      },
    },
    simple('skip', '跳過這首（DJ、點歌者或管理員）', async (i, q) => {
      if (!canControl(i, q)) return replyError(i, '你沒有權限直接跳過，請用 /voteskip。');
      await music.skip(i.guild.id);
      return i.reply('⏭️ 已跳過。');
    }),
    simple('voteskip', '投票跳過（語音頻道過半數同意）', async (i, q) => {
      if (!inSameVoice(i, q)) return replyError(i, '你要在同一個語音頻道才能投票。');
      q.votes.add(i.user.id);
      const ch = i.guild.channels.cache.get(q.voiceChannelId);
      const need = Math.ceil((ch.members.filter((m) => !m.user.bot).size) / 2);
      if (q.votes.size >= need) {
        await music.skip(i.guild.id);
        return i.reply(`⏭️ 投票通過（${q.votes.size}/${need}），已跳過。`);
      }
      return i.reply(`🗳️ 跳過投票 ${q.votes.size}/${need}`);
    }),
    simple('queue', '查看佇列', async (i, q) => {
      const lines = q.tracks.slice(0, 15).map((t, n) => `${n + 1}. ${t.info.title}（${music.fmtTime(t.info.length)}）· <@${t.requester}>`);
      return i.reply({ embeds: [embed('🎶 播放佇列', COLORS.fun).setDescription(`正在播：**${q.current?.info.title || '—'}**\n\n${lines.join('\n') || '佇列是空的'}${q.tracks.length > 15 ? `\n…還有 ${q.tracks.length - 15} 首` : ''}`).setFooter({ text: `重複：${{ off: '關', track: '單曲', queue: '整個佇列' }[q.loop]} · 音量 ${q.volume}` })] });
    }),
    simple('nowplaying', '目前播放的歌', async (i, q) => {
      if (!q.current) return replyError(i, '現在沒有歌在播。');
      const pos = q.player.position || 0;
      const len = q.current.info.length;
      const n = Math.round((pos / Math.max(1, len)) * 20);
      return i.reply(`🎵 **${q.current.info.title}** — ${q.current.info.author}\n${'▬'.repeat(n)}🔘${'▬'.repeat(20 - n)} ${music.fmtTime(pos)} / ${music.fmtTime(len)}\n點歌：<@${q.current.requester}>${q.current.info.uri ? `\n${q.current.info.uri}` : ''}`);
    }),
    simple('pause', '暫停', async (i, q) => { await q.player.setPaused(true); return i.reply('⏸️ 已暫停。'); }),
    simple('resume', '繼續播放', async (i, q) => { await q.player.setPaused(false); return i.reply('▶️ 繼續播放。'); }),
    {
      data: new SlashCommandBuilder().setName('loop').setDescription('重複模式')
        .addStringOption((o) => o.setName('mode').setDescription('模式').setRequired(true).addChoices({ name: '關閉', value: 'off' }, { name: '單曲重複', value: 'track' }, { name: '整個佇列重複', value: 'queue' })),
      async execute(i) {
        const q = music.state(i.guild.id);
        if (!q) return replyError(i, '現在沒有在播歌。');
        q.loop = i.options.getString('mode');
        return i.reply(`🔁 重複模式：${{ off: '關閉', track: '單曲重複', queue: '整個佇列重複' }[q.loop]}`);
      },
    },
    simple('shuffle', '隨機打亂佇列', async (i, q) => { q.tracks = shuffle(q.tracks); return i.reply('🔀 已打亂佇列。'); }),
    {
      data: new SlashCommandBuilder().setName('volume').setDescription('音量 0～100')
        .addIntegerOption((o) => o.setName('value').setDescription('0～100').setRequired(true).setMinValue(0).setMaxValue(100)),
      async execute(i) {
        const q = music.state(i.guild.id);
        if (!q) return replyError(i, '現在沒有在播歌。');
        q.volume = i.options.getInteger('value');
        await q.player.setGlobalVolume(q.volume);
        return i.reply(`🔊 音量 ${q.volume}`);
      },
    },
    simple('lyrics', '找目前歌曲的歌詞連結', async (i, q) => {
      if (!q.current) return replyError(i, '現在沒有歌在播。');
      const term = encodeURIComponent(`${q.current.info.title} ${q.current.info.author}`);
      return i.reply(`📝 歌詞搜尋：https://genius.com/search?q=${term}\n（歌詞有版權，所以 bot 只提供連結）`);
    }),
    {
      data: new SlashCommandBuilder().setName('playlist').setDescription('群組歌單')
        .addSubcommand((c) => c.setName('save').setDescription('把目前佇列存成歌單（名稱「開打」= 自訂開打時自動播）').addStringOption((o) => o.setName('name').setDescription('歌單名稱').setRequired(true).setMaxLength(30)))
        .addSubcommand((c) => c.setName('load').setDescription('載入歌單').addStringOption((o) => o.setName('name').setDescription('歌單名稱').setRequired(true)))
        .addSubcommand((c) => c.setName('list').setDescription('列出歌單'))
        .addSubcommand((c) => c.setName('delete').setDescription('刪除歌單').addStringOption((o) => o.setName('name').setDescription('歌單名稱').setRequired(true))),
      async execute(i) {
        const sub = i.options.getSubcommand();
        const name = i.options.getString('name');
        if (sub === 'list') {
          const rows = store.all('SELECT name, tracks FROM playlists WHERE guild_id = ?', i.guild.id);
          return i.reply({ embeds: [embed('群組歌單').setDescription(rows.map((r) => `• ${r.name}（${JSON.parse(r.tracks).length} 首）`).join('\n') || '還沒有歌單')] });
        }
        if (sub === 'save') {
          const q = music.state(i.guild.id);
          const all = q ? [q.current, ...q.tracks].filter(Boolean) : [];
          if (!all.length) return replyError(i, '佇列是空的，先點幾首歌。');
          const tracks = all.map((t) => t.info.uri || `${t.info.title} ${t.info.author}`);
          store.run('INSERT OR REPLACE INTO playlists (guild_id, name, tracks, created_by) VALUES (?,?,?,?)', i.guild.id, name, JSON.stringify(tracks), i.user.id);
          return i.reply(`💾 已存成歌單「${name}」（${tracks.length} 首）。`);
        }
        if (sub === 'delete') {
          store.run('DELETE FROM playlists WHERE guild_id = ? AND name = ?', i.guild.id, name);
          return i.reply({ content: `已刪除歌單「${name}」。`, ephemeral: true });
        }
        const row = store.get('SELECT tracks FROM playlists WHERE guild_id = ? AND name = ?', i.guild.id, name);
        if (!row) return replyError(i, '找不到這個歌單。');
        const vc = i.member.voice?.channelId;
        if (!vc) return replyError(i, '先進語音頻道。');
        await i.deferReply();
        let ok = 0;
        for (const t of JSON.parse(row.tracks)) {
          if (await music.add(i.guild, vc, i.channelId, t, i.user.id).then(() => true).catch(() => false)) ok++;
        }
        return i.editReply(`📃 已載入歌單「${name}」：${ok} 首。`);
      },
    },
  ],
};
