// Pure Unicode Branch Tree parser, formatter, and live-editing engine (├── / └── / │   )
// Zero DOM dependencies so it can be unit-tested directly in Node.

const CONN_MID = '├── ';
const CONN_END = '└── ';
const ANC_BAR = '│   ';
const ANC_EMPTY = '    ';

function parseConnectorLine(raw) {
  const m = raw.match(/^([│| \t]*)([├└](?:──|─|--|-) ?)(.*)$/);
  if (!m) return null;
  const ancStr = m[1];
  const connStr = m[2];
  const text = m[3];
  let ancDepth = 0;
  let i = 0;
  while (i < ancStr.length) {
    const ch = ancStr[i];
    if (ch === '│' || ch === '|') {
      ancDepth++;
      i++;
      let sp = 0;
      while (i < ancStr.length && ancStr[i] === ' ' && sp < 3) {
        i++;
        sp++;
      }
    } else if (ch === '\t') {
      ancDepth++;
      i++;
    } else if (ch === ' ') {
      let sp = 0;
      while (i < ancStr.length && ancStr[i] === ' ' && sp < 4) {
        i++;
        sp++;
      }
      if (sp >= 2) ancDepth++;
    } else {
      i++;
    }
  }
  return {
    kind: 'node',
    depth: ancDepth + 1,
    text,
    prefixLen: ancStr.length + connStr.length,
    hadConnector: true,
    raw
  };
}

function measureLeadingIndent(raw) {
  let prefixLen = 0;
  let visualWidth = 0;
  while (prefixLen < raw.length) {
    const ch = raw[prefixLen];
    if (ch === ' ') {
      visualWidth += 1;
      prefixLen++;
    } else if (ch === '\t') {
      visualWidth += 2;
      prefixLen++;
    } else {
      break;
    }
  }
  return { prefixLen, visualWidth, text: raw.slice(prefixLen) };
}

