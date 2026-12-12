/**
 * 语言下拉用的中文名。
 *
 * ⚠️ content script 用不了 ES module，src/content/util.js 里另有一份 MWA.LANGS，
 * 加语言要两边一起加。（给 AI 看的语言全称在 src/lib/prompts.js 的 LANG_NAMES，
 * 那是另一回事，不要合并。）
 */

export const LANGS = {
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

/** 「我的语言」可以选任何一种（0.3.0 起；以前只有中文和英语）。 */
export const NATIVE_LANGS = LANGS;

/**
 * Per-chat customer languages (0.3.0, D-30): { [chat title]: { lang, by: 'manual'|'auto', at } }
 * in chrome.storage.local under CHAT_LANGS_KEY. Only the chat's title and a language code,
 * kept in this browser; the oldest are dropped past MAX_CHAT_LANGS.
 */
export const CHAT_LANGS_KEY = 'chatLangs';
export const MAX_CHAT_LANGS = 300;

/** A chat title fit to be a key: trimmed, not empty, not absurdly long. */
export function chatKey(chat) {
  const k = String(chat || '').replace(/\s+/g, ' ').trim();
  return k && k.length <= 120 ? k : '';
}

/** The map with this chat's language set (or removed when lang is empty), trimmed to the cap. */
export function withChatLang(map, chat, lang, by, now) {
  const out = Object.assign({}, map || {});
  const key = chatKey(chat);
  if (!key) return out;
  delete out[key];
  if (lang) out[key] = { lang, by: by === 'auto' ? 'auto' : 'manual', at: now };
  const keys = Object.keys(out);
  if (keys.length > MAX_CHAT_LANGS) {
    keys
      .sort((a, b) => (out[a].at || 0) - (out[b].at || 0))
      .slice(0, keys.length - MAX_CHAT_LANGS)
      .forEach((k) => delete out[k]);
  }
  return out;
}

/**
 * Chrome's language detector (chrome.i18n.detectLanguage, runs inside the browser, no network)
 * answers codes like "es", "pt-PT", "zh-Hant". Our code for it, or '' when we do not offer it
 * or Chrome is not sure.
 */
export function pickDetected(result) {
  if (!result || !result.isReliable || !Array.isArray(result.languages) || !result.languages.length) return '';
  const top = [...result.languages].sort((a, b) => (b.percentage || 0) - (a.percentage || 0))[0];
  if (!top || (top.percentage || 0) < 60) return '';
  const code = String(top.language || '').toLowerCase().split(/[-_]/)[0];
  return code in LANGS ? code : '';
}
