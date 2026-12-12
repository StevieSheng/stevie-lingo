/**
 * 页面侧公共工具。运行在 content script 的隔离世界里，
 * WhatsApp 自己的 JS 看不到这里的任何变量（这是本插件不可被页面检测的基础）。
 */

var MWA = globalThis.MWA || (globalThis.MWA = {});

/** 按候选数组依次找第一个存在的元素 */
MWA.qs = function (root, list) {
  for (const s of list) {
    try {
      const el = root.querySelector(s);
      if (el) return el;
    } catch (_) {}
  }
  return null;
};

/** 按候选数组找第一个有结果的选择器，返回其全部匹配 */
MWA.qsa = function (root, list) {
  for (const s of list) {
    try {
      const els = root.querySelectorAll(s);
      if (els.length) return Array.from(els);
    } catch (_) {}
  }
  return [];
};

/** 元素是否匹配候选数组里任意一个选择器 */
MWA.matches = function (el, list) {
  return list.some((s) => {
    try {
      return el.matches(s);
    } catch (_) {
      return false;
    }
  });
};

MWA.debounce = function (fn, ms) {
  let t = null;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), ms);
  };
};

/** 含中文字符 —— 用来判断这条要「译成外文」还是「译成中文」 */
MWA.hasChinese = function (s) {
  return /[一-鿿]/.test(s || '');
};

/**
 * 向后台请求翻译。API key 只存在于后台，页面侧永远拿不到它。
 * 插件热更新后旧的 content script 会失联（Extension context invalidated），这里吞掉不报错。
 */
MWA.sendBg = function (msg) {
  const failed = (why) => {
    const error = String(why || '后台没有回应');
    // The extension was reloaded or updated while this page stayed open: this old page
    // script can no longer reach the background. Only a page refresh fixes it.
    const reload = /context invalidated|receiving end does not exist|message port closed/i.test(error);
    return { ok: false, error, code: reload ? 'RELOAD' : '' };
  };
  return new Promise((resolve) => {
    try {
      if (!chrome.runtime || !chrome.runtime.id) {
        resolve(failed('Extension context invalidated'));
        return;
      }
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) {
          resolve(failed(chrome.runtime.lastError.message));
          return;
        }
        resolve(resp || failed('后台没有回应'));
      });
    } catch (e) {
      resolve(failed(e && e.message ? e.message : e));
    }
  });
};

/**
 * Ask the background to open the settings page (a content script cannot do it itself).
 * Used by the "no key yet" hints, so a first-time user gets there in one click.
 */
MWA.openOptions = function () {
  return MWA.sendBg({ type: 'openOptions' });
};

/** What to show on the page when a translation failed: the reason, kept to one short line. */
MWA.errorLine = function (resp) {
  if (resp && resp.code === 'RELOAD') return '插件刚更新或重新加载过，刷新一下这个页面就好';
  let why = String((resp && resp.error) || '未知错误').replace(/\s+/g, ' ').trim();
  why = why.replace(/[。.\s]+$/, '');
  return why.length > 80 ? why.slice(0, 80) + '…' : why;
};

/** True when the background refused because no key has been saved yet. */
MWA.isNoKey = function (resp) {
  return !!(resp && resp.code === 'NO_KEY');
};

/** Failures only the settings page can fix (same list as NEEDS_SETTINGS in src/lib/errors.js). */
MWA.SETTINGS_CODES = ['NO_KEY', 'BAD_KEY', 'FORBIDDEN', 'REGION', 'MODEL', 'BAD_URL', 'NO_PERMISSION'];

/** Failures about the setup, not about this moment: auto-translate stops asking until settings change. */
MWA.isLasting = function (resp) {
  const code = resp && resp.code;
  return MWA.SETTINGS_CODES.includes(code) || code === 'NO_BALANCE' || code === 'DISABLED' || code === 'RELOAD';
};

/**
 * The buttons that go with a failure, picked by `code` (never by the wording):
 * { label, retry } retries the same translation; { label, run } does something else.
 */
