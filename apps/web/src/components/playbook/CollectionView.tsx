"use client";

import { CoachOnly } from "@/components/account/CoachOnly";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { FORMATIONS, PLAYBOOK_LIMITS, PLAY_LIMITS, newPlay, type CollectionResponse, type PlayCollection, type StoredPlay } from "@kinetics/playbook";
import { getJson } from "@/lib/api";
import { createPlay, deleteCollection, deletePlay, movePlay, reorderPlays, updateCollection } from "@/app/playbook/actions";
import { useTheme } from "../concepts/shared";
import { TeamHeader, selectStyle } from "../team/parts";
import { PLAY_VIEWS, btn, playHref } from "./editor";
import { PlayDiagram, cardView } from "./PlayDiagram";

/* P06-M03: one collection: its plays in order, new plays from a formation, links into the play editor. */

export function CollectionView({ collectionId }: { collectionId: string }) {
  const [theme, setTheme] = useTheme();
  const router = useRouter();
  const [data, setData] = useState<CollectionResponse | null>(null);
  const [all, setAll] = useState<PlayCollection[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [offense, setOffense] = useState("gun-2x2");
  const [defense, setDefense] = useState("");
  const [edit, setEdit] = useState<{ name: string; description: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [c, l] = await Promise.all([
        getJson<CollectionResponse>(`/v1/playbook/collections/${encodeURIComponent(collectionId)}`),
        getJson<{ collections: PlayCollection[] }>("/v1/playbook"),
      ]);
      setData(c);
      setAll(l.collections);
    } catch (e) {
      setError(`The collection could not be loaded (${String(e)}).`);
    }
  }, [collectionId]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const result = async (p: Promise<{ ok: boolean; error?: string }>) => {
    const r = await p;
    if (!r.ok) setError(r.error ?? "The change failed.");
    else setError(null);
    await load();
    return r.ok;
  };

  if (!data) return <div className="concept min-h-full flex-1 p-6" data-theme={theme}>{error ? <p role="alert">{error}</p> : <p>Loading collection…</p>}</div>;
  const plays = data.plays;
  const move = (i: number, d: number) => {
    const ids = plays.map((p) => p.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void result(reorderPlays(collectionId, ids));
  };

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="playbook-collection">
      <TeamHeader title={data.collection.name} sub="playbook collection" synthetic={false} theme={theme} setTheme={setTheme} />
      <div className="px-4 pb-6 flex flex-col gap-4">
        <nav className="text-sm flex gap-3" aria-label="Playbook">
          <Link href={`/playbook?theme=${theme}`} className="underline min-h-11 inline-flex items-center" data-tip="All collections">
            ← All collections
          </Link>
          <CoachOnly>
            <button type="button" className="min-h-11 px-3 rounded-full text-sm" style={btn()} onClick={() => setEdit({ name: data.collection.name, description: data.collection.description })} data-tip="Rename this collection or change its description" data-testid="collection-edit">
              Rename
            </button>
            <button type="button" className="min-h-11 px-3 rounded-full text-sm" style={btn()} onClick={() => setConfirm("collection")} data-tip="Delete this collection and all its plays (asks first)" data-testid="collection-delete">
              Delete collection
            </button>
          </CoachOnly>
        </nav>
        {data.collection.description && <p className="text-sm">{data.collection.description}</p>}
        {edit && (
          <form
            className="flex flex-wrap items-end gap-2 card p-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await result(updateCollection(collectionId, edit.name.trim(), edit.description))) setEdit(null);
            }}
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="label text-xs muted">Name</span>
              <input className="min-h-11 rounded-full px-3 text-sm" style={selectStyle} maxLength={PLAYBOOK_LIMITS.collectionNameChars} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} data-tip="Name of the collection" />
            </label>
            <label className="flex flex-col gap-1 text-sm flex-1 min-w-60">
              <span className="label text-xs muted">Description</span>
              <input className="min-h-11 rounded-full px-3 text-sm" style={selectStyle} maxLength={PLAYBOOK_LIMITS.descriptionChars} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} data-tip="What the collection is for" />
            </label>
            <button type="submit" className="min-h-11 px-4 rounded-full text-sm font-semibold" style={btn(true)} data-tip="Save the name and description">
              Save
            </button>
            <button type="button" className="min-h-11 px-3 rounded-full text-sm" style={btn()} onClick={() => setEdit(null)} data-tip="Cancel">
              Cancel
            </button>
          </form>
        )}
        {confirm === "collection" && (
          <div role="alertdialog" aria-label="Delete the collection?" className="card p-3 flex flex-wrap items-center gap-2">
            <span className="text-sm">
              Delete “{data.collection.name}” and its {plays.length} play{plays.length === 1 ? "" : "s"}? This cannot be undone.
            </span>
            <button
              type="button"
              className="min-h-11 px-4 rounded-full text-sm font-semibold"
              style={btn(true)}
              onClick={async () => {
                const r = await deleteCollection(collectionId);
                if (r.ok) router.push(`/playbook?theme=${theme}`);
                else setError(r.error);
              }}
              data-tip="Delete the collection and its plays"
              data-testid="confirm-delete"
            >
              Delete
            </button>
            <button type="button" className="min-h-11 px-3 rounded-full text-sm" style={btn()} onClick={() => setConfirm(null)} data-tip="Keep the collection">
              Keep
            </button>
          </div>
        )}
        <CoachOnly>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!name.trim()) return;
              const r = await createPlay(collectionId, newPlay(name.trim(), offense || null, defense || null));
              if (!r.ok) return setError(r.error);
              setName("");
              await load();
            }}
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="label text-xs muted">New play</span>
              <input className="min-h-11 rounded-full px-3 text-sm w-60" style={selectStyle} maxLength={PLAY_LIMITS.nameChars} placeholder="e.g. Doubles slant-flat" value={name} onChange={(e) => setName(e.target.value)} data-tip="Name of the new play (the call)" data-testid="play-name" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="label text-xs muted">Offense</span>
              <select className="min-h-11 rounded-full px-3 text-sm font-semibold" style={selectStyle} value={offense} onChange={(e) => setOffense(e.target.value)} data-tip="Formation the offense starts in" data-testid="play-offense">
                <option value="">None</option>
                {FORMATIONS.filter((f) => f.side === "offense").map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="label text-xs muted">Against</span>
              <select className="min-h-11 rounded-full px-3 text-sm font-semibold" style={selectStyle} value={defense} onChange={(e) => setDefense(e.target.value)} data-tip="Defensive front to draw the play against (optional)" data-testid="play-defense">
                <option value="">No defense</option>
                {FORMATIONS.filter((f) => f.side === "defense").map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </label>
            <button type="submit" className="min-h-11 px-4 rounded-full text-sm font-semibold" style={btn(!!name.trim())} aria-disabled={!name.trim() || undefined} data-tip="Add the play to this collection" data-testid="play-create">
              Add play
            </button>
          </form>
        </CoachOnly>
        {error && (
          <p role="alert" className="text-sm" style={{ color: "var(--warn-fg)" }}>
            ⚠ {error}
          </p>
        )}
        {plays.length === 0 ? (
          <p className="text-sm muted">No plays yet.</p>
        ) : (
          <ol className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]" data-testid="play-list">
            {plays.map((p, i) => (
              <PlayTile
                // A new version is a new tile: an armed "Delete for good" never carries over to changed content (audit #51).
                key={`${p.id}:${p.version}`}
                p={p}
                i={i}
                n={plays.length}
                theme={theme}
                others={all.filter((c) => c.id !== collectionId)}
                onMove={move}
                onMoveTo={(cid) => void result(movePlay(p.id, cid))}
                onDelete={() => void result(deletePlay(p.id, collectionId, p.version))}
              />
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

function PlayTile(p: { p: StoredPlay; i: number; n: number; theme: string; others: PlayCollection[]; onMove: (i: number, d: number) => void; onMoveTo: (id: string) => void; onDelete: () => void }) {
  const [ask, setAsk] = useState(false);
  const d = p.p.document;
  return (
    <li className="card p-3 flex flex-col gap-2" data-testid="play-tile" data-name={d.name}>
      <div className="flex items-baseline gap-2">
        <span className="num text-xs muted">{p.i + 1}.</span>
        <h2 className="font-semibold">{d.name}</h2>
      </div>
      <PlayDiagram doc={d} orientation="card" ink="card" view={cardView(20, 8, 16)} label={`Thumbnail of ${d.name}`} testid="play-thumb" />
      <p className="text-xs muted">
        {d.formation ?? "No formation"} · {d.players.length} players · {d.actions.length} movements · version {p.p.version}
      </p>
      <span className="flex flex-wrap gap-1" role="group" aria-label={`Open ${d.name}`}>
        {PLAY_VIEWS.map((v) => (
          <Link
            key={v.id}
            href={playHref(p.p.id, v.id, p.theme as "light")}
            className="min-h-11 inline-flex items-center px-3 rounded-full text-sm font-semibold no-underline"
            style={v.id === "field" ? btn(true) : btn()}
            data-tip={v.id === "field" ? `Open ${d.name}: draw it on the field` : `Open ${d.name} as a table and a printable card`}
            data-testid={`open-${v.id}`}
          >
            {v.id === "field" ? "Open" : "Card"}
          </Link>
        ))}
      </span>
      <CoachOnly>
        <span className="flex flex-wrap gap-1 items-center">
          <button type="button" className="min-h-11 min-w-11 px-2 rounded-full text-sm" style={btn()} onClick={() => p.onMove(p.i, -1)} aria-disabled={p.i === 0 || undefined} aria-label={`Move ${d.name} earlier`} data-tip="Earlier in the collection">
            ↑
          </button>
          <button type="button" className="min-h-11 min-w-11 px-2 rounded-full text-sm" style={btn()} onClick={() => p.onMove(p.i, 1)} aria-disabled={p.i === p.n - 1 || undefined} aria-label={`Move ${d.name} later`} data-tip="Later in the collection">
            ↓
          </button>
          {p.others.length > 0 && (
            <select
              className="min-h-11 rounded-full px-2 text-sm"
              style={selectStyle}
              value=""
              onChange={(e) => e.target.value && p.onMoveTo(e.target.value)}
              aria-label={`Move ${d.name} to another collection`}
              data-tip="Move the play to another collection"
            >
              <option value="">Move to…</option>
              {p.others.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          )}
          {ask ? (
            <>
              <button type="button" className="min-h-11 px-3 rounded-full text-sm font-semibold" style={btn(true)} onClick={p.onDelete} data-tip="Delete the play; this cannot be undone" data-testid="play-delete-confirm">
                Delete for good
              </button>
              <button type="button" className="min-h-11 px-3 rounded-full text-sm" style={btn()} onClick={() => setAsk(false)} data-tip="Keep the play">
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="min-h-11 px-3 rounded-full text-sm" style={btn()} onClick={() => setAsk(true)} data-tip="Delete the play (asks first)" data-testid="play-delete">
              Delete
            </button>
          )}
        </span>
      </CoachOnly>
    </li>
  );
}
