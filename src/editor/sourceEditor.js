import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching } from '@codemirror/language';
import { highlightSelectionMatches } from '@codemirror/search';

export function createSourceEditor({ element, initialDoc = '', onChange }) {
  let suppressChange = false;

  const theme = EditorView.theme({
    '&': {
      height: '100%',
      fontSize: 'calc(var(--editor-font-size, 16px) - 2px)',
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, "Microsoft YaHei", monospace',
      backgroundColor: 'transparent',
      color: 'var(--text-color)'
    },
    '.cm-scroller': {
      overflow: 'auto',
      lineHeight: '1.7',
      padding: '24px 36px 80px 16px'
    },
    '.cm-content': {
      caretColor: 'var(--accent-color)'
    },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      borderRight: '1px solid var(--border-color)',
      color: 'var(--muted-color)',
      paddingRight: '8px'
    },
    '.cm-activeLine': {
      backgroundColor: 'var(--active-line-bg)'
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'transparent',
      color: 'var(--text-color)'
    },
    '&.cm-focused': {
      outline: 'none'
    }
  });

  const buildExtensions = () => [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    history(),
    bracketMatching(),
    highlightSelectionMatches(),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage, codeLanguages: languages }),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
    theme,
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !suppressChange) {
        onChange?.();
      }
    })
  ];

  const view = new EditorView({
    state: EditorState.create({
      doc: initialDoc,
      extensions: buildExtensions()
    }),
    parent: element
  });

  return {
    view,
    getValue() {
      return view.state.doc.toString();
    },
    setValue(text) {
      suppressChange = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text }
      });
      suppressChange = false;
    },
    // Fresh EditorState with clean Undo history when loading a new file (fixes D04!)
    resetDocument(text) {
      suppressChange = true;
      view.setState(
        EditorState.create({
          doc: text,
          extensions: buildExtensions()
        })
      );
      suppressChange = false;
    },
    undo() {
      undo(view);
      view.focus();
    },
    redo() {
      redo(view);
      view.focus();
    },
    focus() {
      view.focus();
    },
    applyColorTag(colorHex) {
      const sel = view.state.selection.main;
      const selected = view.state.sliceDoc(sel.from, sel.to);
      // Replace existing outer color span instead of nesting spans (fixes F20)
      const existingMatch = selected.match(/^<span\s+style=["']color:\s*[^"']+["']>([\s\S]*)<\/span>$/i);
      const body = existingMatch ? existingMatch[1] : (selected || '文字');
      const wrapped = `<span style="color: ${colorHex}">${body}</span>`;
      const openLen = `<span style="color: ${colorHex}">`.length;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: wrapped },
        selection: selected
          ? { anchor: sel.from, head: sel.from + wrapped.length }
          : { anchor: sel.from + openLen, head: sel.from + openLen + body.length }
      });
      view.focus();
    },
    clearColorTag() {
      const sel = view.state.selection.main;
      const selected = view.state.sliceDoc(sel.from, sel.to);
      const cleaned = selected.replace(/<span\s+style=["']color:\s*[^"']+["']>([\s\S]*?)<\/span>/gi, '$1');
      if (cleaned !== selected) {
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: cleaned },
          selection: { anchor: sel.from, head: sel.from + cleaned.length }
        });
      }
      view.focus();
    },
    destroy() {
      view.destroy();
    }
  };
}
