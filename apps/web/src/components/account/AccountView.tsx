"use client";

import { useState } from "react";
import { trySendJson } from "@/lib/api";
import { authErrorText, NO_ANSWER, ROLE_TEXT } from "@/lib/account";
import { useAccount } from "./AccountProvider";
import { cardCls, cardStyle, Field, FormError, inputCls, inputStyle, PASSWORD_HINT, primaryCls, primaryStyle } from "./forms";

/** The signed-in person's own account: who they are, what their role allows, and their password (P07-M01). */
export function AccountView() {
  const { account, status } = useAccount();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  // #98: when the status could not be read, the account bar says so with a retry; this page does not say "Loading" forever.
  if (!account) return <p role="status">{status === "error" ? "Your account could not be loaded: see the message at the top of the page." : "Loading your account…"}</p>;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next !== again) return setError("The two new passwords are different.");
    setBusy(true);
    const r = await trySendJson<{ error?: string; message?: string }>("POST", "/v1/account/password", { current, next });
    setBusy(false);
    // #98: no answer — the change may or may not have happened. The fields are kept so the same change can be sent again.
    if (r.status === null) {
      setError(`${NO_ANSWER} If your password did change, sending it again says the current password is not right: then use the new one.`);
    } else if (r.status === 204) {
      setDone(true);
      setCurrent("");
      setNext("");
      setAgain("");
    } else setError(authErrorText(r.status, r.data));
  };

  return (
    <div className="flex flex-col gap-4">
      <section className={cardCls} style={cardStyle} aria-labelledby="me-title">
        <h2 id="me-title" className="text-lg font-semibold">You</h2>
        <dl className="grid grid-cols-1 sm:grid-cols-[8rem_minmax(0,1fr)] gap-x-3 sm:gap-y-1 text-sm [overflow-wrap:anywhere]">
          <dt style={{ color: "var(--text-2)" }}>Name</dt>
          <dd data-testid="me-name" className="mb-1 sm:mb-0">{account.displayName}</dd>
          <dt style={{ color: "var(--text-2)" }}>Username</dt>
          <dd className="num mb-1 sm:mb-0">{account.username}</dd>
          <dt style={{ color: "var(--text-2)" }}>Organization</dt>
          <dd className="mb-1 sm:mb-0">{account.organization.name}</dd>
          <dt style={{ color: "var(--text-2)" }}>Role</dt>
          <dd data-testid="me-role"><b>{ROLE_TEXT[account.role].name}</b>: {ROLE_TEXT[account.role].can}.</dd>
        </dl>
        <p className="text-xs" style={{ color: "var(--text-2)" }}>Only an administrator of your organization can change your name or role.</p>
      </section>
      <form onSubmit={submit} className={cardCls} style={cardStyle} aria-labelledby="pw-title" data-testid="password-form">
        <h2 id="pw-title" className="text-lg font-semibold">Change password</h2>
        <Field id="pw-current" label="Current password">
          <input id="pw-current" type="password" required autoComplete="current-password" maxLength={512} className={inputCls} style={inputStyle} value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field id="pw-next" label="New password" hint={PASSWORD_HINT}>
          <input id="pw-next" type="password" required minLength={15} maxLength={512} autoComplete="new-password" className={inputCls} style={inputStyle} value={next} onChange={(e) => setNext(e.target.value)} aria-describedby="pw-next-hint" />
        </Field>
        <Field id="pw-again" label="New password again">
          <input id="pw-again" type="password" required minLength={15} maxLength={512} autoComplete="new-password" className={inputCls} style={inputStyle} value={again} onChange={(e) => setAgain(e.target.value)} />
        </Field>
        <FormError text={error} />
        {done && <p role="status" className="text-sm" style={{ color: "var(--up)" }}>✓ Password changed. Your other sign-ins have ended; this one continues.</p>}
        <button type="submit" disabled={busy} className={primaryCls} style={primaryStyle} data-testid="pw-submit" data-tip="Change password: set your new password and sign out everywhere else">
          {busy ? "Changing…" : "Change password"}
        </button>
      </form>
    </div>
  );
}
