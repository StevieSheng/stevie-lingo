/**
 * The settings page. The part that matters most is "翻译服务": choose a service, fill in a
 * key, save-and-test, and later see / test / change / delete the saved key. Everything
 * else (languages, switches) saves itself on change.
 *
 * Talking to the service always goes through the background (messages 'test',
 * 'listModels'); this page only reads and writes chrome.storage.local and asks Chrome for
 * permission to reach a service the user added (that request must be the first thing a
 * click does, before any await, or Chrome refuses it as "not a user gesture").
 */

import { DEFAULTS, DEFAULT_MODEL, loadSettings } from '../lib/defaults.js';
import { LANGS, NATIVE_LANGS } from '../lib/langs.js';
import { FALLBACK_KEY, startingModel } from '../lib/models.js';
import { DEEPSEEK, PRESETS, checkBase, cleanKey, maskKey, normalizeBase, presetFor, serviceOf } from '../lib/providers.js';

const $ = (id) => document.getElementById(id);
const VERSION = chrome.runtime.getManifest().version;

let settings = { ...DEFAULTS };
let chosen = 'deepseek'; // the provider tile currently selected (saved only with the key)
let editing = false; // the key form is open although a key is saved

/* ---------- small helpers ---------- */

let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

function fillSelect(el, map) {
  el.textContent = '';
  for (const [code, name] of Object.entries(map)) {
    const o = document.createElement('option');
    o.value = code;
    o.textContent = name;
    el.appendChild(o);
  }
}

/**
 * Show a result under the buttons. kind: ok | err | busy. `acts` are buttons or links:
 * { label, run } or { label, href }.
 */
function show(where, kind, text, acts) {
  const box = $(where);
  box.textContent = '';
  if (!text) return;
  const div = document.createElement('div');
  div.className = 'box ' + kind;
  const p = document.createElement('div');
  p.textContent = text;
  div.appendChild(p);
  if (acts && acts.length) {
    const row = document.createElement('div');
    row.className = 'acts';
    for (const a of acts) {
      let el;
      if (a.href) {
        el = document.createElement('a');
        el.className = 'btn';
        el.href = a.href;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
        el.textContent = a.label + ' ↗';
      } else {
        el = document.createElement('button');
        el.type = 'button';
        el.className = 'ghost';
        el.textContent = a.label;
        el.addEventListener('click', a.run);
      }
      row.appendChild(el);
    }
    div.appendChild(row);
  }
  box.appendChild(div);
}

/** The settings plus how the last request went (serviceState lives outside DEFAULTS). */
async function loadAll() {
  const all = await loadSettings();
  const { serviceState } = await chrome.storage.local.get('serviceState');
  all.serviceState = serviceState || null;
  return all;
}

const keyField = (provider) => (provider === 'custom' ? 'customKey' : 'deepseekKey');
const savedKey = (provider) => cleanKey(settings[keyField(provider)]).key;

function openWhatsApp() {
  chrome.runtime.sendMessage({ type: 'openUrl', which: 'whatsapp' });
}

/** Where "去充值" leads for the chosen service (DeepSeek's top-up page, or the preset's console). */
function topupFor(provider) {
  if (provider !== 'custom') return DEEPSEEK.topupUrl;
  const preset = presetFor(settings.customBaseUrl);
  return preset ? preset.keysUrl : '';
}

/** The buttons that go with a failed test, by code (same idea as MWA.actionsFor on the page). */
function actsForFailure(code, provider) {
  const acts = [];
  if (code === 'NO_BALANCE') {
    const url = topupFor(provider);
    if (url) acts.push({ label: '去充值', href: url });
  }
  if (['BAD_KEY', 'FORBIDDEN', 'NO_KEY'].includes(code)) {
    acts.push({ label: '重新填 Key', run: () => startEdit(true) });
    if (provider !== 'custom') acts.push({ label: '去 DeepSeek 复制 Key', href: DEEPSEEK.keysUrl });
  }
  if (['MODEL', 'BAD_URL', 'REGION', 'NO_PERMISSION'].includes(code)) {
    acts.push({ label: '修改设置', run: () => startEdit(false) });
  }
  acts.push({ label: '再测一次', run: () => runTest(editing ? 'editResult' : 'savedResult') });
  return acts;
}

