/**
 * Every way a translation can fail, as a `code` the pages act on plus one sentence the user
 * can act on. Pure (no chrome.*, no fetch): test/errors.test.mjs feeds it the answers the
 * services really give.
 *
 * Pages decide what to show by `code`, never by matching the Chinese text:
 *   NO_KEY BAD_KEY NO_BALANCE FORBIDDEN REGION MODEL BAD_URL NO_PERMISSION   → fix in settings
 *   RATE_LIMIT BUSY SERVER NETWORK OFFLINE TIMEOUT BAD_OUTPUT REFUSED         → try again
 *   DISABLED                                                                  → the switch is off
 * JSON_MODE is internal: the service does not take response_format, translate.js retries
 * without it and the user never sees it.
 */

/** Codes the user can only fix in the settings page (or by topping up). */
export const NEEDS_SETTINGS = ['NO_KEY', 'BAD_KEY', 'FORBIDDEN', 'REGION', 'MODEL', 'BAD_URL', 'NO_PERMISSION'];

/** Codes worth trying again after a short wait (translate.js does it twice). */
export const RETRY_LATER = ['RATE_LIMIT', 'BUSY', 'SERVER'];

/** An Error carrying a code. The message is always written for the user. */
export function fail(message, code, extra) {
  const e = new Error(message);
  if (code) e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}

/** The service's own words, when its error body has any (OpenAI shape, DeepSeek, Zhipu, DashScope). */
export function serverSaid(body) {
  try {
    const j = JSON.parse(body);
    const e = j && (j.error || j);
    const said =
      (e && typeof e === 'object' && (e.message || e.msg)) ||
      j.detail ||
      j.message ||
      (typeof j.error === 'string' ? j.error : '');
    if (typeof said === 'string' && said.trim()) return said.trim();
  } catch (_) {}
  return '';
}

/** The machine-readable error code inside a body, if any ("insufficient_quota", "Arrearage", 1113...). */
function serverCode(body) {
  try {
    const j = JSON.parse(body);
    const e = j && (j.error || j);
    const c = e && typeof e === 'object' ? e.code || e.type : j.code;
    return c == null ? '' : String(c);
  } catch (_) {
    return '';
  }
}

/**
 * "Out of money" in the words the services use (checked 2026-12-11): DeepSeek / OpenRouter /
 * Tencent answer 402, Volcano / Qianfan / SiliconFlow 403 ("AccountOverdueError",
 * "account_overdue"), Zhipu / Kimi / OpenAI 429 (code 1113, "exceeded_current_quota_error",
 * "insufficient_quota", "credit_balance_exhausted"), DashScope 400 or 403 ("Arrearage").
 */
const QUOTA =
  /insufficient[_ ]?(quota|balance|credit|fund)|quota|arrear|overdue|balance|billing|credit|recharge|payment|\b1113\b|欠费|余额|充值|额度/i;
/** The model exists but this account has not switched it on (Volcano Ark "ModelNotOpen"). */
const MODEL_OFF = /model ?not ?open|not (been )?activated|activate the model|未开通|开通/i;
/** The service says it has no model by that name (DeepSeek, OpenAI, DashScope, Zhipu, Kimi, SiliconFlow wording). */
const MODEL_GONE = new RegExp(
  [
    "model[_ ]?not[_ ]?(found|exist)",
    "(model|模型)[^.。]{0,40}(not (exist|found|available|supported)|does ?n[o']t exist|不存在|不支持|已下线|无效)",
    "(invalid|unknown|no such|unsupported)[_ ]?model",
    "not[_ ]?found[^.。]{0,20}model",
    "模型(名称|代码)?(不存在|无效|错误)",
  ].join('|'),
  'i'
);
const REGION_WORD = /region|country|territor|location|地区|地域/i;
const JSON_WORD = /response_format|json_object|json mode|json_schema/i;
const KEY_WORD = /api[ _-]?key|apikey|token|unauthori[sz]ed|authenticat|鉴权|令牌|密钥/i;

/**
 * Turn an HTTP failure into { code, message }.
 * svc: { label, model, host } from providers.js serviceOf(); status: HTTP status; body: text.
 */