MWA.actionsFor = function (resp) {
  const code = resp && resp.code;
  if (code === 'NO_BALANCE') {
    return [
      { label: '去充值', run: () => MWA.sendBg({ type: 'openUrl', which: 'topup' }) },
      { label: '重试', retry: true },
    ];
  }
  if (MWA.SETTINGS_CODES.includes(code)) return [{ label: '去设置', run: () => MWA.openOptions() }];
  if (code === 'RELOAD') return [{ label: '刷新页面', run: () => location.reload() }];
  if (code === 'DISABLED') return [];
  return [{ label: '重试', retry: true }];
};

/**
 * 把文本写进 WhatsApp 的输入框。
 *
 * 输入框是 React 受控的 contenteditable，直接改 innerText 内部状态不会更新，
 * 结果就是「看着有字，发出去是空的」。必须走浏览器原生的编辑命令让 React 收到
 * beforeinput/input 事件。execCommand 虽然标了废弃，但至今是对这类编辑器最可靠的写法；
 * 万一失效再退回构造 paste 事件。见 doc/04 坑 #1。
 */
MWA.setComposerText = async function (composer, text) {
  // 新版输入框（Lexical 类）维护自己的内部光标：失焦再聚焦时会**异步恢复旧选区**，
  // 把我们刚做的全选悄悄覆盖掉，insertText 就落到文末变成「追加」（真机坑 #8）。
  // 所以这里必须：每步之间等一拍（让编辑器把选区处理完）→ 写完**验证** →
  // 不对就全选删除重来 → 最后 paste 兜底。配合按钮的 mousedown preventDefault
  // （焦点根本不离开输入框），双保险。
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Compared without caring how spaces and line breaks came out: the editor turns a line
  // break into a new paragraph, which reads back as a blank line.
  const squash = (t) => (t || '').replace(/\s+/g, ' ').trim();
  const read = () => squash(composer.innerText);
  const target = squash(text);

  for (let attempt = 0; attempt < 3; attempt++) {
    composer.focus();
    await sleep(attempt === 0 ? 60 : 150);   // 给编辑器恢复焦点/选区的时间
    try {
      document.execCommand('selectAll', false, null);
    } catch (_) {}
    await sleep(50);
    try {
      document.execCommand('insertText', false, text);
    } catch (_) {}
    await sleep(90);
    if (read() === target) return true;

    // 没替换成（多半是追加了）：全选删掉，空框里重插
    try {
      document.execCommand('selectAll', false, null);
      await sleep(50);
      document.execCommand('delete', false, null);
    } catch (_) {}
    await sleep(90);
    if (!read()) {
      try {
        document.execCommand('insertText', false, text);
      } catch (_) {}
      await sleep(90);
      if (read() === target) return true;
    }
  }

  // 最后一搏：合成 paste（Lexical 类编辑器自己处理 clipboardData）
  try {
    composer.focus();
    await sleep(100);
    document.execCommand('selectAll', false, null);
    await sleep(50);
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    composer.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
    );
    await sleep(150);
  } catch (_) {}
  return read() === target;
};

/** 读输入框的纯文本 */
MWA.getComposerText = function (composer) {
  return (composer.innerText || '').replace(/ /g, ' ').trim();
};

/** 当前会话的标识（联系人/群名）。WhatsApp 不在 DOM 暴露稳定的 chatId，用标题够用了 */
MWA.currentChatKey = function () {
  const t = MWA.qs(document, MWA.SEL.chatTitle);
  return t ? (t.getAttribute('title') || t.textContent || '').trim() : '';
};

/**
 * 这条消息是不是对方发来的。三级兜底（2026-08-05 真机实测校准）：
 * 1. 老版 class：.message-in / .message-out（2026 新版已删除，老版本仍有效）
 * 2. 老版 data-id 前缀：false_=对方 / true_=自己（新版 data-id 变乱码后失效）
 * 3. 几何位置：气泡内容中心在面板左半边=对方发的。新版唯一可靠信号 ——
 *    实测一个 35 条消息的会话，左右两簇比值 0.13~0.35 vs 0.66~0.90，分离得很开。
 */
