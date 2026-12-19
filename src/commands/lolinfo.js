// 即時對局與玩家查詢：/live /player /history /compare、右鍵「查看 LoL 戰績」
const { SlashCommandBuilder, ContextMenuCommandBuilder, ApplicationCommandType } = require('discord.js');
const riot = require('../riot');
const dd = require('../ddragon');
const store = require('../db');
const stats = require('../lol/stats');
const live = require('../lol/live');
const jobs = require('../jobs');
const { embed, COLORS, rankText, soloEntry, flexEntry, pct, kda, sparkline, ROLE_ZH, QUEUE_ZH, riotIdText } = require('../util');

// 從選項找出要查的帳號：riot_id 字串 > 成員 > 自己
async function target(i) {
  const idStr = i.options.getString?.('riot_id');
  const user = i.options.getUser?.('member') || (i.isUserContextMenuCommand?.() ? i.targetUser : null);
  if (idStr) return riot.resolve(idStr);
  const l = store.link((user || i.user).id);
  if (!l) return null;
  return { puuid: l.puuid, gameName: l.game_name, tagLine: l.tag_line };
}

const riotIdOpt = (o) => o.setName('riot_id').setDescription('Riot ID，例如 名字#TW2（不填就查自己）');
const memberOpt = (o) => o.setName('member').setDescription('或選一位已綁定的成員');

async function profileEmbed(i, acc) {
  await dd.load();
  const [sum, entries, top] = await Promise.all([
    riot.summonerByPuuid(acc.puuid).catch(() => null),
    riot.leagueByPuuid(acc.puuid).catch(() => null),
    riot.topMasteries(acc.puuid, 5).catch(() => []),
  ]);
  await stats.syncMatches(acc.puuid, 20).catch(() => {});
  const rows = stats.rows(acc.puuid, 20);
  const s = stats.summarize(rows);
  const solo = soloEntry(entries);
  const flex = flexEntry(entries);
  const e = embed(`玩家檔案：${riotIdText(acc)}`, COLORS.main);
  if (sum) e.setThumbnail(dd.profileIcon(sum.profileIconId)).setDescription(`召喚師等級 ${sum.summonerLevel}`);
  e.addFields(
    { name: '單雙排', value: solo ? `${rankText(solo)}\n${solo.wins} 勝 ${solo.losses} 敗（${pct(solo.wins / (solo.wins + solo.losses))}）` : '未定級', inline: true },
    { name: '彈性排位', value: flex ? `${rankText(flex)}\n${flex.wins} 勝 ${flex.losses} 敗（${pct(flex.wins / (flex.wins + flex.losses))}）` : '未定級', inline: true },
  );
  if (top?.length) e.addFields({ name: '熟練度最高', value: top.map((m) => `${dd.champName(m.championId)} Lv${m.championLevel}（${m.championPoints.toLocaleString()}）`).join('\n') });
  if (s) {
    e.addFields(
      { name: `近 ${s.games} 場`, value: `勝率 ${pct(s.winrate)} · KDA ${kda(s.k, s.d, s.a)}（${s.k.toFixed(1)}/${s.d.toFixed(1)}/${s.a.toFixed(1)}）\n每分鐘補兵 ${s.csPerMin.toFixed(1)} · 視野 ${s.vision.toFixed(1)}\n走勢 ${s.streak}\nKDA 走勢 ${sparkline(rows.slice().reverse().map((r) => (r.kills + r.assists) / Math.max(1, r.deaths)))}` },
      { name: '最常用英雄', value: s.champs.slice(0, 5).map((c) => `${dd.champName(c.champ_id)} ${c.games} 場 ${pct(c.wins / c.games)} KDA ${kda(c.k, c.d, c.a)}`).join('\n') || '—' },
      { name: '位置分布', value: s.roles.filter(([r]) => r).map(([r, n]) => `${ROLE_ZH[r]} ${pct(n / s.games)}`).join('、') || '—' },
    );
    const tags = stats.styleTags(s);
    if (tags.length) e.addFields({ name: '風格標籤', value: tags.join('、') });
  }
  if (i.guild) {
    const links = (await jobs.guildLinks(i.guild)).filter((l) => l.puuid !== acc.puuid);
    const together = [];
    for (const l of links) {
      const r = store.get(`SELECT COUNT(*) n, SUM(a.win) w FROM user_matches a JOIN user_matches b ON a.match_id = b.match_id AND a.team_id = b.team_id
        WHERE a.puuid = ? AND b.puuid = ?`, acc.puuid, l.puuid);
      if (r.n) together.push(`<@${l.user_id}> 一起 ${r.n} 場，勝率 ${pct(r.w / r.n)}`);
    }
    if (together.length) e.addFields({ name: '群內關係', value: together.slice(0, 8).join('\n') });
  }
  return e;
}

