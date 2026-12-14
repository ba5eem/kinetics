"use client";

import { useEffect, useState } from "react";
import { getJson, sendJson } from "@/lib/api";
import { authErrorText, safeNext, type Me } from "@/lib/account";
import { cardCls, cardStyle, Field, FormError, inputCls, inputStyle, primaryCls, primaryStyle } from "./forms";

export function SignInForm() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // #89: "signed out" is said only after the status check shows no sign-in in this browser.
  const [signedOut, setSignedOut] = useState(false);

  // First run: nobody can sign in until the first administrator exists.
  useEffect(() => {
    const ac = new AbortController();
    getJson<{ setupRequired: boolean; account: Me | null }>("/v1/auth/status", ac.signal)
      .then((r) => {
        if (r.setupRequired) window.location.replace("/setup");
        else if (r.account) window.location.replace(safeNext(new URLSearchParams(window.location.search).get("next")));
        else if (new URLSearchParams(window.location.search).get("signedout") === "1") setSignedOut(true);
      })
      .catch(() => {});
    return () => ac.abort();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await sendJson<{ error?: string; retryAfterS?: number }>("POST", "/v1/auth/signin", { username, password });
      if (r.status === 200) {
        window.location.assign(safeNext(new URLSearchParams(window.location.search).get("next")));
        return;
      }
      setError(authErrorText(r.status, r.data));
    } catch (err) {
      setError(`Cannot reach Kinetics (${(err as Error).message}).`);
    }
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className={cardCls} style={cardStyle} aria-labelledby="signin-title" data-testid="signin-form">
      <h1 id="signin-title" className="text-2xl font-bold tracking-tight">Sign in</h1>
      {signedOut && (
        <p role="status" className="text-sm font-semibold" data-testid="signed-out">
          ✓ You are signed out on this device.
        </p>
      )}
      <Field id="signin-username" label="Username">
        <input id="signin-username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={40} className={inputCls} style={inputStyle} value={username} onChange={(e) => setUsername(e.target.value)} />
      </Field>
      <Field id="signin-password" label="Password">
        <input id="signin-password" name="password" type="password" autoComplete="current-password" required maxLength={512} className={inputCls} style={inputStyle} value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <FormError text={error} />
      <button type="submit" disabled={busy} className={primaryCls} style={primaryStyle} data-testid="signin-submit" data-tip="Sign in: open Kinetics with your account">
        {busy ? "Signing in…" : "Sign in"}
      </button>
      <p className="text-xs" style={{ color: "var(--text-2)" }}>
        Forgot your password? An administrator of your organization can set a new one. Signing in keeps you signed in on this device for up to 7 days,
        or until you sign out; a day without use signs you out.
      </p>
    </form>
  );
}
