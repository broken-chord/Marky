import MarkdownIt from 'markdown-it';

function escapeAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '&#10;')
    .replace(/\t/g, '&#9;');
}

// Custom markdown-it plugin for [TOC]
function typoraTocPlugin(md) {
  md.block.ruler.before('paragraph', 'typora_toc', (state, startLine, _endLine, silent) => {
    const startPos = state.bMarks[startLine] + state.tShift[startLine];
    const maxPos = state.eMarks[startLine];
    const line = state.src.slice(startPos, maxPos).trim();
    if (!/^\[toc\]$/i.test(line)) return false;
    if (silent) return true;

    const token = state.push('typora_toc', 'div', 0);
    token.block = true;
    token.map = [startLine, startLine + 1];
    state.line = startLine + 1;
    return true;
  });

  md.renderer.rules.typora_toc = () => '<div data-type="toc-block"></div>\n';
}

// Custom markdown-it plugin for Typora-compatible block & inline LaTeX math
function typoraMathPlugin(md) {
  // Block math: $$ ... $$ (multi-line or single-line)
  md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
    const startPos = state.bMarks[startLine] + state.tShift[startLine];
    const maxPos = state.eMarks[startLine];
    const firstLine = state.src.slice(startPos, maxPos).trim();

    if (!firstLine.startsWith('$$')) return false;

    if (firstLine.length > 4 && firstLine.endsWith('$$')) {
      const inner = firstLine.slice(2, -2);
      // Do not swallow lines containing multiple $$...$$ expressions (e.g. `$$a$$ + $$b$$`) into one blockMath
      let hasInnerDoubleDollar = false;
      for (let i = 0; i < inner.length - 1; i++) {
        if (inner.charCodeAt(i) === 0x5c /* \ */) { i++; continue; }
        if (inner.charCodeAt(i) === 0x24 && inner.charCodeAt(i + 1) === 0x24) {
          hasInnerDoubleDollar = true;
          break;
        }
      }
      const content = inner.trim();
      if (!hasInnerDoubleDollar && content) {
        if (silent) return true;
        const token = state.push('math_block', 'div', 0);
        token.block = true;
        token.content = content;
        token.map = [startLine, startLine + 1];
        state.line = startLine + 1;
        return true;
      }
      return false;
    }

    if (firstLine !== '$$') return false;

    let nextLine = startLine + 1;
    let found = false;
    while (nextLine < endLine) {
      const pos = state.bMarks[nextLine] + state.tShift[nextLine];
      const max = state.eMarks[nextLine];
      if (state.src.slice(pos, max).trim() === '$$') {
        found = true;
        break;
      }
      nextLine++;
    }

    if (!found) return false;
    if (silent) return true;

    const lines = [];
    for (let i = startLine + 1; i < nextLine; i++) {
      const pos = state.bMarks[i];
      const max = state.eMarks[i];
      lines.push(state.src.slice(pos, max));
    }

    const token = state.push('math_block', 'div', 0);
    token.block = true;
    token.content = lines.join('\n').trim();
    token.map = [startLine, nextLine + 1];
    state.line = nextLine + 1;
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

  // Inline math: supports $x^2$, Typora spaced $ \color{red}{...} $, and inline $$...$$ (e.g. mid-sentence or table cells)
  md.inline.ruler.after('escape', 'math_inline', (state, silent) => {
    const src = state.src;
    const pos = state.pos;
    if (src.charCodeAt(pos) !== 0x24 /* $ */) return false;

    // Inline double-dollar math: $$...$$
    if (src.charCodeAt(pos + 1) === 0x24) {
      let match = pos + 2;
      while (match + 1 < state.posMax) {
        const ch = src.charCodeAt(match);
        if (ch === 0x5c /* \ */) {
          match += 2;
          continue;
        }
        if (ch === 0x0a /* \n */) {
          return false;
        }
        if (ch === 0x24 && src.charCodeAt(match + 1) === 0x24) {
          break;
        }
        match++;
      }
      if (match + 1 >= state.posMax || src.charCodeAt(match) !== 0x24 || src.charCodeAt(match + 1) !== 0x24) {
        return false;
      }
      const rawInner = src.slice(pos + 2, match);
      if (!rawInner || !rawInner.trim()) return false;
      if (!silent) {
        const token = state.push('math_inline', 'span', 0);
        token.content = rawInner.trim();
        token.meta = { spaced: false };
      }
      state.pos = match + 2;
      return true;
    }

    let match = pos + 1;
    while (match < state.posMax) {
      const ch = src.charCodeAt(match);
      if (ch === 0x5c /* \ */) {
        match += 2;
        continue;
      }
      if (ch === 0x0a /* \n */) {
        return false;
      }
      if (ch === 0x24 /* $ */) {
        break;
      }
      match++;
    }

    if (match >= state.posMax || src.charCodeAt(match) !== 0x24) return false;
    const rawInner = src.slice(pos + 1, match);
    if (!rawInner || !rawInner.trim()) return false;

    const startsWithSpace = /^\s/.test(rawInner);
    const endsWithSpace = /\s$/.test(rawInner);
    if (startsWithSpace !== endsWithSpace) return false;

    const nextChar = src.charAt(match + 1);
    // Avoid treating the gap between two mismatched formulas as a third one.
    if (startsWithSpace && pos && /\S/.test(src[pos - 1]) && /\S/.test(nextChar) &&
        src.lastIndexOf('$', pos - 1) >= 0 && src.indexOf('$', match + 1) !== -1) return false;
    if (!startsWithSpace && /^\d/.test(rawInner) && /\d/.test(nextChar)) {
      return false;
    }

    if (!silent) {
      const token = state.push('math_inline', 'span', 0);
      token.content = rawInner.trim();
      token.meta = { spaced: startsWithSpace && endsWithSpace };
    }
    state.pos = match + 1;
    return true;
  });

  md.renderer.rules.math_block = (tokens, idx) => {
    const latex = tokens[idx].content;
    return `<div data-type="block-math" data-latex="${escapeAttr(latex)}"></div>\n`;
  };

  md.renderer.rules.math_inline = (tokens, idx) => {
    const latex = tokens[idx].content;
    const spaced = tokens[idx].meta?.spaced ? ' data-spaced="true"' : '';
    return `<span data-type="inline-math" data-latex="${escapeAttr(latex)}"${spaced}></span>`;
  };
}

