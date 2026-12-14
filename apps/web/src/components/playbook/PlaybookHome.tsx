"use client";

import { CoachOnly } from "@/components/account/CoachOnly";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PLAYBOOK_LIMITS, type PlayCollection } from "@kinetics/playbook";
import { getJson } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { createCollection } from "@/app/playbook/actions";
import { useTheme } from "../concepts/shared";
import { TeamHeader, selectStyle } from "../team/parts";
import { btn } from "./editor";

/* P06-M03: the playbook's collections. Plays are drawings of intended movement; they hold no athlete data. */

export function PlaybookHome() {
  const [theme, setTheme] = useTheme();
  const router = useRouter();
  const [list, setList] = useState<PlayCollection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ collections: PlayCollection[] }>("/v1/playbook", ac.signal).then(
      (r) => setList(r.collections),
      (e) => !ac.signal.aborted && setError(`The playbook could not be loaded (${String(e)}).`),
    );
    return () => ac.abort();
  }, []);

  return (
    <div className="concept min-h-full flex-1" data-theme={theme} data-testid="playbook-home">
      <TeamHeader title="Playbook" sub="collections of plays" synthetic={false} theme={theme} setTheme={setTheme} />
      <div className="px-4 pb-6 flex flex-col gap-4 max-w-3xl">
        <p className="text-sm muted">
          Plays are drawings of the movement you intend: formations, routes, blocks, motions and notes, with planned speeds for the animation. They name positions,
          not athletes. Open a play to draw it on the field or fill in its card; both show the same play.
        </p>
        <CoachOnly>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!name.trim() || busy) return;
              setBusy(true);
              const r = await createCollection(name.trim());
              setBusy(false);
              if (!r.ok) return setError(r.error);
              router.push(`/playbook/${r.data.id}?theme=${theme}`);
            }}
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="label text-xs muted">New collection</span>
              <input
                className="min-h-11 rounded-full px-3 text-sm w-72"
                style={selectStyle}
                maxLength={PLAYBOOK_LIMITS.collectionNameChars}
                placeholder="e.g. Week 1 install"
                value={name}
                onChange={(e) => setName(e.target.value)}
                data-tip="Name of the new collection, for example a week's install or a situation"
                data-testid="collection-name"
              />
            </label>
            <button type="submit" className="min-h-11 px-4 rounded-full text-sm font-semibold" style={btn(!!name.trim())} aria-disabled={!name.trim() || undefined} data-tip="Create the collection and open it" data-testid="collection-create">
              Create
            </button>
          </form>
        </CoachOnly>
        {error && (
          <p role="alert" className="text-sm" style={{ color: "var(--warn-fg)" }}>
            ⚠ {error}
          </p>
        )}
        {list === null && !error ? (
          <p className="text-sm muted">Loading…</p>
        ) : list && list.length === 0 ? (
          <p className="text-sm muted">No collections yet. Create one to start drawing plays.</p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="collection-list">
            {list?.map((c) => (
              <li key={c.id} className="card p-3 flex flex-wrap items-center gap-3">
                <Link href={`/playbook/${c.id}?theme=${theme}`} className="font-semibold underline min-h-11 inline-flex items-center" data-tip={`Open ${c.name}: its plays`}>
                  {c.name}
                </Link>
                <span className="text-sm muted">
                  {c.playCount} play{c.playCount === 1 ? "" : "s"} · changed {fmtTime(c.updatedAt)}
                </span>
                {c.description && <span className="text-sm w-full">{c.description}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
