/**
 * 翻译后端：浏览器直连用户自己选的 AI 服务 —— 默认 DeepSeek，也可以是任何「兼容 OpenAI 格式」
 * 的服务商（用户在设置页填接口地址 + 模型名 + Key）。聊天文字只经过这一跳，不经过任何
 * 第三方服务器（WPPME 那类插件要把你的聊天文字传到它自己的服务器上翻）。
 *
 * 哪个地址、哪把 Key、哪个模型，由 providers.js 的 serviceOf() 从设置里算出来；
 * 出错时说什么、页面该给什么按钮，由 errors.js 的 classify() 决定。这个文件只管发请求。
 *
 * DeepSeek model names: the default lives in defaults.js (DEFAULT_MODEL). When DeepSeek
 * refuses a request in a way a retired model name would explain (400 / 404 / 422), this file
 * asks DeepSeek which models it has now (GET /models, same key), picks a stand-in
 * (models.js pickModel), retries once, and remembers the choice in chrome.storage.local so
 * the list is not asked for again within the hour (D-23). For other services the user typed
 * the model name and pays for it, so nothing is switched silently: the error says so.
 *
 * Automatic retries, so a passing hiccup never reaches the user: 429 (not a quota problem)
 * and 5xx are tried again twice after a short wait (1.5 s, 3 s); an empty answer and a dropped
 * connection once; a service that rejects JSON mode is asked again without it. Wrong key and
 * no balance are never retried: they need the user.
 */

import { systemPrompt, userPrompt } from './prompts.js';
import { FALLBACK_KEY, startingModel, checkedRecently, decideReplacement } from './models.js';
import { serviceOf, checkBase } from './providers.js';
import {
  fail,
  classify,
  bodyError,
  networkFailure,
  timeoutFailure,
  noKey,
  noPermission,
  notConfigured,
  RETRY_LATER,
} from './errors.js';

const TIMEOUT_MS = 30000;
const LIST_TIMEOUT_MS = 10000;

/** Refusals a retired DeepSeek model name would explain. */
const MODEL_REFUSALS = [400, 404, 422];

/** Waits, adjustable by tests (they set retryMs to 0). */
export const timing = { retryMs: 1500, maxRetryMs: 5000 };

/** 429 / 5xx: wait and try again this many times (1.5 s, then 3 s), then tell the user. */
const MAX_WAITS = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const raise = (f, extra) => fail(f.message, f.code, extra);

/** fetch with a timeout; every way it can throw becomes one sentence and a code. */
async function fetchWithTimeout(url, opts, svc, timeoutMs = TIMEOUT_MS) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctl.signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw raise(timeoutFailure(svc, Math.round(timeoutMs / 1000)));
    const online = typeof navigator !== 'undefined' && 'onLine' in navigator ? navigator.onLine : undefined;
    throw raise(networkFailure(svc, online), { detail: String((e && e.message) || e) });
  } finally {
    clearTimeout(timer);
  }
}

/** How long to wait before the one automatic retry: Retry-After if the service sent one, capped. */
function retryDelay(resp) {
  const h = resp && resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('retry-after') : null;
  const sec = Number(h);
  if (h && Number.isFinite(sec) && sec >= 0) return Math.min(sec * 1000, timing.maxRetryMs);
  return timing.retryMs;
}

/**
 * The translations out of what the model wrote. Accepts {translations:[...]}, a bare array,
 * JSON inside ```json fences, a <think> block in front (reasoning models on some services),
 * and, for a single text, a plain sentence.
 */
