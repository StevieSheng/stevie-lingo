/**
 * 翻译缓存。同一条消息翻过一次就不再花第二次钱 ——
 * 刷新页面、来回切会话、往上翻聊天记录都会重复看到同一批消息，没缓存的话账单很难看。
 *
 * 存在 chrome.storage.local（不是内存），因为 MV3 的 service worker 空闲三十秒就被浏览器
 * 回收，内存缓存活不过一次喝水的时间。
 */

const MAX_ENTRIES = 3000;
const SAVE_DELAY = 5000;

let mem = null;
let saveTimer = null;

function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function keyOf(direction, to, text) {
  return `${direction}|${to}|${text.length}|${hash(text)}`;
}

async function load() {
  if (mem) return mem;
  const got = await chrome.storage.local.get('trCache');
  mem = new Map(Object.entries(got.trCache || {}));
  return mem;
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    if (!mem) return;
    // 超量就砍掉最早写入的一半（Map 保持插入顺序，天然就是时间序）
    if (mem.size > MAX_ENTRIES) {
      const keep = Array.from(mem.entries()).slice(-Math.floor(MAX_ENTRIES / 2));
      mem = new Map(keep);
    }
    try {
      await chrome.storage.local.set({ trCache: Object.fromEntries(mem) });
    } catch (_) {
      // 存储满了就整个丢弃重来，缓存丢了只是多花点钱，不能因此让翻译失败
      mem = new Map();
      try {
        await chrome.storage.local.remove('trCache');
      } catch (_) {}
    }
  }, SAVE_DELAY);
}

export async function get(key) {
  return (await load()).get(key);
}

export async function put(key, value) {
  const m = await load();
  m.set(key, value);
  scheduleSave();
}

export async function clear() {
  mem = new Map();
  await chrome.storage.local.remove('trCache');
}

export async function size() {
  return (await load()).size;
}
