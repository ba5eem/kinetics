"use client";

import Link from "next/link";
import { useState } from "react";
import { getJson, sendJson } from "@/lib/api";
import { ROLE_TEXT, type Me } from "@/lib/account";
import { AccountUnavailable, useAccount } from "./AccountProvider";

/** The signed-in person, their organization and role, on every page (P07-M01). Nothing is shown when signed out. */
export function AccountBar() {
  const { account } = useAccount();
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  // #98: when the sign-in status cannot be read, a retryable message instead of nothing.
  if (!account) return <AccountUnavailable />;
  // #89: sign-out is reported done only once the server confirms it (204), or, when the answer is lost or an
  // error, once the sign-in status shows this browser is no longer signed in. Otherwise it says so and offers a retry.
  const signOut = async () => {
    setBusy(true);
    setUnconfirmed(false);
    let done = false;
    try {
      done = (await sendJson("POST", "/v1/auth/signout")).status === 204;
    } catch {
      // No answer: the sign-out may or may not have happened; the status check below decides.
    }
    if (!done) {
      try {
        done = (await getJson<{ account: Me | null }>("/v1/auth/status")).account === null;
      } catch {
        // Still unknown: report it as not confirmed.
      }
    }
    if (done) {
      // A full page load on purpose: every client state of the previous sign-in is dropped.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/signin?signedout=1");
      return;
    }
    setBusy(false);
    setUnconfirmed(true);
  };
  const link = "min-h-11 inline-flex items-center rounded-full px-3 font-semibold no-underline";
  return (
    <nav aria-label="Account" data-testid="account-bar" className="w-full border-b print:hidden" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
      <div className="max-w-6xl mx-auto px-4 flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
        <Link href="/" className={link} style={{ color: "var(--text)" }} data-tip="Kinetics: open the home page with sessions and every area">Kinetics</Link>
        <span className="text-sm min-w-0 [overflow-wrap:anywhere]" style={{ color: "var(--text-2)" }} data-testid="account-org">{account.organization.name}</span>
        <span className="flex-1" />
        <span className="text-sm min-w-0 [overflow-wrap:anywhere]" data-testid="account-who">
          {account.displayName}{" "}
          <span className="text-xs font-semibold rounded-full border px-2 py-0.5 whitespace-nowrap" style={{ borderColor: "var(--border)", color: "var(--text-2)" }} data-tip={`${ROLE_TEXT[account.role].name}: ${ROLE_TEXT[account.role].can}`}>
            {ROLE_TEXT[account.role].name}
          </span>
        </span>
        <Link href="/account" className={link} style={{ color: "var(--text)" }} data-testid="account-link" data-tip="Account: your name, role and password">Account</Link>
        {account.role === "admin" && (
          <Link href="/admin" className={link} style={{ color: "var(--text)" }} data-testid="admin-link" data-tip="Administration: accounts and roles, API tokens and the access audit">Administration</Link>
        )}
        <button type="button" onClick={signOut} disabled={busy} className="min-h-11 rounded-full border px-4 font-semibold disabled:opacity-60" style={{ borderColor: "var(--border)", color: "var(--text)" }} data-testid="sign-out" data-tip="Sign out: end this sign-in on this device">
          {busy ? "Signing out…" : unconfirmed ? "Try sign-out again" : "Sign out"}
        </button>
      </div>
      {unconfirmed && (
        <p role="alert" className="max-w-6xl mx-auto px-4 pb-2 text-sm font-semibold" style={{ color: "var(--text)" }} data-testid="sign-out-unconfirmed">
          ⚠ Sign-out is not confirmed: Kinetics did not answer or refused, and you may still be signed in on this device. Check the connection and choose “Try sign-out again”. On a shared computer, do not leave until it says you are signed out.
        </p>
      )}
    </nav>
  );
}
