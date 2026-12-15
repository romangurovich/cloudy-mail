import { Marked } from 'marked';

const marked = new Marked({ gfm: true, breaks: true });

// Email clients ignore most <style> rules, so the important styling is inlined per element.
const INLINE = {
  p: 'margin:0 0 1em;',
  h1: 'font-size:24px;line-height:1.25;margin:1.2em 0 .5em;',
  h2: 'font-size:20px;line-height:1.3;margin:1.2em 0 .5em;',
  h3: 'font-size:17px;line-height:1.3;margin:1.2em 0 .5em;',
  h4: 'font-size:15px;margin:1.2em 0 .5em;',
  ul: 'margin:0 0 1em;padding-left:1.5em;',
  ol: 'margin:0 0 1em;padding-left:1.5em;',
  li: 'margin:0 0 .25em;',
  blockquote: 'margin:0 0 1em;padding:0 0 0 1em;border-left:3px solid #d0d0d0;color:#555;',
  pre: 'margin:0 0 1em;padding:12px;background:#f5f5f3;border-radius:6px;overflow:auto;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
  code: 'font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#f2f2ef;padding:1px 4px;border-radius:4px;',
  a: 'color:#1a5fb4;',
  hr: 'border:0;border-top:1px solid #e0e0e0;margin:1.5em 0;',
  table: 'border-collapse:collapse;margin:0 0 1em;',
  th: 'border:1px solid #d9d9d9;padding:6px 10px;text-align:left;background:#f7f7f5;',
  td: 'border:1px solid #d9d9d9;padding:6px 10px;',
  img: 'max-width:100%;height:auto;',
};

function inlineStyles(html) {
  // Add style attributes to bare tags produced by marked. <code> inside <pre> keeps the pre styling.
  let out = html.replace(/<(\/?)([a-z0-9]+)(\s[^>]*)?>/gi, (m, close, tag, attrs = '') => {
    if (close) return m;
    const style = INLINE[tag.toLowerCase()];
    if (!style || /\sstyle=/i.test(attrs)) return m;
    return `<${tag}${attrs} style="${style}">`;
  });
  out = out.replace(/<pre([^>]*)><code[^>]*>/gi, '<pre$1><code style="font:inherit;background:none;padding:0;">');
  return out;
}

/** Renders the composer's markdown into a complete, email-safe HTML document. */
export function renderEmailHtml(markdown, { cidMap } = {}) {
  let body = inlineStyles(marked.parse(String(markdown || '')));
  if (cidMap) {
    // Preview only: point cid: references at the stored attachment.
    body = body.replace(/(["'])cid:([^"']+)\1/g, (m, q, cid) => (cidMap[cid] ? `${q}${cidMap[cid]}${q}` : m));
  }
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;">
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#1b1b1b;max-width:680px;">
${body}
</div>
</body></html>`;
}

/**
 * A readable plain-text alternative: the markdown itself, minus image and link syntax, with backslash
 * escapes and the entities from quoted mail undone. Code is left as typed.
 */
export function markdownToText(markdown) {
  const re =
    /(```[\s\S]*?```|(?<!\\)`[^`\n]+`)|\\([!-/:-@[-`{-~])|!\[([^\]]*)\]\([^)]*\)|\[([^\]]+)\]\(([^)]+)\)|&(lt|amp);/g;
  return String(markdown || '')
    .replace(re, (m, code, escaped, alt, label, href, entity) => {
      if (code) return code;
      if (escaped) return escaped;
      if (alt !== undefined) return `[image: ${alt}]`;
      if (label) return `${label} (${href})`;
      return entity === 'lt' ? '<' : '&';
    })
    .replace(/^((?:> ?)*)( +)/gm, (m, marks, indent) => marks + ' '.repeat(indent.length))
    .trim();
}

// Group 1: <https://…>, <a@b.c> and underscores inside words are fine as they are.
// Group 2: bare URLs become links by themselves. Anything else matched would start some kind of formatting.
const INLINE_SYNTAX =
  /(<(?:https?:\/\/[^\s<>]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)>|(?<=[\p{L}\p{N}])_+(?=[\p{L}\p{N}]))|((?:https?:\/\/|www\.)[^\s<>\\`[\]]*[^\s<>?!.,:;*_'"~()[\]\\`&])|\\(?=[!-/:-@[-`{-~]|https?:|www\.|$)|[*_`~[<!]|&(?=#?\w+;)/giu;

// Limits on what a sender can make `marked` do. Its time grows with the square of an unbroken run of _ or !
// and of a bare URL, and it recurses once per level of quoting. Real mail stays far below all three.
const MAX_PLAIN_MARKS = 100; // _ and ! in one line
const MAX_BARE_URL = 2000;
const MAX_QUOTE_DEPTH = 50;

function escapeInline(text) {
  const dense = text.replace(/[^_!]+/g, '').length > MAX_PLAIN_MARKS;
  return text.replace(INLINE_SYNTAX, (m, keep, url, offset) => {
    if (keep) return dense && keep[0] === '_' ? keep.replace(/_/g, '\\_') : keep;
    if (m === '!') return dense ? '\\!' : m;
    // Not \<: if anything swallowed that backslash, the sender's HTML would go live.
    if (m === '<') return '&lt;';
    if (!url) return `\\${m}`;
    // A bare link runs on into any escape that follows it, so unless the URL is plain and stands alone,
    // mark where it ends. <> needs a scheme; www. without one stays text.
    const glued = (dense ? /^[^\s<>]*[*_`~[\]\\&<>!]/ : /^[^\s<>]*[*_`~[\]\\&<>]/).test(text.slice(offset + m.length));
    if (!glued && url.length <= MAX_BARE_URL && !/[*~]|&#?\w+(?:;|$)/.test(url)) return url;
    return /^www/i.test(url) ? url.replace(/[*_~&:.]/g, '\\$&') : `<${url}>`;
  });
}

function escapeLine(line) {
  const [, indent, rest] = line.trimEnd().match(/^(\s*)(.*)$/s);
  const text = escapeInline(rest)
    // Headings, bullets, numbered lists, and the rules under headings and table headers.
    .replace(/^(?=#{1,6}(?:\s|$)|[-+](?:\s|$)|[-=|:][-=|:\s]*$)/, '\\')
    .replace(/^(\d{1,9})(?=[.)](?:\s|$))/, '$1\\');
  // Non-breaking spaces keep the indentation without turning the line into a code block.
  return (text && indent.replace(/\t/g, '    ').replace(/\s/g, ' ')) + text;
}

/**
 * Turns plain text someone else wrote into markdown that renders as that same text. Only the mail
 * convention of `>` for quoted lines keeps its meaning.
 */
export function plainToMarkdown(text) {
  const out = [];
  let depth = 0;
  for (const line of String(text || '').split(/\r\n|\r|\n/)) {
    const marks = line.match(/^(?:> ?)*/)[0];
    const d = Math.min(marks.replace(/ /g, '').length, MAX_QUOTE_DEPTH);
    const body = escapeLine(line.slice(marks.length));
    const prefix = '> '.repeat(d);
    // Without a blank line, markdown would pull an answer into the quote above it.
    if (d < depth && body) out.push(prefix.trimEnd());
    out.push((prefix + body).trimEnd());
    depth = d;
  }
  return out.join('\n');
}
