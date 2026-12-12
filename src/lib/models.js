/**
 * Which model name to send, and what to do when the provider stops accepting one.
 *
 * Model names get retired. People install this extension once and may not update it for a
 * long time, so nobody should have to edit a setting when that happens: the caller
 * (translate.js) asks the provider which models it has now and uses pickModel() to choose
 * a stand-in. Everything in this file is pure (no chrome.*, no fetch), so plain node can
 * test it: see test/pick-model.test.mjs.
 */

/** Key in chrome.storage.local: { configured, model, checkedAt } */
export const FALLBACK_KEY = 'modelFallback';

/** The provider's model list is asked for at most once in this long. */
export const RECHECK_MS = 60 * 60 * 1000;

/** Kinds of model that cannot stand in for a plain translator. */
const NOT_FOR_TEXT = /(reason|think|vision|embed|audio|image|speech|tts|whisper|coder)/i;
/** Tried in this order after the configured name's own family: fast and cheap first. */
const PREFERRED = [/flash/i, /chat/i, /(lite|mini|small|turbo|fast)/i];
const COSTLY = /(pro|max|ultra|plus)/i;

/**
 * Which of the provider's current models replaces a name it no longer accepts: one of the
 * same family as the configured name ("flash" for deepseek-flash, "pro" for deepseek-v4-pro),
 * else a fast general one, else any that writes text. Among equals the shortest name wins:
 * that is the moving name, not a dated copy. Returns null when the list has nothing usable.
 */
export function pickModel(ids, configured) {
  const names = (Array.isArray(ids) ? ids : []).filter(
    (id) => typeof id === 'string' && id.trim() !== ''
  );
  const usable = names.filter((id) => !NOT_FOR_TEXT.test(id));
  const pool = usable.length > 0 ? usable : names;
  if (pool.length === 0) return null;

  const family = String(configured || '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 2 && word !== 'deepseek');

  const groups = [
    pool.filter((id) => family.some((word) => id.toLowerCase().includes(word))),
    ...PREFERRED.map((pattern) => pool.filter((id) => pattern.test(id))),
    pool.filter((id) => !COSTLY.test(id)),
    pool,
  ];
  const chosen = groups.find((group) => group.length > 0) || pool;
  return [...chosen].sort((a, b) => a.length - b.length || a.localeCompare(b))[0] || null;
}

/** The stored record, if it is well-formed and belongs to this configured name. */
function recordFor(configured, stored) {
  if (!stored || typeof stored !== 'object') return null;
  if (stored.configured !== configured) return null;
  if (typeof stored.model !== 'string' || !stored.model) return null;
  return stored;
}

/**
 * The model a request starts with: the stand-in found earlier for this configured name,
 * else the configured name itself. A record kept for another name is ignored, so changing
 * the setting always takes effect.
 */
export function startingModel(configured, stored) {
  const record = recordFor(configured, stored);
  return record ? record.model : configured;
}

/** True when the provider's list was read for this configured name less than an hour ago. */
export function checkedRecently(configured, stored, now) {
  const record = recordFor(configured, stored);
  if (!record) return false;
  const age = now - Number(record.checkedAt);
  return age >= 0 && age < RECHECK_MS;
}

/**
 * After a refusal, given the provider's current list: what to remember, and which model
 * to retry with (null = do not retry; the refusal is about something else, or nothing fits).
 */
export function decideReplacement(ids, refused, configured, now) {
  const list = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string');
  if (list.length === 0) return { record: null, retryWith: null };
  // Still on the list: the name is fine, the request was refused for another reason.
  const next = list.includes(refused) ? refused : pickModel(list, configured);
  if (!next) return { record: null, retryWith: null };
  return {
    record: { configured, model: next, checkedAt: now },
    retryWith: next === refused ? null : next,
  };
}
