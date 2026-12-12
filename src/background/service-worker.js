/**
 * 后台服务。做四件事：查缓存、限并发、调翻译、替页面转交设置。
 *
 * 为什么翻译要放后台而不是直接在页面里发请求：
 * 1. API Key 只存在这里，WhatsApp 页面的 JS 永远读不到它；
 * 2. 请求由扩展发出，不经过 WhatsApp 页面的网络栈，页面侧完全看不见；
 * 3. 缓存和并发控制集中一处，不会因为开了三个 WhatsApp 标签页就把额度打爆。
 *
 * 页面脚本不碰 chrome.storage（doc/03 D-25）：它要的那几项设置（UI_KEYS，没有密钥）
 * 由这里读给它（uiSettings）、替它存（setUi），变了由这里推给它（uiChanged）。
 */

import { loadSettings, loadUiSettings, UI_KEYS } from '../lib/defaults.js';
import { translateBatch, testConnection, modelInUse, availableModels } from '../lib/translate.js';
import { serviceOf, topupUrlOf, maskKey, DEEPSEEK, WHATSAPP_URL } from '../lib/providers.js';
import { isLasting } from '../lib/errors.js';
import { LANGS, CHAT_LANGS_KEY, chatKey, withChatLang, pickDetected } from '../lib/langs.js';
import * as cache from '../lib/cache.js';

// 同时最多几个翻译请求在飞。开太多既容易撞 429，也没意义（人看消息的速度有限）
const MAX_CONCURRENT = 3;
let running = 0;
const waiting = [];

