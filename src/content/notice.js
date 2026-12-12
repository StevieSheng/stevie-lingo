/**
 * Two floating cards on the WhatsApp page, and the page check behind one of them.
 *
 * 1. First-use guide: the first time a chat is open with the extension on, a small card
 *    above the composer button says what the two 「译」 buttons do, and that sending is
 *    always the user's own Enter. One click on 「知道了」 and it never comes back
 *    (guideSeen, saved through the background). With no key yet, it says that first.
 *    This is the only text the chat ever shows unasked (doc/03 D-17 keeps the chat free
 *    of text; D-26 records this one exception).
 *
 * 2. "The page may have changed" notice: WhatsApp redesigns its web page without notice,
 *    and then our selectors find nothing and the buttons silently stop appearing.
 *    MWA.health() looks at the page with deliberately loose probes (selectors.js: chatList,
 *    anyEditor, textLike) that do not depend on the selectors the features use. When a chat
 *    is clearly open but the features find no composer, or no messages, for 15 seconds, a
 *    card says so once per page load: chatting is not affected, the buttons are, a newer
 *    version is the fix. 「不再提醒」 silences it for this version of the extension.
 *
 * The popup asks the same MWA.health() (index.js answers its message), so "is it working
 * on this page?" has one answer in both places.
 */

var MWA = globalThis.MWA || (globalThis.MWA = {});