function isTopLevelComment(raw) {
  return /^(?:\/\/|#(?:\s|$))/.test(raw);
}

/**
 * Parse multi-line text into normalized entries (blank, comment, or tree node with depth >= 0).
 * Supports raw indented lines (2-space, 4-space, tabs), already-formatted box-drawing trees, and mixed edits.
 */
function normalizeSectionDepths(entries, start, end) {
  // Stack of { orig, norm } preserves sibling relationships even when a parent line is deleted or outdented
  const stack = [];
  for (let k = start; k < end; k++) {
    const orig = Math.max(0, entries[k].depth);
    while (stack.length > 0 && stack[stack.length - 1].orig >= orig) {
      stack.pop();
    }
    const norm = stack.length === 0 ? 0 : stack[stack.length - 1].norm + 1;
    entries[k].depth = norm;
    stack.push({ orig, norm });
  }
}

export function parseTreeEntries(text) {
  const rawLines = String(text ?? '').split('\n');
  const entries = rawLines.map((raw) => {
    const conn = parseConnectorLine(raw);
    if (conn) return conn;
    if (raw.trim() === '') {
      return { kind: 'blank', depth: 0, text: '', prefixLen: raw.length, hadConnector: false, raw };
    }
    if (isTopLevelComment(raw)) {
      return { kind: 'comment', depth: 0, text: raw, prefixLen: 0, hadConnector: false, raw };
    }
    const { prefixLen, visualWidth, text: body } = measureLeadingIndent(raw);
    return {
      kind: 'node',
      depth: 0,
      rawIndent: visualWidth,
      text: body,
      prefixLen,
      hadConnector: false,
      raw
    };
  });

  // Resolve depths section-by-section (blank lines and top-level comments split independent trees)
  let i = 0;
  while (i < entries.length) {
    if (entries[i].kind !== 'node') {
      i++;
      continue;
    }
    let j = i;
    let sectionHasConnectors = false;
    while (j < entries.length && entries[j].kind === 'node') {
      if (entries[j].hadConnector) sectionHasConnectors = true;
      j++;
    }

    if (sectionHasConnectors) {
      // Mixed or already-formatted tree: connector lines keep exact depth; plain indented lines infer depth
      let unit = 2;
      const plainIndents = [];
      for (let k = i; k < j; k++) {
        if (!entries[k].hadConnector && entries[k].rawIndent > 0) {
          plainIndents.push(entries[k].rawIndent);
        }
      }
      if (plainIndents.length > 0 && plainIndents.every((w) => w % 4 === 0)) {
        unit = 4;
      }
      for (let k = i; k < j; k++) {
        const e = entries[k];
        if (!e.hadConnector) {
          e.depth = e.rawIndent === 0 ? 0 : Math.max(1, Math.round(e.rawIndent / unit));
        }
      }
      normalizeSectionDepths(entries, i, j);
    } else {
      // Pure indented outline: resolve relative depths cleanly via indent stack (supports 2-space, 4-space, tabs)
      const stack = [0];
      for (let k = i; k < j; k++) {
        const e = entries[k];
        const w = e.rawIndent || 0;
        if (k === i && w > 0) {
          stack[0] = w;
          e.depth = 0;
        } else if (w > stack[stack.length - 1]) {
          stack.push(w);
          e.depth = stack.length - 1;
        } else {
          while (stack.length > 1 && stack[stack.length - 1] > w) {
            stack.pop();
          }
          e.depth = stack.length - 1;
        }
      }
      normalizeSectionDepths(entries, i, j);
    }

    i = j;
  }

  return entries;
}

/**
 * Render parsed entries into crisp Unicode branch lines (`├── `, `└── `, `│   `, `    `).
 * Returns { lines: string[], prefixes: string[] }.
 */
export function renderTreeEntries(entries) {
  const lines = new Array(entries.length);
  const prefixes = new Array(entries.length);

  let i = 0;
  while (i < entries.length) {
    if (entries[i].kind !== 'node') {
      lines[i] = entries[i].kind === 'blank' ? '' : entries[i].text;
      prefixes[i] = '';
      i++;
      continue;
    }

    let j = i;
    while (j < entries.length && entries[j].kind === 'node') j++;

    // Normalize depths inside section via (orig, norm) ancestor stack so siblings never get reparented under first sibling
    normalizeSectionDepths(entries, i, j);

    const hasFutureSiblingAt = (idx, targetDepth) => {
      for (let n = idx + 1; n < j; n++) {
        if (entries[n].depth < targetDepth) return false;
        if (entries[n].depth === targetDepth) return true;
      }
      return false;
    };

    for (let k = i; k < j; k++) {
      const e = entries[k];
      if (e.depth <= 0) {
        prefixes[k] = '';
        lines[k] = e.text;
      } else {
        let prefix = '';
        for (let d = 1; d < e.depth; d++) {
          prefix += hasFutureSiblingAt(k, d) ? ANC_BAR : ANC_EMPTY;
        }
        prefix += hasFutureSiblingAt(k, e.depth) ? CONN_MID : CONN_END;
        prefixes[k] = prefix;
        lines[k] = prefix + e.text;
      }
    }

    i = j;
  }

  return { lines, prefixes };
}

function getLineStarts(lines) {
  const starts = new Array(lines.length);
  let off = 0;
  for (let i = 0; i < lines.length; i++) {
    starts[i] = off;
    off += lines[i].length + 1;
  }
  return starts;
}

function offsetToLineCol(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  let idx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return { line: idx, col: Math.max(0, offset - lineStarts[idx]) };
}

function mapPositionAfterRender(entries, oldLineStarts, newLines, newPrefixes, oldOffset) {
  const { line, col } = offsetToLineCol(oldLineStarts, oldOffset);
  const clampedLine = Math.max(0, Math.min(line, entries.length - 1));
  const oldPrefixLen = entries[clampedLine]?.prefixLen || 0;
  const colInText = Math.max(0, col - oldPrefixLen);
  const newLineStarts = getLineStarts(newLines);
  const newPrefixLen = (newPrefixes[clampedLine] || '').length;
  const maxCol = newLines[clampedLine].length;
  return newLineStarts[clampedLine] + Math.min(maxCol, newPrefixLen + colInText);
}

/**
 * Format indented text (or re-format an edited tree) into a standard Unicode branch tree,
 * preserving cursor / selection offsets accurately.
 */
export function formatBranchTreeText(text, selFrom = 0, selTo = selFrom) {
  const rawLines = String(text ?? '').split('\n');
  const oldStarts = getLineStarts(rawLines);
  const startLC = offsetToLineCol(oldStarts, selFrom);
  const endLC = offsetToLineCol(oldStarts, selTo);
  const entries = parseTreeEntries(text);
  const { lines, prefixes } = renderTreeEntries(entries);
  const nextText = lines.join('\n');
  const from = mapPositionAfterRender(entries, oldStarts, lines, prefixes, selFrom);
  let to;
  if (selTo === selFrom) {
    to = from;
  } else if (endLC.col === 0 && endLC.line > startLC.line) {
    const newStarts = getLineStarts(lines);
    to = newStarts[Math.min(endLC.line, newStarts.length - 1)];
  } else {
    to = mapPositionAfterRender(entries, oldStarts, lines, prefixes, selTo);
  }
  return { text: nextText, from, to };
}

/**
 * Convert a formatted branch tree back into clean 2-space indented plain text.
 */
export function unformatBranchTreeText(text, selFrom = 0, selTo = selFrom) {
  const rawLines = String(text ?? '').split('\n');
  const oldStarts = getLineStarts(rawLines);
  const entries = parseTreeEntries(text);
  const lines = entries.map((e) => {
    if (e.kind === 'blank') return '';
    if (e.kind === 'comment') return e.text;
    return '  '.repeat(Math.max(0, e.depth)) + e.text;
  });
  const prefixes = entries.map((e) => (e.kind === 'node' ? '  '.repeat(Math.max(0, e.depth)) : ''));
  const nextText = lines.join('\n');
  const from = mapPositionAfterRender(entries, oldStarts, lines, prefixes, selFrom);
  const to = selTo === selFrom ? from : mapPositionAfterRender(entries, oldStarts, lines, prefixes, selTo);
  return { text: nextText, from, to };
}

/**
 * Live `tree` mode Tab / Shift+Tab: adjust depth of selected line(s) and re-render all connectors.
 */
export function treeIndentSelection(text, selFrom, selTo, outdent = false) {
  const rawLines = String(text ?? '').split('\n');
  const oldStarts = getLineStarts(rawLines);
  const entries = parseTreeEntries(text);
  const startLC = offsetToLineCol(oldStarts, selFrom);
  const endLC = offsetToLineCol(oldStarts, selTo);
  // If selection ends cleanly at col 0 of a subsequent line, don't include that untouched line
  const endLine = selTo > selFrom && endLC.col === 0 ? Math.max(startLC.line, endLC.line - 1) : endLC.line;

  for (let i = startLC.line; i <= endLine; i++) {
    const e = entries[i];
    if (!e || e.kind === 'comment') continue;
    if (e.kind === 'blank') {
      // Tab on a blank line right after a tree node turns it into a ready branch under the previous node
      if (!outdent && i > 0 && entries[i - 1].kind === 'node') {
        e.kind = 'node';
        e.depth = entries[i - 1].depth === 0 ? 1 : entries[i - 1].depth + 1;
        e.text = '';
      }
      continue;
    }
    if (outdent) {
      e.depth = Math.max(0, e.depth - 1);
    } else {
      const prevNode = i > 0 && entries[i - 1].kind === 'node' ? entries[i - 1] : null;
      const maxDepth = prevNode ? prevNode.depth + 1 : 0;
      e.depth = Math.min(maxDepth, e.depth + 1);
    }
  }

  const { lines, prefixes } = renderTreeEntries(entries);
  const nextText = lines.join('\n');
  const from = mapPositionAfterRender(entries, oldStarts, lines, prefixes, selFrom);
  let to;
  if (selTo === selFrom) {
    to = from;
  } else if (endLC.col === 0 && endLC.line > startLC.line) {
    // Keep trailing line-start selection boundary at col 0 so repeated Tab/Shift-Tab never pulls in the next line
    const newStarts = getLineStarts(lines);
    to = newStarts[Math.min(endLC.line, newStarts.length - 1)];
  } else {
    to = mapPositionAfterRender(entries, oldStarts, lines, prefixes, selTo);
  }
  return { text: nextText, from, to };
}

/**
 * Live `tree` mode Enter:
 * - On root node (depth 0, non-empty, cursor at end): inserts child branch at depth 1 (`└── `)
 * - On non-empty branch (depth >= 1): splits text and inserts sibling branch at same depth
 * - On empty branch (depth > 1): outdents 1 level; on empty branch (depth === 1): exits branch to blank line
 * - On blank/comment line: returns null (lets normal newline run)
 */
export function treeHandleEnter(text, selFrom, selTo) {
  if (selFrom !== selTo) return null;
  const rawLines = String(text ?? '').split('\n');
  const oldStarts = getLineStarts(rawLines);
  const entries = parseTreeEntries(text);
  const { line, col } = offsetToLineCol(oldStarts, selFrom);
  const cur = entries[line];
  if (!cur || cur.kind !== 'node') return null;

  const colInText = Math.max(0, col - cur.prefixLen);

  // Empty branch line -> step out one level (or clear to blank line if depth === 1)
  if (cur.depth >= 1 && cur.text.trim() === '') {
    if (cur.depth > 1) {
      cur.depth -= 1;
    } else {
      cur.kind = 'blank';
      cur.depth = 0;
      cur.text = '';
    }
    const { lines, prefixes } = renderTreeEntries(entries);
    const newStarts = getLineStarts(lines);
    const pos = newStarts[line] + prefixes[line].length;
    return { text: lines.join('\n'), from: pos, to: pos };
  }

  const beforeText = cur.text.slice(0, colInText);
  const afterText = cur.text.slice(colInText);
  cur.text = beforeText;

  // Pressing Enter at the end of a root node OR a parent that already has deeper children inserts a child at cur.depth + 1
  const nextEntry = entries[line + 1];
  const hasChildrenBelow = nextEntry && nextEntry.kind === 'node' && nextEntry.depth > cur.depth;
  const newDepth =
    afterText === '' && beforeText.trim() !== '' && (cur.depth === 0 || hasChildrenBelow)
      ? cur.depth + 1
      : cur.depth;
  const inserted = {
    kind: 'node',
    depth: newDepth,
    text: afterText,
    prefixLen: 0,
    hadConnector: newDepth >= 1,
    raw: ''
  };
  entries.splice(line + 1, 0, inserted);

  const { lines, prefixes } = renderTreeEntries(entries);
  const newStarts = getLineStarts(lines);
  const pos = newStarts[line + 1] + prefixes[line + 1].length;
  return { text: lines.join('\n'), from: pos, to: pos };
}

/**
 * Live `tree` mode Backspace:
 * When cursor sits right after (or inside) a branch prefix (`├── ` / `└── `),
 * outdents cleanly (or clears empty branch prefix) instead of mangling box-drawing characters.
 */
export function treeHandleBackspace(text, selFrom, selTo) {
  if (selFrom !== selTo) return null;
  const rawLines = String(text ?? '').split('\n');
  const oldStarts = getLineStarts(rawLines);
  const entries = parseTreeEntries(text);
  const { line, col } = offsetToLineCol(oldStarts, selFrom);
  const cur = entries[line];
  if (!cur || cur.kind !== 'node' || cur.depth < 1) return null;
  if (col === 0 || col > cur.prefixLen) return null;

  if (cur.text === '' && cur.depth === 1) {
    cur.kind = 'blank';
    cur.depth = 0;
  } else {
    cur.depth = Math.max(0, cur.depth - 1);
  }

  const { lines, prefixes } = renderTreeEntries(entries);
  const newStarts = getLineStarts(lines);
  const pos = newStarts[line] + prefixes[line].length;
  return { text: lines.join('\n'), from: pos, to: pos };
}

/**
 * Convert a TipTap/ProseMirror bulletList / orderedList / taskList node into a formatted Unicode branch tree string.
 */
export function listNodeToBranchTree(listNode) {
  const entries = [];
  const walkList = (node, depth) => {
    node.forEach((item) => {
      let itemText = '';
      item.forEach((child) => {
        if (child.type.name === 'bulletList' || child.type.name === 'orderedList' || child.type.name === 'taskList') {
          if (itemText) {
            entries.push({ kind: 'node', depth, text: itemText, prefixLen: 0, hadConnector: false, raw: '' });
            itemText = '';
          }
          walkList(child, depth + 1);
        } else {
          const t = child.textContent.replace(/\s*\n\s*/g, ' ').trim();
          if (t) itemText = itemText ? `${itemText} ${t}` : t;
        }
      });
      if (itemText) {
        entries.push({ kind: 'node', depth, text: itemText, prefixLen: 0, hadConnector: false, raw: '' });
      }
    });
  };
  walkList(listNode, 0);
  return renderTreeEntries(entries).lines.join('\n');
}