export function pickTranslations(content, expected) {
  let text = String(content || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();

  let data = null;
  try {
    data = JSON.parse(text);
  } catch (_) {
    const i = text.search(/[[{]/);
    const j = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (i >= 0 && j > i) {
      try {
        data = JSON.parse(text.slice(i, j + 1));
      } catch (_) {}
    }
  }
  if (data == null || typeof data !== 'object') {
    if (expected === 1 && text && !/^[[{]/.test(text)) return [text];
    throw fail('AI 返回的格式不对，再点一次试试；老是这样就换个模型', 'BAD_OUTPUT');
  }
  const out = Array.isArray(data) ? data : data.translations;
  if (!Array.isArray(out)) throw fail('AI 返回的格式不对，再点一次试试；老是这样就换个模型', 'BAD_OUTPUT');
  if (out.length !== expected) {
    throw fail(`AI 返回 ${out.length} 条，期望 ${expected} 条`, 'BAD_OUTPUT', { mismatch: true });
  }
  return out.map((x) => String(x));
}

/* ---------- permission for a service the user added ---------- */

/** True when Chrome lets the extension reach this service (always for DeepSeek, in the manifest). */
export async function canReach(svc) {
  if (svc.kind !== 'custom') return true;
  try {
    if (typeof chrome === 'undefined' || !chrome.permissions || !chrome.permissions.contains) return true;
    return await chrome.permissions.contains({ origins: [svc.pattern] });
  } catch (_) {
    return true;
  }
}

/* ---------- DeepSeek model fallback (I/O side; the choosing itself is in models.js) ---------- */

async function readFallback() {
  try {
    const got = await chrome.storage.local.get(FALLBACK_KEY);
    return (got && got[FALLBACK_KEY]) || null;
  } catch (_) {
    return null;
  }
}

/** The ids a service offers right now, as it answers GET /models. */
async function fetchModelIds(svc) {
  const resp = await fetchWithTimeout(
    svc.base + '/models',
    { method: 'GET', headers: { Authorization: 'Bearer ' + svc.key } },
    svc,
    LIST_TIMEOUT_MS
  );
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    const e = fail(classify(resp.status, body, svc).message, 'LIST_' + resp.status, { status: resp.status, body });
    throw e;
  }
  const json = await resp.json().catch(() => null);
  const data = json && Array.isArray(json.data) ? json.data : Array.isArray(json) ? json : [];
  return data.map((item) => item && (item.id || item.name)).filter((id) => typeof id === 'string' && id);
}

/**
 * Called when DeepSeek refused `refused`. Returns the model to retry with, or null when
 * the name is still on DeepSeek's list (the refusal is about something else), the list was
 * already read within the hour, or it cannot be read at all.
 */
async function findReplacement(refused, configured, svc) {
  const known = await readFallback();
  if (checkedRecently(configured, known, Date.now())) {
    return known.model === refused ? null : known.model;
  }
  let ids;
  try {
    ids = await fetchModelIds(svc);
  } catch (_) {
    return null;
  }
  const { record, retryWith } = decideReplacement(ids, refused, configured, Date.now());
  if (record) {
    try {
      await chrome.storage.local.set({ [FALLBACK_KEY]: record });
    } catch (_) {
      // Not being able to remember only means asking again next time.
    }
  }
  return retryWith;
}

// Up to three requests fly at once (service-worker.js). When all of them are refused in
// the same moment they share one look-up instead of asking for the list three times.
const lookups = new Map();

function replacementFor(refused, configured, svc) {
  const id = configured + '|' + refused;
  let lookup = lookups.get(id);
  if (!lookup) {
    lookup = findReplacement(refused, configured, svc).finally(() => lookups.delete(id));
    lookups.set(id, lookup);
  }
  return lookup;
}

/** What the settings say and what is actually sent (differs after a DeepSeek stand-in was chosen). */
export async function modelInUse(settings) {
  const svc = serviceOf(settings);
  if (svc.kind !== 'deepseek') return { configured: svc.model, model: svc.model };
  return { configured: svc.model, model: startingModel(svc.model, await readFallback()) };
}

/* ---------- the request ---------- */

function requestBody(svc, model, texts, { direction, to, tone }, jsonMode) {
  const body = {
    model,
    messages: [
      { role: 'system', content: systemPrompt(direction, to, tone) },
      { role: 'user', content: userPrompt(texts) },
    ],
    temperature: 0.3,
  };
  if (jsonMode) body.response_format = { type: 'json_object' };
  // DeepSeek only: thinking off (translation needs no reasoning; it is slower, costs more
  // and does not promise JSON). Another service may reject a parameter it does not know.
  if (svc.kind === 'deepseek') body.thinking = { type: 'disabled' };
  return body;
}

/** Everything that must be true before a request is worth sending; throws the reason otherwise. */
async function ready(svc) {
  if (!svc.key) throw raise(noKey(svc));
  if (svc.kind === 'custom' && (!checkBase(svc.base).ok || !svc.model)) throw raise(notConfigured());
  if (!(await canReach(svc))) throw raise(noPermission(svc));
}

async function viaService(texts, ctx) {
  const svc = serviceOf(ctx.settings);
  await ready(svc);

  const configured = svc.model;
  let model = svc.kind === 'deepseek' ? startingModel(configured, await readFallback()) : configured;
  let switched = false; // a DeepSeek stand-in was tried
  let waits = 0; // wait-and-retry rounds used for 429 / 5xx (at most MAX_WAITS)
  let emptyRetried = false; // DeepSeek's JSON mode may now and then answer empty: ask once more
  let netRetried = false; // one more try after a network hiccup
  let jsonMode = true;

  for (;;) {
    let resp;
    try {
      resp = await fetchWithTimeout(
      svc.base + '/chat/completions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + svc.key },
        body: JSON.stringify(
          requestBody(svc, model, texts, { direction: ctx.direction, to: ctx.to, tone: ctx.settings.tone }, jsonMode)
        ),
      },
      svc
      );
    } catch (e) {
      // A passing hiccup (DNS, a dropped connection) is worth one quick second try; a
      // timeout already waited 30 seconds and is not.
      if (e && e.code === 'NETWORK' && !netRetried) {
        netRetried = true;
        await sleep(timing.retryMs);
        continue;
      }
      throw e;
    }

    if (resp.ok) {
      let data = null;
      try {
        data = await resp.json();
      } catch (_) {}
      const inBody = bodyError(data, svc);
      if (inBody) throw fail(inBody.message, inBody.code);
      const msg = data && data.choices && data.choices[0] && data.choices[0].message;
      const content = msg && msg.content;
      if (!content) {
        if (!emptyRetried) {
          emptyRetried = true;
          continue;
        }
        throw fail('AI 没有返回内容，再点一次试试', 'BAD_OUTPUT');
      }
      return pickTranslations(content, texts.length);
    }

    const body = await resp.text().catch(() => '');
    const verdict = classify(resp.status, body, Object.assign({}, svc, { model }));

    // The service does not take JSON mode: ask again without it (the prompt still asks for JSON).
    if (verdict.code === 'JSON_MODE' && jsonMode) {
      jsonMode = false;
      continue;
    }

    // DeepSeek, most likely a retired model name: look up what it offers now and try once more.
    if (
      svc.kind === 'deepseek' &&
      !switched &&
      MODEL_REFUSALS.includes(resp.status) &&
      verdict.code !== 'NO_BALANCE' &&
      verdict.code !== 'BAD_KEY'
    ) {
      const next = await replacementFor(model, configured, svc);
      if (next) {
        switched = true;
        model = next;
        continue;
      }
    }

    if (RETRY_LATER.includes(verdict.code) && waits < MAX_WAITS) {
      waits++;
      await sleep(retryDelay(resp) * waits);
      continue;
    }

    const code = verdict.code === 'JSON_MODE' ? 'REFUSED' : verdict.code;
    const message = verdict.message || `${svc.label} 没接受这次请求（${resp.status}）`;
    throw fail(message, code, { status: resp.status });
  }
}

/**
 * 翻一批。整批条数对不上时自动降级成逐条翻 ——
 * 一条消息里有换行或表情时模型偶尔会多切一条，不能因此让整屏消息都翻不出来。
 */
export async function translateBatch(texts, ctx) {
  try {
    return await viaService(texts, ctx);
  } catch (e) {
    if (!(e && e.mismatch) || texts.length === 1) throw e;
    const out = [];
    for (const t of texts) {
      const one = await viaService([t], ctx);
      out.push(one[0]);
    }
    return out;
  }
}

/** 设置页的「测试连接」用：翻一句固定的话，通不通一看便知 */
export async function testConnection(settings) {
  const texts = ['你好，这批货什么时候能发？'];
  const out = await translateBatch(texts, {
    direction: 'toForeign',
    to: settings.targetLang && settings.targetLang !== 'zh' ? settings.targetLang : 'en',
    settings,
  });
  return out[0];
}

/**
 * The settings page's 「读取可用模型」: the model names the chosen service offers, for the
 * user to pick from. Throws a sentence when the service has no list (code NO_LIST) or the
 * request fails for the usual reasons.
 */
export async function availableModels(settings) {
  const svc = serviceOf(settings);
  if (!svc.key) throw raise(noKey(svc));
  if (svc.kind === 'custom' && !checkBase(svc.base).ok) throw raise(notConfigured());
  if (!(await canReach(svc))) throw raise(noPermission(svc));
  try {
    const ids = await fetchModelIds(svc);
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  } catch (e) {
    if (e && (e.status === 404 || e.status === 405)) {
      throw fail('这家服务商不提供模型清单，照它的文档手动填写模型名', 'NO_LIST');
    }
    if (e && e.status) {
      const v = classify(e.status, e.body || '', svc);
      throw fail(v.message, v.code === 'JSON_MODE' ? 'REFUSED' : v.code);
    }
    throw e;
  }
}
