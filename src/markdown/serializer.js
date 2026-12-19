// ProseMirror -> Markdown. Delimiters belong to runs, not individual text nodes.
function attr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function normalizeColor(value) {
  const color = String(value || '').trim();
  const rgb = color.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
  if (rgb) return '#' + rgb.slice(1).map(n => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase();
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : color;
}

function backticks(text, minimum) {
  let length = minimum;
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    run = text.charCodeAt(i) === 96 ? run + 1 : 0;
    if (run >= length) length = run + 1;
  }
  return String.fromCharCode(96).repeat(length);
}

function destination(src, title) {
  const url = String(src || '').replace(/[<>]/g, ch => ch === '<' ? '%3C' : '%3E')
    .replace(/[\r\n]/g, ch => encodeURIComponent(ch)).replace(/\\/g, '%5C');
  const dest = /[\s()]/.test(url) ? '<' + url + '>' : url;
  return dest + (title ? ' "' + title.replace(/["\\]/g, '\\$&') + '"' : '');
}

function serializeImageNode(node) {
  const { src = '', alt, title, zoom, width, height } = node.attrs || {};
  if (width || height || (zoom && Number(zoom) !== 100)) {
    const attrs = ['src="' + attr(src) + '"'];
    for (const [key, value] of Object.entries({ alt, title, width, height })) {
      if (value != null && value !== '') attrs.push(key + '="' + attr(value) + '"');
    }
    if (zoom && Number(zoom) !== 100) attrs.push('style="zoom:' + attr(zoom) + '%;"');
    return '<img ' + attrs.join(' ') + ' />';
  }
  const label = (alt || '').replace(/[\\[\]*_\x60]/g, '\\$&');
  return '![' + label + '](' + destination(src, title) + ')';
}

function escapeText(text, lineStart) {
  // Footnotes/reference pairs are kept as source by the parser. Escape the
  // document's literal characters once, never the delimiters generated here.
  let value = text.replace(/\[\^[^\]\n]+\]|\[[^\]\n]+\]\[[^\]\n]*\]|[\\*$\x60[<]|&(?=#?\w+;)|(?<!\w)_(?=\S)|_(?!\w)|[~^]|=(?==)/g,
    token => token.length === 1 ? '\\' + token : token);
  if (lineStart) {
    value = value.replace(/^([ \t]{0,3})(#{1,6}(?=\s|$)|>|[-+](?=\s|$)|-(?=--+\s*$)|=(?=\s*$))/, '$1\\$2')
      .replace(/^([ \t]{0,3}\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
  }
  return value;
}

const ORDER = ['link', 'textStyle', 'highlight', 'bold', 'italic', 'strike',
  'underline', 'kbd', 'superscript', 'subscript', 'code'];

function delimiters(mark, text) {
  const attrs = mark.attrs || {};
  switch (mark.type.name) {
    case 'link': return ['[', '](' + destination(attrs.href, attrs.title) + ')'];
    case 'textStyle': {
      const color = normalizeColor(attrs.color);
      return color ? ['<span style="color: ' + attr(color) + '">', '</span>'] : ['', ''];
    }
    case 'bold': return /^\s|\s$/.test(text) ? ['<strong>', '</strong>'] : ['**', '**'];
    case 'italic': return /^\s|\s$/.test(text) ? ['<em>', '</em>'] : ['*', '*'];
    case 'strike': return ['~~', '~~'];
    case 'underline': return ['<u>', '</u>'];
    case 'kbd': return ['<kbd>', '</kbd>'];
    case 'highlight': return ['==', '=='];
    case 'superscript': return /\s/.test(text) ? ['<sup>', '</sup>'] : ['^', '^'];
    case 'subscript': return /\s/.test(text) ? ['<sub>', '</sub>'] : ['~', '~'];
    case 'code': {
      const fence = backticks(text, 1);
      const pad = /^\x60|\x60$/.test(text) || (/^ .* $/.test(text) && /\S/.test(text)) ? ' ' : '';
      return [fence + pad, pad + fence];
    }
    default: return ['', ''];
  }
}

function sameMark(a, b) {
  if (a === b) return true;
  if (!a || !b || a.type.name !== b.type.name) return false;
  if (a.type.name === 'textStyle') return normalizeColor(a.attrs.color) === normalizeColor(b.attrs.color);
  return a.eq ? a.eq(b) : JSON.stringify(a.attrs) === JSON.stringify(b.attrs);
}

function serializeInline(node, inTable = false) {
  const children = [];
  node.forEach(child => children.push(child));
  const parts = [];
  const stack = [];
  const closeTo = depth => {
    while (stack.length > depth) parts.push(stack.pop().close);
  };
  let lineStart = true;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const marks = [...(child.marks || [])].filter(m => ORDER.includes(m.type.name));
    let keep = 0;
    while (keep < stack.length) {
      const pos = marks.findIndex(mark => sameMark(mark, stack[keep].mark));
      if (pos === -1) break;
      marks.splice(pos, 1);
      keep++;
    }
    closeTo(keep);
    // If two marks begin together, put the longer run on the outside. Code
    // delimiters always go innermost so they cannot swallow another mark.
    const opening = marks.map(mark => {
      let end = i + 1;
      let text = child.text || '';
      while (end < children.length && children[end].marks?.some(m => sameMark(mark, m))) {
        text += children[end++].text || '';
      }
      return { mark, end, text };
    });
    opening.sort((a, b) => {
      const x = a.mark.type.name, y = b.mark.type.name;
      if (x === 'code' || y === 'code') return (x === 'code') - (y === 'code');
      return b.end - a.end || ORDER.indexOf(x) - ORDER.indexOf(y);
    });
    for (const { mark, text } of opening) {
      const [open, close] = delimiters(mark, text);
      parts.push(open);
      stack.push({ mark, close });
    }
    if (child.isText) {
      const code = stack.some(s => s.mark.type.name === 'code');
      parts.push(code ? child.text : escapeText(child.text, lineStart && !stack.length));
    } else if (child.type.name === 'hardBreak') {
      parts.push(inTable ? '<br>' : child.attrs?.soft ? '\n' : '  \n');
    } else if (child.type.name === 'inlineMath') {
      const { latex = '', spaced } = child.attrs;
      parts.push(spaced ? '$ ' + latex + ' $' : '$' + latex + '$');
    } else if (child.type.name === 'image') {
      parts.push(serializeImageNode(child));
    } else if (child.childCount) {
      parts.push(serializeInline(child, inTable));
    }
    lineStart = child.type.name === 'hardBreak';
  }
  closeTo(0);
  return parts.join('');
}

function escapeTableCell(text) {
  return text.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

function serializeTable(tableNode) {
  const rows = [];
  const alignments = [];

  tableNode.forEach((rowNode, _off, rowIndex) => {
    const cells = [];
    rowNode.forEach((cellNode, _cOff, colIndex) => {
      const cellParts = [];
      cellNode.forEach((block) => {
        if (block.type.name === 'blockMath') {
          cellParts.push(`$$${(block.attrs?.latex || '').trim()}$$`);
        } else if (block.type.name === 'codeBlock') {
          const codeText = (block.textContent || '').replace(/\r?\n/g, ' ');
          const fence = backticks(codeText, 1);
          const pad = codeText.startsWith('`') || codeText.endsWith('`') ? ' ' : '';
          cellParts.push(`${fence}${pad}${codeText}${pad}${fence}`);
        } else if (block.type.name === 'rawHtmlBlock') {
          cellParts.push((block.attrs?.raw || '').replace(/\r?\n/g, '<br>'));
        } else if (block.type.name === 'bulletList' || block.type.name === 'orderedList' || block.type.name === 'taskList') {
          const items = [];
          block.forEach((li) => items.push(li.textContent.trim()));
          cellParts.push(items.filter(Boolean).join('<br>'));
        } else {
          cellParts.push(serializeInline(block, true));
        }
      });
      cells.push(escapeTableCell(cellParts.join('<br>').trim()));
      if (rowIndex === 0 || !alignments[colIndex]) {
        alignments[colIndex] = cellNode.attrs?.textAlign || null;
      }
    });
    rows.push(cells);
  });

  if (rows.length === 0) return '';
  const colCount = rows.reduce((n, row) => Math.max(n, row.length), 1);

  const normalizeRow = (r) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push('');
    return `| ${padded.join(' | ')} |`;
  };

  const sepCells = Array.from({ length: colCount }, (_, i) => {
    const align = alignments[i];
    if (align === 'center') return ':---:';
    if (align === 'right') return '---:';
    if (align === 'left') return ':---';
    return '---';
  });

  return [
    normalizeRow(rows[0]),
    `| ${sepCells.join(' | ')} |`,
    ...rows.slice(1).map(normalizeRow)
  ].join('\n');
}

function serializeListItem(itemNode, marker) {
  const blocks = [];
  itemNode.forEach((child) => {
    blocks.push(serializeBlock(child));
  });
  if (blocks.length === 0) return `${marker}`;
  const indent = ' '.repeat(itemNode.type.name === 'taskItem' ? 2 : marker.length);
  const loose = blocks.length > 1 && blocks.at(-1) === '';
  if (loose) blocks.pop();
  return marker + blocks.join('\n\n').split('\n')
    .map((line, i) => i && line ? indent + line : line).join('\n') + (loose ? '\n' : '');
}

function serializeBlock(node) {
  switch (node.type.name) {
    case 'paragraph':
      return serializeInline(node);

    case 'heading': {
      const level = Math.min(Math.max(node.attrs?.level || 1, 1), 6);
      return `${'#'.repeat(level)} ${serializeInline(node)}`;
    }

    case 'rawHtmlBlock':
      return node.attrs.raw ?? '';

    case 'tocBlock':
      return '[TOC]';

    case 'blockquote': {
      const inner = [];
      node.forEach((child) => inner.push(serializeBlock(child)));
      return inner
        .join('\n\n')
        .split('\n')
        .map((line) => (line.length ? `> ${line}` : '>'))
        .join('\n');
    }

    case 'codeBlock':
    case 'mermaidBlock': {
      const diagram = node.type.name === 'mermaidBlock';
      const info = diagram ? 'mermaid' : (node.attrs?.info || node.attrs?.language || '');
      const code = diagram ? node.attrs.code || '' : node.textContent || '';
      const fence = backticks(code, 3);
      return fence + info + '\n' + (code ? code + '\n' : '') + fence;
    }

    case 'blockMath':
      return '$$\n' + (node.attrs?.latex || '') + '\n$$';

    case 'horizontalRule':
      return '---';

    case 'bulletList': {
      const items = [];
      node.forEach((li) => items.push(serializeListItem(li, '- ')));
      return items.join('\n');
    }

    case 'orderedList': {
      const start = node.attrs?.start ?? 1;
      const items = [];
      node.forEach((li, _off, idx) => items.push(serializeListItem(li, `${start + idx}. `)));
      return items.join('\n');
    }

    case 'taskList': {
      const items = [];
      node.forEach((li) => {
        const mark = li.attrs?.checked ? '- [x] ' : '- [ ] ';
        items.push(serializeListItem(li, mark));
      });
      return items.join('\n');
    }

    case 'table':
      return serializeTable(node);

    case 'image':
      return serializeImageNode(node);

    default:
      return serializeInline(node);
  }
}

export function docToMarkdown(doc, frontmatter = null, eol = '\n') {
  const blocks = [];
  let previous = null;
  doc.forEach(child => {
    const type = child.type.name;
    // A mixed Markdown list is represented by alternating list types in PM.
    const mixed = (previous === 'taskList' && type === 'bulletList') ||
      (previous === 'bulletList' && type === 'taskList');
    if (previous) blocks.push(mixed ? '\n' : '\n\n');
    blocks.push(serializeBlock(child));
    previous = type;
  });
  let body = blocks.join('');
  if (body && !body.endsWith('\n')) {
    body += '\n';
  }
  const prefix = frontmatter && body && !frontmatter.endsWith('\n') ? frontmatter + '\n' : frontmatter || '';
  return (prefix + body).replace(/\r?\n/g, eol === '\r\n' ? '\r\n' : '\n');
}
