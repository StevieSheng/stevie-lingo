/**
 * 消息翻译：每条外文消息的气泡**内部**右下角有一个翻译图标，点了才翻、才花钱。
 * 译文也显示在气泡内部、原文下方，用颜色区分 —— 不改原文、不删原文，但视觉上是一体的
 * （对齐竞品 WPPME 的视觉；界面上不要文字说明，一个图标就够）。
 * 我们的节点只进气泡、绝不挂在气泡外面（找不到气泡就等，见 containerOf，坑 #22）。
 *
 * 设置里可开「自动翻译」：开了之后客户消息滚进视口就自动翻，不用点。
 *
 * 两条原则：
 * 1. **只读不改**：WhatsApp 的原节点一个字都不动，按钮和译文是追加在气泡容器里的
 *    新节点（带 data-mwa 标记）。React 重渲染抹掉了就从缓存补回，不重复花钱。
 * 2. **花钱要有人的动作背书**：要么用户点了，要么用户看到了（自动模式）。
 *    绝不后台批量翻整个聊天记录。
 *
 * 失败时：红字写原因，后面跟按钮（去设置 / 去充值 / 重试，由后台回的 code 决定，
 * 见 util.js 的 MWA.actionsFor）。自动模式碰到「要去设置才能好」的失败，只在一条消息上
 * 说一次，然后停下不再自动翻，直到设置有变化（否则滚一屏就是一屏红字）。
 */

var MWA = globalThis.MWA || (globalThis.MWA = {});

