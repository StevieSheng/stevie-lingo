/**
 * 输入框翻译：你打中文 → 点输入栏里的翻译图标（或 Ctrl/⌘+Enter）→
 * 输入框内容**替换**成对方的语言 → **你自己按回车发送**。
 * 翻译后图标变成「撤销」，再点一下还原中文。
 *
 * 按钮放在 WhatsApp 输入栏里、语音按钮左边，和 WhatsApp 自己的图标按钮一样大、一样的样子
 * （40×40、灰色图标、鼠标移上去出圆形底色；2026-12-11 项目主人说原来浮在输入栏上方的 24px 小圆点
 * 太小、不好点，照竞品和 WhatsApp 自己的按钮改的，doc/03 D-31）。
 * 找不到那一排（WhatsApp 改版）就退回老位置：输入栏上方右侧。
 *
 * 【本文件最重要的一条约束】
 * 插件永远不碰发送。不模拟回车、不点发送按钮、不调 WhatsApp 内部发送接口。
 * 消息由真人按键发出，发送节奏就是真人节奏 —— 这是本插件不触发风控的根本原因。
 * 谁要在这里加「翻译后自动发送」，先去读 doc/01「不做什么」和 doc/03 的 D-02。
 */

var MWA = globalThis.MWA || (globalThis.MWA = {});

