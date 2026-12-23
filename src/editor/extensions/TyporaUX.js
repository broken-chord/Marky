import { Extension, InputRule } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const typoraUXKey = new PluginKey('typoraUXDecorations');

const MARK_SYNTAX = {
  code: { open: '`', close: '`' },
  bold: { open: '**', close: '**' },
  italic: { open: '*', close: '*' },
  strike: { open: '~~', close: '~~' },
  highlight: { open: '==', close: '==' },
  superscript: { open: '^', close: '^' },
  subscript: { open: '~', close: '~' },
  underline: { open: '<u>', close: '</u>' },
  kbd: { open: '<kbd>', close: '</kbd>' }
};

function createSyntaxWidget(text, side, extraClass = '') {
  return () => {
    const span = document.createElement('span');
    span.className = `md-syntax-marker md-syntax-${side}${extraClass ? ` ${extraClass}` : ''}`;
    span.textContent = text;
    span.contentEditable = 'false';
    return span;
  };
}

// Compare exact mark equality (m.eq(targetMark)) so adjacent links with different hrefs never merge (fixes F16)
function findContiguousMarkRange($pos, targetMark) {
  const parent = $pos.parent;
  const parentStart = $pos.start();
  const offset = $pos.parentOffset;

  let curPos = 0;
  let rangeStart = null;
  let rangeEnd = null;
  let activeSpanStart = null;

  parent.forEach((child) => {
    const childStart = curPos;
    const childEnd = curPos + child.nodeSize;
    const hasMark = child.isText && child.marks.some((m) => m.eq(targetMark));

    if (hasMark) {
      if (activeSpanStart === null) activeSpanStart = childStart;
      if (offset >= childStart && offset <= childEnd) {
        rangeStart = activeSpanStart;
        rangeEnd = childEnd;
      } else if (rangeStart !== null && rangeEnd === childStart) {
        rangeEnd = childEnd;
      }
    } else {
      activeSpanStart = null;
    }

    curPos = childEnd;
  });

  if (rangeStart === null || rangeEnd === null) return null;
  return { from: parentStart + rangeStart, to: parentStart + rangeEnd };
}

function buildDecorations(state) {
  const { selection, doc } = state;
  const decorations = [];
  const { $from, empty } = selection;

  // 1. Active Heading Level Indicator (H1..H6) on left margin (CSS hides when editor unfocused or printing)
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name === 'heading') {
      const pos = $from.before(d);
      const level = node.attrs.level || 1;
      decorations.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class: 'is-active-heading',
          'data-heading-label': `H${level}`
        })
      );
      break;
    }
  }

  // 2. Reveal inline Markdown syntax markers when cursor is inside formatted text
  if (empty && $from.parent.isTextblock && $from.parent.type.name !== 'codeBlock') {
    const marksAtCursor = new Map();
    const beforeMarks = $from.nodeBefore?.isText ? $from.nodeBefore.marks : [];
    const afterMarks = $from.nodeAfter?.isText ? $from.nodeAfter.marks : [];

    const explicitStored = state.storedMarks;
    for (const m of [...beforeMarks, ...afterMarks]) {
      if (explicitStored && !explicitStored.some((sm) => sm.type === m.type) && !afterMarks.some((am) => am.type === m.type)) {
        continue;
      }
      if (!marksAtCursor.has(m.type.name)) {
        marksAtCursor.set(m.type.name, m);
      }
    }

    const activeStored = (state.storedMarks || []).filter(
      (m) => MARK_SYNTAX[m.type.name] && !marksAtCursor.has(m.type.name)
    );
    if (activeStored.length > 0) {
      const openText = activeStored.map((m) => MARK_SYNTAX[m.type.name].open).join('');
      const closeText = [...activeStored].reverse().map((m) => MARK_SYNTAX[m.type.name].close).join('');
      const namesKey = activeStored.map((m) => m.type.name).join('-');
      const isCode = activeStored.some((m) => m.type.name === 'code');
      const isHighlight = activeStored.some((m) => m.type.name === 'highlight');
      // Avoid side:0 widgets so ProseMirror's native markCursor and Windows IME caret never collide
      const emptyExtra = isCode
        ? 'md-syntax-empty md-syntax-empty-code'
        : isHighlight
          ? 'md-syntax-empty md-syntax-empty-highlight'
          : 'md-syntax-empty';
      decorations.push(
        Decoration.widget($from.pos, createSyntaxWidget(openText, 'open', emptyExtra), {
          side: -1,
          key: `empty-${namesKey}-open-${$from.pos}`
        }),
        Decoration.widget($from.pos, createSyntaxWidget(closeText, 'close', emptyExtra), {
          side: 1,
          key: `empty-${namesKey}-close-${$from.pos}`
        })
      );
    }

    for (const [name, mark] of marksAtCursor.entries()) {
      if (name === 'link') {
        const span = findContiguousMarkRange($from, mark);
        if (span) {
          const href = mark.attrs?.href || '';
          decorations.push(
            Decoration.widget(span.from, createSyntaxWidget('[', 'open'), { side: -1, key: `open-link-${span.from}` }),
            // Key closing widget by stable span.from + href so typing inside the link never destroys DOM mid-IME, while Ctrl+K URL edits update immediately
            Decoration.widget(span.to, createSyntaxWidget(`](${href})`, 'close'), { side: 1, key: `close-link-${span.from}-${href}` })
          );
        }
        continue;
      }

      const syntax = MARK_SYNTAX[name];
      if (!syntax) continue;
      const span = findContiguousMarkRange($from, mark);
      if (!span) continue;

      let openDelim = syntax.open;
      let closeDelim = syntax.close;
      let keySuffix = '';
      if (name === 'code') {
        // Use CommonMark minimal backtick fence when inline code contains literal backticks
        const spanText = doc.textBetween(span.from, span.to, '', '');
        let maxRun = 0;
        let run = 0;
        for (let i = 0; i < spanText.length; i++) {
          if (spanText[i] === '`') {
            run++;
            if (run > maxRun) maxRun = run;
          } else {
            run = 0;
          }
        }
        if (maxRun > 0) {
          const ticks = '`'.repeat(maxRun + 1);
          const needsPad = spanText.startsWith('`') || spanText.endsWith('`');
          openDelim = needsPad ? `${ticks} ` : ticks;
          closeDelim = needsPad ? ` ${ticks}` : ticks;
          keySuffix = `-${ticks.length}-${needsPad ? 'p' : 'n'}`;
        }
      }

      decorations.push(
        Decoration.widget(span.from, createSyntaxWidget(openDelim, 'open'), { side: -1, key: `open-${name}-${span.from}${keySuffix}` }),
        Decoration.widget(span.to, createSyntaxWidget(closeDelim, 'close'), { side: 1, key: `close-${name}-${span.from}${keySuffix}` })
      );
    }
  }

  return DecorationSet.create(doc, decorations);
}