function acquire() {
  if (running < MAX_CONCURRENT) {
    running++;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function release() {
  const next = waiting.shift();
  if (next) next();
  else running--;
}

const errorReply = (e) => ({
  ok: false,
  error: String(e && e.message ? e.message : e),
  code: (e && e.code) || '',
});

/* ---------- how the last real request went (the popup and settings page show it) ---------- */

/**
 * { ok, code, message, at, provider }. Written only when it changes, and only our own
 * sentences go in (never chat text, never the key).
 */
async function noteOutcome(ok, e, settings) {
  try {
    const provider = (settings && settings.provider) || 'deepseek';
    const code = ok ? '' : (e && e.code) || '';
    // A passing network hiccup says nothing about the setup; only lasting problems stick.
    if (!ok && !isLasting(code)) return;
    const { serviceState: prev } = await chrome.storage.local.get('serviceState');
    if (prev && prev.ok === ok && prev.code === code && prev.provider === provider) return;
    await chrome.storage.local.set({
      serviceState: {
        ok,
        code,
        message: ok ? '' : String((e && e.message) || ''),
        at: Date.now(),
        provider,
      },
    });
  } catch (_) {}
}

/* ---------- translate ---------- */

async function handleTranslate({ texts, to, direction }) {
  if (!Array.isArray(texts) || !texts.length) return { ok: false, error: '没有要翻译的内容' };

  const settings = await loadSettings();
  if (!settings.enabled) {
    return { ok: false, code: 'DISABLED', error: '插件总开关是关着的。点浏览器右上角的插件图标，把「启用插件」打开' };
  }

  const target = direction === 'toNative' ? settings.nativeLang || 'zh' : to;

  // 先吃缓存，只把没见过的送去翻
  const results = new Array(texts.length);
  const missIdx = [];
  for (let i = 0; i < texts.length; i++) {
    const hit = await cache.get(cache.keyOf(direction, target, texts[i]));
    if (hit != null) results[i] = hit;
    else missIdx.push(i);
  }
  if (!missIdx.length) return { ok: true, texts: results, cached: true };

  await acquire();
  try {
    const out = await translateBatch(
      missIdx.map((i) => texts[i]),
      { direction, to: target, settings }
    );
    for (let j = 0; j < missIdx.length; j++) {
      const i = missIdx[j];
      results[i] = out[j];
      await cache.put(cache.keyOf(direction, target, texts[i]), out[j]);
    }
    noteOutcome(true, null, settings);
    return { ok: true, texts: results };
  } catch (e) {
    noteOutcome(false, e, settings);
    // `code` lets the page pick the right button (去设置 / 去充值 / 重试) without reading the text.
    return errorReply(e);
  } finally {
    release();
  }
}

/* ---------- what the pages may ask for ---------- */

/** For the popup and the WhatsApp page: is a service set up? Never includes the key itself. */
async function status() {
  const s = await loadSettings();
  const svc = serviceOf(s);
  const { serviceState } = await chrome.storage.local.get('serviceState');
  const state = serviceState && serviceState.provider === s.provider ? serviceState : null;
  return {
    ok: true,
    provider: svc.kind,
    label: svc.label,
    hasKey: !!svc.key,
    keyMask: maskKey(svc.key),
    configured: !!svc.key && (svc.kind === 'deepseek' || (!!svc.base && !!svc.model)),
    state,
  };
}

/** The first tab whose page script answers (= an open WhatsApp page), or null. */
async function findWhatsAppTab() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch (_) {
    return null;
  }
  const asks = tabs
    .filter((t) => t.id != null && (!t.url || t.url.startsWith(WHATSAPP_URL)))
    .map((t) =>
      Promise.race([
        chrome.tabs.sendMessage(t.id, { type: 'health' }).then((h) => (h && h.ok ? t : null)),
        new Promise((r) => setTimeout(() => r(null), 600)),
      ]).catch(() => null)
    );
  const found = (await Promise.all(asks)).filter(Boolean);
  return found[0] || null;
}

/** Pages ask by name, never by address: nothing a web page writes can make us open a URL. */
async function openUrl(which) {
  const s = await loadSettings();
  if (which === 'topup') {
    const url = topupUrlOf(s);
    if (url) await chrome.tabs.create({ url });
    else await chrome.runtime.openOptionsPage();
    return;
  }
  if (which === 'deepseekKeys') return void (await chrome.tabs.create({ url: DEEPSEEK.keysUrl }));
  if (which === 'whatsapp') {
    // Bring an open WhatsApp tab forward instead of opening a second one (WhatsApp lets only
    // one tab be active and would push the first one out). Chrome does not show us tab
    // addresses without the "tabs" permission, so ask: only our page script answers 'health'.
    const tab = await findWhatsAppTab();
    if (tab) {
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return;
    }
    await chrome.tabs.create({ url: WHATSAPP_URL });
    return;
  }
  await chrome.runtime.openOptionsPage();
}

/* ---------- per-chat customer language (D-30) ---------- */

async function chatLangs() {
  const got = await chrome.storage.local.get(CHAT_LANGS_KEY);
  return (got && got[CHAT_LANGS_KEY]) || {};
}

async function getChatLang(chat) {
  const key = chatKey(chat);
  if (!key) return { ok: true, lang: '', by: '' };
  const entry = (await chatLangs())[key];
  return entry && entry.lang in LANGS ? { ok: true, lang: entry.lang, by: entry.by } : { ok: true, lang: '', by: '' };
}

async function setChatLang(chat, lang, by) {
  const key = chatKey(chat);
  if (!key) return { ok: false, error: '没有聊天名字' };
  if (lang && !(lang in LANGS)) return { ok: false, error: '不认识的语言' };
  await chrome.storage.local.set({ [CHAT_LANGS_KEY]: withChatLang(await chatLangs(), key, lang, by, Date.now()) });
  tellPages({ type: 'chatLangChanged', chat: key });
  return { ok: true };
}

/** Chrome's own detector, inside the browser: no network, nothing leaves this computer. */
async function detectLang(texts) {
  const text = (Array.isArray(texts) ? texts : []).join('\n').slice(0, 2000);
  if (text.replace(/\s/g, '').length < 12) return { ok: true, lang: '' };
  try {
    const result = await chrome.i18n.detectLanguage(text);
    return { ok: true, lang: pickDetected(result) };
  } catch (_) {
    return { ok: true, lang: '' };
  }
}

/** Save page-side values: only the UI keys, never anything else. */
async function setUi(values) {
  const clean = {};
  for (const k of UI_KEYS) if (values && k in values) clean[k] = values[k];
  if (Object.keys(clean).length) await chrome.storage.local.set(clean);
  return { ok: true };
}

const fromThisExtension = (sender) => !!sender && sender.id === chrome.runtime.id;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // 只理会本扩展自己的页面（content script / 设置页 / 弹窗）
  if (!fromThisExtension(sender)) return;

  (async () => {
    try {
      switch (msg && msg.type) {
        case 'translate':
          sendResponse(await handleTranslate(msg));
          break;
        case 'uiSettings':
          sendResponse({ ok: true, settings: await loadUiSettings() });
          break;
        case 'setUi':
          sendResponse(await setUi(msg.values));
          break;
        case 'status':
          sendResponse(await status());
          break;
        case 'chatLang':
          sendResponse(await getChatLang(msg.chat));
          break;
        case 'setChatLang':
          sendResponse(await setChatLang(msg.chat, msg.lang, msg.by));
          break;
        case 'chatLangCount':
          sendResponse({ ok: true, count: Object.keys(await chatLangs()).length });
          break;
        case 'clearChatLangs':
          await chrome.storage.local.remove(CHAT_LANGS_KEY);
          tellPages({ type: 'chatLangChanged', chat: '' });
          sendResponse({ ok: true });
          break;
        case 'detectLang':
          sendResponse(await detectLang(msg.texts));
          break;
        case 'test': {
          // Settings page only: it may pass the values in the form, not yet saved.
          const settings = await loadSettings();
          Object.assign(settings, msg.override || {});
          try {
            const sample = await testConnection(settings);
            await noteOutcome(true, null, settings);
            // Also say which model answered: for DeepSeek it differs from the setting after
            // a retired name was replaced, and the settings page tells the user so.
            sendResponse(Object.assign({ ok: true, sample }, await modelInUse(settings)));
          } catch (e) {
            await noteOutcome(false, e, settings);
            sendResponse(errorReply(e));
          }
          break;
        }
        case 'listModels': {
          const settings = await loadSettings();
          Object.assign(settings, msg.override || {});
          try {
            sendResponse({ ok: true, ids: await availableModels(settings) });
          } catch (e) {
            sendResponse(errorReply(e));
          }
          break;
        }
        case 'openOptions':
          // Content scripts cannot open the settings page themselves.
          await chrome.runtime.openOptionsPage();
          sendResponse({ ok: true });
          break;
        case 'openUrl':
          await openUrl(msg.which);
          sendResponse({ ok: true });
          break;
        case 'cached': {
          // Translations of incoming messages made before (kept in this browser, lib/cache.js),
          // so a reloaded WhatsApp page shows them again by itself. Only a lookup: nothing is
          // sent anywhere and nothing is spent; null for a message never translated.
          const settings = await loadSettings();
          const target = settings.nativeLang || 'zh';
          const texts = Array.isArray(msg.texts) ? msg.texts.slice(0, 50) : [];
          const out = [];
          for (const t of texts) {
            const hit = settings.enabled && typeof t === 'string' && t ? await cache.get(cache.keyOf('toNative', target, t)) : null;
            out.push(hit == null ? null : hit);
          }
          sendResponse({ ok: true, texts: out });
          break;
        }
        case 'stats':
          sendResponse({ ok: true, cached: await cache.size() });
          break;
        case 'clearCache':
          await cache.clear();
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false, error: '未知请求类型' });
      }
    } catch (e) {
      sendResponse(errorReply(e));
    }
  })();

  return true; // 告诉 Chrome 这是异步响应，别把消息通道关了
});