MWA.incoming = (function () {
  const S = MWA.SEL;
  const MARK = MWA.MARK;

  const cache = new Map();       // 消息 id -> { src: 原文, tr: 译文 }（原文用来发现「客户改了消息」）
  const srcOf = new WeakMap();   // 页面上的译文节点 -> 它翻的那段原文
  const pending = new Map();     // 消息 id -> {row, text, auto}（在途请求）
  const lookups = new Map();     // 消息 id -> {text}：正在问后台「以前翻过没有」
  const looked = new Set();      // 这一页上已经问过的消息 id（问过就不再问）
  let io = null;
  let curNative = 'zh';          // 当前母语（scan 每轮从设置刷新，给同步回调用）
  let autoPaused = false;        // auto mode hit a lasting failure; waits for a settings change

  /** 消息行的唯一 id；取不到就退化成文本前缀弱 key */
  function idOf(row) {
    const n = MWA.qs(row, S.msgIdNode);
    const id = n && n.getAttribute('data-id');
    return id || 'x_' + (row.textContent || '').slice(0, 40);
  }

  /**
   * Where our node goes: inside the bubble, in the box that holds the text block, so it reads
   * as part of the message. null when the bubble is not on the page right now.
   *
   * WhatsApp keeps only a shell of a message that has scrolled far off screen (the data-id
   * node, nothing inside) and builds the inside again when it scrolls back (seen on the real
   * page 2026-12-12). There is no fallback to the row: a node hung on the row sits outside the
   * bubble, across the whole chat (doc/04 #22). With no bubble we wait; the next scan, set off
   * by WhatsApp building it, puts our node in.
   */
  function containerOf(row) {
    const cop = MWA.qs(row, S.copyable);
    return (cop && cop.parentElement) || null;
  }

  /** WhatsApp's "Read more" button (by its class, or the words on it). */
  function isReadMore(n) {
    if (n.closest('[' + MARK.self + ']')) return false;
    return n.classList.contains('read-more-button') || MWA.READ_MORE_TEXT.test((n.textContent || '').trim());
  }

  /** The "Read more" button of a long message that shows only its start; null if none. */
  function readMoreOf(row) {
    const cop = MWA.qs(row, S.copyable);
    const box = cop && (cop.parentElement || cop);
    if (!box) return null;
    for (const n of box.querySelectorAll(S.readMore.join(','))) if (isReadMore(n)) return n;
    return null;
  }

  /** The words of one piece of the message, without a "Read more" button or our nodes in it. */
  function readOwn(el) {
    const extra = Array.from(el.querySelectorAll(S.readMore.join(',') + ',[' + MARK.self + ']')).filter(
      (n) => n.hasAttribute(MARK.self) || isReadMore(n)
    );
    if (!extra.length) return el.innerText || '';
    const c = el.cloneNode(true);
    c.querySelectorAll(S.readMore.join(',') + ',[' + MARK.self + ']').forEach((n) => {
      if (n.hasAttribute(MARK.self) || isReadMore(n)) n.remove();
    });
    return c.textContent || '';
  }

  /**
   * 取气泡正文；不是文本类消息（图片/语音/通话记录）返回空。
   * Only the message's own words: not the quoted message of a reply (it sits inside the same
   * text block, 2026-12-12), not a "Read more" button, not our own nodes. Each piece is read
   * once: a span inside another matching span is not read again.
   */
  function textOf(row) {
    const cop = MWA.qs(row, S.copyable);
    if (!cop) return '';
    const quotes = MWA.qsa(cop, S.quote);
    const skip = (n) => n.closest('[' + MARK.self + ']') || quotes.some((q) => q.contains(n));
    for (const sel of S.msgText) {
      let parts;
      try {
        parts = Array.from(cop.querySelectorAll(sel)).filter((n) => !skip(n));
      } catch (_) {
        continue;
      }
      parts = parts.filter((p) => !parts.some((o) => o !== p && o.contains(p)));
      // 同一段文字可能被拆成多个 span（表情、链接会断开），拼起来
      if (parts.length) return parts.map(readOwn).join('').trim();
    }
    // 兜底读整块文本时，先剔除我们自己插入的节点和被引用的旧消息，免得把它们当原文
    const clone = cop.cloneNode(true);
    clone.querySelectorAll('[' + MARK.self + ']').forEach((n) => n.remove());
    MWA.qsa(clone, S.quote).forEach((n) => n.remove());
    return readOwn(clone).trim();
  }

  const squash = (t) => (t || '').replace(/\s+/g, ' ').trim();

  /**
   * Is the message still the one we translated? Not when the customer edited it. A long
   * message that WhatsApp folded up again (after scrolling away) still counts as the same.
   */
  function sameText(src, now, row) {
    const a = squash(src);
    const b = squash(now);
    if (a === b) return true;
    return !!b && !!readMoreOf(row) && a.startsWith(b.slice(0, 40));
  }


  /**
   * 值不值得给它挂翻译按钮（目标 = 设置里的母语，不许假设是中文——坑 #9）。
   * 「已经是母语」的跳过只对中文母语做得可靠（按汉字占比）；其它母语无法从字符
   * 可靠区分（英语/西语/法语都是拉丁字母），宁可多给按钮 —— 点了才花钱，不点零成本。
   */
  function worthTranslating(text) {
    if (!text || text.length < 2) return false;
    const core = text
      .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, '')
      .replace(/[\d\s\p{P}\p{S}]/gu, '');
    if (!core) return false;
    if (/^https?:\/\/\S+$/i.test(text.trim())) return false;
    if (curNative === 'zh' && MWA.hasChinese(text)) {
      const zh = (text.match(/[一-鿿]/g) || []).length;
      if (zh / core.length > 0.5) return false;
    }
    return true;
  }

  /** A translation, remembering which words it is the translation of. */
  function makeTr(tr, src) {
    const n = makeNode(tr);
    srcOf.set(n, src);
    return n;
  }

  function makeNode(text, cls) {
    const d = document.createElement('div');
    d.className = MARK.bubbleTr + (cls ? ' ' + cls : '');
    d.setAttribute(MARK.self, '1');
    d.setAttribute('dir', 'auto');
    d.textContent = text;
    return d;
  }

  /** Three pulsing dots while a translation is on its way. */
  function makeLoading() {
    const d = makeNode('', 'mwa-loading');
    d.setAttribute('aria-label', '翻译中');
    for (let i = 0; i < 3; i++) d.appendChild(document.createElement('i'));
    return d;
  }

  /** The nearest box around `el` that scrolls (the chat's message list). */
  function scrollerOf(el) {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const oy = getComputedStyle(a).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && a.scrollHeight > a.clientHeight) return a;
    }
    return null;
  }

  /**
   * Put our node into the bubble, replacing what we had there. false when there is no bubble yet.
   * Someone reading the newest message at the bottom of the chat stays at the bottom: what we add
   * makes the bubble taller, and the browser would leave it hidden under the input box (seen on
   * the demo stage 2026-12-12: the newest message's icon and translation out of sight, doc/04 #24).
   * Someone who scrolled up to read older messages is left where they are.
   */
  function attach(row, node) {
    row.querySelectorAll('.' + MARK.bubbleTr).forEach((n) => n !== node && n.remove());
    const box = containerOf(row);
    if (!box) return false;
    const list = scrollerOf(box);
    const atBottom = !!list && list.scrollHeight - list.scrollTop - list.clientHeight < 48;
    box.appendChild(node);
    if (atBottom) list.scrollTop = list.scrollHeight;
    return true;
  }

  /** Name of the language messages are translated into, for tooltips. */
  function nativeName() {
    return (MWA.LANGS && MWA.LANGS[curNative]) || curNative;
  }

  /**
   * A failure, said in the bubble: the reason in red, then its buttons. Clicking a button
   * other than 重试 puts the 「译」 button back, so the user can come back and click it again.
   */
  function makeError(row, id, text, resp) {
    const node = makeNode('', 'mwa-error');
    const why = document.createElement('span');
    why.textContent = '翻译失败：' + MWA.errorLine(resp) + '。';
    node.appendChild(why);
    for (const action of MWA.actionsFor(resp)) {
      const link = document.createElement('span');
      link.className = 'mwa-act';
      link.setAttribute('role', 'button');
      link.textContent = action.label;
      link.addEventListener('click', (e) => {
        e.stopPropagation();
        if (action.retry) {
          enqueue(row, id, text);
          return;
        }
        action.run();
        attach(row, makeBtn(row, id, text));
      });
      node.appendChild(link);
    }
    node.title = (resp && resp.error) || '未知错误';
    return node;
  }

  /**
   * A long message shows only its start until the user clicks WhatsApp's "Read more". We never
   * click anything of WhatsApp's (page scripts only read, test/guards), and half a message is
   * not worth translating: say so in the bubble, with a button to try again once it is open.
   */
  function makeFoldNote(row, id, text) {
    const more = readMoreOf(row);
    const node = makeNode('', 'mwa-note');
    const why = document.createElement('span');
    why.textContent = '消息没显示全：先点「' + ((more && more.textContent.trim()) || '阅读更多') + '」，再翻译。';
    node.appendChild(why);
    const again = document.createElement('span');
    again.className = 'mwa-act';
    again.setAttribute('role', 'button');
    again.textContent = '翻译';
    again.addEventListener('click', (e) => {
      e.stopPropagation();
      translateNow(row, id, text);
    });
    node.appendChild(again);
    return node;
  }

  /** A click on our button (or 翻译 after opening a long message). */
  function translateNow(row, id, text) {
    if (readMoreOf(row)) {
      attach(row, makeFoldNote(row, id, text));
      return;
    }
    enqueue(row, id, textOf(row) || text);
  }

  /** 攒一批一起翻（连点几条 / 自动模式滚一屏时，少发几次请求） */
  const flush = MWA.debounce(async function () {
    if (!pending.size) return;
    const settings = await MWA.settings();
    const batch = Array.from(pending.entries()).slice(0, 20);
    if (!batch.length) return;

    const resp = await MWA.sendBg({
      type: 'translate',
      texts: batch.map(([, it]) => it.text),
      to: settings.nativeLang || 'zh',
      direction: 'toNative',
    });

    let told = false; // auto mode: say a lasting failure once, not on every message
    batch.forEach(([id, it], i) => {
      pending.delete(id);
      if (!document.contains(it.row)) return;
      if (resp && resp.ok && resp.texts && resp.texts[i]) {
        cache.set(id, { src: it.text, tr: resp.texts[i] });
        attach(it.row, makeTr(resp.texts[i], it.text));
        return;
      }
      if (it.auto && MWA.isLasting(resp)) {
        // Auto mode asked on its own. No key yet: stay quiet (only the buttons). Other
        // lasting failures: say it on the first message, put buttons back on the rest, and
        // stop auto-translating until a setting changes.
        autoPaused = true;
        if (!told && !MWA.isNoKey(resp)) {
          told = true;
          attach(it.row, makeError(it.row, id, it.text, resp));
        } else {
          attach(it.row, makeBtn(it.row, id, it.text));
        }
        return;
      }
      attach(it.row, makeError(it.row, id, it.text, resp));
    });
  }, 400);

  /**
   * A message seen for the first time on this page: was it translated before (this browser keeps
   * translations, lib/cache.js)? Then it shows its translation at once, after a reload too, instead
   * of the button (2026-12-12, the owner: 「希望刷新后译文自己回来」). Only a lookup in the browser:
   * no request to any AI, no cost. Asked in batches; the next scan puts the translation or the button in.
   */
  const lookupFlush = MWA.debounce(async function () {
    const batch = Array.from(lookups.entries()).slice(0, 50);
    if (!batch.length) return;
    const resp = await MWA.sendBg({ type: 'cached', texts: batch.map(([, it]) => it.text) });
    batch.forEach(([id, it], i) => {
      lookups.delete(id);
      looked.add(id);
      const tr = resp && resp.ok && Array.isArray(resp.texts) ? resp.texts[i] : null;
      if (tr && !cache.has(id)) cache.set(id, { src: it.text, tr });
    });
    if (lookups.size) lookupFlush();
    scan();
  }, 120);

  function enqueue(row, id, text, auto) {
    attach(row, makeLoading());
    pending.set(id, { row, text, auto: !!auto });
    flush();
  }

  /**
   * 气泡右下角的翻译图标（Material「translate」，和竞品、WhatsApp 自己的图标一个路数）——
   * 无文字说明，hover 有 title。2026-12-11 项目主人：原来左下角的 20px「译」字小圆点
   * 夹在别的插件的绿字中间很难发现，改到右下角（D-31）。
   */
  function makeBtn(row, id, text) {
    const b = makeNode('', 'mwa-click');
    b.appendChild(globalThis.stevieIcon('translate', 18));
    b.title = '翻译成' + nativeName();
    b.setAttribute('aria-label', '翻译这条消息');
    b.setAttribute('role', 'button');
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      translateNow(row, id, text);
    });
    return b;
  }

  /**
   * 当前会话里所有消息行（收到的 + 发出的都算，同事发的英文也要能翻）。
   * 锚点用 data-id 节点：新版 WhatsApp 删了 message-in/out class，
   * 但「每条消息带一个 data-id」新老版本都成立（2026-08-05 真机实测）。
   */
  function textRows(main) {
    const rows = [];
    const seen = new Set();
    for (const idNode of MWA.qsa(main, S.msgIdNode)) {
      const row = idNode.closest(S.row[0]) || idNode;
      if (!seen.has(row)) {
        seen.add(row);
        rows.push(row);
      }
    }
    return rows;
  }

  function ensureObserver() {
    if (io) return io;
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          autoOne(e.target);
        }
      },
      { root: null, rootMargin: '200px 0px', threshold: 0.01 }
    );
    return io;
  }

  /** 自动模式：滚进视口的客户消息直接进翻译队列（等于替用户点了那个按钮） */
  function autoOne(row) {
    if (autoPaused) return;
    const id = idOf(row);
    if (cache.has(id) || pending.has(id)) return;
    const node = row.querySelector('.' + MARK.bubbleTr);
    if (node && !node.classList.contains('mwa-click')) return;   // 已有译文/在途/报错
    if (readMoreOf(row)) return;   // a long message not opened yet: its button stays (see makeFoldNote)
    const text = textOf(row);
    if (!worthTranslating(text)) return;
    enqueue(row, id, text, true);
  }

  /** Take every node of ours off the messages (the switch was turned off). */
  function removeAll() {
    document.querySelectorAll('.' + MARK.bubbleTr).forEach((n) => n.remove());
  }

  /** 扫一遍当前会话：给没处理过的外文消息挂小钮；自动模式下客户消息交给观察器 */
  async function scan() {
    const settings = await MWA.settings();
    if (!settings.enabled) {
      // 关了总开关：页面上我们的东西全部撤掉（以前只是不再挂新的，doc/04 已知问题 11）
      reset();
      removeAll();
      return;
    }
    curNative = settings.nativeLang || 'zh';
    const main = MWA.qs(document, S.main);
    if (!main) return;
    const obs = settings.autoIncoming && !autoPaused ? ensureObserver() : null;

    for (const row of textRows(main)) {
      const id = idOf(row);
      const box = containerOf(row);
      const ours = row.querySelector('.' + MARK.bubbleTr);
      if (ours && ours.parentElement !== box) {
        // In the wrong place: the bubble was built again, or an older version hung it on the
        // row (outside the bubble). Move it in; with no bubble on the page, take it away (the
        // translation comes back from the cache when the bubble does).
        if (box) box.appendChild(ours);
        else ours.remove();
        continue;
      }
      if (!box) continue;                                       // 气泡还没建好，下一轮再来
      if (ours) {
        // 已有按钮/译文，在气泡里。A translation of words the customer has since edited is
        // taken away; the button comes back below.
        if (!srcOf.has(ours) || sameText(srcOf.get(ours), textOf(row), row)) {
          // Auto mode passed over a long message until it is opened: watch it again once it is.
          if (obs && ours.classList.contains('mwa-click') && !readMoreOf(row) && MWA.isIncoming(row, main)) obs.observe(row);
          continue;
        }
        ours.remove();
        cache.delete(id);
      }
      if (pending.has(id)) {
        attach(row, makeLoading());                           // 节点被 React 抹了，补回
        continue;
      }
      const hit = cache.get(id);
      if (hit) {
        if (sameText(hit.src, textOf(row), row)) {
          attach(row, makeTr(hit.tr, hit.src));               // 译文被抹了，从缓存补回
          continue;
        }
        cache.delete(id);                                     // 客户改了这条消息，旧译文作废
      }
      const text = textOf(row);
      if (!worthTranslating(text)) continue;
      if (!looked.has(id)) {
        // First sight: ask whether it was translated before; the answer brings the translation
        // or the button (no button first, so nothing flickers).
        if (!lookups.has(id)) {
          lookups.set(id, { text });
          lookupFlush();
        }
        continue;
      }
      attach(row, makeBtn(row, id, text));
      if (obs && MWA.isIncoming(row, main)) obs.observe(row);
    }
  }

  /** 切换会话时清掉观察器，避免旧会话的节点一直被盯着 */
  function reset() {
    if (io) {
      io.disconnect();
      io = null;
    }
    pending.clear();
  }

  /**
   * 母语一变，旧译文全部作废：内存缓存的键只有消息 id 不含语言，不清的话
   * 改完设置还会把老中文译文当缓存补回（坑 #9 的第三层）。把页面上我们的
   * 节点也撤掉，让 scan 按新母语重新挂按钮。
   */
  function onNativeLangChanged() {
    cache.clear();
    pending.clear();
    lookups.clear();
    looked.clear();   // translations into the new language may exist too: ask again
    removeAll();
  }

  /** Any setting changed: auto mode may try again (the user may have fixed the key or topped up). */
  function onSettingsChanged() {
    autoPaused = false;
  }

  /**
   * The customer's latest text messages in the open chat (newest last), for guessing their
   * language (composer.js). Only what is on the page now; nothing is sent anywhere by this.
   */
  function customerTexts(limit) {
    const main = MWA.qs(document, S.main);
    if (!main) return [];
    const out = [];
    for (const row of textRows(main)) {
      if (!MWA.isIncoming(row, main)) continue;
      const text = textOf(row);
      if (text && text.length >= 2 && !MWA.hasChinese(text)) out.push(text);
    }
    return out.slice(-(limit || 8));
  }

  /** For the page check (notice.js): how many message buttons / translations of ours are on the page. */
  function count() {
    return document.querySelectorAll('.' + MARK.bubbleTr).length;
  }

  return {
    scan: MWA.debounce(scan, 250),
    reset,
    onNativeLangChanged,
    onSettingsChanged,
    count,
    textRows,
    customerTexts,
  };
})();