module.exports = {
  name: 'lolinfo',
  commands: [
    {
      data: new SlashCommandBuilder().setName('live').setDescription('查看正在進行的對局分析（需在讀取畫面之後）')
        .addStringOption(riotIdOpt).addUserOption(memberOpt),
      async execute(i) {
        await i.deferReply();
        const acc = await target(i);
        if (!acc) return i.editReply('找不到帳號。請填 Riot ID，或先用 /link 綁定。');
        const g = await riot.activeGame(acc.puuid);
        if (!g) return i.editReply(`**${riotIdText(acc)}** 目前不在遊戲中（選角階段查不到，要進入讀取畫面後才行）。`);
        const quick = await live.analyze(g, { guildId: i.guild?.id, focusPuuid: acc.puuid, deep: false });
        await i.editReply({ content: '⏳ 正在抓近期戰績，稍後自動更新…', embeds: live.buildEmbeds(quick) });
        const full = await live.analyze(g, { guildId: i.guild?.id, focusPuuid: acc.puuid, deep: true });
        await i.editReply({ content: '', embeds: live.buildEmbeds(full) });
        if (i.guild) live.startTimeline(i.channel, i.guild.id, g.gameId, g.gameStartTime, full.timeline, i.user.id);
      },
    },
    {
      data: new SlashCommandBuilder().setName('player').setDescription('查詢玩家檔案：段位、常用英雄、風格')
        .addStringOption(riotIdOpt).addUserOption(memberOpt),
      async execute(i) {
        await i.deferReply();
        const acc = await target(i);
        if (!acc) return i.editReply('找不到帳號。請填 Riot ID，或先用 /link 綁定。');
        return i.editReply({ embeds: [await profileEmbed(i, acc)] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('history').setDescription('最近的對局清單')
        .addStringOption(riotIdOpt).addUserOption(memberOpt)
        .addIntegerOption((o) => o.setName('count').setDescription('場數（5～20）').setMinValue(5).setMaxValue(20)),
      async execute(i) {
        await i.deferReply();
        await dd.load();
        const acc = await target(i);
        if (!acc) return i.editReply('找不到帳號。');
        const n = i.options.getInteger('count') || 10;
        await stats.syncMatches(acc.puuid, n);
        const rows = stats.rows(acc.puuid, n);
        if (!rows.length) return i.editReply('沒有找到近期對局。');
        const lines = rows.map((r) => `${r.win ? '✅' : '❌'} ${dd.champName(r.champ_id)} · ${r.kills}/${r.deaths}/${r.assists} · ${QUEUE_ZH[r.queue] || r.queue} · ${Math.round(r.duration / 60)} 分 · <t:${Math.floor(r.ts / 1000)}:R>`);
        return i.editReply({ embeds: [embed(`最近 ${rows.length} 場：${riotIdText(acc)}`).setDescription(lines.join('\n'))] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('compare').setDescription('並排比較兩位玩家')
        .addStringOption((o) => o.setName('a').setDescription('玩家 A 的 Riot ID').setRequired(true))
        .addStringOption((o) => o.setName('b').setDescription('玩家 B 的 Riot ID').setRequired(true)),
      async execute(i) {
        await i.deferReply();
        await dd.load();
        const accs = await Promise.all([riot.resolve(i.options.getString('a')), riot.resolve(i.options.getString('b'))]);
        if (accs.some((a) => !a)) return i.editReply('其中一個 Riot ID 找不到。');
        const e = embed('玩家比較', COLORS.main);
        for (const acc of accs) {
          await stats.syncMatches(acc.puuid, 20).catch(() => {});
          const s = stats.summarize(stats.rows(acc.puuid, 20));
          const solo = soloEntry(await riot.leagueByPuuid(acc.puuid).catch(() => null));
          e.addFields({
            name: riotIdText(acc), inline: true,
            value: [`段位：${rankText(solo)}`, s ? `近 ${s.games} 場勝率 ${pct(s.winrate)}` : '無近期資料',
              s ? `KDA ${kda(s.k, s.d, s.a)}` : '', s ? `補兵/分 ${s.csPerMin.toFixed(1)}` : '', s ? `視野 ${s.vision.toFixed(1)}` : '',
              s?.champs[0] ? `主力 ${dd.champName(s.champs[0].champ_id)}` : ''].filter(Boolean).join('\n'),
          });
        }
        return i.editReply({ embeds: [e] });
      },
    },
    {
      data: new ContextMenuCommandBuilder().setName('查看 LoL 戰績').setType(ApplicationCommandType.User),
      async execute(i) {
        await i.deferReply({ ephemeral: true });
        const acc = await target(i);
        if (!acc) return i.editReply('這位成員還沒綁定英雄聯盟帳號。');
        return i.editReply({ embeds: [await profileEmbed(i, acc)] });
      },
    },
  ],
  async onComponent(i, args) {
    return live.onComponent(i, args);
  },
  profileEmbed,
  target,
};
