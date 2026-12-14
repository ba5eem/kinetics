"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { FORBIDDEN_EVENT, SIGNED_OUT_EVENT, getJson } from "@/lib/api";
import { roleAllows, type Me, type Role } from "@/lib/account";

/**
 * Who is signed in, for the whole app (P07-M01). Read from the API when the app loads and read again
 * (audit #97) when the person changes their own account under Administration, when the tab becomes visible
 * again (a change made in another tab or by another administrator shows up then), and when the API refuses a
 * request (403). When any API read answers 401 the sign-in has ended, and the person is sent to sign in,
 * coming back to the same page afterwards.
 *
 * If the status cannot be read (no connection), `status` is "error" (audit #98): the account bar shows a
 * retryable message instead of "Loading…" forever. A failed re-read keeps the account already known.
 */

interface AccountState {
  status: "loading" | "ready" | "error";
  account: Me | null;
  setupRequired: boolean;
  /** Read the sign-in status again (after a change to the signed-in account, or to retry after an error). */
  refresh: () => void;
  /** True when the signed-in role may do what `needs` requires. */
  can: (needs: Role) => boolean;
}

const Ctx = createContext<AccountState>({ status: "loading", account: null, setupRequired: false, refresh: () => {}, can: () => false });
export const useAccount = () => useContext(Ctx);

const PUBLIC_PATHS = ["/signin", "/setup", "/enroll"];
/** Re-reads caused by events (tab visible, a 403) are at least this far apart. */
const AUTO_REFRESH_MS = 3000;

function toSignIn(setup: unknown = false) {
  const { pathname, search } = window.location;
  if (PUBLIC_PATHS.some((p) => pathname.startsWith(p))) return;
  window.location.assign(setup === true ? "/setup" : `/signin?next=${encodeURIComponent(pathname + search)}`);
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Omit<AccountState, "refresh" | "can">>({ status: "loading", account: null, setupRequired: false });
  const [tick, setTick] = useState(0);
  const lastRead = useRef(0);
  const refresh = useCallback(() => {
    // Retrying after an error shows "checking" again rather than the old error.
    setState((s) => (s.status === "error" && !s.account ? { ...s, status: "loading" } : s));
    setTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    lastRead.current = Date.now();
    getJson<{ setupRequired: boolean; account: Me | null }>("/v1/auth/status", ac.signal)
      .then((r) => setState({ status: "ready", account: r.account, setupRequired: r.setupRequired }))
      // A failed re-read keeps the account already known (the API enforces roles regardless).
      .catch(() => !ac.signal.aborted && setState((s) => (s.account ? s : { ...s, status: "error" })));
    return () => ac.abort();
  }, [tick]);

  useEffect(() => {
    const soon = () => {
      if (Date.now() - lastRead.current >= AUTO_REFRESH_MS) setTick((t) => t + 1);
    };
    const visible = () => document.visibilityState === "visible" && soon();
    window.addEventListener(SIGNED_OUT_EVENT, toSignIn);
    window.addEventListener(FORBIDDEN_EVENT, soon);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener(SIGNED_OUT_EVENT, toSignIn);
      window.removeEventListener(FORBIDDEN_EVENT, soon);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  // A cookie that no longer signs anyone in (ended, expired, or the account disabled).
  useEffect(() => {
    if (state.status === "ready" && !state.account) toSignIn(state.setupRequired);
  }, [state]);

  const can = useCallback((needs: Role) => roleAllows(state.account?.role, needs), [state.account]);
  return <Ctx value={{ ...state, refresh, can }}>{children}</Ctx>;
}

/**
 * Shown by the account bar when the sign-in status could not be read and no account is known (audit #98):
 * says so and offers a retry, instead of an endless "Loading…".
 */
export function AccountUnavailable() {
  const { status, account, refresh } = useAccount();
  if (account || status === "ready") return null;
  if (status === "loading") return null;
  return (
    <div role="alert" className="max-w-6xl mx-auto px-4 py-2 flex flex-wrap items-center gap-3 text-sm" data-testid="account-unavailable">
      <span className="font-semibold" style={{ color: "var(--down)" }}>
        ⚠ Kinetics did not answer, so your sign-in could not be checked. Check the connection, then try again.
      </span>
      <button type="button" onClick={refresh} className="min-h-11 rounded-full border px-4 font-semibold" style={{ borderColor: "var(--border)", color: "var(--text)" }} data-testid="account-retry" data-tip="Try again: check your sign-in again">
        Try again
      </button>
    </div>
  );
}
