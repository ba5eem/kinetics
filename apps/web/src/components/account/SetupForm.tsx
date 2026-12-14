"use client";

import { useEffect, useState } from "react";
import { getJson, sendJson } from "@/lib/api";
import { authErrorText, SETUP_CODE_MAX, type Me } from "@/lib/account";
import { cardCls, cardStyle, Field, FormError, inputCls, inputStyle, PASSWORD_HINT, primaryCls, primaryStyle } from "./forms";

/** First run: the organization and its first administrator, with the setup code from the server's log. */
export function SetupForm() {
  const [needed, setNeeded] = useState<boolean | null>(null);
  const [f, setF] = useState({ code: "", organizationName: "", displayName: "", username: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ setupRequired: boolean; account: Me | null }>("/v1/auth/status", ac.signal)
      .then((r) => setNeeded(r.setupRequired))
      .catch((e: Error) => !ac.signal.aborted && setError(`Cannot reach the API (${e.message}).`));
    return () => ac.abort();
  }, []);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await sendJson<{ error?: string; message?: string }>("POST", "/v1/auth/setup", f).catch((err: Error) => ({ status: 0, data: { error: err.message } }));
    if (r.status === 201) {
      // A full page load on purpose: every client state of the previous sign-in is dropped.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/admin");
      return;
    }
    setError(authErrorText(r.status, r.data));
    setBusy(false);
  };

  if (needed === false) {
    return (
      <div className={cardCls} style={cardStyle}>
        <h1 className="text-2xl font-bold tracking-tight">Kinetics is set up</h1>
        <p>An administrator already exists. <a href="/signin" className="underline font-semibold" data-tip="Sign in: go to the sign-in page">Sign in</a> instead.</p>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className={cardCls} style={cardStyle} aria-labelledby="setup-title" data-testid="setup-form">
      <h1 id="setup-title" className="text-2xl font-bold tracking-tight">Set up Kinetics</h1>
      <p className="text-sm" style={{ color: "var(--text-2)" }}>
        Create your organization and its first administrator. The administrator then adds coaches and viewers. Data recorded before this
        setup becomes this organization&apos;s.
      </p>
      <Field id="setup-code" label="Setup code" hint={<>Printed in the server&apos;s log when it starts (Docker: <code>docker compose logs server</code>). It works until the first administrator exists.</>}>
        <input id="setup-code" required autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={SETUP_CODE_MAX} className={`${inputCls} num`} style={inputStyle} value={f.code} onChange={set("code")} aria-describedby="setup-code-hint" />
      </Field>
      <Field id="setup-org" label="Organization name" hint="Your school, club or program, e.g. Riverside High Football.">
        <input id="setup-org" required maxLength={100} className={inputCls} style={inputStyle} value={f.organizationName} onChange={set("organizationName")} aria-describedby="setup-org-hint" />
      </Field>
      <Field id="setup-name" label="Your name">
        <input id="setup-name" required maxLength={80} autoComplete="name" className={inputCls} style={inputStyle} value={f.displayName} onChange={set("displayName")} />
      </Field>
      <Field id="setup-username" label="Username" hint="3–40 characters: letters, digits, dot, dash or underscore. No email address is needed.">
        <input id="setup-username" required maxLength={40} autoComplete="username" autoCapitalize="none" spellCheck={false} className={inputCls} style={inputStyle} value={f.username} onChange={set("username")} aria-describedby="setup-username-hint" />
      </Field>
      <Field id="setup-password" label="Password" hint={PASSWORD_HINT}>
        <input id="setup-password" type="password" required minLength={15} maxLength={512} autoComplete="new-password" className={inputCls} style={inputStyle} value={f.password} onChange={set("password")} aria-describedby="setup-password-hint" />
      </Field>
      <FormError text={error} />
      <button type="submit" disabled={busy || needed === null} className={primaryCls} style={primaryStyle} data-testid="setup-submit" data-tip="Create organization: create the organization and your administrator account, and sign in">
        {busy ? "Creating…" : "Create organization"}
      </button>
    </form>
  );
}