/**
 * CJK-friendly inline mark InputRule that PRESERVES preexisting marks (like text color!)
 * instead of replacing them with a single-mark text node (fixes F13).
 * openLen / closeLen specify delimiter lengths (closeLen is minus 1 because closing char hasn't been inserted yet).
 */
function makeCjkMarkRule({ find, markName, openLen, closeLen, getAttributes }) {
  return new InputRule({
    find,
    handler: ({ state, range, match }) => {
      const markType = state.schema.marks[markName];
      if (!markType) return null;
      const prefix = match[1] || '';
      const inner = match[2];
      if (!inner) return null;

      const matchStart = range.from + prefix.length;
      const innerStart = matchStart + openLen;
      const innerEnd = innerStart + inner.length;
      const matchEnd = range.to;

      // Never trigger inline formatting rules inside inline code spans
      const codeType = state.schema.marks.code;
      if (codeType && state.doc.rangeHasMark(matchStart, matchEnd, codeType)) return null;

      const attrs = typeof getAttributes === 'function' ? getAttributes(match) : undefined;
      const mark = markType.create(attrs);
      const { tr } = state;

      // Delete any trailing delimiter chars already in doc (e.g. first * of **),
      // delete opening delimiter, and addMark to the existing inner slice so existing marks survive!
      if (innerEnd < matchEnd) {
        tr.delete(innerEnd, matchEnd);
      }
      tr.addMark(innerStart, innerEnd, mark);
      tr.delete(matchStart, innerStart);
      tr.removeStoredMark(markType);
    }
  });
}

// Parse Typora pipe-table header line like "| col1 | col2 |", respecting escaped \|
function parsePipeTableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.endsWith('\\|')) return null;
  if (trimmed.length < 3) return null;
  const inner = trimmed.slice(1, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\' && inner[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (inner[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += inner[i];
    }
  }
  cells.push(cur.trim());
  if (cells.length < 1) return null;
  if (cells.every((c) => /^:?-+:?$/.test(c))) return null;
  return cells;
}

// Helper: inspect whether cursor is at the start of a blank visual line inside a paragraph
// (either an empty/whitespace-only paragraph, or immediately after a Shift+Enter hardBreak with only optional whitespace on that line)
function getBlankLineStartContext($from) {
  const parent = $from.parent;
  if (parent.type.name !== 'paragraph') return null;
  const parentStart = $from.start();
  const curOffset = $from.parentOffset;

  let off = 0;
  let hasContentAfterOnLine = false;
  let passedNextHardBreak = false;
  let nextHardBreak = null;
  let hasNonTextInWholePara = false;
  let lastHardBreakBefore = null;
  let nonWhitespaceSinceBreak = false;

  parent.forEach((child) => {
    const cStart = off;
    const cEnd = off + child.nodeSize;
    if (!child.isText) hasNonTextInWholePara = true;

    if (cEnd <= curOffset) {
      if (child.type.name === 'hardBreak') {
        lastHardBreakBefore = { start: parentStart + cStart, end: parentStart + cEnd };
        nonWhitespaceSinceBreak = false;
      } else if (child.isText) {
        if (child.text.trim().length > 0) nonWhitespaceSinceBreak = true;
      } else {
        nonWhitespaceSinceBreak = true;
      }
    } else if (cStart < curOffset && child.isText) {
      const beforeSlice = child.text.slice(0, curOffset - cStart);
      const afterSlice = child.text.slice(curOffset - cStart);
      if (beforeSlice.trim().length > 0) nonWhitespaceSinceBreak = true;
      if (afterSlice.trim().length > 0) hasContentAfterOnLine = true;
    } else if (cStart >= curOffset && !passedNextHardBreak) {
      if (child.type.name === 'hardBreak') {
        passedNextHardBreak = true;
        nextHardBreak = { start: parentStart + cStart, end: parentStart + cEnd };
      } else if (child.isText) {
        if (child.text.trim().length > 0) hasContentAfterOnLine = true;
      } else {
        hasContentAfterOnLine = true;
      }
    }
    off = cEnd;
  });

  if (hasContentAfterOnLine) return null;

  // Subcase A: whole paragraph is empty or whitespace-only (no images/formulas/hardBreaks)
  if (!hasNonTextInWholePara && parent.textContent.trim() === '') {
    return { kind: 'emptyParagraph', contentStart: parentStart, contentEnd: $from.end() };
  }

  // Subcase B: right after a Shift+Enter hardBreak (only optional whitespace on this visual line; preserves any following lines!)
  if (lastHardBreakBefore && !nonWhitespaceSinceBreak) {
    return {
      kind: 'afterHardBreak',
      breakStart: lastHardBreakBefore.start,
      lineEnd: nextHardBreak ? nextHardBreak.start : $from.end(),
      hasTrailingBreak: !!nextHardBreak,
      trailingBreakSize: nextHardBreak ? nextHardBreak.end - nextHardBreak.start : 0
    };
  }

  return null;
}

function isInTableNode($pos) {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === 'table') return true;
  }
  return false;
}

