/**
 * 入口：盯着页面变化，驱动「来消息译文」「输入框小钮」「新手提示 / 改版提醒」。
 *
 * WhatsApp 的 DOM 每秒都在变（打字状态、在线时间、已读回执），所以这里只做一件事：
 * 把所有变化收敛成一个 250ms 的节流回调，真正的活儿交给各个模块，各自内部再做去重。
 *
 * 还接两种来自扩展自己的消息（不碰 chrome.storage，见 util.js 和 doc/03 D-25）：
 * - uiChanged：后台推来页面那几项设置的新值（开关、语言…），立刻生效，不用刷新；
 * - serviceChanged：设置页换了 Key / 服务商（不带任何值），自动翻译可以重新试；
 * - chatLangChanged：弹窗里给某个聊天改了客户语言，输入框小钮的提示跟着变（D-30）；
 * - health：弹窗问「这个页面上插件正常吗」，答 notice.js 的体检结果（含当前聊天名）。
 */

(function () {
  var MWA = globalThis.MWA;
  if (!MWA || !MWA.SEL) return;
  if (globalThis.__MWA_STARTED__) return;   // 插件热更新时防止挂两套观察器
  globalThis.__MWA_STARTED__ = true;

  let lastChat = '';

  function tick() {
    const chat = MWA.currentChatKey();
    if (chat !== lastChat) {
      lastChat = chat;
      MWA.incoming.reset();   // 换了会话，旧观察器全部丢弃
      MWA.composer.refreshTarget();   // 这个聊天记住的客户语言（D-30）
    }
    MWA.incoming.scan();
    MWA.composer.mount();
    MWA.notice.update();
  }

  const onMutate = MWA.debounce(tick, 250);

  function listen() {
    try {
      chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!sender || sender.id !== chrome.runtime.id || !msg) return;
        if (msg.type === 'uiChanged') {
          const nativeChanged = (msg.keys || []).includes('nativeLang');
          MWA.applySettings(msg.settings);
          // 母语变了：旧译文全作废，按新母语重新挂按钮（坑 #9）
          if (nativeChanged) MWA.incoming.onNativeLangChanged();
          MWA.incoming.onSettingsChanged();
          setTimeout(tick, 50);
          return;
        }
        if (msg.type === 'serviceChanged') {
          MWA.incoming.onSettingsChanged();
          MWA.notice.onServiceChanged();
          setTimeout(tick, 50);
          return;
        }
        if (msg.type === 'chatLangChanged') {
          if (!msg.chat || msg.chat === MWA.currentChatKey()) MWA.composer.refreshTarget();
          return;
        }
        if (msg.type === 'health') {
          sendResponse(Object.assign({ ok: true }, MWA.notice.health()));
          return;
        }
      });
    } catch (_) {}
  }

  function start() {
    if (!document.body) {
      setTimeout(start, 300);
      return;
    }
    // 只听节点增删，不听属性和文本变化 —— 后两者在 WhatsApp 里每秒触发上百次
    new MutationObserver(onMutate).observe(document.body, {
      childList: true,
      subtree: true,
    });
    MWA.composer.bindKeys();
    listen();
    // The window size moves the guide card and changes what counts as "the right side".
    window.addEventListener('resize', onMutate);
    tick();
  }

  start();
})();