MWA.composer = (function () {
  const S = MWA.SEL;
  const MARK = MWA.MARK;

  let lastSource = '';     // 翻译前的原文，供「还原」用
  let lastWritten = '';    // 我们写进输入框的译文（用来发现"框里已经不是我写的那段了"）
  let translated = false;  // 当前钮处于「撤销」态

  function composerEl() {
    return MWA.qs(document, S.composer);
  }

  function fab() {
    return document.querySelector('.mwa-fab');
  }

  /* ---------- the line above the input bar (failures only) ---------- */

  /**
   * One line of text above the input bar, for failures only (the chat stays free of text
   * otherwise): the reason, then its buttons (去设置 / 去充值 / 重试, picked by the
   * background's `code`, see MWA.actionsFor). Empty text removes it.
   */
  function setHint(text, actions) {
    const footer = MWA.qs(document, S.footer);
    let bar = document.querySelector('.' + MARK.bar);
    if (!text) {
      if (bar) bar.remove();
      return;
    }
    if (!footer) return;
    if (!bar) {
      bar = document.createElement('div');
      bar.className = MARK.bar;
      bar.setAttribute(MARK.self, '1');
      bar.setAttribute('role', 'status');
      // A click here must not take the focus out of the composer (see the button below).
      bar.addEventListener('mousedown', (e) => e.preventDefault());
      // Inside the footer, at its top: a sibling placed before the footer lands at the top of
      // the page in the 2026 layout (doc/04 pit #7).
      footer.insertBefore(bar, footer.firstChild);
    }
    bar.textContent = '';
    const hint = document.createElement('span');
    hint.className = MARK.hint;
    hint.textContent = text;
    bar.appendChild(hint);
    for (const action of actions || []) {
      const link = document.createElement('span');
      link.className = 'mwa-act';
      link.setAttribute('role', 'button');
      link.textContent = action.label;
      link.addEventListener('click', (e) => {
        e.stopPropagation();
        const btn = fab();
        if (action.retry) {
          if (btn) onClick(btn);
          return;
        }
        action.run();
        if (btn) setBtnState(btn, 'idle');
      });
      bar.appendChild(link);
    }
  }

  /* ---------- which language this chat's replies go into (D-30) ---------- */

  const nameOf = (code) => (MWA.LANGS && MWA.LANGS[code]) || code;

  /**
   * 1. the language picked for this chat in the popup;
   * 2. with 自动识别 on: the one detected earlier for this chat, or detected now from the
   *    customer's messages on screen (Chrome's built-in detector, no network), then remembered;
   * 3. the default from the settings.
   * Returns { lang, source: 'chat' | 'auto' | 'default' }.
   */
  async function chatTarget(settings, detectNow) {
    const fallback = { lang: (settings && settings.targetLang) || 'en', source: 'default' };
    const chat = MWA.currentChatKey();
    if (!chat) return fallback;
    const known = await MWA.sendBg({ type: 'chatLang', chat });
    if (known && known.ok && known.lang && known.by !== 'auto') return { lang: known.lang, source: 'chat' };
    if (settings && settings.autoLang === false) return fallback;
    if (known && known.ok && known.lang) return { lang: known.lang, source: 'auto' };
    if (!detectNow) return fallback;
    const texts = MWA.incoming && MWA.incoming.customerTexts ? MWA.incoming.customerTexts(8) : [];
    if (!texts.length) return fallback;
    const found = await MWA.sendBg({ type: 'detectLang', texts });
    const lang = found && found.ok ? found.lang : '';
    if (!lang || lang === ((settings && settings.nativeLang) || 'zh')) return fallback;
    MWA.sendBg({ type: 'setChatLang', chat, lang, by: 'auto' });
    return { lang, source: 'auto' };
  }

  const SOURCE_WORDS = { chat: '', auto: '自动识别', default: '' };

  let lastTarget = '英语';
  let targetSource = 'default'; // where lastTarget came from: chat / auto / default

  /* ---------- the button ---------- */

  function setIcon(btn, name) {
    btn.textContent = '';
    btn.appendChild(globalThis.stevieIcon(name, 24));
  }

  function setBtnState(btn, state, resp) {
    btn.classList.remove('mwa-busy', 'mwa-err', 'mwa-undo');
    // Every state change clears the line; the error state puts its own back below.
    setHint('');
    if (state === 'idle') {
      setIcon(btn, 'translate');
      const how = SOURCE_WORDS[targetSource] ? `（${SOURCE_WORDS[targetSource]}）` : '';
      btn.title = `翻成${lastTarget}${how} · Ctrl+Enter`;
      btn.setAttribute('aria-label', `把输入框翻成${lastTarget}`);
      translated = false;
    } else if (state === 'busy') {
      btn.textContent = '';
      btn.classList.add('mwa-busy');
      btn.title = '翻译中';
    } else if (state === 'undo') {
      setIcon(btn, 'undo');
      btn.classList.add('mwa-undo');
      btn.title = '还原';
      btn.setAttribute('aria-label', '还原成翻译前的原文');
      translated = true;
    } else if (state === 'error') {
      setIcon(btn, 'error');
      btn.classList.add('mwa-err');
      btn.title = '翻译失败：' + MWA.errorLine(resp) + '（点一下重试）';
      translated = false;
      // Visible, not only a tooltip: see the same note in incoming.js. A missing key is not
      // an "error" to the user, just the next step.
      if (MWA.isNoKey(resp)) {
        setIcon(btn, 'translate');
        btn.classList.remove('mwa-err');
        setHint(MWA.errorLine(resp) + '。', MWA.actionsFor(resp));
      } else {
        setHint('翻译失败：' + MWA.errorLine(resp) + '。', MWA.actionsFor(resp));
      }
    }
  }

  async function doTranslate(btn) {
    const el = composerEl();
    if (!el) return;
    const text = MWA.getComposerText(el);
    if (!text) return;

    const settings = await MWA.settings();
    setBtnState(btn, 'busy');
    const target = await chatTarget(settings, true);
    lastTarget = nameOf(target.lang);
    targetSource = target.source;
    const resp = await MWA.sendBg({
      type: 'translate',
      texts: [text],
      to: target.lang,
      direction: 'toForeign',
    });

    if (!resp || !resp.ok || !resp.texts || !resp.texts[0]) {
      setBtnState(btn, 'error', resp);
      return;
    }

    const written = await MWA.setComposerText(el, resp.texts[0]);
    if (!written) {
      setBtnState(btn, 'error', { ok: false, error: '译文没能写进输入框，请再点一次' });
      return;
    }
    lastSource = text;
    lastWritten = MWA.getComposerText(el);   // 记下实际写进去的样子，供 syncState 对比
    setBtnState(btn, 'undo');
  }

  async function undo(btn) {
    const el = composerEl();
    if (el && lastSource) await MWA.setComposerText(el, lastSource);
    lastSource = '';
    lastWritten = '';
    setBtnState(btn, 'idle');
  }

  /**
   * 「撤销」态只在「输入框里还是我写的那段译文」时才成立。
   * 消息一发出去（框被清空）、用户改了内容、换了会话 —— 这个态就过期了。
   * 不复位的话，用户打新内容点钮会被"还原"成上一条的中文（真机上踩到过的 bug）。
   * mount() 随页面变化定期调它；点击时也先校验一次。
   */
  function syncState() {
    if (!translated) return;
    const el = composerEl();
    const cur = el ? MWA.getComposerText(el) : '';
    if (cur !== lastWritten) {
      lastSource = '';
      lastWritten = '';
      translated = false;
      const btn = fab();
      if (btn) setBtnState(btn, 'idle');
    }
  }

  function onClick(btn) {
    syncState();
    if (btn.classList.contains('mwa-busy')) return;
    if (translated) undo(btn);
    else doTranslate(btn);
  }

  function buildBtn() {
    const btn = document.createElement('button');
    btn.className = 'mwa-fab';
    btn.type = 'button';
    btn.setAttribute(MARK.self, '1');
    // 关键：mousedown 上 preventDefault，点按钮时**焦点不离开输入框**。
    // 否则输入框失焦→翻译回来重新聚焦→编辑器异步恢复旧光标（在文末），
    // 我们的全选被覆盖，替换就变成了追加（真机坑 #8 的一半根因）。
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => onClick(btn));
    setBtnState(btn, 'idle');
    return btn;
  }

  /**
   * The row of the input bar: going up from the input, the first parent that is a flex row
   * holding WhatsApp's own buttons (attach, emoji, voice). Returns { row, wrap } where `wrap`
   * is the child of the row that holds the input, or null when the layout is not recognised.
   */
  function composerRow(el) {
    let a = el;
    for (let i = 0; a && i < 6; i++) {
      const row = a.parentElement;
      if (!row || row.tagName === 'FOOTER') return null;
      const isRow = /flex/.test(getComputedStyle(row).display) && row.children.length >= 3;
      const buttons = Array.from(row.children).filter(
        (c) => c !== a && !c.hasAttribute(MARK.self) && (MWA.matches(c, S.iconButton) || MWA.qs(c, S.iconButton))
      ).length;
      if (isRow && buttons >= 1) return { row, wrap: a };
      a = row;
    }
    return null;
  }

  /** 把按钮挂到输入栏；切换会话后 footer 会被重建，所以要能重复调用 */
  async function mount() {
    syncState();   // 页面每次变化（含发送后输入框清空）都校验一次「撤销」态还成不成立
    const settings = await MWA.settings();
    const footer = MWA.qs(document, S.footer);
    let btn = fab();
    if (!settings.enabled || !footer) {
      if (btn && !settings.enabled) btn.remove();
      if (!settings.enabled) setHint('');
      return;
    }
    // Keep the tooltip's language current (the default changes from the popup without a reload;
    // a chat's own language is looked up when the chat changes, see refreshTarget).
    if (targetSource === 'default') {
      const name = nameOf(settings.targetLang || 'en');
      if (name !== lastTarget) {
        lastTarget = name;
        if (btn) idleAgain(btn);
      }
    }

    const el = composerEl();
    const spot = el && footer.contains(el) ? composerRow(el) : null;
    if (btn && !footer.contains(btn)) {
      btn.remove();   // 换了会话，footer 重建了：旧的拆掉重挂
      btn = null;
    }
    if (spot) {
      if (btn && btn.parentElement === spot.row && btn.previousElementSibling === spot.wrap) return;
      btn = btn || buildBtn();
      btn.classList.remove('mwa-floating');
      spot.row.insertBefore(btn, spot.wrap.nextSibling);   // 输入框右边、语音按钮左边
      return;
    }
    // The input bar's layout is not recognised: the old place, top right above the input.
    if (btn && btn.classList.contains('mwa-floating')) return;
    btn = btn || buildBtn();
    btn.classList.add('mwa-floating');
    footer.insertBefore(btn, footer.firstChild);
  }

  /** Put the button back to its idle look (new tooltip), unless it is busy, in undo state or showing an error. */
  function idleAgain(btn) {
    if (btn && !translated && !btn.classList.contains('mwa-busy') && !btn.classList.contains('mwa-err')) {
      setBtnState(btn, 'idle');
    }
  }

  /** The chat changed, or its language was changed in the popup: update what the tooltip says. */
  async function refreshTarget() {
    const settings = await MWA.settings();
    const target = await chatTarget(settings, false);
    lastTarget = nameOf(target.lang);
    targetSource = target.source;
    idleAgain(fab());
  }

  /**
   * Ctrl/⌘+Enter 翻译。裸 Enter 一律不拦 —— 那是用户的发送键，插件不碰。
   * 用 capture 阶段是为了赶在 WhatsApp 自己的键盘处理之前拿到组合键。
   */
  function bindKeys() {
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
        const el = composerEl();
        if (!el || !el.contains(e.target)) return;
        const btn = fab();
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        onClick(btn);
      },
      true
    );
  }

  return {
    mount: MWA.debounce(mount, 200),
    bindKeys,
    fab,
    refreshTarget: MWA.debounce(refreshTarget, 150),
    chatTarget,
  };
})();
