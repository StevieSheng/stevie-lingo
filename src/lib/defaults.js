/**
 * 设置项的默认值（后台与设置页共用）。这里是**全集**，含密钥等敏感项。
 *
 * ⚠️ 页面脚本（src/content/）不碰 chrome.storage：页面要用的那几项由后台转交
 * （service-worker.js 的 uiSettings / setUi / uiChanged，见 doc/03 D-25）。
 * src/content/util.js 里另有一份 `MWA.UI_DEFAULTS`，只在后台暂时联系不上时兜底，
 * **必须和下面 UI_KEYS 列出的那几项保持一致**（test/guards.test.mjs 会查），见 doc/04 坑 #2。
 */

/**
 * The one place the default DeepSeek model name is written (doc/04 pit #10). translate.js
 * falls back to it when the setting is empty, and the settings page shows it as the
 * placeholder. A model name somebody already saved (deepseek-v4-pro from 0.1.0) is left
 * alone. If the provider stops accepting a name, see src/lib/models.js.
 */
export const DEFAULT_MODEL = 'deepseek-flash';

export const DEFAULTS = {
  enabled: true,
  autoIncoming: false,     // false=每条消息「点击翻译」（默认，像 WPPME）；true=看到就自动翻
  // 翻译服务：'deepseek'（默认、推荐）或 'custom'（其他兼容 OpenAI 格式的服务商）
  provider: 'deepseek',
  deepseekKey: '',         // 0.1.0 起的老名字，不改，免得老用户升级后 Key 丢了
  model: DEFAULT_MODEL,    // DeepSeek 的模型名；设置页留空 = 用默认
  customBaseUrl: '',       // 其他服务商的接口地址，例如 https://api.example.com/v1
  customKey: '',
  customModel: '',
  nativeLang: 'zh',
  targetLang: 'en',        // 对方语言的默认：自动识别认不出、或关了自动识别时用
  autoLang: true,          // 每个聊天按客户的消息自动识别对方语言（D-30）
  tone: 'business',
  guideSeen: false,        // WhatsApp 页面上的新手提示看过了没有
  noticeOff: '',           // 「页面可能改版了」的提醒，点过「不再提醒」的版本号
};

/**
 * The only settings the WhatsApp page gets (through the background, never from storage
 * directly). No key, no address, no model name: nothing here is a secret.
 */
export const UI_KEYS = ['enabled', 'autoIncoming', 'nativeLang', 'targetLang', 'autoLang', 'guideSeen', 'noticeOff'];

/** Keys holding a secret. Never sent to a page, never written into logs or messages. */
export const SECRET_KEYS = ['deepseekKey', 'customKey'];

export async function loadSettings() {
  const got = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return Object.assign({}, DEFAULTS, got);
}

/** The UI subset, with defaults filled in. */
export async function loadUiSettings() {
  const got = await chrome.storage.local.get(UI_KEYS);
  const out = {};
  for (const k of UI_KEYS) out[k] = k in got ? got[k] : DEFAULTS[k];
  return out;
}
