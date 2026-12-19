// 菜雞名單：/chicken add|list|info|vote|remove（只在本群可見；開局讀取畫面後才會警告）
const { SlashCommandBuilder } = require('discord.js');
const riot = require('../riot');
const store = require('../db');
const { embed, COLORS, replyError, isAdmin, riotIdText } = require('../util');

const BAD = /(\d[\d\s-]{7,}\d)|https?:\/\/|www\.|@everyone|@here|住|地址|電話|line\s*id|ig\s*[:：]/i;
const DAY = 86400e3;

function status(row) {
  const last = row.last_report || row.created;
  return Date.now() - last > 90 * DAY ? '觀察中' : '有效';
}

module.exports = {
  name: 'chicken',
  commands: [{
    data: new SlashCommandBuilder().setName('chicken').setDescription('菜雞名單')
      .addSubcommand((c) => c.setName('add').setDescription('把雷隊友加入名單')
        .addStringOption((o) => o.setName('riot_id').setDescription('名字#TAG').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('原因（限遊戲內行為，例如 掛機、送頭、罵人）').setRequired(true).setMaxLength(60)))
      .addSubcommand((c) => c.setName('list').setDescription('列出本群名單'))
      .addSubcommand((c) => c.setName('info').setDescription('看某人被誰加入、原因')
        .addStringOption((o) => o.setName('riot_id').setDescription('名字#TAG').setRequired(true)))
      .addSubcommand((c) => c.setName('vote').setDescription('我也遇過他（+1）')
        .addStringOption((o) => o.setName('riot_id').setDescription('名字#TAG').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('補充原因').setMaxLength(60)))
      .addSubcommand((c) => c.setName('remove').setDescription('移出名單（加入者或管理員）')
        .addStringOption((o) => o.setName('riot_id').setDescription('名字#TAG').setRequired(true))),
    async execute(i) {
      const sub = i.options.getSubcommand();
      const g = i.guild.id;
      if (sub === 'list') {
        const rows = store.all(`SELECT c.*, (SELECT COUNT(*) FROM chicken_votes v WHERE v.guild_id = c.guild_id AND v.puuid = c.puuid) votes
          FROM chicken c WHERE guild_id = ? ORDER BY votes DESC, created DESC LIMIT 40`, g);
        const lines = rows.map((r) => `🐔 **${r.riot_id}** · ${r.votes + 1} 人回報 · ${r.reason} · ${status(r)}`);
        return i.reply({ embeds: [embed(`菜雞名單（${rows.length}）`, COLORS.warn).setDescription(lines.join('\n') || '名單是空的，大家運氣不錯。')], ephemeral: true });
      }
      await i.deferReply({ ephemeral: true });
      const acc = await riot.resolve(i.options.getString('riot_id'));
      if (!acc) return i.editReply('找不到這個 Riot ID。');
      const rid = riotIdText(acc);
      const row = store.get('SELECT * FROM chicken WHERE guild_id = ? AND puuid = ?', g, acc.puuid);
      const reason = i.options.getString('reason');
      if (reason && BAD.test(reason)) return i.editReply('原因只能寫遊戲內行為，不能包含電話、網址或個人資料。');
      if (sub === 'add') {
        if (row) return i.editReply(`${rid} 已經在名單上了，用 /chicken vote 幫他 +1。`);
        const limit = store.settings(g).chicken_daily_limit;
        const today = store.get('SELECT COUNT(*) n FROM chicken WHERE guild_id = ? AND added_by = ? AND created > ?', g, i.user.id, Date.now() - DAY).n;
        if (today >= limit) return i.editReply(`你今天已經新增 ${today} 筆，達到上限（${limit}）。`);
        store.run('INSERT INTO chicken (guild_id, puuid, riot_id, added_by, reason, created, last_report) VALUES (?,?,?,?,?,?,?)', g, acc.puuid, rid, i.user.id, reason, Date.now(), Date.now());
        return i.editReply(`🐔 已把 **${rid}** 加入菜雞名單（原因：${reason}）。之後排到他，開局會發警告。`);
      }
      if (!row) return i.editReply(`${rid} 不在名單上。`);
      if (sub === 'info') {
        const votes = store.all('SELECT * FROM chicken_votes WHERE guild_id = ? AND puuid = ?', g, acc.puuid);
        const e = embed(`🐔 ${rid}`, COLORS.warn).addFields(
          { name: '加入者', value: `<@${row.added_by}>（<t:${Math.floor(row.created / 1000)}:R>）`, inline: true },
          { name: '狀態', value: status(row), inline: true },
          { name: '原因', value: [row.reason, ...votes.map((v) => `<@${v.user_id}>：${v.reason || '+1'}`)].join('\n').slice(0, 1024) },
        );
        return i.editReply({ embeds: [e] });
      }
      if (sub === 'vote') {
        if (row.added_by === i.user.id) return i.editReply('你就是加入者，不能自己 +1。');
        store.run('INSERT OR REPLACE INTO chicken_votes (guild_id, puuid, user_id, reason, ts) VALUES (?,?,?,?,?)', g, acc.puuid, i.user.id, reason || null, Date.now());
        store.run('UPDATE chicken SET last_report = ? WHERE guild_id = ? AND puuid = ?', Date.now(), g, acc.puuid);
        return i.editReply(`已為 ${rid} +1。`);
      }
      if (sub === 'remove') {
        if (row.added_by !== i.user.id && !isAdmin(i.member)) return replyError(i, '只有加入者或管理員可以移除。');
        store.run('DELETE FROM chicken WHERE guild_id = ? AND puuid = ?', g, acc.puuid);
        store.run('DELETE FROM chicken_votes WHERE guild_id = ? AND puuid = ?', g, acc.puuid);
        return i.editReply(`已把 ${rid} 移出名單。`);
      }
    },
  }],
};