// Custom markdown-it plugin for GFM task lists compatible with TipTap TaskList / TaskItem
function typoraTaskListPlugin(md) {
  md.core.ruler.after('inline', 'typora_task_lists', state => {
    const lists = [];
    const output = [];
    for (const [i, token] of state.tokens.entries()) {
      if (token.type === 'bullet_list_open') lists.push({ open: token, task: null });
      if (token.type === 'bullet_list_close') lists.pop();
      const list = lists.at(-1);
      if (list && token.type === 'list_item_open' && token.level === list.open.level + 1) {
        const inline = state.tokens[i + 2];
        const match = inline?.type === 'inline' && state.tokens[i + 1].type === 'paragraph_open'
          ? inline.content.match(/^\[([ xX])\]\s+/) : null;
        const task = !!match;
        // PM requires homogeneous list items. Split at type changes instead
        // of letting its schema fitter manufacture an empty leading checkbox.
        if (list.task !== null && list.task !== task) {
          const close = new state.Token('bullet_list_close', 'ul', -1);
          close.level = list.open.level;
          close.block = true;
          list.open = new state.Token('bullet_list_open', 'ul', 1);
          list.open.level = close.level;
          list.open.block = true;
          output.push(close, list.open);
        }
        list.task = task;
        if (task) {
          list.open.attrSet('data-type', 'taskList');
          token.attrSet('data-type', 'taskItem');
          token.attrSet('data-checked', String(match[1].toLowerCase() === 'x'));
          inline.content = inline.content.slice(match[0].length);
          // Re-tokenize the body so links and formatting adjacent to the
          // checkbox keep their own delimiters and token metadata.
          inline.children = [];
          md.inline.parse(inline.content, md, state.env, inline.children);
        }
      }
      output.push(token);
    }
    state.tokens = output;
  });
}

