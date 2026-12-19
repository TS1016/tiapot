// 載入所有指令模組
const modules = [
  require('./commands/account'),
  require('./commands/lolinfo'),
  require('./commands/team'),
  require('./commands/chicken'),
  require('./commands/lolextra'),
  require('./commands/music'),
  require('./commands/pranks'),
  require('./commands/games'),
  require('./commands/social'),
  require('./commands/admin'),
];

const commands = new Map();
for (const m of modules) {
  for (const c of m.commands) {
    if (commands.has(c.data.name)) throw new Error(`指令名稱重複：${c.data.name}`);
    commands.set(c.data.name, { ...c, module: m });
  }
}
const byName = new Map(modules.map((m) => [m.name, m]));

module.exports = { modules, commands, byName };
