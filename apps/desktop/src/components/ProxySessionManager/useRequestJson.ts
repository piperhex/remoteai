import { useLayoutEffect, useRef } from "react";
import { Compartment, EditorSelection, type StateEffect } from "@codemirror/state";
import { Decoration, EditorView, keymap, MatchDecorator, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { foldKeymap, foldedRanges, unfoldEffect } from "@codemirror/language";
import { json } from "@codemirror/lang-json";
import { createJsonPreview, jsonPreviewHighlighting } from "../../../../../shared/file-preview/jsonPreviewEditor";
import { useJsonFolding } from "../../../../../shared/file-preview/useJsonFolding";
import { editorFolding } from "../../../../../shared/project-browser/editorFolding";
import { editorPhrases } from "../../../../../shared/project-browser/editorSetup";
import { displayText } from "../../../../../shared/localization/messages";
import type { RequestMatches } from "./requestDocument";
import styles from "./conversation.module.less";

const otherHit = Decoration.mark({ tagName: "mark", class: styles.searchMatch });
const currentHit = Decoration.mark({
  tagName: "mark", class: styles.searchMatch, attributes: { "aria-current": "true" },
});

function highlight(matches: RequestMatches, offset?: number) {
  if (!matches.count) return [];
  if (!matches.pattern) {
    const marks = Array.from(matches.positions(0, matches.count), from =>
      (from === offset ? currentHit : otherHit).range(from, from + matches.query.length));
    return EditorView.decorations.of(Decoration.set(marks));
  }
  const marker = new MatchDecorator({
    regexp: new RegExp(matches.pattern),
    maxLength: Math.max(1_000, matches.query.length),
    decoration: (_match, _view, pos) => pos === offset ? currentHit : otherHit,
  });
  return ViewPlugin.define(view => ({
    decorations: marker.createDeco(view),
    update(update: ViewUpdate) {
      this.decorations = marker.updateDeco(update, this.decorations);
    },
  }), { decorations: plugin => plugin.decorations });
}

function reveal(editor: EditorView, range: { from: number; to: number }) {
  const effects: StateEffect<unknown>[] = [];
  foldedRanges(editor.state).between(range.from, range.to, (from, to) => {
    if (range.from < to && range.to > from) effects.push(unfoldEffect.of({ from, to }));
  });
  const match = EditorSelection.range(range.from, range.to);
  effects.push(EditorView.scrollIntoView(match, { y: "center" }));
  return effects;
}

export interface BodySearch {
  matches: RequestMatches;
  index: number;
  revision: number;
}

/** The read-only file preview already knows how to parse incrementally and
 * fold large documents. Change search decorations without replacing the view. */
export function useRequestJson(text: string | null, label: string, search: BodySearch) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>();
  const marks = useRef(new Compartment());
  const folding = useJsonFolding({ view, text: text ?? "", plain: text == null, label });
  useLayoutEffect(() => {
    if (!host.current || text == null) return;
    const editor = createJsonPreview({
      parent: host.current, text, label,
      extensions: [
        json(), jsonPreviewHighlighting, editorFolding(displayText), editorPhrases(displayText),
        keymap.of(foldKeymap), EditorView.lineWrapping, marks.current.of([]),
      ],
    });
    view.current = editor;
    return () => { editor.destroy(); view.current = undefined; };
  }, [text, label]);

  const { matches, index, revision } = search;
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const from = matches.offset(index);
    const effects: StateEffect<unknown>[] = [marks.current.reconfigure(highlight(matches, from))];
    if (from != null) effects.push(...reveal(editor, { from, to: from + matches.query.length }));
    editor.dispatch({ effects });
  }, [matches, index, revision, text, label]);
  return { host, ...folding };
}