// Custom markdown-it inline plugins for Typora extensions: ==highlight==, ^sup^, ~sub~
function typoraInlineExtrasPlugin(md) {
  // ==highlight== (supports nested inline HTML / color spans / bold / inline code inside ==...==!)
  md.inline.ruler.before('emphasis', 'typora_mark', (state, silent) => {
    const src = state.src;
    const pos = state.pos;
    if (src.charCodeAt(pos) !== 0x3d || src.charCodeAt(pos + 1) !== 0x3d) return false;
    const end = highlightEnd(src, pos + 2, state.posMax);
    if (end === -1 || end === pos + 2) return false;
    if (src.slice(pos + 2, end).includes('\n')) return false;

    if (!silent) {
      const open = state.push('mark_open', 'mark', 1);
      open.markup = '==';
      const oldPos = state.pos;
      const oldMax = state.posMax;
      state.pos = pos + 2;
      state.posMax = end;
      state.md.inline.tokenize(state);
      state.pos = oldPos;
      state.posMax = oldMax;
      const close = state.push('mark_close', 'mark', -1);
      close.markup = '==';
    }
    state.pos = end + 2;
    return true;
  });

  // ^superscript^
  md.inline.ruler.after('emphasis', 'typora_sup', (state, silent) => {
    const src = state.src;
    const pos = state.pos;
    if (src.charCodeAt(pos) !== 0x5e /* ^ */) return false;
    if (src.charCodeAt(pos + 1) === 0x5e) return false;
    let end = pos + 1;
    while (end < state.posMax) {
      const ch = src.charCodeAt(end);
      if (ch === 0x5c) { end += 2; continue; }
      if (ch === 0x0a || ch === 0x20) return false;
      if (ch === 0x5e) break;
      end++;
    }
    if (end >= state.posMax || end === pos + 1 || src.charCodeAt(end) !== 0x5e) return false;
    if (!silent) {
      const open = state.push('sup_open', 'sup', 1);
      open.markup = '^';
      const inner = state.push('text', '', 0);
      inner.content = src.slice(pos + 1, end);
      const close = state.push('sup_close', 'sup', -1);
      close.markup = '^';
    }
    state.pos = end + 1;
    return true;
  });

  // ~subscript~ (single tilde, ignoring ~~strikethrough~~)
  md.inline.ruler.after('strikethrough', 'typora_sub', (state, silent) => {
    const src = state.src;
    const pos = state.pos;
    if (src.charCodeAt(pos) !== 0x7e /* ~ */) return false;
    if (src.charCodeAt(pos + 1) === 0x7e) return false;
    let end = pos + 1;
    while (end < state.posMax) {
      const ch = src.charCodeAt(end);
      if (ch === 0x5c) { end += 2; continue; }
      if (ch === 0x0a || ch === 0x20) return false;
      if (ch === 0x7e) {
        if (src.charCodeAt(end + 1) === 0x7e) return false;
        break;
      }
      end++;
    }
    if (end >= state.posMax || end === pos + 1 || src.charCodeAt(end) !== 0x7e) return false;
    if (!silent) {
      const open = state.push('sub_open', 'sub', 1);
      open.markup = '~';
      const inner = state.push('text', '', 0);
      inner.content = src.slice(pos + 1, end);
      const close = state.push('sub_close', 'sub', -1);
      close.markup = '~';
    }
    state.pos = end + 1;
    return true;
  });
}

// Opaque blocks bypass markdown-it's HTML renderer. Their contents must only
// reach the editor as escaped attribute data, never as live HTML.
function rawBlock(raw) {
  return '<div data-type="raw-html-block" data-html="' + escapeAttr(raw) + '"></div>\n';
}

const SIMPLE_FONT = /^<font\s+color\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'<>]+))\s*>$/i;

