/**
 * The popup, laid out after the competitor's (Chat Translator for WA): one switch, the two
 * languages side by side, click / auto. No explanations here (2026-12-11: "字太多"); problems
 * show as one banner line with one button, only when there is one.
 *
 * 对方语言 is about the WhatsApp chat in front when there is one (D-30): 自动识别, or a language
 * pinned for that chat. Without a chat it is the default for every chat.
 * The tab in front is asked through our page script (message 'health'): no extra permission.
 */

import { loadSettings } from '../lib/defaults.js';
import { LANGS, NATIVE_LANGS } from '../lib/langs.js';

const $ = (id) => document.getElementById(id);
const icon = (name, size) => globalThis.stevieIcon(name, size);
const set = (values) => chrome.storage.local.set(values);
const openOptions = () => chrome.runtime.openOptionsPage();
const openUrl = (which) => chrome.runtime.sendMessage({ type: 'openUrl', which });

function fill(sel, entries) {
  sel.textContent = '';
  for (const [value, label] of entries) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    sel.appendChild(o);
  }
}

/** One line, one button: only for things the user has to act on. */
function banner(kind, text, action) {
  const box = $('banner');
  box.className = 'banner ' + kind;
  $('bannerIcon').textContent = '';
  $('bannerIcon').appendChild(icon('error', 20));
  $('bannerText').textContent = text;
  const btn = $('bannerAction');
  btn.textContent = action.label;
  btn.onclick = action.run;
}

/** Short words for the problems that last (the long sentence is in the settings page). */
const PROBLEM = {
  NO_KEY: ['warn', '还没填 Key', '去填写', openOptions],
  BAD_KEY: ['err', 'Key 不对', '去改', openOptions],
  NO_BALANCE: ['err', '余额不足', '去充值', () => openUrl('topup')],
  FORBIDDEN: ['err', 'Key 没有权限', '去设置', openOptions],
  REGION: ['err', '这家服务在你的地区用不了', '去设置', openOptions],
  MODEL: ['err', '模型名不对', '去设置', openOptions],
  BAD_URL: ['err', '接口地址不对', '去设置', openOptions],
  NO_PERMISSION: ['warn', '还没允许连接服务商', '去设置', openOptions],
};

async function showService() {
  const st = await chrome.runtime.sendMessage({ type: 'status' });
  if (!st || !st.ok) return;
  const code = !st.hasKey || !st.configured ? 'NO_KEY' : st.state && st.state.ok === false ? st.state.code : '';
  const p = PROBLEM[code];
  if (p) {
    banner(p[0], p[1], { label: p[2], run: p[3] });
    $('status').className = 'status off';
    $('status').textContent = '翻译服务没连上';
  } else {
    $('status').className = 'status';
    $('status').textContent = '已连接 ' + st.label;
  }
}

/** Ask the page script on the tab in front how things look there: { tabId, health } or null. */
async function askTab() {
  let tab = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (_) {}
  if (!tab || tab.id == null) return null;
  try {
    const h = await Promise.race([
      chrome.tabs.sendMessage(tab.id, { type: 'health' }),
      new Promise((r) => setTimeout(() => r(null), 900)),
    ]);
    return { tabId: tab.id, health: h && h.ok ? h : null };
  } catch (_) {
    return { tabId: tab.id, health: null };
  }
}

/** 对方语言: 自动识别 or a language; for the chat in front, or the default for all chats. */
async function showTarget(chat, settings) {
  const sel = $('targetLang');
  const langs = Object.entries(LANGS);
  if (!chat) {
    fill(sel, [['auto', '自动识别'], ...langs]);
    sel.value = settings.autoLang === false ? settings.targetLang || 'en' : 'auto';
    sel.onchange = () =>
      set(sel.value === 'auto' ? { autoLang: true } : { autoLang: false, targetLang: sel.value });
    return;
  }
  const known = await chrome.runtime.sendMessage({ type: 'chatLang', chat });
  const detected = known && known.lang && known.by === 'auto' ? LANGS[known.lang] : '';
  fill(sel, [['auto', detected ? `自动（${detected}）` : '自动识别'], ...langs]);
  sel.value = known && known.lang && known.by !== 'auto' ? known.lang : 'auto';
  sel.title = '当前聊天：' + chat;
  sel.onchange = () =>
    chrome.runtime.sendMessage({
      type: 'setChatLang',
      chat,
      lang: sel.value === 'auto' ? '' : sel.value,
      by: 'manual',
    });
}

function setMode(auto) {
  $('modeClick').setAttribute('aria-checked', String(!auto));
  $('modeAuto').setAttribute('aria-checked', String(!!auto));
}

async function init() {
  $('open').appendChild(icon('settings', 24));
  for (const w of document.querySelectorAll('.select')) {
    const chev = icon('expand', 20);
    chev.classList.add('chev');
    w.appendChild(chev);
  }

  const s = await loadSettings();
  $('enabled').checked = !!s.enabled;
  $('enabled').addEventListener('change', () => set({ enabled: $('enabled').checked }));

  fill($('nativeLang'), Object.entries(NATIVE_LANGS));
  $('nativeLang').value = s.nativeLang || 'zh';
  $('nativeLang').addEventListener('change', () => set({ nativeLang: $('nativeLang').value }));

  setMode(s.autoIncoming);
  $('modeClick').addEventListener('click', () => {
    setMode(false);
    set({ autoIncoming: false });
  });
  $('modeAuto').addEventListener('click', () => {
    setMode(true);
    set({ autoIncoming: true });
  });

  $('open').addEventListener('click', openOptions);
  $('openWa').addEventListener('click', () => openUrl('whatsapp').then(() => window.close()));

  await showService();
  const front = await askTab();
  const h = front && front.health;
  if (!h) {
    // Not a WhatsApp page (or one opened before the extension was installed: a refresh helps).
    $('openWa').classList.remove('hide');
  } else if (h.state === 'changed' && $('banner').classList.contains('hide')) {
    banner('warn', 'WhatsApp 可能改版了，翻译暂时用不了', {
      label: '刷新',
      run: () => chrome.tabs.reload(front.tabId).then(() => window.close()),
    });
  }
  await showTarget(h && h.state === 'ok' ? h.chat || '' : '', s);
}

init();