/* ---------- status pill + welcome ---------- */

function renderPill() {
  const pill = $('pill');
  const provider = settings.provider === 'custom' ? 'custom' : 'deepseek';
  const svc = serviceOf(settings);
  const state = settings.serviceState;
  if (!savedKey(provider)) {
    pill.className = 'pill warn';
    pill.textContent = '还没填 Key';
  } else if (state && state.provider === provider && state.ok === false) {
    pill.className = 'pill err';
    pill.textContent = '上次没通，看下面';
  } else {
    pill.className = 'pill ok';
    pill.textContent = '可以用了 · ' + svc.label;
  }
}

let pinTimer = null;
async function renderWelcome() {
  const hasKey = !!savedKey(settings.provider === 'custom' ? 'custom' : 'deepseek');
  const show = location.hash === '#welcome' || !hasKey;
  $('welcome').classList.toggle('hide', !show);
  if (!show) return;
  const tested = !!(settings.serviceState && settings.serviceState.ok);
  $('stepKey').classList.toggle('done', hasKey && tested);
  // Pinned to the toolbar? Chrome can tell (chrome.action.getUserSettings, Chrome 91+).
  let pinned = false;
  try {
    const s = await chrome.action.getUserSettings();
    pinned = !!(s && s.isOnToolbar);
  } catch (_) {}
  $('stepPin').classList.toggle('done', pinned);
  $('welcomeTitle').textContent = !(hasKey && tested)
    ? '装好了！跟着下面做，3 分钟就能用'
    : pinned
      ? '翻译服务通了 ✓ 最后一步：打开 WhatsApp 网页版试试'
      : '翻译服务通了 ✓ 再做两件小事就能用';
  if (!pinTimer) pinTimer = setInterval(renderWelcome, 2500);
}

/* ---------- the service card ---------- */

function renderService() {
  for (const r of document.querySelectorAll('input[name="provider"]')) r.checked = r.value === chosen;
  const has = !!savedKey(chosen);
  const showSaved = has && !editing;
  $('savedBox').classList.toggle('hide', !showSaved);
  $('editBox').classList.toggle('hide', showSaved);
  $('confirmBox').classList.add('hide');

  // Saved view
  if (showSaved) {
    $('savedMask').textContent = maskKey(savedKey(chosen));
    const svc = serviceOf(Object.assign({}, settings, { provider: chosen }));
    const active = settings.provider === chosen;
    $('savedWhere').textContent =
      (chosen === 'custom' ? `· ${svc.label} · 模型 ${svc.model || '（没填）'}` : '· DeepSeek') +
      (active ? '' : ' · 还没启用：点「测试连接」通过后就用它');
    const state = settings.serviceState;
    $('savedBox').classList.toggle('problem', !!(state && state.provider === chosen && state.ok === false));
    if (state && state.provider === chosen && state.ok === false && !$('savedResult').textContent) {
      show('savedResult', 'err', '上次翻译没通：' + state.message, actsForFailure(state.code, chosen));
    }
    $('confirmText').textContent =
      `确定删除这把 Key 吗？删除后翻译会停用，直到你再填一把。${chosen === 'custom' ? '服务商' : 'DeepSeek'}平台上的 Key 本身不受影响。`;
  }

  // Edit view
  $('dsSteps').classList.toggle('hide', chosen !== 'deepseek');
  $('customBox').classList.toggle('hide', chosen !== 'custom');
  $('btnCancel').classList.toggle('hide', !has);
  $('keyInput').placeholder = has
    ? '粘贴新的 Key；只改别的、不换 Key 的话这里留空'
    : chosen === 'custom'
      ? '把这家服务商给你的 Key 粘贴到这里'
      : '把 sk- 开头的那串粘贴到这里';
  renderPill();
  renderWelcome();
  showModelNote();
}