function preserveSource(md) {
  md.block.ruler.before('table', 'preserved_block', (state, start, end, silent) => {
    if (state.sCount[start] - state.blkIndent >= 4) return false;
    const line = i => state.src.slice(state.bMarks[i] + state.tShift[i], state.eMarks[i]);
    const first = line(start);
    const comment = first.startsWith('<!--');
    const element = first.match(/^<(details|center|table|figure|section|div|video|audio|aside|summary|style|script|iframe|pre|dl)(?=[\s>])/i);
    const definition = /^\[[^\]\n]+\]:[ \t]*/.test(first);
    if (!comment && !element && !definition) return false;
    if (silent) return true;
    let next = start + 1;
    if (definition) {
      // Retain indented continuations, including blank lines within a footnote.
      while (next < end) {
        let i = next;
        while (i < end && state.isEmpty(i)) i++;
        if (i >= end || state.sCount[i] <= state.blkIndent) break;
        next = i + 1;
      }
    } else if (comment) {
      while (next < end && !line(next - 1).includes('-->')) next++;
    } else {
      const tag = new RegExp('<(/?)' + element[1] + '(?=[\\s>/])([^>]*)>', 'ig');
      let depth = 0;
      next = start;
      let closed = false;
      do {
        for (const match of line(next).matchAll(tag)) {
          const isClosing = Boolean(match[1]);
          const isSelfClosing = !isClosing && /\/\s*$/.test(match[2] || '');
          if (isSelfClosing) continue;
          depth += isClosing ? -1 : 1;
        }
        next++;
        if (depth <= 0) {
          closed = true;
          break;
        }
      } while (next < end && (state.isEmpty(next) || state.sCount[next] >= state.blkIndent));
      // Guard: an unclosed opening HTML tag must never swallow the entire rest of the document
      if (!closed) {
        let fallback = start + 1;
        while (fallback < end && !state.isEmpty(fallback)) fallback++;
        next = fallback;
      }
    }
    const tok = state.push('preserved_block', 'div', 0);
    tok.block = true;
    tok.map = [start, next];
    tok.content = state.getLines(start, next, state.blkIndent, false);
    state.line = next;
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.renderer.rules.preserved_block = (tokens, i) => rawBlock(tokens[i].content);

  // A footnote reference is literal source, including when two carets would
  // otherwise be interpreted as superscript delimiters.
  md.inline.ruler.before('link', 'footnote_ref', (state, silent) => {
    if (state.src[state.pos] !== '[' || state.src[state.pos + 1] !== '^') return false;
    const ref = state.src.slice(state.pos, state.posMax).match(/^\[\^[^\]\n]+\]/);
    if (!ref) return false;
    if (!silent) state.pending += ref[0];
    state.pos += ref[0].length;
    return true;
  });

  // A blank paragraph has no Markdown token. Represent additional paragraph
  // gaps explicitly, including the gap separating loose list items.
  md.core.ruler.after('block', 'paragraph_gaps', state => {
    const lines = state.src.split('\n');
    const items = [];
    const output = [];
    let previousEnd = 0;
    const gap = () => output.push(new state.Token('empty_paragraph', 'p', 0));
    for (const [i, tok] of state.tokens.entries()) {
      if (tok.level === 0 && tok.map && tok.nesting !== -1) {
        const [start, end] = tok.map;
        const extra = Math.floor((start - previousEnd - (previousEnd ? 1 : 0)) / 2);
        for (let j = 0; j < extra; j++) gap();
        previousEnd = end;
        while (previousEnd > start && !lines[previousEnd - 1].trim()) previousEnd--;
      }
      if (tok.type === 'list_item_open') items.push(tok);
      if (tok.type === 'list_item_close') {
        const item = items.pop();
        if (state.tokens[i + 1]?.type === 'list_item_open' && !lines[item.map[1] - 1].trim()) gap();
      }
      output.push(tok);
    }
    state.tokens = output;
  });
  md.renderer.rules.empty_paragraph = () => '<p></p>\n';

  md.core.ruler.after('inline', 'preserve_inline_html', state => {
    const tokens = state.tokens;
    for (let i = 1; i < tokens.length - 1; i++) {
      const tok = tokens[i];
      if (tok.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open') continue;
      // The schema has no inline raw-HTML node. Preserve the containing paragraph
      // if converting just its unsupported tags would discard attributes/text.
      if (tok.children.some(t => t.type === 'html_inline' &&
          (/^<!--/.test(t.content) || (/^<font\b/i.test(t.content) && !SIMPLE_FONT.test(t.content))))) {
        tok.type = 'preserved_block';
        tok.tag = 'div';
        tok.block = true;
        tok.children = null;
        tokens[i - 1].hidden = tokens[i + 1].hidden = true;
      }
    }
  });

  md.renderer.rules.html_inline = (tokens, i) => {
    const html = tokens[i].content;
    const simple = html.match(SIMPLE_FONT);
    if (simple) return '<span style="color: ' + escapeAttr(simple[1] || simple[2] || simple[3]) + '">';
    return /^<\/font\s*>$/i.test(html) ? '</span>' : html;
  };
  // Preserve line boundaries and repeated spaces through the HTML import.
  const renderImage = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, i, options, env, renderer) => {
    const src = tokens[i].attrGet('src');
    if (src && !/^[a-z]+:/i.test(src)) tokens[i].attrSet('src', src.replace(/%20/gi, ' '));
    return renderImage(tokens, i, options, env, renderer);
  };
  md.renderer.rules.softbreak = () => '<br data-soft-break="true">';
  md.renderer.rules.hardbreak = () => '<br>';
  md.renderer.rules.text = (tokens, i) => {
    const text = md.utils.escapeHtml(tokens[i].content);
    return /[ \t]{2,}|\t/.test(text) ? '<span style="white-space:pre-wrap">' + text + '</span>' : text;
  };
}

