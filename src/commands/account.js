// 帳號綁定：/link /unlink /me /autolive
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const riot = require('../riot');
const dd = require('../ddragon');
const store = require('../db');
const { embed, COLORS, rankText, soloEntry, flexEntry, riotIdText, replyError, isAdmin } = require('../util');

const VERIFY_ICONS = Array.from({ length: 29 }, (_, i) => i); // 每個帳號都有的預設頭像 0～28

async function saveLink(userId, acc) {
  store.run(`INSERT INTO links (user_id, puuid, game_name, tag_line, created) VALUES (?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET puuid=excluded.puuid, game_name=excluded.game_name, tag_line=excluded.tag_line`,
  userId, acc.puuid, acc.gameName, acc.tagLine, Date.now());
}

module.exports = {
  name: 'account',
  commands: [
    {
      data: new SlashCommandBuilder().setName('link').setDescription('綁定你的英雄聯盟帳號')
        .addStringOption((o) => o.setName('riot_id').setDescription('Riot ID，例如 名字#TW2').setRequired(true))
        .addUserOption((o) => o.setName('member').setDescription('（管理員）直接幫某位成員綁定，免驗證')),
      async execute(i) {
        await i.deferReply({ ephemeral: true });
        await dd.load();
        const acc = await riot.resolve(i.options.getString('riot_id'));
        if (!acc) return i.editReply('找不到這個 Riot ID，請確認格式是「名字#TAG」。');
        const target = i.options.getUser('member');
        if (target) {
          if (!isAdmin(i.member)) return i.editReply('只有管理員可以幫別人綁定。');
          await saveLink(target.id, acc);
          return i.editReply(`已把 <@${target.id}> 綁定為 **${riotIdText(acc)}**。`);
        }
        const sum = await riot.summonerByPuuid(acc.puuid, true);
        if (!sum) return i.editReply('這個帳號在 TW2 伺服器找不到召喚師資料。');
        const icon = VERIFY_ICONS.filter((x) => x !== sum.profileIconId)[Math.floor(Math.random() * 28)];
        store.run(`INSERT OR REPLACE INTO link_pending (user_id, puuid, game_name, tag_line, icon_id, old_icon, expires) VALUES (?,?,?,?,?,?,?)`,
          i.user.id, acc.puuid, acc.gameName, acc.tagLine, icon, sum.profileIconId, Date.now() + 10 * 60e3);
        const e = embed('驗證帳號', COLORS.main)
          .setDescription(`為了確認 **${riotIdText(acc)}** 是你的帳號，請在 10 分鐘內：\n1. 打開英雄聯盟，把頭像換成右邊這個圖示\n2. 換好後按「我換好了」\n\n驗證完可以換回原本的頭像。`)
          .setThumbnail(dd.profileIcon(icon));
        const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('account:verify').setLabel('我換好了').setStyle(ButtonStyle.Success));
        return i.editReply({ embeds: [e], components: [row] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('unlink').setDescription('解除綁定英雄聯盟帳號'),
      async execute(i) {
        store.run('DELETE FROM links WHERE user_id = ?', i.user.id);
        return i.reply({ content: `<@${i.user.id}> 已解除綁定英雄聯盟帳號。`, allowedMentions: { parse: [] } });
      },
    },
    {
      data: new SlashCommandBuilder().setName('me').setDescription('查看自己的綁定資料、段位與群內資料'),
      async execute(i) {
        const l = store.link(i.user.id);
        const eco = store.economy(i.guild.id, i.user.id);
        const e = embed(`${i.member.displayName}${eco.title ? `「${eco.title}」` : ''}`, COLORS.main).setThumbnail(i.user.displayAvatarURL());
        if (l) {
          await i.deferReply();
          const entries = await riot.leagueByPuuid(l.puuid).catch(() => null);
          e.addFields(
            { name: 'Riot ID', value: `${l.game_name}#${l.tag_line}`, inline: true },
            { name: '單雙排', value: rankText(soloEntry(entries)), inline: true },
            { name: '彈性排位', value: rankText(flexEntry(entries)), inline: true },
            { name: '開局自動推播', value: l.autolive ? `開啟${l.autolive_voice ? '（含語音）' : ''}` : '關閉', inline: true },
          );
        } else e.setDescription('尚未綁定英雄聯盟帳號，用 `/link` 綁定。');
        e.addFields(
          { name: '金幣', value: String(eco.coins), inline: true },
          { name: '聊天等級', value: `Lv ${eco.level}（${eco.xp} XP）`, inline: true },
          { name: '整人名單', value: store.optedIn(i.guild.id, i.user.id) ? '已加入' : '未加入', inline: true },
        );
        return i.deferred ? i.editReply({ embeds: [e] }) : i.reply({ embeds: [e] });
      },
    },
    {
      data: new SlashCommandBuilder().setName('autolive').setDescription('開局時自動在戰報頻道推送對局分析')
        .addStringOption((o) => o.setName('state').setDescription('開或關').setRequired(true).addChoices({ name: '開啟', value: 'on' }, { name: '關閉', value: 'off' }))
        .addBooleanOption((o) => o.setName('voice').setDescription('同時在你所在的語音頻道念出重點')),
      async execute(i) {
        const l = store.link(i.user.id);
        if (!l) return replyError(i, '請先用 /link 綁定帳號。');
        const on = i.options.getString('state') === 'on';
        const voice = i.options.getBoolean('voice') ? 1 : 0;
        store.run('UPDATE links SET autolive = ?, autolive_guild = ?, autolive_voice = ? WHERE user_id = ?', on ? 1 : 0, i.guild.id, voice, i.user.id);
        const s = store.settings(i.guild.id);
        const warn = on && !s.report_channel ? '\n⚠️ 管理員還沒用 /setup 設定戰報頻道，推播會沒有地方發。' : '';
        return i.reply({ content: `<@${i.user.id}> 的開局自動推播已${on ? '開啟' : '關閉'}。${warn}`, allowedMentions: { parse: [] } });
      },
    },
  ],
  async onComponent(i, [action]) {
    if (action !== 'verify') return;
    const p = store.get('SELECT * FROM link_pending WHERE user_id = ?', i.user.id);
    if (!p || p.expires < Date.now()) return i.reply({ content: '驗證已過期，請重新 /link。', ephemeral: true });
    await i.deferUpdate();
    const sum = await riot.summonerByPuuid(p.puuid, true);
    if (sum?.profileIconId !== p.icon_id) {
      return i.followUp({ content: '還沒偵測到頭像變更。換好後等幾秒再按一次（遊戲有時要重開客戶端才會同步）。', ephemeral: true });
    }
    await saveLink(i.user.id, { puuid: p.puuid, gameName: p.game_name, tagLine: p.tag_line });
    store.run('DELETE FROM link_pending WHERE user_id = ?', i.user.id);
    return i.editReply({ content: `✅ 綁定成功：**${p.game_name}#${p.tag_line}**。可以把頭像換回來了。\n下一步：輸入 \`/autolive state:開啟\`，開局就會自動推送分析。`, embeds: [], components: [] });
  },
};
