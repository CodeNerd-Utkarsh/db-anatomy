// A small Markdown subset for lesson text (FR-LRN-3), parsed into plain data that React
// renders: no HTML strings, so lesson files can't inject markup.
//
// Blocks: # / ## / ### headings, paragraphs, - or * lists, 1. lists, ``` code fences, > quotes.
// Inline: `code`, **bold**, *italic*, [text](https://link).

/**
 * @typedef {{ type: 'text' | 'code' | 'strong' | 'em', text: string } | { type: 'link', text: string, href: string }} Inline
 * @typedef {{ type: 'heading', level: number, inline: Inline[] }
 *   | { type: 'paragraph', inline: Inline[] }
 *   | { type: 'quote', inline: Inline[] }
 *   | { type: 'list', ordered: boolean, items: Inline[][] }
 *   | { type: 'code', lang: string, text: string }} Block
 */

const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** @param {string} text @returns {Inline[]} */
export function parseInline(text) {
  /** @type {Inline[]} */
  const out = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push({ type: 'text', text: text.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ type: 'code', text: m[1] });
    else if (m[2] !== undefined) out.push({ type: 'strong', text: m[2] });
    else if (m[3] !== undefined) out.push({ type: 'em', text: m[3] });
    else if (/^https?:\/\//.test(m[5])) out.push({ type: 'link', text: m[4], href: m[5] });
    else out.push({ type: 'text', text: m[4] }); // only web links; anything else stays text
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ type: 'text', text: text.slice(at) });
  return out;
}

/** @param {string} source @returns {Block[]} */
export function parseMarkdown(source) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  /** @type {Block[]} */
  const blocks = [];
  /** @type {string[]} */
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', inline: parseInline(paragraph.join(' ')) });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^```\s*([\w-]*)\s*$/);
    if (fence) {
      flush();
      const code = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      blocks.push({ type: 'code', lang: fence[1], text: code.join('\n') });
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1].length, inline: parseInline(heading[2].trim()) });
      continue;
    }
    const item = line.match(/^\s*([-*]|\d+\.)\s+(.*)$/);
    if (item) {
      flush();
      const ordered = /\d/.test(item[1]);
      const last = blocks.at(-1);
      const inline = parseInline(item[2]);
      if (last?.type === 'list' && last.ordered === ordered && lines[i - 1]?.trim() !== '')
        last.items.push(inline);
      else blocks.push({ type: 'list', ordered, items: [inline] });
      continue;
    }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      flush();
      blocks.push({ type: 'quote', inline: parseInline(quote[1]) });
      continue;
    }
    if (line.trim() === '') flush();
    else paragraph.push(line.trim());
  }
  flush();
  return blocks;
}
