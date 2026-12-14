"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useTheme } from "../concepts/shared";
import { CardEditor } from "./CardEditor";
import { EditorMessage, PlaybookHeader, playHref, useEditorKeys, usePlayEditor, usePlayback, type PlayView } from "./editor";
import { draftFits, liveSelection } from "@/lib/playbook-edit";
import { FieldEditor, useFieldWork } from "./FieldEditor";
import type { Selection } from "./PlayDiagram";

/*
 * P06-M03: the play editor (D-039; direction chosen by the owner 2026-12-12).
 * One play, two views of the same unsaved document: Field (the whiteboard, with the
 * timing lanes under it) and Card (the assignment table and the printable card).
 * Switching views keeps unsaved changes, the selection and undo history, and work not yet in
 * the play: a path being drawn and a note being written (#52).
 */

export function PlayEditorPage({ playId }: { playId: string }) {
  const [theme, setTheme] = useTheme();
  const router = useRouter();
  const ed = usePlayEditor(playId);
  useEditorKeys(ed);
  const pb = usePlayback(ed.doc);
  const [sel, setSel] = useState<Selection>({});
  const work = useFieldWork();
  // #52: after an undo, a delete or a reload, nothing chosen or being drawn refers to what is gone. A path
  // whose player is gone, or whose start moved, is cancelled for good (a player added later may reuse the id).
  if (ed.doc) {
    const live = liveSelection(ed.doc, sel);
    if (live !== sel) setSel(live);
    if (work.draft && !draftFits(ed.doc, work.draft)) work.setDraft(null);
  }
  const [view, setViewState] = useState<PlayView>("field");
  useEffect(() => {
    // Read after the first render: the server render has no URL query.
    const t = setTimeout(() => setViewState(new URLSearchParams(window.location.search).get("view") === "card" ? "card" : "field"), 0);
    return () => clearTimeout(t);
  }, []);
  const setView = (v: PlayView) => {
    setViewState(v);
    const u = new URL(window.location.href);
    if (v === "field") u.searchParams.delete("view");
    else u.searchParams.set("view", v);
    history.replaceState(null, "", u);
  };

  return (
    <div className="concept min-h-full flex flex-col flex-1 pb-6" data-theme={theme} data-testid="play-editor" data-view={view}>
      <div className="print-hide">
        <PlaybookHeader ed={ed} view={view} setView={setView} theme={theme} setTheme={setTheme} />
        <EditorMessage ed={ed} onCopy={(id) => router.push(playHref(id, view, theme))} />
      </div>
      {ed.loadError ? (
        <p className="p-6" role="alert">
          {ed.loadError}
        </p>
      ) : !ed.doc ? (
        <p className="p-6">Loading play…</p>
      ) : view === "card" ? (
        <CardEditor ed={ed} pb={pb} sel={sel} setSel={setSel} work={work} />
      ) : (
        <FieldEditor ed={ed} pb={pb} sel={sel} setSel={setSel} work={work} />
      )}
    </div>
  );
}