function highlightEnd(src, start, max) {
  for (let i = start; i < max;) {
    if (src[i] === '\n') return -1;
    if (src[i] === '\\') { i += 2; continue; }
    if (src[i] === '=' && i + 1 < max && src[i + 1] === '=') return i;
    if (src.charCodeAt(i) !== 96) { i++; continue; }
    let j = i + 1;
    while (j < max && src.charCodeAt(j) === 96) j++;
    const size = j - i;
    i = j;
    while (j < max && src[j] !== '\n') {
      if (src.charCodeAt(j) !== 96) { j++; continue; }
      const from = j++;
      while (j < max && src.charCodeAt(j) === 96) j++;
      if (j - from === size) { i = j; break; }
    }
  }
  return -1;
}

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: false,
  breaks: false
});

md.use(preserveSource);
md.use(typoraTocPlugin);
md.use(typoraMathPlugin);
md.use(typoraTaskListPlugin);
md.use(typoraInlineExtrasPlugin);

// Render ```mermaid fences as MermaidBlock nodes, and normal fences cleanly
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  const info = (token.info || '').trim();
  const lang = info.split(/\s+/)[0];
  if (lang.toLowerCase() === 'mermaid') {
    const code = token.content.replace(/\n$/, '');
    return `<div data-type="mermaid-block" data-code="${escapeAttr(code)}"></div>\n`;
  }
  const code = token.content.replace(/\n$/, '');
  const cls = lang ? ` class="language-${escapeAttr(lang)}"` : '';
  return `<pre data-info="${escapeAttr(info)}"><code${cls}>${md.utils.escapeHtml(code)}</code></pre>\n`;
};

export function extractFrontmatter(markdown) {
  const normalized = String(markdown || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = normalized.match(/^---[ \t]*\n((?:[^\n]*\n)*?)(?:---|\.\.\.)[ \t]*(?:\n|$)/);
  if (!match) {
    return { frontmatter: null, body: normalized };
  }
  const inner = match[1];
  // Guard: a document starting with a horizontal rule `---` followed by Markdown content must NEVER
  // be swallowed as YAML frontmatter. Require non-empty YAML starting cleanly with a key or comment.
  const firstInnerLine = inner.split('\n')[0] || '';
  if (!inner.trim() || !/^(?:[A-Za-z0-9_.\u4e00-\u9fff-]+\s*:|#\s)/.test(firstInnerLine.trim()) ||
      /(?:^|\n)#{1,6}\s+\S/.test(inner)) {
    return { frontmatter: null, body: normalized };
  }
  const padding = normalized.slice(match[0].length).match(/^(?:[ \t]*\n)*/)[0];
  const frontmatter = match[0] + padding;
  return {
    frontmatter,
    body: normalized.slice(frontmatter.length)
  };
}

export function markdownToHtml(markdown) {
  const { frontmatter, body } = extractFrontmatter(markdown);
  const rendered = md.render(body);
  return {
    frontmatter,
    html: rendered || '<p></p>'
  };
}