export function classify(status, body, svc) {
  const label = (svc && svc.label) || '翻译服务';
  const model = (svc && svc.model) || '';
  const text = String(body || '');
  const said = serverSaid(text);
  const code = serverCode(text);
  const both = said + ' ' + code;
  const looksJson = /^\s*[{[]/.test(text);

  const out = (c, message) => ({ code: c, message });

  if (status === 401) {
    return out('BAD_KEY', `${label} 不认这把 Key：多半是复制时少了几位或多了空格。到设置页重新粘贴一次`);
  }
  if (status === 402) {
    return out('NO_BALANCE', `${label} 账户余额不足。充值后回来再点一次就行，不用重装、不用换 Key`);
  }
  if (status === 403) {
    if (QUOTA.test(both)) {
      return out('NO_BALANCE', `${label} 账户余额不足。充值后回来再点一次就行，不用重装、不用换 Key`);
    }
    if (REGION_WORD.test(both)) {
      return out('REGION', `${label} 不对你所在的地区开放。到设置页换一家国内能用的服务商`);
    }
    return out('FORBIDDEN', `${label} 拒绝了这把 Key（403）：可能没开通这个模型的权限，或 Key 已被停用。到平台上检查一下`);
  }
  if (status === 429) {
    if (QUOTA.test(both)) {
      return out('NO_BALANCE', `${label} 账户余额或额度用完了。充值后回来再点一次就行`);
    }
    return out('RATE_LIMIT', `${label} 说请求太频繁了。等几秒再点`);
  }
  if (status === 503) return out('BUSY', `${label} 服务器正忙，等一会儿再试`);
  if (status >= 500) return out('SERVER', `${label} 那边出错了（${status}），稍后再试`);

  // 400 / 404 / 422 and the rest: read the words.
  if (QUOTA.test(both) && !MODEL_GONE.test(both)) {
    return out('NO_BALANCE', `${label} 账户余额不足（或欠费）。充值后回来再点一次就行`);
  }
  if (JSON_WORD.test(both)) return out('JSON_MODE', '');
  if (MODEL_OFF.test(both)) {
    return out('MODEL', `${label} 的账户还没开通模型「${model}」。到它的控制台开通这个模型，或者换一个已开通的`);
  }
  if (MODEL_GONE.test(both)) {
    return out('MODEL', `${label} 不认模型名「${model}」。到设置页换一个模型名`);
  }
  const fixedAddress = svc && svc.kind === 'deepseek'; // the user cannot get DeepSeek's address wrong
  if (status === 404 && !fixedAddress) {
    // A JSON 404 that does not name the model, or an HTML page: the address is wrong.
    return out('BAD_URL', `接口地址好像不对（404）。到设置页照服务商文档核对，一般以 /v1 结尾`);
  }
  if (KEY_WORD.test(both) && /invalid|incorrect|wrong|expired|错误|无效|过期/i.test(both)) {
    return out('BAD_KEY', `${label} 不认这把 Key：多半是复制时少了几位或多了空格。到设置页重新粘贴一次`);
  }
  if (!fixedAddress && !looksJson && status >= 300 && status < 500 && /<html|<!doctype/i.test(text)) {
    return out('BAD_URL', `接口地址好像不对（${status}）。到设置页照服务商文档核对，一般以 /v1 结尾`);
  }
  const why = said ? '：' + said.slice(0, 80) : '';
  return out('REFUSED', `${label} 没接受这次请求（${status}）${why}`);
}

/**
 * Some services (MiniMax) answer HTTP 200 and put the error in the body:
 * { base_resp: { status_code, status_msg } }. Returns { code, message } or null when fine.
 */
export function bodyError(data, svc) {
  const br = data && data.base_resp;
  const status = br && Number(br.status_code);
  if (!status) return null;
  const label = (svc && svc.label) || '翻译服务';
  if (status === 1004 || status === 2049) {
    return { code: 'BAD_KEY', message: `${label} 不认这把 Key：多半是复制时少了几位或多了空格。到设置页重新粘贴一次` };
  }
  if (status === 1008) {
    return { code: 'NO_BALANCE', message: `${label} 账户余额不足。充值后回来再点一次就行` };
  }
  if (status === 1002) return { code: 'RATE_LIMIT', message: `${label} 说请求太频繁了。等几秒再点` };
  const said = typeof br.status_msg === 'string' ? '：' + br.status_msg.slice(0, 80) : '';
  return { code: 'REFUSED', message: `${label} 没接受这次请求（${status}）${said}` };
}

/** fetch() itself threw: offline, DNS, blocked, TLS. */
export function networkFailure(svc, online) {
  if (online === false) {
    return { code: 'OFFLINE', message: '这台电脑好像没联网。连上网再点一次' };
  }
  const host = (svc && svc.host) || '翻译服务';
  const extra =
    svc && svc.kind === 'custom'
      ? '；别的网站都能打开的话，可能是这家服务在你的网络下连不上，换一家国内的试试'
      : '';
  return { code: 'NETWORK', message: `连不上 ${host}：先看看这台电脑能不能正常上网${extra}` };
}

export function timeoutFailure(svc, seconds) {
  const label = (svc && svc.label) || '翻译服务';
  return {
    code: 'TIMEOUT',
    message: `等了 ${seconds} 秒 ${label} 还没回：网络慢或者它太忙，稍后再试`,
  };
}

export function noKey(svc) {
  if (svc && svc.kind === 'custom') {
    return { code: 'NO_KEY', message: '还没填这家服务商的 Key。打开设置页，在「翻译服务」里填好' };
  }
  return { code: 'NO_KEY', message: '还没填 DeepSeek Key。打开设置页，照页面上的三步填好' };
}

export function noPermission(svc) {
  const host = (svc && svc.host) || '这个接口地址';
  return {
    code: 'NO_PERMISSION',
    message: `还没允许插件连接 ${host}。到设置页点「保存并测试」，在弹出的窗口里点「允许」`,
  };
}

export function notConfigured() {
  return { code: 'BAD_URL', message: '其他服务商的接口地址或模型名还没填全。到设置页的「翻译服务」里补上' };
}

/** True for failures that are about the setup, not about this one moment. */
export function isLasting(code) {
  return NEEDS_SETTINGS.includes(code) || code === 'NO_BALANCE';
}
