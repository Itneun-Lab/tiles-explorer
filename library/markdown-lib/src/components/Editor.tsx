import { useEffect, useRef, forwardRef, useImperativeHandle } from "react";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { searchKeymap, search } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { indentOnInput, syntaxHighlighting, defaultHighlightStyle } from "@codemirror/language";

export interface EditorRef {
  insertWrap: (wrapper: string) => void;
  insertAtCursor: (text: string) => void;
  insertLinePrefix: (prefix: string) => void;
  focus: () => void;
}

interface Props {
  content: string;
  onChange: (value: string) => void;
  theme: "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";
  readOnly?: boolean;
}

/** Returns the CodeMirror extension(s) for a given theme prop. */
function themeExtensions(theme: Props["theme"]) {
  return theme !== "light" && theme !== "githublight" && theme !== "classic-light" && theme !== "vscode-light" ? [oneDark] : [];
}

const Editor = forwardRef<EditorRef, Props>(function Editor(
  { content, onChange, theme, readOnly = false },
  ref
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const internalUpdate = useRef(false);
  // Compartment ref is stable for the lifetime of the component instance.
  const themeCompartment = useRef(new Compartment());

  useImperativeHandle(ref, () => ({
    insertWrap(wrapper: string) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      view.dispatch({
        changes: { from, to, insert: `${wrapper}${selected}${wrapper}` },
        selection: { anchor: from + wrapper.length, head: to + wrapper.length },
      });
      view.focus();
    },
    insertAtCursor(text: string) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
      });
      view.focus();
    },
    insertLinePrefix(prefix: string) {
      const view = viewRef.current;
      if (!view) return;
      const { from } = view.state.selection.main;
      const line = view.state.doc.lineAt(from);
      view.dispatch({
        changes: { from: line.from, insert: prefix },
        selection: { anchor: from + prefix.length },
      });
      view.focus();
    },
    focus() {
      viewRef.current?.focus();
    },
  }));

  // Create the editor ONCE on mount (and on readOnly change — rare).
  // Theme changes are handled via the Compartment below.
  useEffect(() => {
    if (!hostRef.current) return;

    const compartment = themeCompartment.current;

    const extensions = [
      lineNumbers(),
      highlightActiveLine(),
      history(),
      closeBrackets(),
      indentOnInput(),
      search({ top: true }),
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      keymap.of([
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
        ...closeBracketsKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !internalUpdate.current) {
          onChangeRef.current(update.state.doc.toString());
        }
      }),
      EditorView.theme({
        "&": { height: "100%", fontSize: "14px" },
        ".cm-scroller": { fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace' },
      }),
      // Theme is wrapped in a Compartment so it can be swapped without
      // recreating the view.
      compartment.of(themeExtensions(theme)),
    ];

    if (readOnly) extensions.push(EditorState.readOnly.of(true));

    const state = EditorState.create({ doc: content, extensions });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    view.focus();

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // readOnly changes require a full rebuild (EditorState.readOnly is not
    // reconfigurable via a Compartment in the same way — keep this dep).
    // `theme` is intentionally omitted: handled by the effect below.
    // `content` is intentionally omitted: handled by the content effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  // Swap only the theme extension when the theme prop changes —
  // the editor instance, document, history, and cursor are all preserved.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure(themeExtensions(theme)),
    });
  }, [theme]);

  // Sync external content changes into the editor without disturbing history.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== content) {
      internalUpdate.current = true;
      view.dispatch({ changes: { from: 0, to: current.length, insert: content } });
      internalUpdate.current = false;
    }
  }, [content]);

  return <div ref={hostRef} className="mk-cm-host" />;
});

export default Editor;
