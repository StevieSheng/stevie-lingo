/**
 * 翻译提示词。WhatsApp 是**聊天**不是单据，口吻追求「像个语言流利的业务员在跟客户
 * 说话」，不要公文腔。
 *
 * 想调翻译风格（更客气 / 更简短 / 加行业黑话），改这里，别去改调用代码。
 */

export const LANG_NAMES = {
  en: 'English（英语）',
  es: 'Español（西班牙语）',
  pt: 'Português（葡萄牙语）',
  ru: 'Русский（俄语）',
  ar: 'العربية（阿拉伯语）',
  fr: 'Français（法语）',
  de: 'Deutsch（德语）',
  it: 'Italiano（意大利语）',
  tr: 'Türkçe（土耳其语）',
  vi: 'Tiếng Việt（越南语）',
  th: 'ไทย（泰语）',
  id: 'Bahasa Indonesia（印尼语）',
  ja: '日本語（日语）',
  ko: '한국어（韩语）',
  zh: '简体中文',
  hi: 'हिन्दी（印地语）',
  ur: 'اردو（乌尔都语）',
  fa: 'فارسی（波斯语）',
  he: 'עברית（希伯来语）',
  bn: 'বাংলা（孟加拉语）',
  ms: 'Bahasa Melayu（马来语）',
  nl: 'Nederlands（荷兰语）',
  pl: 'Polski（波兰语）',
  uk: 'Українська（乌克兰语）',
  sw: 'Kiswahili（斯瓦希里语）',
};

/** 两个方向都通用的硬规则：数字型号不能动，格式不能加戏 */
const COMMON_RULES = `
共同规则：
1. 数字、价格、型号、尺寸（如 3.5cm、20*30、$1.2）、订单号、单位一律原样保留，绝不换算、绝不改写。
2. 表情符号原样保留在大致相同的位置。
3. 外贸缩写保持缩写不展开：MOQ、FOB、CIF、EXW、PI、PO、T/T、L/C、ETA、ETD、CBM、PCS。品牌名、平台名（如 Instagram、WhatsApp）保留原文。
   人名保留原文；地名用目标语言的通行译名（如 Dubai → 迪拜）。除此之外的词一律译成目标语言，
   不要夹杂原文单词（例如译成中文时，stainless steel 要写成「不锈钢」）。
4. 只输出译文本身：不要解释、不要加引号、不要附上原文、不要写"翻译："这类前缀。
5. 遇到看不懂的乱码或纯符号，原样返回那一条。
6. 必须返回 JSON：{"translations": ["译文1", "译文2", ...]}，顺序与输入数组完全一致、长度完全相同。`;

/** 客户消息 → 使用者的母语（不许写死中文——母语是设置项，见坑 #9） */
function toNativePrompt(lang, tone) {
  const name = LANG_NAMES[lang] || lang;
  const style =
    tone === 'plain'
      ? '直译，忠实原意即可，不用润色。'
      : '口语化、自然，保留客户原本的语气（客气、着急、砍价、抱怨都要译出来），让使用者一眼看出对方什么态度。';
  return `你是外贸业务员的贴身翻译。把客户在 WhatsApp 上发来的消息逐条翻译成 ${name}。

风格：${style}
${COMMON_RULES}`;
}

/** 输入框内容 → 客户语言（不假设用户打的是中文） */
function toForeignPrompt(lang, tone) {
  const name = LANG_NAMES[lang] || lang;
  const style =
    tone === 'plain'
      ? '忠实直译，不额外润色，但要语法正确、拼写准确。'
      : `像一个母语流利的外贸业务员在跟老客户聊天：礼貌、干脆、地道。
   禁止教科书腔和机翻腔；不要把一句话译得又长又绕；不要滥用感叹号。`;
  return `你是外贸业务员的贴身翻译。把我在输入框写的消息逐条翻译成 ${name}，这些话会直接发给客户看。

风格：${style}
${COMMON_RULES}`;
}

export function systemPrompt(direction, lang, tone) {
  return direction === 'toNative' ? toNativePrompt(lang, tone) : toForeignPrompt(lang, tone);
}

export function userPrompt(texts) {
  return (
    '请翻译下面 JSON 数组里的每一条，按上面说的 json 格式返回等长的译文数组：\n' +
    JSON.stringify(texts, null, 0)
  );
}