export function createTyporaUXExtension({ onApplyColor, onClearColor }) {
  return Extension.create({
    name: 'typoraUX',
    priority: 1000,

    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: typoraUXKey,
          state: {
            init(_, state) {
              return { composing: false, decorations: buildDecorations(state) };
            },
            apply(tr, prev, _oldState, newState) {
              const meta = tr.getMeta(typoraUXKey);
              const composing = meta && typeof meta.composing === 'boolean' ? meta.composing : prev.composing;
              if (composing) {
                // Defer decoration rebuild during Chinese IME composition so ProseMirror never disturbs candidate input
                return {
                  composing: true,
                  decorations: tr.docChanged ? prev.decorations.map(tr.mapping, tr.doc) : prev.decorations
                };
              }
              // Also recompute on storedMarksSet or compositionend so markers stay in sync immediately
              if (!tr.docChanged && !tr.selectionSet && !tr.storedMarksSet && !(meta && meta.composing === false)) {
                return prev;
              }
              return { composing: false, decorations: buildDecorations(newState) };
            }
          },
          props: {
            decorations(state) {
              return this.getState(state)?.decorations || DecorationSet.empty;
            },
            handleDOMEvents: {
              compositionstart(view) {
                if (!typoraUXKey.getState(view.state)?.composing) {
                  view.dispatch(view.state.tr.setMeta(typoraUXKey, { composing: true }));
                }
                return false;
              },
              compositionend(view) {
                queueMicrotask(() => {
                  if (!view.isDestroyed && typoraUXKey.getState(view.state)?.composing) {
                    view.dispatch(view.state.tr.setMeta(typoraUXKey, { composing: false }));
                  }
                });
                return false;
              },
              blur(view) {
                if (!view.isDestroyed && typoraUXKey.getState(view.state)?.composing) {
                  view.dispatch(view.state.tr.setMeta(typoraUXKey, { composing: false }));
                }
                return false;
              }
            },
            // Ultra-responsive, conflict-free handler for backtick (`) AND symmetric inline syntax pairs (====, ****, ~~~~, ^^)
            handleTextInput(view, from, to, text) {
              if (view.composing) return false;
              const { state } = view;
              const $from = state.doc.resolve(from);
              if ($from.parent.type.name === 'codeBlock') return false;

              const codeMarkType = state.schema.marks.code;
              const inInlineCode = !!codeMarkType && (
                state.storedMarks
                  ? state.storedMarks.some((m) => m.type === codeMarkType)
                  : !!$from.nodeBefore?.isText && $from.nodeBefore.marks.some((m) => m.type === codeMarkType)
              );

              // Symmetric empty-pair & bilateral wrap triggers for == (highlight), ** (bold), ~~ (strike), ^ (superscript)
              if (!inInlineCode && from === to && (text === '=' || text === '*' || text === '~' || text === '^')) {
                const pairConfig = {
                  '=': { markName: 'highlight', delim: '==', emptyBefore: '===', delimLen: 2 },
                  '*': { markName: 'bold', delim: '**', emptyBefore: '***', delimLen: 2 },
                  '~': { markName: 'strike', delim: '~~', emptyBefore: '~~~', delimLen: 2 },
                  '^': { markName: 'superscript', delim: '^', emptyBefore: '^', delimLen: 1 }
                }[text];
                const markType = state.schema.marks[pairConfig.markName];
                if (markType) {
                  const parentStart = $from.start();
                  const parentEnd = $from.end();
                  const textBefore = state.doc.textBetween(parentStart, from, '\n', '\ufffc');
                  const textAfter = state.doc.textBetween(from, parentEnd, '\n', '\ufffc');

                  const storedHas = !!state.storedMarks?.some((m) => m.type === markType);
                  const beforeMark = $from.nodeBefore?.isText
                    ? $from.nodeBefore.marks.find((m) => m.type === markType)
                    : null;
                  const afterHas = !!$from.nodeAfter?.isText && $from.nodeAfter.marks.some((m) => m.type === markType);
                  const inMark = state.storedMarks ? storedHas : !!beforeMark;

                  // 1. Exiting an active mark by typing its closing delimiter (e.g. inside ==text| typing ==)
                  if (inMark && !afterHas) {
                    if (pairConfig.delimLen === 1) {
                      const tr = state.tr.removeStoredMark(markType);
                      view.dispatch(tr);
                      return true;
                    }
                    if (beforeMark && textBefore.endsWith(text) && !textBefore.endsWith('\\' + text)) {
                      const tr = state.tr.delete(from - 1, from);
                      tr.removeStoredMark(markType);
                      view.dispatch(tr);
                      return true;
                    }
                  }

                  // 2. Empty-pair instant mode: ==== / **** / ~~~~ / ^^ activates live mark mode immediately!
                  // Guard: don't intercept ~~~ at start of an empty paragraph (tilde code fence)
                  const isTildeFenceStart = text === '~' && textBefore === '~~~';
                  const escapedEmpty = textBefore.endsWith('\\' + pairConfig.emptyBefore);
                  const longerRun = textBefore.endsWith(pairConfig.emptyBefore + text);
                  if (
                    !inMark &&
                    !isTildeFenceStart &&
                    !escapedEmpty &&
                    !longerRun &&
                    textBefore.endsWith(pairConfig.emptyBefore)
                  ) {
                    const tr = state.tr.delete(from - pairConfig.emptyBefore.length, from);
                    tr.addStoredMark(markType.create());
                    view.dispatch(tr);
                    return true;
                  }

                  // 3. Bilateral left-side wrap: user typed closing == (or ** / ~~ / ^) after text,
                  // then moved cursor to the front of text and typed opening == -> wrap immediately!
                  const completesOpen =
                    pairConfig.delimLen === 1
                      ? !textBefore.endsWith('\\') && !textBefore.endsWith(text)
                      : textBefore.endsWith(text) &&
                        !textBefore.endsWith(text + text) &&
                        !textBefore.endsWith('\\' + text);
                  if (!inMark && completesOpen && textAfter.length > pairConfig.delimLen) {
                    const closeIdx = textAfter.indexOf(pairConfig.delim);
                    if (closeIdx > 0) {
                      const innerSlice = textAfter.slice(0, closeIdx);
                      const validInner =
                        !innerSlice.includes('\n') &&
                        !innerSlice.includes('\ufffc') &&
                        !innerSlice.includes(text) &&
                        !/^\s|\s$/.test(innerSlice) &&
                        (text !== '^' || !/\s/.test(innerSlice));
                      if (validInner) {
                        const openCharsInDoc = pairConfig.delimLen - 1;
                        const innerStart = from;
                        const innerEnd = from + closeIdx;
                        const tr = state.tr;
                        tr.delete(innerEnd, innerEnd + pairConfig.delimLen);
                        tr.addMark(innerStart, innerEnd, markType.create());
                        if (openCharsInDoc > 0) {
                          tr.delete(from - openCharsInDoc, from);
                        }
                        const finalPos = innerEnd - openCharsInDoc;
                        tr.setSelection(TextSelection.create(tr.doc, finalPos));
                        tr.removeStoredMark(markType);
                        view.dispatch(tr);
                        return true;
                      }
                    }
                  }
                }
              }

              if (text !== '`') return false;
              if (!codeMarkType) return false;

              // Case 1: Non-empty selection -> wrap selected text in inline code
              if (from !== to) {
                const tr = state.tr.addMark(from, to, codeMarkType.create());
                tr.setSelection(TextSelection.create(tr.doc, to));
                tr.removeStoredMark(codeMarkType);
                view.dispatch(tr);
                return true;
              }

              const storedHasCode = !!state.storedMarks?.some((m) => m.type === codeMarkType);
              const beforeCodeMark = $from.nodeBefore?.isText
                ? $from.nodeBefore.marks.find((m) => m.type === codeMarkType)
                : null;
              const afterHasCode = !!$from.nodeAfter?.isText && $from.nodeAfter.marks.some((m) => m.type === codeMarkType);

              // Case 2: Empty inline code mode (user typed ``) + 3rd `
              if (storedHasCode && !beforeCodeMark && !afterHasCode) {
                const blankLine = !isInTableNode($from) ? getBlankLineStartContext($from) : null;
                if (blankLine?.kind === 'emptyParagraph') {
                  // On an empty or whitespace-only paragraph: promote `` + ` into ``` for code block fence!
                  const tr = state.tr.removeStoredMark(codeMarkType);
                  tr.replaceWith(blankLine.contentStart, blankLine.contentEnd, state.schema.text('```'));
                  tr.setSelection(TextSelection.create(tr.doc, blankLine.contentStart + 3));
                  view.dispatch(tr);
                  return true;
                }
                if (blankLine?.kind === 'afterHardBreak') {
                  // Right after Shift+Enter (<br>): split into its own paragraph starting with ``` (preserving any subsequent <br> lines)
                  const tr = state.tr.removeStoredMark(codeMarkType);
                  tr.delete(blankLine.breakStart, blankLine.lineEnd);
                  tr.split(blankLine.breakStart);
                  const newParaContentPos = blankLine.breakStart + 2;
                  if (blankLine.hasTrailingBreak) {
                    tr.delete(newParaContentPos, newParaContentPos + blankLine.trailingBreakSize);
                    tr.split(newParaContentPos);
                  }
                  tr.insert(newParaContentPos, state.schema.text('```'));
                  tr.setSelection(TextSelection.create(tr.doc, newParaContentPos + 3));
                  view.dispatch(tr);
                  return true;
                }
                // Mid-sentence (e.g. `示例：` + `` + `): insert a literal backtick INSIDE the inline code span
                // so users can start inline code content with a literal backtick!
                // (Exiting empty inline code without typing uses Backspace / ArrowLeft / ArrowRight.)
                const tr = state.tr.insert(from, state.schema.text('`', state.storedMarks));
                tr.setStoredMarks(state.storedMarks);
                view.dispatch(tr);
                return true;
              }

              // Case 3: Inside an existing inline code span
              const inCode = state.storedMarks
                ? storedHasCode
                : !!beforeCodeMark;
              if (inCode && beforeCodeMark) {
                if (!afterHasCode) {
                  // At closing edge of inline code span -> exit cleanly
                  const span = findContiguousMarkRange($from, beforeCodeMark);
                  const exitPos = span ? span.to : from;
                  const tr = state.tr.setSelection(TextSelection.create(state.doc, exitPos));
                  tr.removeStoredMark(codeMarkType);
                  view.dispatch(tr);
                  return true;
                }
                // Strictly in the middle of an inline code span -> insert literal backtick inside code
                const activeMarks = state.storedMarks || $from.nodeBefore.marks;
                const tr = state.tr.insert(from, state.schema.text('`', activeMarks));
                view.dispatch(tr);
                return true;
              }

              const parentStart = $from.start();
              const textBeforeCursor = state.doc.textBetween(parentStart, from, '\n', '\ufffc');

              if (textBeforeCursor === '``') {
                return false;
              }

              // Case 5: Single ` immediately before cursor -> 2nd ` activates instant inline code mode
              if (textBeforeCursor.endsWith('`') && !textBeforeCursor.endsWith('\\`') && !textBeforeCursor.endsWith('``')) {
                const tr = state.tr.delete(from - 1, from);
                tr.addStoredMark(codeMarkType.create());
                view.dispatch(tr);
                return true;
              }

              // Case 6: Standard `content` completion — reset scan across inline atoms (fixes F14)
              let openBacktickDocPos = -1;
              const curOffset = $from.parentOffset;
              const parent = $from.parent;
              let childOff = 0;

              parent.forEach((child) => {
                const cStart = childOff;
                const cEnd = childOff + child.nodeSize;
                if (cStart < curOffset) {
                  if (!child.isText || child.marks.some((m) => m.type === codeMarkType)) {
                    // Do not scan across inline atoms (formulas/images) or existing code spans
                    openBacktickDocPos = -1;
                  } else {
                    const sliceEnd = Math.min(child.text.length, curOffset - cStart);
                    const sub = child.text.slice(0, sliceEnd);
                    for (let i = sub.length - 1; i >= 0; i--) {
                      if (sub[i] === '`') {
                        const paraIdx = cStart + i;
                        const prevCh = paraIdx > 0 ? textBeforeCursor[paraIdx - 1] || '' : '';
                        const nextCh = paraIdx + 1 < textBeforeCursor.length ? textBeforeCursor[paraIdx + 1] || '' : '';
                        if (prevCh !== '\\' && prevCh !== '`' && nextCh !== '`') {
                          openBacktickDocPos = parentStart + paraIdx;
                          break;
                        }
                      }
                    }
                  }
                }
                childOff = cEnd;
              });

              if (openBacktickDocPos >= parentStart && openBacktickDocPos < from - 1) {
                const innerText = state.doc.textBetween(openBacktickDocPos + 1, from, '', '\ufffc');
                if (innerText.length > 0 && !innerText.includes('\n') && !innerText.includes('\ufffc')) {
                  const tr = state.tr;
                  tr.addMark(openBacktickDocPos + 1, from, codeMarkType.create());
                  tr.delete(openBacktickDocPos, openBacktickDocPos + 1);
                  const newEnd = from - 1;
                  tr.setSelection(TextSelection.create(tr.doc, newEnd));
                  tr.removeStoredMark(codeMarkType);
                  view.dispatch(tr);
                  return true;
                }
              }

              return false;
            }
          }
        })
      ];
    },

    addInputRules() {
      return [
        // ***bold+italic***
        new InputRule({
          find: /(^|[^*\\])\*\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*\*$/,
          handler: ({ state, range, match }) => {
            const boldType = state.schema.marks.bold;
            const italicType = state.schema.marks.italic;
            if (!boldType || !italicType) return null;
            const prefix = match[1] || '';
            const inner = match[2];
            if (!inner) return null;
            const matchStart = range.from + prefix.length;
            const codeType = state.schema.marks.code;
            if (codeType && state.doc.rangeHasMark(matchStart, range.to, codeType)) return null;
            const innerStart = matchStart + 3;
            const innerEnd = innerStart + inner.length;
            const { tr } = state;
            if (innerEnd < range.to) tr.delete(innerEnd, range.to);
            tr.addMark(innerStart, innerEnd, boldType.create());
            tr.addMark(innerStart, innerEnd, italicType.create());
            tr.delete(matchStart, innerStart);
            tr.removeStoredMark(boldType);
            tr.removeStoredMark(italicType);
          }
        }),
        // **bold** (forbids leading/trailing whitespace inside delimiters)
        makeCjkMarkRule({
          find: /(^|[^*\\])\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*$/,
          markName: 'bold',
          openLen: 2,
          closeLen: 2
        }),
        // __bold__ (guarded against snake_case identifiers)
        makeCjkMarkRule({
          find: /(^|[^A-Za-z0-9_\\])__([^\s_\n](?:[^_\n]*?[^\s_\n])?)__$/,
          markName: 'bold',
          openLen: 2,
          closeLen: 2
        }),
        // *italic* (not ** and guarded against 2*3*4 arithmetic)
        makeCjkMarkRule({
          find: /(^|[^A-Za-z0-9*\\])\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*$/,
          markName: 'italic',
          openLen: 1,
          closeLen: 1
        }),
        // _italic_ (guarded against snake_case identifiers)
        makeCjkMarkRule({
          find: /(^|[^A-Za-z0-9_\\])_([^\s_\n](?:[^_\n]*?[^\s_\n])?)_$/,
          markName: 'italic',
          openLen: 1,
          closeLen: 1
        }),
        // ~~strikethrough~~
        makeCjkMarkRule({
          find: /(^|[^~\\])~~([^\s~\n](?:[^~\n]*?[^\s~\n])?)~~$/,
          markName: 'strike',
          openLen: 2,
          closeLen: 2
        }),
        // ==highlight== (forbids spaces around inner text so `a == b == c` is never corrupted)
        makeCjkMarkRule({
          find: /(^|[^=\\])==([^\s=\n](?:[^=\n]*?[^\s=\n])?)==$/,
          markName: 'highlight',
          openLen: 2,
          closeLen: 2
        }),
        // ^superscript^
        makeCjkMarkRule({
          find: /(^|[^^\\])\^([^\s^\n]+?)\^$/,
          markName: 'superscript',
          openLen: 1,
          closeLen: 1
        }),
        // ~subscript~ (not ~~)
        makeCjkMarkRule({
          find: /(^|[^~\\])~([^\s~\n]+?)~$/,
          markName: 'subscript',
          openLen: 1,
          closeLen: 1
        }),
        // <u>underline</u> (works both at start of line and mid-sentence)
        makeCjkMarkRule({
          find: /()<u>([^<\n]+?)<\/u>$/i,
          markName: 'underline',
          openLen: 3,
          closeLen: 4
        }),
        // <u></u> empty underline mode
        new InputRule({
          find: /<u><\/u>$/i,
          handler: ({ state, range }) => {
            const underlineType = state.schema.marks.underline;
            if (!underlineType) return null;
            const codeType = state.schema.marks.code;
            if (codeType && state.doc.rangeHasMark(range.from, range.to, codeType)) return null;
            state.tr.delete(range.from, range.to).addStoredMark(underlineType.create());
          }
        }),
        // <kbd>key</kbd> (works both at start of line and mid-sentence)
        makeCjkMarkRule({
          find: /()<kbd>([^<\n]+?)<\/kbd>$/i,
          markName: 'kbd',
          openLen: 5,
          closeLen: 6
        }),
        // <kbd></kbd> empty kbd mode
        new InputRule({
          find: /<kbd><\/kbd>$/i,
          handler: ({ state, range }) => {
            const kbdType = state.schema.marks.kbd;
            if (!kbdType) return null;
            const codeType = state.schema.marks.code;
            if (codeType && state.doc.rangeHasMark(range.from, range.to, codeType)) return null;
            state.tr.delete(range.from, range.to).addStoredMark(kbdType.create());
          }
        }),
        // <span style="color: #...">text</span>
        new InputRule({
          find: /<span\s+style=["']\s*color\s*:\s*([^;"'\n]+?)\s*;?\s*["']\s*>([^<\n]+?)<\/span>$/i,
          handler: ({ state, range, match }) => {
            const textStyleType = state.schema.marks.textStyle;
            if (!textStyleType) return null;
            const color = match[1].trim();
            if (!/^(?:#[0-9a-f]{3,8}|[a-z]{3,20}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%]+\))$/i.test(color)) return null;
            const inner = match[2];
            const openTagLen = match[0].indexOf('>') + 1;
            const innerStart = range.from + openTagLen;
            const innerEnd = innerStart + inner.length;
            const { tr } = state;
            if (innerEnd < range.to) tr.delete(innerEnd, range.to);
            tr.addMark(innerStart, innerEnd, textStyleType.create({ color }));
            tr.delete(range.from, innerStart);
            tr.removeStoredMark(textStyleType);
          }
        }),
        // <font color="...">text</font>
        new InputRule({
          find: /<font\s+color=["']?([^"'\s>\n]+)["']?\s*>([^<\n]+?)<\/font>$/i,
          handler: ({ state, range, match }) => {
            const textStyleType = state.schema.marks.textStyle;
            if (!textStyleType) return null;
            const color = match[1].trim();
            if (!/^(?:#[0-9a-f]{3,8}|[a-z]{3,20}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%]+\))$/i.test(color)) return null;
            const inner = match[2];
            const openTagLen = match[0].indexOf('>') + 1;
            const innerStart = range.from + openTagLen;
            const innerEnd = innerStart + inner.length;
            const { tr } = state;
            if (innerEnd < range.to) tr.delete(innerEnd, range.to);
            tr.addMark(innerStart, innerEnd, textStyleType.create({ color }));
            tr.delete(range.from, innerStart);
            tr.removeStoredMark(textStyleType);
          }
        }),
        // [text](url) -> Link (preserves preexisting marks inside link text, blocks unsafe protocols)
        new InputRule({
          find: /(^|[^!\\])\[([^\]\n]+)\]\(([^)\s\n]+)\)$/,
          handler: ({ state, range, match }) => {
            const linkType = state.schema.marks.link;
            if (!linkType) return null;
            const prefix = match[1] || '';
            const text = match[2];
            const href = match[3];
            const cleanedHref = href.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
            if (/^(?:javascript|vbscript):|^data:text\/html/i.test(cleanedHref)) return null;
            const matchStart = range.from + prefix.length;
            const codeType = state.schema.marks.code;
            if (codeType && state.doc.rangeHasMark(matchStart, range.to, codeType)) return null;
            const textStart = matchStart + 1;
            const textEnd = textStart + text.length;
            const { tr } = state;
            if (textEnd < range.to) tr.delete(textEnd, range.to);
            tr.addMark(textStart, textEnd, linkType.create({ href }));
            tr.delete(matchStart, textStart);
            tr.removeStoredMark(linkType);
          }
        }),
        // ![alt](src) -> Image
        new InputRule({
          find: /!\[([^\]\n]*)\]\(([^)\s\n]+)\)$/,
          handler: ({ state, range, match }) => {
            const imageType = state.schema.nodes.image;
            if (!imageType) return null;
            const codeType = state.schema.marks.code;
            if (codeType && state.doc.rangeHasMark(range.from, range.to, codeType)) return null;
            state.tr.replaceWith(range.from, range.to, imageType.create({ alt: match[1] || '', src: match[2] }));
          }
        }),
        // [ ] / [x] inside a bulletList item (user typed `- ` -> bulletList, then `[ ] `) -> cleanly convert to taskList without nesting or losing trailing text!
        new InputRule({
          find: /^\[([ xX])\]\s$/,
          handler: ({ state, range, match }) => {
            const checked = match[1].toLowerCase() === 'x';
            const { taskList, taskItem, paragraph } = state.schema.nodes;
            if (!taskList || !taskItem) return null;
            const $from = state.doc.resolve(range.from);
            if ($from.parent.type.name !== 'paragraph') return null;

            const trailingOffset = Math.max(0, Math.min($from.parent.content.size, range.to - $from.start()));
            const preservedPara = paragraph.create(null, $from.parent.content.cut(trailingOffset));

            // Case A: First paragraph of a listItem inside a bulletList
            if (
              $from.depth >= 3 &&
              $from.index($from.depth - 1) === 0 &&
              $from.node($from.depth - 1).type.name === 'listItem' &&
              $from.node($from.depth - 2).type.name === 'bulletList'
            ) {
              const listItemNode = $from.node($from.depth - 1);
              const listDepth = $from.depth - 2;
              const listNode = $from.node(listDepth);
              const itemIndex = $from.index(listDepth);
              const extraBlocks = [];
              for (let i = 1; i < listItemNode.childCount; i++) {
                extraBlocks.push(listItemNode.child(i));
              }
              const taskNode = taskList.create(null, taskItem.create({ checked }, [preservedPara, ...extraBlocks]));
              const listStart = $from.before(listDepth);
              const listEnd = $from.after(listDepth);
              if (listNode.childCount === 1) {
                state.tr.replaceWith(listStart, listEnd, taskNode);
                state.tr.setSelection(TextSelection.near(state.tr.doc.resolve(listStart + 2), 1));
                return;
              }
              // Multi-item bulletList: split around this item so taskList is a sibling, not nested
              const beforeItems = [];
              const afterItems = [];
              listNode.forEach((child, _off, idx) => {
                if (idx < itemIndex) beforeItems.push(child);
                else if (idx > itemIndex) afterItems.push(child);
              });
              const replacement = [];
              let offsetToTask = 0;
              if (beforeItems.length > 0) {
                const bList = listNode.type.create(listNode.attrs, beforeItems);
                replacement.push(bList);
                offsetToTask = bList.nodeSize;
              }
              replacement.push(taskNode);
              if (afterItems.length > 0) {
                replacement.push(listNode.type.create(listNode.attrs, afterItems));
              }
              state.tr.replaceWith(listStart, listEnd, replacement);
              state.tr.setSelection(TextSelection.near(state.tr.doc.resolve(listStart + offsetToTask + 2), 1));
              return;
            }
            // Case B: Plain paragraph at doc root or inside blockquote starting with `[ ] `
            const parentContainer = $from.depth >= 2 ? $from.node($from.depth - 1).type.name : 'doc';
            if (parentContainer === 'doc' || parentContainer === 'blockquote') {
              const blockStart = $from.before($from.depth);
              const blockEnd = $from.after($from.depth);
              const node = taskList.create(null, taskItem.create({ checked }, preservedPara));
              state.tr.replaceWith(blockStart, blockEnd, node);
              state.tr.setSelection(TextSelection.near(state.tr.doc.resolve(blockStart + 2), 1));
              return;
            }
            return null;
          }
        }),
        // - [ ] / * [ ] / - [x] -> Task List (direct typing or paste, preserving any trailing text)
        new InputRule({
          find: /^\s*[-*+]\s+\[([ xX])\]\s$/,
          handler: ({ state, range, match }) => {
            const checked = match[1].toLowerCase() === 'x';
            const { taskList, taskItem, paragraph } = state.schema.nodes;
            if (!taskList || !taskItem) return null;
            const $from = state.doc.resolve(range.from);
            if ($from.parent.type.name !== 'paragraph') return null;
            const parentContainer = $from.depth >= 2 ? $from.node($from.depth - 1).type.name : 'doc';
            if (parentContainer !== 'doc' && parentContainer !== 'blockquote') return null;

            const trailingOffset = Math.max(0, Math.min($from.parent.content.size, range.to - $from.start()));
            const preservedPara = paragraph.create(null, $from.parent.content.cut(trailingOffset));
            const blockStart = $from.before($from.depth);
            const blockEnd = $from.after($from.depth);
            const node = taskList.create(null, taskItem.create({ checked }, preservedPara));
            state.tr.replaceWith(blockStart, blockEnd, node);
            const sel = TextSelection.near(state.tr.doc.resolve(blockStart + 2), 1);
            state.tr.setSelection(sel);
          }
        })
      ];
    },

    addKeyboardShortcuts() {
      const insertParagraphAfterBlock = (targetNodeName = null) => {
        const { state, view } = this.editor;
        const { $from } = state.selection;
        let depth = Math.min(1, $from.depth);
        if (targetNodeName) {
          for (let d = $from.depth; d > 0; d--) {
            if ($from.node(d).type.name === targetNodeName) {
              depth = d;
              break;
            }
          }
        }
        const afterPos = $from.after(depth);
        const p = state.schema.nodes.paragraph.create();
        const tr = state.tr.insert(afterPos, p);
        tr.setSelection(TextSelection.near(tr.doc.resolve(afterPos + 1), 1));
        view.dispatch(tr.scrollIntoView());
        return true;
      };

      return {
        // Exact Typora heading shortcuts: Ctrl+1..6 & Ctrl+0
        'Mod-1': () => this.editor.chain().focus().toggleHeading({ level: 1 }).run(),
        'Mod-2': () => this.editor.chain().focus().toggleHeading({ level: 2 }).run(),
        'Mod-3': () => this.editor.chain().focus().toggleHeading({ level: 3 }).run(),
        'Mod-4': () => this.editor.chain().focus().toggleHeading({ level: 4 }).run(),
        'Mod-5': () => this.editor.chain().focus().toggleHeading({ level: 5 }).run(),
        'Mod-6': () => this.editor.chain().focus().toggleHeading({ level: 6 }).run(),
        'Mod-0': () => this.editor.chain().focus().setParagraph().run(),

        // Native text color shortcuts inside editor only
        'Mod-Alt-1': () => { onApplyColor?.('#D32F2F'); return true; },
        'Mod-Alt-2': () => { onApplyColor?.('#1976D2'); return true; },
        'Mod-Alt-3': () => { onApplyColor?.('#2E7D32'); return true; },
        'Mod-Alt-4': () => { onApplyColor?.('#7B1FA2'); return true; },
        'Mod-Alt-0': () => { onClearColor?.(); return true; },

        // Typora detail: Ctrl+A inside a codeBlock selects ONLY that codeBlock first
        'Mod-a': () => {
          const { state, view } = this.editor;
          const { $from } = state.selection;
          if ($from.parent.type.name === 'codeBlock') {
            const start = $from.start($from.depth);
            const end = $from.end($from.depth);
            if (state.selection.from === start && state.selection.to === end) {
              return false;
            }
            view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, start, end)));
            return true;
          }
          return false;
        },

        // Tab / Shift+Tab in lists for Typora-style nested indent/outdent (never steal Tab from codeBlock!)
        Tab: () => {
          if (this.editor.state.selection.$from.parent.type.name === 'codeBlock') return false;
          if (this.editor.isActive('listItem')) {
            return this.editor.commands.sinkListItem('listItem');
          }
          if (this.editor.isActive('taskItem')) {
            return this.editor.commands.sinkListItem('taskItem');
          }
          return false;
        },
        'Shift-Tab': () => {
          if (this.editor.state.selection.$from.parent.type.name === 'codeBlock') return false;
          if (this.editor.isActive('listItem')) {
            return this.editor.commands.liftListItem('listItem');
          }
          if (this.editor.isActive('taskItem')) {
            return this.editor.commands.liftListItem('taskItem');
          }
          return false;
        },

        // Enter converts Typora block triggers: [TOC], $$, ```lang, | a | b | (only at end of paragraph, never inside table!)
        Enter: () => {
          const { state, view } = this.editor;
          const { $from, empty } = state.selection;
          if (!empty || $from.parent.type.name !== 'paragraph') return false;
          if ($from.parentOffset !== $from.parent.content.size) return false;
          if (this.editor.isActive('table')) return false;
          const hasNonTextChildren = (() => {
            let found = false;
            $from.parent.forEach((ch) => { if (!ch.isText) found = true; });
            return found;
          })();
          if (hasNonTextChildren) return false;

          const line = $from.parent.textContent.trim();
          const pos = $from.before($from.depth);
          const end = $from.after($from.depth);
          const parentContainer = $from.depth >= 2 ? $from.node($from.depth - 1).type.name : 'doc';
          const isFirstInListItem =
            (parentContainer === 'listItem' || parentContainer === 'taskItem') &&
            $from.index($from.depth - 1) === 0;

          const replaceWithBlock = (blockNode, focusInsideBlock = false) => {
            const p = state.schema.nodes.paragraph.create();
            if (isFirstInListItem) {
              // listItem/taskItem requires its first child to remain a paragraph (paragraph block*)
              const leadP = state.schema.nodes.paragraph.create();
              const tr = state.tr.replaceWith(pos, end, [leadP, blockNode, p]);
              const targetPos = focusInsideBlock
                ? pos + leadP.nodeSize + 1
                : pos + leadP.nodeSize + blockNode.nodeSize + 1;
              tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(targetPos, tr.doc.content.size)), 1));
              view.dispatch(tr.scrollIntoView());
              return true;
            }
            const tr = state.tr.replaceWith(pos, end, [blockNode, p]);
            const targetPos = focusInsideBlock ? pos + 1 : pos + blockNode.nodeSize + 1;
            tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(targetPos, tr.doc.content.size)), 1));
            view.dispatch(tr.scrollIntoView());
            return true;
          };

          if (/^\[toc\]$/i.test(line)) {
            return replaceWithBlock(state.schema.nodes.tocBlock.create(), false);
          }

          if (line === '$$') {
            const math = state.schema.nodes.blockMath.create({ latex: '' });
            const p = state.schema.nodes.paragraph.create();
            const nodes = isFirstInListItem ? [state.schema.nodes.paragraph.create(), math, p] : [math, p];
            const tr = state.tr.replaceWith(pos, end, nodes);
            view.dispatch(tr.scrollIntoView());
            return true;
          }

          const fenceMatch = line.match(/^(?:```|~~~)\s*([a-zA-Z0-9_+#.-]*)$/);
          if (fenceMatch) {
            const lang = (fenceMatch[1] || '').toLowerCase();
            if (lang === 'mermaid') {
              const mNode = state.schema.nodes.mermaidBlock.create({
                code: 'graph LR\n  A[开始] --> B[结束]'
              });
              const p = state.schema.nodes.paragraph.create();
              const nodes = isFirstInListItem ? [state.schema.nodes.paragraph.create(), mNode, p] : [mNode, p];
              const tr = state.tr.replaceWith(pos, end, nodes);
              view.dispatch(tr.scrollIntoView());
              return true;
            }
            const codeNode = state.schema.nodes.codeBlock.create({ language: lang || null });
            return replaceWithBlock(codeNode, true);
          }

          // Pipe-table header: only on plain-text paragraphs (non-text children already rejected above)
          const pipeCells = parsePipeTableCells(line);
          if (pipeCells && state.schema.nodes.table) {
            const { table, tableRow, tableHeader, tableCell, paragraph } = state.schema.nodes;
            const headerRow = tableRow.create(
              null,
              pipeCells.map((text) =>
                tableHeader.create(null, paragraph.create(null, text ? state.schema.text(text) : null))
              )
            );
            const bodyRow = tableRow.create(
              null,
              pipeCells.map(() => tableCell.create(null, paragraph.create()))
            );
            const tbl = table.create(null, [headerRow, bodyRow]);
            const p = paragraph.create();
            const tr = state.tr.replaceWith(pos, end, [tbl, p]);
            const firstBodyParaPos = pos + 1 + headerRow.nodeSize + 3;
            tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(firstBodyParaPos, tr.doc.content.size)), 1));
            view.dispatch(tr.scrollIntoView());
            return true;
          }

          return false;
        },

        // Typora table shortcuts: Ctrl+Enter inserts row below; Ctrl+Shift+Enter exits table;
        // Ctrl+Shift+Backspace deletes row; Ctrl+Enter in codeBlock/blockquote exits block (fixes F26 & F27)
        'Mod-Enter': () => {
          if (this.editor.isActive('table')) {
            return this.editor.chain().focus().addRowAfter().run();
          }
          if (this.editor.isActive('codeBlock')) {
            return insertParagraphAfterBlock('codeBlock');
          }
          if (this.editor.isActive('blockquote')) {
            return insertParagraphAfterBlock('blockquote');
          }
          return false;
        },
        'Mod-Shift-Enter': () => {
          if (this.editor.isActive('table')) {
            return insertParagraphAfterBlock('table');
          }
          if (this.editor.isActive('codeBlock')) {
            return insertParagraphAfterBlock('codeBlock');
          }
          return false;
        },
        'Mod-Shift-Backspace': () => {
          if (this.editor.isActive('table')) {
            return this.editor.chain().focus().deleteRow().run();
          }
          return false;
        },

        // Backspace / ArrowLeft cancels an empty active storedMark (e.g. after typing ==== or ``)
        Backspace: () => {
          const { state, view } = this.editor;
          const { $from, empty } = state.selection;
          if (!empty || !state.storedMarks?.length) return false;
          const beforeMarks = $from.nodeBefore?.isText ? $from.nodeBefore.marks : [];
          const emptyStored = state.storedMarks.filter(
            (m) => MARK_SYNTAX[m.type.name] && !beforeMarks.some((bm) => bm.type === m.type)
          );
          if (emptyStored.length > 0) {
            let tr = state.tr;
            for (const m of emptyStored) tr = tr.removeStoredMark(m.type);
            view.dispatch(tr);
            return true;
          }
          return false;
        },
        ArrowLeft: () => {
          const { state, view } = this.editor;
          const { $from, empty } = state.selection;
          if (!empty || !state.storedMarks?.length) return false;
          const beforeMarks = $from.nodeBefore?.isText ? $from.nodeBefore.marks : [];
          const emptyStored = state.storedMarks.filter(
            (m) => MARK_SYNTAX[m.type.name] && !beforeMarks.some((bm) => bm.type === m.type)
          );
          if (emptyStored.length > 0) {
            let tr = state.tr;
            for (const m of emptyStored) tr = tr.removeStoredMark(m.type);
            view.dispatch(tr);
            return true;
          }
          return false;
        },

        // ArrowRight at end of any syntax-revealed inline mark exits cleanly & hides syntax widgets
        ArrowRight: () => {
          const { state, view } = this.editor;
          const { $from, empty } = state.selection;
          if (!empty) return false;

          const exitableNames = [...Object.keys(MARK_SYNTAX), 'link'];
          const marksToExit = [];
          for (const name of exitableNames) {
            const markType = state.schema.marks[name];
            if (!markType) continue;
            const storedHas = !!state.storedMarks?.some((m) => m.type === markType);
            const beforeHas = !!$from.nodeBefore?.isText && $from.nodeBefore.marks.some((m) => m.type === markType);
            const afterHas = !!$from.nodeAfter?.isText && $from.nodeAfter.marks.some((m) => m.type === markType);
            if ((storedHas || (beforeHas && !afterHas)) && !afterHas) {
              if (!state.storedMarks || storedHas) {
                marksToExit.push(markType);
              }
            }
          }

          if (marksToExit.length > 0) {
            let tr = state.tr;
            for (const mt of marksToExit) {
              tr = tr.removeStoredMark(mt);
            }
            view.dispatch(tr);
            return true;
          }
          return false;
        },

        // ArrowDown on last line of codeBlock or last row of table at end of doc creates paragraph below
        ArrowDown: () => {
          const { state } = this.editor;
          const { $from, empty } = state.selection;
          if (!empty) return false;

          if ($from.parent.type.name === 'codeBlock') {
            const textAfter = $from.parent.textContent.slice($from.parentOffset);
            if (!textAfter.includes('\n')) {
              const blockAfter = $from.after($from.depth);
              if (blockAfter >= state.doc.content.size) {
                return insertParagraphAfterBlock('codeBlock');
              }
            }
          }

          if (this.editor.isActive('table')) {
            for (let d = $from.depth; d > 0; d--) {
              if ($from.node(d).type.name === 'table') {
                const tableNode = $from.node(d);
                const tableAfter = $from.after(d);
                if (tableAfter >= state.doc.content.size && $from.depth > d) {
                  const rowIndex = $from.index(d);
                  if (rowIndex === tableNode.childCount - 1) {
                    return insertParagraphAfterBlock('table');
                  }
                }
                break;
              }
            }
          }

          return false;
        }
      };
    }
  });
}
