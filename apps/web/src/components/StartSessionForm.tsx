"use client";

import { useActionState } from "react";
import { startSession, type ActionResult } from "@/app/actions";

export function StartSessionForm() {
  const [state, action, pending] = useActionState<ActionResult, FormData>(startSession, null);
  return (
    <form action={action} className="flex flex-col gap-3 rounded-2xl border p-4" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
      <label htmlFor="session-name" className="font-semibold">Start a session</label>
      <div className="flex flex-wrap gap-2">
        <input
          id="session-name"
          name="name"
          required
          maxLength={120}
          defaultValue="Practice (synthetic)"
          className="flex-1 min-w-[220px] min-h-11 rounded-xl border px-3"
          style={{ background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" }}
        />
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 rounded-full px-5 font-semibold disabled:opacity-60"
          style={{ background: "var(--accent)", color: "var(--on-accent)" }}
          data-tip="Start session: create a synthetic session with this name on the demo field and open its live view"
        >
          {pending ? "Starting…" : "Start session"}
        </button>
      </div>
      <p className="text-xs" style={{ color: "var(--text-2)" }}>
        Team sessions are <b>synthetic only</b> until the owner authorizes real student data: they use a fictional demo field and
        accept phantom devices. After starting, connect the phantom squad with the command shown on the session page. An
        adult developer can test a real phone on themselves from <a className="underline" href="/publish" data-tip="/publish: open the page that sends this device's own location to a developer test session">/publish</a>{" "}
        (see docs/iphone-testing.md).
      </p>
      {state?.error && <p role="alert" className="text-sm" style={{ color: "var(--down)" }}>{state.error}</p>}
    </form>
  );
}