/* ---------- push UI setting changes to open WhatsApp pages ---------- */

/**
 * The page scripts do not listen to storage themselves: a storage event would carry every
 * changed value to them, the key included. Only the UI keys, with their new values, go out.
 * Tabs without our page script just fail to receive; that is expected and ignored.
 */
/** Settings whose change means "the service setup changed": pushed as a bare signal, no values. */
// (serviceState is left out on purpose: the page's own failures write it, and telling the page
// would only make auto mode try again at once.)
const SERVICE_KEYS = ['provider', 'deepseekKey', 'customKey', 'customBaseUrl', 'customModel', 'model'];

async function tellPages(message) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch (_) {
    return;
  }
  for (const tab of tabs) {
    if (tab.id == null) continue;
    if (tab.url && !tab.url.startsWith(WHATSAPP_URL)) continue;
    chrome.tabs.sendMessage(tab.id, message).catch(() => {});
  }
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes) return;
  const keys = UI_KEYS.filter((k) => changes[k]);
  if (keys.length) tellPages({ type: 'uiChanged', keys, settings: await loadUiSettings() });
  if (SERVICE_KEYS.some((k) => changes[k])) tellPages({ type: 'serviceChanged' });
});

// 头一次装上直接把设置页推到脸前（带欢迎引导），省得找不到在哪填 Key
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#welcome') });
  }
});
