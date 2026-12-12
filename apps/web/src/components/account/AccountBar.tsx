"use client";

import Link from "next/link";
import { useState } from "react";
import { sendJson } from "@/lib/api";
import { ROLE_TEXT } from "@/lib/account";
import { useAccount } from "./AccountProvider";

/** The signed-in person, their organization and role, on every page (P07-M01). Nothing is shown when signed out. */
export function AccountBar() {
  const { account } = useAccount();
  const [busy, setBusy] = useState(false);
  if (!account) return null;
  const signOut = async () => {
    setBusy(true);
    await sendJson("POST", "/v1/auth/signout").catch(() => null);
    // A full page load on purpose: every client state of the previous sign-in is dropped.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/signin");
  };
  const link = "min-h-11 inline-flex items-center rounded-full px-3 font-semibold no-underline";
  return (
    <nav aria-label="Account" data-testid="account-bar" className="w-full border-b" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
      <div className="max-w-6xl mx-auto px-4 flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
        <Link href="/" className={link} style={{ color: "var(--text)" }} data-tip="Kinetics: open the home page with sessions and every area">Kinetics</Link>
        <span className="text-sm truncate" style={{ color: "var(--text-2)" }} data-testid="account-org">{account.organization.name}</span>
        <span className="flex-1" />
        <span className="text-sm" data-testid="account-who">
          {account.displayName}{" "}
          <span className="text-xs font-semibold rounded-full border px-2 py-0.5" style={{ borderColor: "var(--border)", color: "var(--text-2)" }} data-tip={`${ROLE_TEXT[account.role].name}: ${ROLE_TEXT[account.role].can}`}>
            {ROLE_TEXT[account.role].name}
          </span>
        </span>
        <Link href="/account" className={link} style={{ color: "var(--text)" }} data-testid="account-link" data-tip="Account: your name, role and password">Account</Link>
        {account.role === "admin" && (
          <Link href="/admin" className={link} style={{ color: "var(--text)" }} data-testid="admin-link" data-tip="Administration: accounts and roles, API tokens and the access audit">Administration</Link>
        )}
        <button type="button" onClick={signOut} disabled={busy} className="min-h-11 rounded-full border px-4 font-semibold disabled:opacity-60" style={{ borderColor: "var(--border)", color: "var(--text)" }} data-testid="sign-out" data-tip="Sign out: end this sign-in on this device">
          {busy ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </nav>
  );
}