function startEdit(focusKey) {
  editing = true;
  $('savedResult').textContent = '';
  renderService();
  if (chosen === 'custom') fillCustomFields();
  (focusKey ? $('keyInput') : chosen === 'custom' ? $('customBaseUrl') : $('keyInput')).focus();
}

function fillCustomFields() {
  $('customBaseUrl').value = settings.customBaseUrl || '';
  $('customModel').value = settings.customModel || '';
  syncPreset();
}

/** Keep the 服务商 dropdown, the "去这家拿 Key" link, the model hint and the address preview in step. */
function syncPreset() {
  const preset = presetFor($('customBaseUrl').value);
  $('preset').value = preset ? preset.id : '';
  const link = $('presetKeys');
  link.classList.toggle('hide', !preset);
  if (preset) link.href = preset.keysUrl;
  $('customModel').placeholder = preset ? '例如 ' + preset.example : '照服务商文档填模型名';
  const chk = checkBase($('customBaseUrl').value);
  const hint = $('modelHint');
  hint.textContent = chk.ok
    ? `实际请求地址：${chk.base}/chat/completions。模型挑便宜、快的文字模型就够用（名字里常带 flash、mini、turbo、lite）。`
    : '挑一个便宜、快的文字模型就够用（名字里常带 flash、mini、turbo、lite）。';
}

/** Tell the user when DeepSeek stopped accepting the configured model and a stand-in is in use. */
async function showModelNote() {
  const note = $('modelNote');
  if (chosen !== 'deepseek') {
    note.classList.add('hide');
    return;
  }
  const configured = (settings.model || '').trim() || DEFAULT_MODEL;
  const got = await chrome.storage.local.get(FALLBACK_KEY);
  const inUse = startingModel(configured, got[FALLBACK_KEY]);
  note.classList.toggle('hide', inUse === configured);
  note.textContent =
    inUse === configured ? '' : `DeepSeek 已经不接受「${configured}」这个模型名，插件现在自动改用「${inUse}」。不用处理。`;
}

/* ---------- test / save / delete ---------- */

async function runTest(where) {
  show(where, 'busy', '正在测试连接…（翻一句「你好，这批货什么时候能发？」）');
  let resp;
  try {
    resp = await chrome.runtime.sendMessage({ type: 'test' });
  } catch (e) {
    resp = { ok: false, error: String((e && e.message) || e) };
  }
  settings = await loadAll();
  if (resp && resp.ok) {
    show(where, 'ok', `✓ 连接正常。「你好，这批货什么时候能发？」译成了：${resp.sample}`, [
      { label: '打开 WhatsApp 网页版', run: openWhatsApp },
    ]);
    if (resp.model && resp.configured && resp.model !== resp.configured) showModelNote();
  } else {
    show(where, 'err', '✗ 没通：' + ((resp && resp.error) || '未知错误'), actsForFailure(resp && resp.code, chosen));
  }
  renderPill();
  renderWelcome();
  $('savedBox').classList.toggle('problem', !(resp && resp.ok));
}

/** The click on 「保存并测试」. Permission first (must be synchronous in the click), then save, then test. */
function onSave() {
  const provider = chosen;
  let pattern = null;
  if (provider === 'custom') {
    const chk = checkBase($('customBaseUrl').value);
    if (!chk.ok) {
      show('editResult', 'err', chk.error);
      $('customBaseUrl').focus();
      return;
    }
    pattern = chk.pattern;
  }
  const asked = pattern ? chrome.permissions.request({ origins: [pattern] }) : Promise.resolve(true);
  asked
    .then((granted) => saveAndTest(provider, granted, pattern))
    .catch((e) => show('editResult', 'err', '没能保存：' + ((e && e.message) || e)));
}