MWA.notice = (function () {
  const S = MWA.SEL;
  const MARK = MWA.MARK;
  const VERSION = (() => {
    try {
      return chrome.runtime.getManifest().version;
    } catch (_) {
      return '';
    }
  })();

  const CHANGED_AFTER_MS = 15000;
  let suspectSince = 0;   // when the page first looked "changed" (0 = it does not)
  let changedShown = false;
  let guideShown = false;
  let lastStatus = null;  // { hasKey } from the background, asked once per page load

  /** Editable boxes in the right part of the window: a chat is open, whatever WhatsApp calls it. */
  function rightSideEditor() {
    const w = window.innerWidth || document.documentElement.clientWidth || 0;
    return MWA.qsa(document, S.anyEditor).some((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 120 && r.height > 0 && r.left > w * 0.3;
    });
  }

  /**
   * What the page looks like to the extension:
   *   ok          a chat is open and the features find the composer (and messages, if any)
   *   no-chat     logged in, no chat open
   *   not-ready   not logged in yet, or still loading
   *   changed     a chat is open but the features cannot find the composer / the messages
   * plus the counts behind it, for the popup.
   */
  function health() {
    const main = MWA.qs(document, S.main);
    const composer = MWA.qs(document, S.composer);
    const chatList = MWA.qs(document, S.chatList);
    const rows = main ? MWA.qsa(main, S.msgIdNode).length : 0;
    const texts = main ? MWA.qsa(main, S.copyable).length : 0;
    const words = main ? MWA.qsa(main, S.textLike).length : 0;
    const editorOnRight = rightSideEditor();
    const buttons = MWA.incoming ? MWA.incoming.count() : 0;
    const out = { state: 'not-ready', what: '', loggedIn: !!chatList, chatOpen: false, chat: '', rows, texts, buttons, version: VERSION };

    if (main && composer) {
      out.chatOpen = true;
      out.chat = MWA.currentChatKey();
      if (rows === 0 && words > 12) {
        out.state = 'changed';
        out.what = '消息';
      } else if (rows >= 8 && texts === 0) {
        out.state = 'changed';
        out.what = '消息里的文字';
      } else {
        out.state = 'ok';
      }
    } else if (editorOnRight && (chatList || main)) {
      out.chatOpen = true;
      out.state = 'changed';
      out.what = '输入框';
    } else if (chatList) {
      out.state = 'no-chat';
    }
    return out;
  }

  /* ---------- the cards ---------- */

  function removeCard(kind) {
    document.querySelectorAll(`.${MARK.card}[data-kind="${kind}"]`).forEach((n) => n.remove());
  }

  /**
   * A card of ours, fixed on screen. `lines` are plain strings (set as text, never HTML);
   * `actions` are { label, run, primary }.
   */
  function makeCard(kind, title, lines, actions) {
    removeCard(kind);
    const card = document.createElement('div');
    card.className = MARK.card;
    card.dataset.kind = kind;
    card.setAttribute(MARK.self, '1');
    card.setAttribute('role', kind === 'changed' ? 'alert' : 'dialog');
    card.setAttribute('aria-label', title);

    const h = document.createElement('div');
    h.className = 'mwa-card-title';
    h.textContent = title;
    card.appendChild(h);

    for (const line of lines) {
      const p = document.createElement('div');
      p.className = 'mwa-card-line';
      p.textContent = line;
      card.appendChild(p);
    }

    const row = document.createElement('div');
    row.className = 'mwa-card-actions';
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mwa-card-btn' + (a.primary ? ' mwa-primary' : '');
      b.textContent = a.label;
      // Never take the focus out of the composer (the same reason as the 「译」 button).
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        a.run();
      });
      row.appendChild(b);
    }
    card.appendChild(row);
    document.body.appendChild(card);
    return card;
  }

  /** Put the guide right above the composer button (or bottom-right if it cannot be found). */
  function placeAbove(card, anchor) {
    const r = anchor && anchor.getBoundingClientRect();
    if (!r || !r.width) {
      card.style.right = '24px';
      card.style.bottom = '96px';
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    card.style.right = Math.max(8, vw - r.right - 6) + 'px';
    card.style.bottom = Math.max(8, vh - r.top + 10) + 'px';
    card.classList.add('mwa-arrow');
  }

  async function showGuide() {
    if (!lastStatus) {
      lastStatus = await MWA.sendBg({ type: 'status' });
    }
    const fab = MWA.composer && MWA.composer.fab();
    if (!fab || !document.contains(fab)) return;
    const hasKey = !!(lastStatus && lastStatus.ok && lastStatus.configured);
    const lines = [
      '消息右下角的翻译图标：看懂客户。',
      '输入框里的翻译图标：把你写的换成对方的语言，自己按回车发。',
    ];
    const actions = [];
    if (!hasKey) {
      lines.unshift('先填好 Key 才能翻译。');
      actions.push({ label: '去填 Key', primary: true, run: () => MWA.openOptions() });
    }
    actions.push({
      label: '知道了',
      primary: hasKey,
      run: () => {
        removeCard('guide');
        MWA.saveUi({ guideSeen: true });
      },
    });
    const card = makeCard('guide', 'Stevie同你讲 已就位', lines, actions);
    placeAbove(card, fab);
    guideShown = true;
  }

  function showChanged(what) {
    const card = makeCard(
      'changed',
      'WhatsApp 可能改版了，翻译暂时用不了',
      ['找不到' + what + '。聊天不受影响；先刷新试试，不行就要换新版插件。'],
      [
        { label: '刷新', primary: true, run: () => location.reload() },
        { label: '知道了', run: () => removeCard('changed') },
        {
          label: '不再提醒',
          run: () => {
            removeCard('changed');
            MWA.saveUi({ noticeOff: VERSION });
          },
        },
      ]
    );
    card.classList.add('mwa-corner');
    changedShown = true;
  }

  /** Called on every page change (index.js tick, throttled). */
  async function update() {
    const settings = await MWA.settings();
    if (!settings.enabled) {
      removeCard('guide');
      removeCard('changed');
      suspectSince = 0;
      return;
    }
    const h = health();

    // The "changed" notice: only after the page has looked that way for a while. A page that
    // stops changing triggers no more ticks, so look again by ourselves when the time is up.
    if (h.state === 'changed') {
      if (!suspectSince) {
        suspectSince = Date.now();
        setTimeout(() => MWA.notice.update(), CHANGED_AFTER_MS + 300);
      }
      const long = Date.now() - suspectSince >= CHANGED_AFTER_MS;
      if (long && !changedShown && settings.noticeOff !== VERSION) showChanged(h.what);
    } else {
      suspectSince = 0;
      removeCard('changed');
    }

    // The guide: once, when a chat is open and our composer button is there to point at.
    if (!settings.guideSeen && h.state === 'ok') {
      if (!guideShown) await showGuide();
      else {
        const card = document.querySelector(`.${MARK.card}[data-kind="guide"]`);
        const fab = MWA.composer && MWA.composer.fab();
        if (card && fab) placeAbove(card, fab);
      }
    } else if (settings.guideSeen) {
      removeCard('guide');
    }
  }

  /** The key or the service changed in the settings page: the guide asks again next time. */
  function onServiceChanged() {
    lastStatus = null;
    if (guideShown && document.querySelector(`.${MARK.card}[data-kind="guide"]`)) {
      guideShown = false;
      removeCard('guide');
    }
  }

  return { update: MWA.debounce(update, 300), health, onServiceChanged };
})();
