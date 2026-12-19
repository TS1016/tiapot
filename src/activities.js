// 進行中活動清單：任何會持續一段時間的功能啟動時都在這裡登記，/stop 只需要讀這份清單。
// 每筆活動：{ id, guildId, type, label, ownerId, targetId, channelId, startedAt, stop(reason) }
// type：music | live | prank | game | team | poll
const { randomUUID } = require('crypto');

const byGuild = new Map();

function register(guildId, info) {
  const id = info.id || randomUUID().slice(0, 8);
  const entry = { ...info, id, guildId, startedAt: Date.now() };
  if (!byGuild.has(guildId)) byGuild.set(guildId, new Map());
  byGuild.get(guildId).set(id, entry);
  return entry;
}

function unregister(guildId, id) {
  byGuild.get(guildId)?.delete(id);
}

function list(guildId, type) {
  const all = [...(byGuild.get(guildId)?.values() || [])];
  return type ? all.filter((a) => a.type === type) : all;
}

function get(guildId, id) {
  return byGuild.get(guildId)?.get(id);
}

// 停止活動並從清單移除；stop() 負責收尾（還原暱稱、刪臨時頻道等）
async function stop(guildId, id, reason = 'stopped') {
  const a = get(guildId, id);
  if (!a) return false;
  unregister(guildId, id);
  try {
    await a.stop?.(reason);
  } catch (e) {
    console.error('[activities] stop error', a.type, e);
  }
  return true;
}

module.exports = { register, unregister, list, get, stop };