async function saveAndTest(provider, granted, pattern) {
  if (!granted) {
    show(
      'editResult',
      'err',
      `没有允许插件连接 ${pattern.replace(/^https?:\/\//, '').replace(/\/\*$/, '')}，插件就连不上这家服务。再点一次「保存并测试」，在弹出的窗口里点「允许」。`
    );
    return;
  }
  const typed = cleanKey($('keyInput').value);
  const existing = savedKey(provider);
  if (!typed.key && !existing) {
    show('editResult', 'err', '先把 Key 粘贴到框里');
    $('keyInput').focus();
    return;
  }
  if (typed.key && typed.problem) {
    show('editResult', 'err', typed.problem);
    $('keyInput').focus();
    return;
  }
  const values = { provider, [keyField(provider)]: typed.key || existing };
  if (provider === 'custom') {
    const model = $('customModel').value.trim();
    if (!model) {
      show('editResult', 'err', '先填模型名。不知道填什么，点「读取可用模型」挑一个');
      $('customModel').focus();
      return;
    }
    values.customBaseUrl = normalizeBase($('customBaseUrl').value);
    values.customModel = model;
  }
  let warn = '';
  if (provider === 'deepseek' && typed.key && !typed.key.startsWith('sk-')) {
    warn = 'DeepSeek 的 Key 一般以 sk- 开头，确认复制的是 Key 本身。';
  }

  // A custom address no longer in use: give its permission back (least access, doc/03 D-24).
  const oldPattern = settings.customBaseUrl ? checkBase(settings.customBaseUrl).pattern : '';
  await chrome.storage.local.set(values);
  await chrome.storage.local.remove('serviceState');
  if (oldPattern && provider === 'custom' && oldPattern !== pattern) {
    chrome.permissions.remove({ origins: [oldPattern] }).catch(() => {});
  }
  settings = await loadAll();
  editing = false;
  $('keyInput').value = '';
  $('keyInput').type = 'password';
  $('toggleKey').textContent = '显示';
  $('editResult').textContent = '';
  renderService();
  toast('已保存' + (warn ? '（' + warn + '）' : ''));
  await runTest('savedResult');
}

async function onDelete() {
  const provider = chosen;
  const removing = [keyField(provider)];
  await chrome.storage.local.remove(removing);
  if (settings.serviceState && settings.serviceState.provider === provider) {
    await chrome.storage.local.remove('serviceState');
  }
  if (provider === 'custom' && settings.customBaseUrl) {
    const { pattern } = checkBase(settings.customBaseUrl);
    if (pattern) chrome.permissions.remove({ origins: [pattern] }).catch(() => {});
  }
  settings = await loadAll();
  editing = false;
  $('savedResult').textContent = '';
  renderService();
  toast('Key 已删除');
}

/** 「读取可用模型」: permission first (synchronous in the click), then ask the background. */
function onReadModels() {
  const chk = checkBase($('customBaseUrl').value);
  if (!chk.ok) {
    show('editResult', 'err', chk.error);
    return;
  }
  chrome.permissions
    .request({ origins: [chk.pattern] })
    .then(async (granted) => {
      if (!granted) {
        show('editResult', 'err', `没有允许插件连接 ${chk.host}，读不到它的模型清单。再点一次，在弹窗里点「允许」。`);
        return;
      }
      const typed = cleanKey($('keyInput').value).key || savedKey('custom');
      if (!typed) {
        show('editResult', 'err', '先把这家服务商的 Key 粘贴到下面的框里，才能读它的模型清单');
        $('keyInput').focus();
        return;
      }
      show('editResult', 'busy', '正在读取模型清单…');
      const resp = await chrome.runtime.sendMessage({
        type: 'listModels',
        override: { provider: 'custom', customBaseUrl: chk.base, customKey: typed },
      });
      if (!resp || !resp.ok) {
        show('editResult', 'err', (resp && resp.error) || '没读到模型清单，照服务商文档手动填写模型名');
        return;
      }
      const ids = resp.ids || [];
      const list = $('modelList');
      const pick = $('modelPick');
      list.textContent = '';
      pick.textContent = '';
      const first = document.createElement('option');
      first.value = '';
      first.textContent = `从 ${ids.length} 个模型里挑一个…`;
      pick.appendChild(first);
      for (const id of ids) {
        const o = document.createElement('option');
        o.value = id;
        list.appendChild(o);
        const p = document.createElement('option');
        p.value = id;
        p.textContent = id;
        pick.appendChild(p);
      }
      $('modelPickBox').classList.toggle('hide', !ids.length);
      show('editResult', ids.length ? 'ok' : 'err', ids.length ? `读到 ${ids.length} 个模型，在模型名下面挑一个。` : '这家服务商的清单是空的，照它的文档手动填写模型名');
    })
    .catch((e) => show('editResult', 'err', '没读到：' + ((e && e.message) || e)));
}

