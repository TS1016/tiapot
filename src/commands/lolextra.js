// 英雄聯盟延伸功能
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType } = require('discord.js');
const riot = require('../riot');
const dd = require('../ddragon');
const store = require('../db');
const stats = require('../lol/stats');
const jobs = require('../jobs');
const activities = require('../activities');
const { ACHIEVEMENTS } = require('../lol/postgame');
const { embed, COLORS, pct, kda, rankText, soloEntry, tierScore, TIERS, TIER_ZH, ROLE_ZH, sparkline, pick, replyError } = require('../util');

const roleChoices = Object.entries(ROLE_ZH).filter(([k]) => k).map(([value, name]) => ({ name, value }));
const champOpt = (o) => o.setName('champion').setDescription('英雄名稱').setRequired(true).setAutocomplete(true);
const memberOpt = (o) => o.setName('member').setDescription('成員（不填 = 自己）');

function linkOf(i) {
  const u = i.options.getUser('member') || i.user;
  return { user: u, link: store.link(u.id) };
}

async function champAutocomplete(i) {
  await dd.load();
  const q = i.options.getFocused().toLowerCase();
  const list = dd.allChamps().filter((c) => !q || c.name.toLowerCase().includes(q) || c.key.toLowerCase().includes(q)).slice(0, 25);
  return i.respond(list.map((c) => ({ name: `${c.name}（${c.key}）`, value: c.key })));
}

const tempVoice = new Set();
const lfgs = new Map();

const CUSTOM_RULES = [
  '全員只能玩射手', '不准回家（除非死掉）', '只能出輔助裝', '全員隨機英雄，抽到什麼玩什麼', '禁止使用閃現', '只能出一件鞋子以外的同名裝備…開玩笑，只准出 3 件裝',
  '上路單挑先拿一血的隊伍獲勝', '全員玩同一隻英雄（克隆模式）', '只能用英雄名字第一個字是同一個字的英雄', '打野不准打野怪，只能 gank',
  '每個人只能用自己最少玩的英雄', '所有人必須跟著同一路走（五人抱團）', '小兵擊殺數最高的人獲勝，與輸贏無關',
];