MWA.isIncoming = function (row, mainEl) {
  if (MWA.qs(row, MWA.SEL.msgIn)) return true;
  if (MWA.qs(row, MWA.SEL.msgOut)) return false;

  const idNode = MWA.qs(row, MWA.SEL.msgIdNode);
  const id = idNode && idNode.getAttribute('data-id');
  if (id && id.startsWith('false_')) return true;
  if (id && id.startsWith('true_')) return false;

  const content = MWA.qs(row, MWA.SEL.copyable) || row;
  const main = mainEl || MWA.qs(document, MWA.SEL.main);
  if (!main) return true;   // 判不出来就当对方发的（宁可多给个按钮）
  const b = content.getBoundingClientRect();
  const m = main.getBoundingClientRect();
  if (!m.width) return true;
  return (b.left + b.width / 2 - m.left) / m.width < 0.5;
};

/** 支持的客户语言（⚠️ 与 src/lib/langs.js 的 LANGS 是两份副本，加语言两边一起加） */
MWA.LANGS = {
  zh: '中文',
  en: '英语',
  es: '西班牙语',
  pt: '葡萄牙语',
  ru: '俄语',
  ar: '阿拉伯语',
  fr: '法语',
  de: '德语',
  it: '意大利语',
  tr: '土耳其语',
  vi: '越南语',
  th: '泰语',
  id: '印尼语',
  ja: '日语',
  ko: '韩语',
  hi: '印地语',
  ur: '乌尔都语',
  fa: '波斯语',
  he: '希伯来语',
  bn: '孟加拉语',
  ms: '马来语',
  nl: '荷兰语',
  pl: '波兰语',
  uk: '乌克兰语',
  sw: '斯瓦希里语',
};

/**
 * 页面侧**只拿得到这几项**，而且不是自己去 chrome.storage 读的 —— 由后台转交
 * （MWA.settings → 后台 uiSettings；改动由后台推 uiChanged，见 index.js）。
 *
 * 页面脚本完全不碰 chrome.storage（doc/03 D-25）：storage 的变更事件会把**所有**改动的值
 * 送到每个监听者手里，Key 也不例外；不监听、不读，Key 就到不了 WhatsApp 页面所在的进程。
 * (The key's storage name is deliberately not spelled out anywhere under src/content/:
 * test/guards.test.mjs checks that, comments included.)
 *
 * 这里的值只在后台暂时联系不上时兜底。⚠️ 必须和 src/lib/defaults.js 里 UI_KEYS 那几项的
 * 默认值保持一致（content script 用不了 ES module，只能各存一份），见 doc/04 坑 #2。
 */
MWA.UI_DEFAULTS = {
  enabled: true,          // 总开关
  autoIncoming: false,    // false=每条消息「点击翻译」（默认）；true=滚进视野自动翻
  nativeLang: 'zh',       // 你的母语（消息译成它）
  targetLang: 'en',       // 对方语言的默认（自动识别认不出、或关了自动识别时用）
  autoLang: true,         // 每个聊天按客户的消息自动识别对方语言（D-30）
  guideSeen: false,       // 新手提示看过了没有
  noticeOff: '',          // 「页面可能改版了」提醒：点过「不再提醒」的插件版本
};

/** 读设置（只有页面用得上的那几项，由后台转交）。后台推来改动时更新 */
let _settingsCache = null;
let _settingsWaiting = null;
MWA.settings = async function () {
  if (_settingsCache) return _settingsCache;
  if (!_settingsWaiting) {
    _settingsWaiting = MWA.sendBg({ type: 'uiSettings' }).then((resp) => {
      _settingsWaiting = null;
      if (resp && resp.ok && resp.settings) {
        _settingsCache = Object.assign({}, MWA.UI_DEFAULTS, resp.settings);
        return _settingsCache;
      }
      // The extension was reloaded under this page: an orphaned script stays quiet.
      if (resp && resp.code === 'RELOAD') return Object.assign({}, MWA.UI_DEFAULTS, { enabled: false });
      return Object.assign({}, MWA.UI_DEFAULTS);
    });
  }
  return _settingsWaiting;
};

/** The background pushed new UI values (index.js listens). */
MWA.applySettings = function (values) {
  _settingsCache = Object.assign({}, MWA.UI_DEFAULTS, _settingsCache || {}, values || {});
};

/** Save page-side values (guideSeen, noticeOff) through the background. */
MWA.saveUi = function (values) {
  MWA.applySettings(values);
  return MWA.sendBg({ type: 'setUi', values });
};
