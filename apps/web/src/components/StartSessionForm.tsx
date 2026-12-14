"use client";

import { useState, useTransition } from "react";
import { startSession } from "@/app/actions";
import { FieldPicker } from "./fields/FieldPicker";

export function StartSessionForm() {
  // #141: the name and chosen field are kept after a refused start (an automatic form reset would put back the
  // defaults, and a retry would then start on the demo field); the field list is re-read so a deleted field is flagged.
  const [name, setName] = useState("Practice (synthetic)");
  const [fieldId, setFieldId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [pending, run] = useTransition();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData();
        data.set("name", name);
        data.set("fieldId", fieldId);
        run(async () => {
          setError(null);
          // On success the action redirects to the new session.
          const r = await startSession(null, data);
          if (r?.error) {
            setError(r.error);
            setRefreshKey((k) => k + 1);
          }
        });
      }}
      className="flex flex-col gap-3 rounded-2xl border p-4" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
      <label htmlFor="session-name" className="font-semibold">Start a session</label>
      <div className="flex flex-wrap items-start gap-2">
        <input
          id="session-name"
          name="name"
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="flex-1 min-w-[220px] min-h-11 rounded-xl border px-3"
          style={{ background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" }}
        />
        <div className="order-last w-full sm:max-w-md">
          <FieldPicker id="session-field" name="fieldId" value={fieldId} onChange={setFieldId} refreshKey={refreshKey} />
        </div>
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 rounded-full px-5 font-semibold disabled:opacity-60"
          style={{ background: "var(--accent)", color: "var(--on-accent)" }}
          data-tip="Start session: create a synthetic session with this name on the chosen field and open its live view"
        >
          {pending ? "Starting…" : "Start session"}
        </button>
      </div>
      <p className="text-xs" style={{ color: "var(--text-2)" }}>
        Team sessions are <b>synthetic only</b> until the owner authorizes real student data: they accept phantom devices only, on
        the built-in fictional demo field or one of your calibrated venue fields. After starting, connect the phantom squad with the command shown on the session page. An
        adult developer can test a real phone on themselves from <a className="underline" href="/publish" data-tip="/publish: open the page that sends this device's own location to a developer test session">/publish</a>{" "}
        (see docs/iphone-testing.md).
      </p>
      {error && <p role="alert" className="text-sm" style={{ color: "var(--down)" }} data-testid="start-error">{error}</p>}
    </form>
  );
}
