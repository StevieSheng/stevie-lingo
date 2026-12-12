/**
 * WhatsApp Web 的 DOM 选择器 —— 全项目唯一一处。
 *
 * WhatsApp 是 React 应用，class 名混淆且每次改版都可能变。本插件所有对页面结构的
 * 假设都集中在这里：页面改版导致功能失灵时，**只改本文件**，别去动业务代码。
 *
 * 每一项是「候选数组」，从前往后试，命中第一个就用。修的时候在数组最前面加新写法、
 * 保留旧写法，这样新旧版本 WhatsApp 都能跑。
 */

var MWA = globalThis.MWA || (globalThis.MWA = {});

MWA.SEL = {
  // 右侧主聊天面板；没有它说明当前没打开任何会话
  main: ['#main'],

  // 消息滚动容器（MutationObserver 挂这里，比挂 body 省很多回调）
  msgList: [
    '#main div[data-testid="conversation-panel-messages"]',
    '#main .copyable-area',
    '#main',
  ],

  // 消息行：WhatsApp 给每条消息包一层 role="row"
  row: ['div[role="row"]'],

  // 收到的 / 自己发的。⚠️ 2026-08-05 真机实测：新版 WhatsApp 已删掉这两个 class，
  // 这里只作为老版本的第一候选保留 —— 方向判断的完整逻辑在 util.js 的 MWA.isIncoming()
  // （老 class → 老 data-id 前缀 → 气泡左右位置几何兜底）。
  msgIn: ['div.message-in'],
  msgOut: ['div.message-out'],

  // 带唯一消息 ID 的节点。老版 data-id 形如 false_86138...@c.us_3A7F（第一段就是方向），
  // 2026-08-05 实测新版变成 18~22 位乱码、无下划线 —— 只能当缓存键，不能判方向。
  // 每条消息（新老版本）都有它，所以它也是「找出所有消息行」的锚点。
  msgIdNode: ['div[data-id]', '[data-id]'],

  // 气泡里的正文文字节点
  msgText: [
    'span.selectable-text span',
    'span.selectable-text',
    '.copyable-text span[dir]',
  ],

  // 带 data-pre-plain-text 的节点：只有「文本类消息」才有，用它排除图片/语音/系统消息
  copyable: ['div.copyable-text[data-pre-plain-text]', '[data-pre-plain-text]'],

  // 引用回复里被引用的那条旧消息。2026-12-12 实测它就在正文块（上一项）**里面**，
  // 读正文时必须跳过，否则会把被引用的旧消息当成这条消息一起翻。
  quote: ['[data-testid="quoted-message"]', '.quoted-mention'],

  // 长消息只露开头，后面跟一个「阅读更多」按钮。按 class 认，或者按钮上的字
  // （字随 WhatsApp 的界面语言变，见下面的 MWA.READ_MORE_TEXT）。
  readMore: ['.read-more-button', '[role="button"]'],

  // 底部输入区
  footer: ['#main footer'],

  // 输入框本体（contenteditable）。data-tab 的数值历史上变过（1/6/9/10），
  // 所以第一候选不锁死数值，只要求 footer 里的可编辑区
  composer: [
    '#main footer div[contenteditable="true"][data-tab]',
    '#main footer div[contenteditable="true"]',
    'div[contenteditable="true"][data-tab="10"]',
  ],

  // 会话标题（联系人/群名），用来发现「换了会话」
  // 2026-08-05 实测：新版没有 span[title] 了，标题在 header 里第一个 span[dir="auto"]
  // 2026-12-11 实测（WhatsApp Business）：群名是 header 里第一个 span[dir="auto"]、没有 title 属性；
  // title 属性挂在下面那行成员名单上。老写法先找 span[title]，结果把成员名单当成了群名。
  chatTitle: [
    '#main header span[dir="auto"]:not([title])',
    '#main header [data-testid="conversation-info-header-chat-title"]',
    '#main header span[dir="auto"]',
    '#main header span[title]',
  ],

  // WhatsApp 自己的按钮（附件、表情、语音）。用来在输入栏里找「输入框所在的那一排」，
  // 好把我们的翻译钮放进去，放在语音按钮左边，和它的图标一样大（2026-12-11 实测都是 40×40）。
  iconButton: ['button', '[role="button"]'],

  // ---------- 下面三项只给「页面体检」用（notice.js 的 MWA.health），不用来找消息 ----------
  // 体检回答一个问题：WhatsApp 是不是改版了、以至于上面那些选择器认不出页面了。
  // 所以这几项故意写得**宽**，不依赖上面任何一项：上面的坏了，这几项还能看出「会话其实开着」。

  // 左边的会话列表：找得到 = 已经登录
  chatList: [
    '#pane-side',
    '#side',
    '[aria-label="Chat list"]',
    '[aria-label="对话列表"]',
    '[aria-label="聊天列表"]',
    '[data-testid="chat-list"]',
  ],

  // 任何可编辑的文本框（输入框、搜索框都算）。找不到 composer 却在右半边找到一个 = 改版了
  anyEditor: ['div[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]', '[data-lexical-editor="true"]'],

  // 带书写方向的文字片段：会话里有很多它、却一条带 data-id 的消息都没有 = 消息的写法改了
  textLike: ['span[dir="ltr"], span[dir="rtl"], span[dir="auto"]'],
};

/** The words on WhatsApp's "Read more" button, in the interface languages students are likely to use. */
MWA.READ_MORE_TEXT = /^(read more|阅读更多|閱讀更多|显示更多|顯示更多|展开|展開|查看更多|leer más|ler mais|lire la suite|weiterlesen|leggi di più|читать далее|devamını oku|اقرأ المزيد|baca selengkapnya|selengkapnya|đọc thêm|อ่านเพิ่มเติม|続きを読む|더 보기)$/i;

/** 本插件自己加的节点统一打这些标记，便于清理，也避免把自己的译文当成消息又翻一遍 */
MWA.MARK = {
  bubbleTr: 'mwa-tr',         // 消息下方的附加块（点击翻译按钮 / 译文）class
  bar: 'mwa-bar',             // 输入框上方工具条 class
  hint: 'mwa-hint',           // one line of text next to the composer button (errors only)
  card: 'mwa-card',           // floating cards: the first-use guide and the "page changed" notice
  self: 'data-mwa',           // 所有本插件节点都带这个属性
};