module.exports = {
  name: 'lolextra',
  commands: [
    {
      data: new SlashCommandBuilder().setName('leaderboard').setDescription('群內排行榜')
        .addStringOption((o) => o.setName('type').setDescription('排行項目').setRequired(true).addChoices(
          { name: '段位', value: 'rank' }, { name: '本週勝率（5 場以上）', value: 'winrate' },
          { name: '本週場數', value: 'games' }, { name: '本週陣亡（平均）', value: 'deaths' })),
      async execute(i) {
        await i.deferReply();
        const type = i.options.getString('type');
        const links = await jobs.guildLinks(i.guild);
        let lines = [];
        if (type === 'rank') {
          const arr = [];
          for (const l of links) {
            const solo = soloEntry(await riot.leagueByPuuid(l.puuid).catch(() => null));
            arr.push({ l, solo, s: solo ? tierScore(solo.tier, solo.rank, solo.leaguePoints) * 1000 + solo.leaguePoints : -1 });
          }
          lines = arr.sort((a, b) => b.s - a.s).map((x, n) => `${n + 1}. <@${x.l.user_id}> ${rankText(x.solo)}`);
        } else {
          const since = Date.now() - 7 * 86400e3;
          const arr = links.map((l) => ({ l, s: stats.summarize(stats.rows(l.puuid, 500, { sinceTs: since })) })).filter((x) => x.s);
          if (type === 'winrate') lines = arr.filter((x) => x.s.games >= 5).sort((a, b) => b.s.winrate - a.s.winrate).map((x, n) => `${n + 1}. <@${x.l.user_id}> ${pct(x.s.winrate)}（${x.s.games} 場）`);
          if (type === 'games') lines = arr.sort((a, b) => b.s.games - a.s.games).map((x, n) => `${n + 1}. <@${x.l.user_id}> ${x.s.games} 場`);
          if (type === 'deaths') lines = arr.sort((a, b) => b.s.d - a.s.d).map((x, n) => `${n + 1}. <@${x.l.user_id}> 平均 ${x.s.d.toFixed(1)} 死`);
        }
        return i.editReply({ embeds: [embed('🏅 群內排行榜').setDescription(lines.slice(0, 25).join('\n') || '還沒有資料（成員要先 /link 綁定）')] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('duo').setDescription('雙排速配度（不填 B = 幫 A 找最佳拍檔）')
        .addUserOption((o) => o.setName('a').setDescription('成員 A').setRequired(true))
        .addUserOption((o) => o.setName('b').setDescription('成員 B')),
      async execute(i) {
        await i.deferReply();
        const a = store.link(i.options.getUser('a').id);
        if (!a) return i.editReply('成員 A 還沒綁定。');
        const pair = (x, y) => store.get(`SELECT COUNT(*) n, SUM(a.win) w FROM user_matches a JOIN user_matches b ON a.match_id = b.match_id AND a.team_id = b.team_id
          WHERE a.puuid = ? AND b.puuid = ?`, x.puuid, y.puuid);
        const bUser = i.options.getUser('b');
        if (bUser) {
          const b = store.link(bUser.id);
          if (!b) return i.editReply('成員 B 還沒綁定。');
          const r = pair(a, b);
          if (!r.n) return i.editReply('資料裡找不到他們一起打的對局（bot 會持續累積）。');
          const solo = (l) => stats.summarize(stats.rows(l.puuid, 100))?.winrate ?? 0.5;
          const boost = r.w / r.n - (solo(a) + solo(b)) / 2;
          return i.editReply(`👫 <@${a.user_id}> + <@${b.user_id}>：一起 ${r.n} 場，勝率 **${pct(r.w / r.n)}**（比兩人平時${boost >= 0 ? '高' : '低'} ${pct(Math.abs(boost))}）。${r.n >= 10 && boost > 0.05 ? '天作之合！' : r.n >= 10 && boost < -0.05 ? '建議分開打…' : ''}`);
        }
        const links = (await jobs.guildLinks(i.guild)).filter((l) => l.user_id !== a.user_id);
        const res = links.map((l) => ({ l, r: pair(a, l) })).filter((x) => x.r.n >= 3).sort((x, y) => y.r.w / y.r.n - x.r.w / x.r.n);
        if (!res.length) return i.editReply('還沒有足夠的雙排資料（每組至少 3 場）。');
        return i.editReply({ embeds: [embed(`最佳拍檔：${i.options.getUser('a').displayName}`).setDescription(res.slice(0, 10).map((x, n) => `${n + 1}. <@${x.l.user_id}> ${x.r.n} 場 ${pct(x.r.w / x.r.n)}`).join('\n'))] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('build').setDescription('英雄熱門出裝（統計自 bot 累積的對局）')
        .addStringOption(champOpt).addStringOption((o) => o.setName('role').setDescription('位置').addChoices(...roleChoices)),
      autocomplete: champAutocomplete,
      async execute(i) {
        await dd.load();
        const c = dd.findChamp(i.options.getString('champion'));
        if (!c) return replyError(i, '找不到這隻英雄。');
        const role = i.options.getString('role');
        const rows = store.all(`SELECT items, win FROM builds WHERE champ_id = ? ${role ? 'AND role = ?' : ''}`, ...(role ? [c.id, role] : [c.id]));
        if (rows.length < 5) return i.reply(`${c.name} 的資料還不夠（目前 ${rows.length} 場）。bot 會隨大家打的對局慢慢累積。`);
        const itemCount = new Map();
        const combo = new Map();
        for (const r of rows) {
          const items = JSON.parse(r.items).filter((id) => (dd.item(id)?.gold || 0) >= 2000);
          for (const id of items) {
            const x = itemCount.get(id) || { n: 0, w: 0 };
            x.n++; x.w += r.win; itemCount.set(id, x);
          }
          const key = items.slice(0, 3).sort().join(',');
          if (items.length >= 3) {
            const x = combo.get(key) || { n: 0, w: 0 };
            x.n++; x.w += r.win; combo.set(key, x);
          }
        }
        const core = [...itemCount].sort((a, b) => b[1].n - a[1].n).slice(0, 8);
        const combos = [...combo].filter(([, v]) => v.n >= 2).sort((a, b) => b[1].n - a[1].n).slice(0, 3);
        const e = embed(`${c.name} 出裝${role ? `（${ROLE_ZH[role]}）` : ''} · 樣本 ${rows.length} 場`, COLORS.main).setThumbnail(dd.champIcon(c.id))
          .addFields({ name: '常見大件', value: core.map(([id, v]) => `${dd.item(id)?.name || id} · ${pct(v.n / rows.length)} 出場 · 勝率 ${pct(v.w / v.n)}`).join('\n') || '—' });
        combos.forEach(([k, v], n) => e.addFields({ name: `方案 ${n + 1}（${v.n} 場，勝率 ${pct(v.w / v.n)}）`, value: k.split(',').map((id) => dd.item(id)?.name || id).join(' → '), inline: true }));
        e.setFooter({ text: '統計來自群組成員與其對手的對局，樣本少時僅供參考' });
        return i.reply({ embeds: [e] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('pool').setDescription('英雄池建議：主練、該放棄、可以多練').addUserOption(memberOpt),
      async execute(i) {
        await i.deferReply();
        await dd.load();
        const { user, link } = linkOf(i);
        if (!link) return i.editReply('還沒綁定帳號。');
        await stats.syncMatches(link.puuid, 20).catch(() => {});
        const s = stats.summarize(stats.rows(link.puuid, 100));
        if (!s) return i.editReply('沒有對局資料。');
        const main = s.champs.filter((c) => c.games >= 5 && c.wins / c.games >= 0.55);
        const drop = s.champs.filter((c) => c.games >= 5 && c.wins / c.games <= 0.4);
        const tryMore = s.champs.filter((c) => c.games >= 2 && c.games < 5 && c.wins / c.games >= 0.6);
        const fmt = (arr) => arr.slice(0, 5).map((c) => `${dd.champName(c.champ_id)} ${c.games} 場 ${pct(c.wins / c.games)}`).join('\n') || '—';
        return i.editReply({ embeds: [embed(`英雄池：${user.displayName}（近 ${s.games} 場）`).addFields(
          { name: '✅ 建議主練', value: fmt(main), inline: true },
          { name: '❌ 可以考慮放棄', value: fmt(drop), inline: true },
          { name: '🌱 值得多練', value: fmt(tryMore), inline: true },
        )] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('rotation').setDescription('本週免費英雄'),
      async execute(i) {
        await i.deferReply();
        await dd.load();
        const r = await riot.rotation();
        return i.editReply({ embeds: [embed('本週免費英雄').setDescription(r.freeChampionIds.map((id) => dd.champName(id)).join('、'))] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('lfg').setDescription('揪團：滿人自動開臨時語音頻道')
        .addStringOption((o) => o.setName('mode').setDescription('要打什麼，例如 排位、ARAM').setRequired(true).setMaxLength(30))
        .addIntegerOption((o) => o.setName('slots').setDescription('總人數（含你）').setRequired(true).setMinValue(2).setMaxValue(10)),
      async execute(i) {
        const id = Date.now().toString(36);
        const lfg = { id, mode: i.options.getString('mode'), slots: i.options.getInteger('slots'), members: [i.user.id], ownerId: i.user.id, channelId: i.channelId };
        lfgs.set(id, lfg);
        await i.reply(lfgPanel(lfg));
        lfg.messageId = (await i.fetchReply()).id;
        const timer = setTimeout(() => activities.stop(i.guild.id, `lfg-${id}`, 'timeout'), 2 * 3600e3);
        activities.register(i.guild.id, {
          id: `lfg-${id}`, type: 'poll', label: `揪團：${lfg.mode}`, ownerId: i.user.id, channelId: i.channelId,
          stop: async () => {
            clearTimeout(timer);
            lfgs.delete(id);
            const msg = await i.channel.messages.fetch(lfg.messageId).catch(() => null);
            if (msg) await msg.edit({ components: [] }).catch(() => {});
          },
        });
      },
    },
    {
      data: new SlashCommandBuilder().setName('predict').setDescription('賽前預測神算排行'),
      async execute(i) {
        const rows = store.all('SELECT * FROM prediction_stats WHERE guild_id = ? AND total >= 3 ORDER BY CAST(correct AS REAL) / total DESC, total DESC LIMIT 20', i.guild.id);
        return i.reply({ embeds: [embed('🔮 神算排行（至少 3 次預測）').setDescription(rows.map((r, n) => `${n + 1}. <@${r.user_id}> ${pct(r.correct / r.total)}（${r.correct}/${r.total}）`).join('\n') || '還沒有資料。開局推播下面有預測按鈕！')] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('counter').setDescription('英雄克制速查')
        .addStringOption(champOpt).addStringOption((o) => o.setName('role').setDescription('位置').addChoices(...roleChoices)),
      autocomplete: champAutocomplete,
      async execute(i) {
        await dd.load();
        const c = dd.findChamp(i.options.getString('champion'));
        if (!c) return replyError(i, '找不到這隻英雄。');
        const role = i.options.getString('role');
        const rows = store.all(`SELECT opp_champ_id o, COUNT(*) n, SUM(win) w FROM matchups WHERE champ_id = ? AND opp_champ_id IS NOT NULL ${role ? 'AND role = ?' : ''}
          GROUP BY opp_champ_id HAVING n >= 3`, ...(role ? [c.id, role] : [c.id]));
        const e = embed(`${c.name} 克制速查${role ? `（${ROLE_ZH[role]}）` : ''}`, COLORS.main).setThumbnail(dd.champIcon(c.id));
        if (rows.length) {
          const sorted = rows.map((r) => ({ ...r, wr: r.w / r.n }));
          e.addFields(
            { name: `用這些打 ${c.name} 最有利`, value: [...sorted].sort((a, b) => a.wr - b.wr).slice(0, 3).map((r) => `${dd.champName(r.o)}：${c.name} 只贏 ${pct(r.wr)}（${r.n} 場）`).join('\n'), inline: true },
            { name: `${c.name} 最好打的對手`, value: [...sorted].sort((a, b) => b.wr - a.wr).slice(0, 3).map((r) => `${dd.champName(r.o)}：${c.name} 贏 ${pct(r.wr)}（${r.n} 場）`).join('\n'), inline: true },
          );
        } else e.setDescription('對位資料還不夠（每組至少 3 場），bot 會持續累積。');
        const tips = { Assassin: '對刺客：保持血量、帶淨化或防禦召喚師技能', Marksman: '對射手：前期壓制、找打野一起越塔', Mage: '對法師：抓他技能空檔近身', Tank: '對坦克：別硬拼，打消耗、出穿透', Fighter: '對戰士：拉開距離、別跟他久戰', Support: '對輔助：控視野，抓他離開射手的時候' };
        e.addFields({ name: '對線要點', value: c.tags.map((t) => tips[t]).filter(Boolean).join('\n') || '—' });
        return i.reply({ embeds: [e] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('nemesis').setDescription('剋星與苦主：最常輸給誰、最常贏誰').addUserOption(memberOpt),
      async execute(i) {
        await i.deferReply();
        await dd.load();
        const { user, link } = linkOf(i);
        if (!link) return i.editReply('還沒綁定帳號。');
        const q = (win) => store.all(`SELECT opp_champ_id o, COUNT(*) n FROM user_matches WHERE puuid = ? AND win = ? AND opp_champ_id IS NOT NULL GROUP BY o ORDER BY n DESC LIMIT 5`, link.puuid, win);
        const e = embed(`剋星與苦主：${user.displayName}`, COLORS.fun).addFields(
          { name: '😈 剋星（最常輸給）', value: q(0).map((r) => `${dd.champName(r.o)} ${r.n} 次`).join('\n') || '—', inline: true },
          { name: '😇 苦主（最常贏）', value: q(1).map((r) => `${dd.champName(r.o)} ${r.n} 次`).join('\n') || '—', inline: true },
        );
        const links = (await jobs.guildLinks(i.guild)).filter((l) => l.user_id !== link.user_id);
        const partners = links.map((l) => ({ l, r: store.get(`SELECT COUNT(*) n, SUM(a.win) w FROM user_matches a JOIN user_matches b ON a.match_id = b.match_id AND a.team_id = b.team_id WHERE a.puuid = ? AND b.puuid = ?`, link.puuid, l.puuid) })).filter((x) => x.r.n >= 3);
        if (partners.length) {
          const worst = partners.sort((a, b) => a.r.w / a.r.n - b.r.w / b.r.n)[0];
          e.addFields({ name: '🙃 最常一起輸的隊友', value: `<@${worst.l.user_id}>：${worst.r.n} 場勝率 ${pct(worst.r.w / worst.r.n)}` });
        }
        return i.editReply({ embeds: [e] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('lpgraph').setDescription('本季段位走勢').addUserOption(memberOpt),
      async execute(i) {
        const { user, link } = linkOf(i);
        if (!link) return replyError(i, '還沒綁定帳號。');
        const rows = store.all('SELECT * FROM lp_history WHERE puuid = ? ORDER BY ts DESC LIMIT 40', link.puuid).reverse();
        if (rows.length < 2) return i.reply('走勢資料還不夠：bot 每天 04:00 和每場排位後會記錄一次，過幾天再來看。');
        const val = (r) => (tierScore(r.tier, r.rank) || 0) * 100 + (['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(r.tier) ? 0 : r.lp);
        const vals = rows.map(val);
        const first = rows[0];
        const last = rows[rows.length - 1];
        const fmt = (r) => `${TIER_ZH[r.tier]} ${r.rank} ${r.lp} LP`;
        return i.reply({ embeds: [embed(`段位走勢：${user.displayName}`).setDescription(`\`${sparkline(vals)}\`\n起點 ${fmt(first)}（<t:${Math.floor(first.ts / 1000)}:d>）→ 現在 ${fmt(last)}\n最高 ${fmt(rows[vals.indexOf(Math.max(...vals))])}`)] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('goal').setDescription('個人段位目標')
        .addSubcommand((c) => c.setName('set').setDescription('設定目標（本月底前）')
          .addStringOption((o) => o.setName('tier').setDescription('目標段位').setRequired(true).addChoices(...TIERS.map((t) => ({ name: TIER_ZH[t], value: t })))))
        .addSubcommand((c) => c.setName('view').setDescription('查看目標進度').addUserOption(memberOpt))
        .addSubcommand((c) => c.setName('clear').setDescription('清除目標')),
      async execute(i) {
        const sub = i.options.getSubcommand();
        if (sub === 'set') {
          if (!store.link(i.user.id)) return replyError(i, '先用 /link 綁定帳號。');
          const now = new Date();
          const deadline = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - 8 * 3600e3;
          const tier = i.options.getString('tier');
          store.run('INSERT OR REPLACE INTO goals (guild_id, user_id, tier, deadline, achieved) VALUES (?,?,?,?,0)', i.guild.id, i.user.id, tier, deadline);
          return i.reply(`🎯 <@${i.user.id}> 的目標：本月底前上 **${TIER_ZH[tier]}**！達成時會公告，每週報告會追蹤進度。`);
        }
        if (sub === 'clear') {
          store.run('DELETE FROM goals WHERE guild_id = ? AND user_id = ?', i.guild.id, i.user.id);
          return i.reply({ content: '已清除目標。', ephemeral: true });
        }
        const { user, link } = linkOf(i);
        const g = store.get('SELECT * FROM goals WHERE guild_id = ? AND user_id = ?', i.guild.id, user.id);
        if (!g) return i.reply({ content: '沒有設定目標。', ephemeral: true });
        const solo = link && soloEntry(await riot.leagueByPuuid(link.puuid).catch(() => null));
        const cur = solo ? tierScore(solo.tier, solo.rank) : 0;
        const goal = tierScore(g.tier, 'IV');
        return i.reply(`🎯 ${user.displayName}：目標 **${TIER_ZH[g.tier]}**，目前 ${rankText(solo)}，${g.achieved || cur >= goal ? '已達成！' : `還差 ${Math.ceil((goal - cur) / 0.25)} 個小段`}，期限 <t:${Math.floor(g.deadline / 1000)}:R>。`);
      },
    },
    {
      data: new SlashCommandBuilder().setName('achievements').setDescription('群內成就').addUserOption(memberOpt),
      async execute(i) {
        const { user, link } = linkOf(i);
        if (!link) return replyError(i, '還沒綁定帳號。');
        const got = new Map(store.all('SELECT code, ts FROM achievements WHERE puuid = ?', link.puuid).map((r) => [r.code, r.ts]));
        const lines = ACHIEVEMENTS.map((a) => (got.has(a.code) ? `🏅 **${a.name}**（<t:${Math.floor(got.get(a.code) / 1000)}:d>）` : `🔒 ${a.name}`));
        return i.reply({ embeds: [embed(`成就：${user.displayName}（${got.size}/${ACHIEVEMENTS.length}）`, COLORS.fun).setDescription(lines.join('\n'))] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('status').setDescription('TW2 伺服器狀態（維修、斷線）'),
      async execute(i) {
        await i.deferReply();
        const s = await riot.status();
        const pickText = (x) => x.titles?.find((t) => t.locale === 'zh_TW')?.content || x.titles?.[0]?.content || '（無標題）';
        const items = [...(s.maintenances || []), ...(s.incidents || [])];
        return i.editReply({ embeds: [embed(`伺服器狀態：${s.name}`, items.length ? COLORS.warn : COLORS.good).setDescription(items.length ? items.map((x) => `• ${pickText(x)}`).join('\n') : '✅ 目前沒有維修或異常公告')] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('customrule').setDescription('抽一條自訂局特殊規則'),
      async execute(i) {
        return i.reply(`🎲 本局特殊規則：**${pick(CUSTOM_RULES)}**`);
      },
    },
  ],
  async onComponent(i, [action, id]) {
    const lfg = lfgs.get(id);
    if (!lfg) return i.reply({ content: '這個揪團已經結束。', ephemeral: true });
    if (action === 'join') {
      if (lfg.members.includes(i.user.id)) return i.reply({ content: '你已經在團裡了。', ephemeral: true });
      if (lfg.members.length >= lfg.slots) return i.reply({ content: '已經滿了。', ephemeral: true });
      lfg.members.push(i.user.id);
    } else if (action === 'leave') {
      lfg.members = lfg.members.filter((m) => m !== i.user.id);
    }
    if (lfg.members.length >= lfg.slots) {
      await i.update({ ...lfgPanel(lfg), components: [] });
      const parent = i.channel.parentId;
      const vc = await i.guild.channels.create({ name: `🎮 ${lfg.mode}`, type: ChannelType.GuildVoice, parent, userLimit: lfg.slots, reason: 'tiapot 揪團' }).catch(() => null);
      if (vc) {
        tempVoice.add(vc.id);
        for (const id2 of lfg.members) {
          const m = await i.guild.members.fetch(id2).catch(() => null);
          if (m?.voice?.channelId) await m.voice.setChannel(vc).catch(() => {});
        }
      }
      activities.unregister(i.guild.id, `lfg-${lfg.id}`);
      lfgs.delete(lfg.id);
      return i.followUp(`✅ 揪團成功：${lfg.members.map((m) => `<@${m}>`).join(' ')}${vc ? `，語音頻道 <#${vc.id}>（沒人時自動刪除）` : ''}`);
    }
    return i.update(lfgPanel(lfg));
  },
  // 臨時語音頻道沒人就刪
  async onVoiceState(oldState) {
    const ch = oldState.channel;
    if (ch && tempVoice.has(ch.id) && ch.members.size === 0) {
      tempVoice.delete(ch.id);
      await ch.delete('揪團結束').catch(() => {});
    }
  },
};

function lfgPanel(lfg) {
  return {
    embeds: [embed(`🎮 揪團：${lfg.mode}（${lfg.members.length}/${lfg.slots}）`, COLORS.fun).setDescription(lfg.members.map((m) => `<@${m}>`).join('\n'))],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`lolextra:join:${lfg.id}`).setLabel('加入').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`lolextra:leave:${lfg.id}`).setLabel('退出').setStyle(ButtonStyle.Secondary),
    )],
  };
}
