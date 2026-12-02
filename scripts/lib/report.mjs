export const SUMMARY_MARK = '<<<SUMMARY>>>';
export const FULL_MARK = '<<<FULL>>>';

export const HEADER = '你是执行者。不要把任务再委派给其他模型、CLI 或代理，自己完成。只修改说明里允许修改的文件；不要提交 git。';

const FOOTER_BASE = [
  '## 报告格式（必须遵守）',
  `最终回答分两段：先写一行 ${SUMMARY_MARK}，接着是不超过 500 字的摘要（做了什么、结论、产物文件路径、「不确定 / 未能完成」小节）；再写一行 ${FULL_MARK}，接着是完整内容。读不到的内容写「未能读取」，不要编造。`,
];
const FOOTER_READ = '完整内容里每条信息都要标出处（文件名 + 页码）；如果发现说明里的假设与材料矛盾，明确指出。';
const FOOTER_REVIEW = '只读审查：输出问题清单，按严重程度排序，每条附位置；不要改写正文。';

export function wrapBrief(body, { type } = {}) {
  const footer = [...FOOTER_BASE];
  if (type === 'read-visual' || type === 'read-text') footer.push(FOOTER_READ);
  if (type === 'review') footer.push(FOOTER_REVIEW);
  return `${HEADER}\n\n${body.trim()}\n\n${footer.join('\n')}\n`;
}

export function splitReport(finalText, maxChars) {
  const text = (finalText ?? '').trim();
  const s = text.indexOf(SUMMARY_MARK);
  const f = text.indexOf(FULL_MARK);
  if (s === -1 || f === -1 || f < s) {
    return { summary: text.slice(0, maxChars), full: text, formatWarning: true };
  }
  let summary = text.slice(s + SUMMARY_MARK.length, f).trim();
  const full = text.slice(f + FULL_MARK.length).trim();
  let formatWarning = false;
  if (summary.length > maxChars) {
    summary = summary.slice(0, maxChars);
    formatWarning = true;
  }
  return { summary, full, formatWarning };
}