/* ---------- auto-saving fields ---------- */

function autoSave(id, read) {
  $(id).addEventListener('change', async () => {
    const value = read($(id));
    await chrome.storage.local.set({ [id]: value });
    settings[id] = value;
    toast('已保存');
  });
}

/* ---------- start ---------- */

async function init() {
  $('ver').textContent = VERSION;
  $('ver2').textContent = VERSION;
  $('kbd').textContent = /Mac/i.test(navigator.platform || navigator.userAgent) ? '⌘+Enter' : 'Ctrl+Enter';
  $('dsConsole').href = DEEPSEEK.consoleUrl;
  $('dsKeys').href = DEEPSEEK.keysUrl;
  fillSelect($('nativeLang'), NATIVE_LANGS);
  fillSelect($('targetChoice'), Object.assign({ auto: '自动识别（认不出时用英语）' }, LANGS));
  for (const w of document.querySelectorAll('.select')) {
    const chev = globalThis.stevieIcon('expand', 20);
    chev.classList.add('chev');
    w.appendChild(chev);
  }
  for (const el of document.querySelectorAll('[data-icon]')) el.appendChild(globalThis.stevieIcon(el.dataset.icon, 16));
  const presetOptions = Object.fromEntries(PRESETS.map((p) => [p.id, p.name]));
  fillSelect($('preset'), Object.assign({ '': '自己填写（不在列表里）' }, presetOptions));
  $('model').placeholder = DEFAULT_MODEL;
  $('defaultModel').textContent = DEFAULT_MODEL;

  settings = await loadAll();
  chosen = settings.provider === 'custom' ? 'custom' : 'deepseek';

  for (const id of ['nativeLang', 'tone']) $(id).value = settings[id];
  $('targetChoice').value = settings.autoLang === false ? settings.targetLang || 'en' : 'auto';
  for (const id of ['enabled', 'autoIncoming']) $(id).checked = !!settings[id];
  // Show the default as a placeholder, not as a typed value (an empty setting follows the default).
  $('model').value = settings.model && settings.model !== DEFAULT_MODEL ? settings.model : '';
  fillCustomFields();
  renderService();

  chrome.runtime.sendMessage({ type: 'stats' }).then((r) => {
    $('cacheCount').textContent = r && r.ok ? r.cached : '-';
  });
  chrome.runtime.sendMessage({ type: 'chatLangCount' }).then((r) => {
    $('chatLangCount').textContent = r && r.ok ? r.count : '-';
  });

  // provider tiles: choosing one only switches the form; it is saved together with its key
  for (const r of document.querySelectorAll('input[name="provider"]')) {
    r.addEventListener('change', () => {
      chosen = r.value;
      editing = false;
      $('editResult').textContent = '';
      $('savedResult').textContent = '';
      $('keyInput').value = '';
      if (chosen === 'custom') fillCustomFields();
      renderService();
    });
  }

  $('toggleKey').addEventListener('click', () => {
    const el = $('keyInput');
    const reveal = el.type === 'password';
    el.type = reveal ? 'text' : 'password';
    $('toggleKey').textContent = reveal ? '隐藏' : '显示';
  });
  $('keyInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') onSave();
  });
  $('btnSave').addEventListener('click', onSave);
  $('btnCancel').addEventListener('click', () => {
    editing = false;
    $('keyInput').value = '';
    $('editResult').textContent = '';
    renderService();
  });
  $('btnTest').addEventListener('click', async () => {
    // Testing a saved key of the tile that is not active yet makes it the active one.
    if (settings.provider !== chosen) {
      await chrome.storage.local.set({ provider: chosen });
      settings = await loadAll();
    }
    runTest('savedResult');
  });
  $('btnEdit').addEventListener('click', () => startEdit(false));
  $('btnDelete').addEventListener('click', () => {
    $('confirmBox').classList.remove('hide');
    $('btnCancelDelete').focus();
  });
  $('btnCancelDelete').addEventListener('click', () => $('confirmBox').classList.add('hide'));
  $('btnConfirmDelete').addEventListener('click', onDelete);

  $('preset').addEventListener('change', () => {
    const preset = PRESETS.find((p) => p.id === $('preset').value);
    if (preset) {
      $('customBaseUrl').value = preset.base;
      if (!$('customModel').value.trim()) $('customModel').placeholder = '例如 ' + preset.example;
    }
    syncPreset();
  });
  $('customBaseUrl').addEventListener('input', syncPreset);
  $('customBaseUrl').addEventListener('blur', () => {
    const n = normalizeBase($('customBaseUrl').value);
    if (n) $('customBaseUrl').value = n;
    syncPreset();
  });
  $('btnModels').addEventListener('click', onReadModels);
  $('modelPick').addEventListener('change', () => {
    if ($('modelPick').value) $('customModel').value = $('modelPick').value;
  });

  autoSave('nativeLang', (el) => el.value);
  autoSave('tone', (el) => el.value);
  $('targetChoice').addEventListener('change', async () => {
    const v = $('targetChoice').value;
    await chrome.storage.local.set(v === 'auto' ? { autoLang: true } : { autoLang: false, targetLang: v });
    settings = await loadAll();
    toast('已保存');
  });
  autoSave('enabled', (el) => el.checked);
  autoSave('autoIncoming', (el) => el.checked);
  $('model').addEventListener('change', async () => {
    // Empty = the default of the installed version (translate.js fills it in).
    const value = $('model').value.trim();
    await chrome.storage.local.set({ model: value });
    settings = await loadAll();
    showModelNote();
    toast(value ? '已保存，模型改成 ' + value : '已保存，用默认模型');
  });

  $('clearCache').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'clearCache' });
    $('cacheCount').textContent = '0';
    toast('缓存已清空');
  });
  $('clearChatLangs').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'clearChatLangs' });
    $('chatLangCount').textContent = '0';
    toast('已忘掉，每个聊天下次翻译时重新识别');
  });
  $('resetGuide').addEventListener('click', async () => {
    await chrome.storage.local.set({ guideSeen: false });
    toast('好了，回到 WhatsApp 页面打开任意一个聊天就能看到');
  });
  $('openWa').addEventListener('click', openWhatsApp);
  $('openWa2').addEventListener('click', openWhatsApp);

  // Other pages (the popup) may change things while this page is open.
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    if (changes.trCache && Object.keys(changes).length === 1) return;
    settings = await loadAll();
    for (const id of ['nativeLang', 'tone']) if (changes[id]) $(id).value = settings[id];
    if (changes.autoLang || changes.targetLang) {
      $('targetChoice').value = settings.autoLang === false ? settings.targetLang || 'en' : 'auto';
    }
    for (const id of ['enabled', 'autoIncoming']) if (changes[id]) $(id).checked = !!settings[id];
    renderPill();
  });
}

init();
