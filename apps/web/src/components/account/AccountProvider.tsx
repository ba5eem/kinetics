"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { SIGNED_OUT_EVENT, getJson } from "@/lib/api";
import { roleAllows, type Me, type Role } from "@/lib/account";

/**
 * Who is signed in, for the whole app (P07-M01). Read once from the API and again on request.
 * When any API read answers 401 the sign-in has ended, and the person is sent to sign in,
 * coming back to the same page afterwards.
 */

interface AccountState {
  status: "loading" | "ready" | "error";
  account: Me | null;
  setupRequired: boolean;
  refresh: () => void;
  /** True when the signed-in role may do what `needs` requires. */
  can: (needs: Role) => boolean;
}

const Ctx = createContext<AccountState>({ status: "loading", account: null, setupRequired: false, refresh: () => {}, can: () => false });
export const useAccount = () => useContext(Ctx);

const PUBLIC_PATHS = ["/signin", "/setup", "/enroll"];

function toSignIn(setup: unknown = false) {
  const { pathname, search } = window.location;
  if (PUBLIC_PATHS.some((p) => pathname.startsWith(p))) return;
  window.location.assign(setup === true ? "/setup" : `/signin?next=${encodeURIComponent(pathname + search)}`);
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Omit<AccountState, "refresh" | "can">>({ status: "loading", account: null, setupRequired: false });
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ setupRequired: boolean; account: Me | null }>("/v1/auth/status", ac.signal)
      .then((r) => setState({ status: "ready", account: r.account, setupRequired: r.setupRequired }))
      .catch(() => !ac.signal.aborted && setState((s) => ({ ...s, status: "error" })));
    return () => ac.abort();
  }, [tick]);

  useEffect(() => {
    window.addEventListener(SIGNED_OUT_EVENT, toSignIn);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, toSignIn);
  }, []);

  // A cookie that no longer signs anyone in (ended, expired, or the account disabled).
  useEffect(() => {
    if (state.status === "ready" && !state.account) toSignIn(state.setupRequired);
  }, [state]);

  const can = useCallback((needs: Role) => roleAllows(state.account?.role, needs), [state.account]);
  return <Ctx value={{ ...state, refresh, can }}>{children}</Ctx>;
}
