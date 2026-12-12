/**
 * Translation services, and the small pure helpers around them: tidying what people paste
 * (address, key), masking a key for display, and turning the settings into "which address,
 * which key, which model". No chrome.*, no fetch: plain node tests this file
 * (test/providers.test.mjs).
 *
 * Every web address the extension knows is written in this file and nowhere else
 * (test/guards.test.mjs checks it). Only DEEPSEEK.base is contacted without the user
 * choosing a service: the others are used only after the user picks one and Chrome asks
 * them to allow it (optional_host_permissions in manifest.json, doc/03 D-24).
 */

import { DEFAULT_MODEL } from './defaults.js';

export const DEEPSEEK = {
  id: 'deepseek',
  name: 'DeepSeek',
  base: 'https://api.deepseek.com',
  consoleUrl: 'https://platform.deepseek.com/',
  keysUrl: 'https://platform.deepseek.com/api_keys',
  topupUrl: 'https://platform.deepseek.com/top_up',
};

export const WHATSAPP_URL = 'https://web.whatsapp.com/';

/**
 * Presets for "other services (OpenAI-compatible)". Choosing one only fills in the address
 * and shows where to get a key; the model name stays the user's choice (names change too
 * often to hard-code; `example` is just a hint shown in the empty field, and the settings
 * page can read the service's own list). `cn`: reachable from mainland China without a
 * special network.
 */
export const PRESETS = [
  {
    id: 'qwen',
    name: '阿里云百炼（通义千问）',
    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keysUrl: 'https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key',
    example: 'qwen-flash',
    cn: true,
  },
  {
    id: 'glm',
    name: '智谱 GLM',
    base: 'https://open.bigmodel.cn/api/paas/v4',
    keysUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    example: 'glm-4.7-flash',
    cn: true,
  },
  {
    id: 'doubao',
    name: '火山方舟（豆包）',
    base: 'https://ark.cn-beijing.volces.com/api/v3',
    keysUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    example: 'doubao-seed-2-0-mini-260428',
    cn: true,
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    base: 'https://api.siliconflow.cn/v1',
    keysUrl: 'https://cloud.siliconflow.cn/account/ak',
    example: 'Qwen/Qwen3.5-35B-A3B',
    cn: true,
  },
  {
    id: 'tencent',
    name: '腾讯混元（TokenHub）',
    base: 'https://tokenhub.tencentmaas.com/v1',
    keysUrl: 'https://console.cloud.tencent.com/tokenhub/apikey',
    example: 'hy4-flash',
    cn: true,
  },
  {
    id: 'openai',
    name: 'OpenAI（国内网络连不上）',
    base: 'https://api.openai.com/v1',
    keysUrl: 'https://platform.openai.com/api-keys',
    example: 'gpt-6-luna',
    cn: false,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter（国内网络可能连不上）',
    base: 'https://openrouter.ai/api/v1',
    keysUrl: 'https://openrouter.ai/keys',
    example: 'openai/gpt-6-luna',
    cn: false,
  },
];

/**
 * What people paste as an address, made into the base the API paths hang off:
 * spaces and trailing slashes trimmed, a pasted ".../chat/completions" cut back,
 * "https://" added when missing.
 */
export function normalizeBase(input) {
  let s = String(input || '').trim().replace(/\s+/g, '');
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  s = s.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  return s;
}

/**
 * Is this a usable address? Returns { ok, base, host, pattern } or { ok:false, error }.
 * `pattern` is the Chrome match pattern to ask permission for. Plain http is accepted only
 * for this computer itself (a model running locally); anything else must be https so chat
 * text is encrypted on the way.
 */
export function checkBase(input) {
  const base = normalizeBase(input);
  if (!base) return { ok: false, error: '先填接口地址' };
  let u;
  try {
    u = new URL(base);
  } catch (_) {
    return { ok: false, error: '接口地址的格式不对，应该像 https://api.example.com/v1' };
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    return { ok: false, error: '接口地址要以 https:// 开头（这样聊天文字在路上是加密的）' };
  }
  if (u.username || u.password || u.search || u.hash) {
    return { ok: false, error: '接口地址里不要带用户名、问号或井号后面的内容' };
  }
  if (!u.hostname.includes('.') && !local) {
    return { ok: false, error: '接口地址的格式不对，应该像 https://api.example.com/v1' };
  }
  return { ok: true, base, host: u.host, pattern: `${u.protocol}//${u.hostname}/*` };
}

/**
 * Clean up a pasted key: spaces, line breaks, zero-width characters, quotes and a
 * "Bearer " prefix are removed. `problem` says what is still wrong, in words a user can act
 * on (Chinese or full-width characters usually mean more than the key was copied).
 */
export function cleanKey(input) {
  let k = String(input || '')
    .replace(/[\s​-‍﻿]+/g, '')
    .replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, '')
    .replace(/^bearer/i, '');
  let problem = '';
  if (!k) problem = '先把 Key 粘贴到框里';
  else if (/[^\x21-\x7e]/.test(k)) problem = 'Key 里混进了中文或全角字符，可能多复制了别的字。重新复制一次 Key 本身';
  else if (k.length < 16) problem = '这串太短了，不像完整的 Key。回平台重新复制一次';
  return { key: k, problem };
}

/** "sk-••••••••3f9a": enough to tell keys apart, not enough to use one. */
export function maskKey(key) {
  const k = String(key || '');
  if (!k) return '';
  if (k.length <= 10) return '••••••••';
  const head = k.startsWith('sk-') ? 'sk-' : k.slice(0, 2);
  return head + '••••••••' + k.slice(-4);
}

/** The preset whose address this is, if any. */
export function presetFor(base) {
  const b = normalizeBase(base);
  return PRESETS.find((p) => p.base === b) || null;
}

/**
 * Which service the settings point at: { kind, base, key, model, label, host }.
 * `label` is what messages call it ("DeepSeek", "月之暗面 Kimi" or the host name).
 */
export function serviceOf(settings) {
  const s = settings || {};
  if (s.provider === 'custom') {
    const base = normalizeBase(s.customBaseUrl);
    const checked = checkBase(base);
    const preset = presetFor(base);
    const host = checked.ok ? checked.host : base;
    return {
      kind: 'custom',
      base,
      key: cleanKey(s.customKey).key,
      model: String(s.customModel || '').trim(),
      label: preset ? preset.name.replace(/（.*）$/, '') : host || '这家服务商',
      host,
      pattern: checked.ok ? checked.pattern : '',
      preset: preset ? preset.id : '',
    };
  }
  return {
    kind: 'deepseek',
    base: DEEPSEEK.base,
    key: cleanKey(s.deepseekKey).key,
    model: String(s.model || '').trim() || DEFAULT_MODEL,
    label: 'DeepSeek',
    host: 'api.deepseek.com',
    pattern: 'https://api.deepseek.com/*',
    preset: '',
  };
}

/** Where "去充值" should go for this service: DeepSeek's top-up page, a preset's console, or nothing. */
export function topupUrlOf(settings) {
  const svc = serviceOf(settings);
  if (svc.kind === 'deepseek') return DEEPSEEK.topupUrl;
  const preset = PRESETS.find((p) => p.id === svc.preset);
  return preset ? preset.keysUrl : '';
}
