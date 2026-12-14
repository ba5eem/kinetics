"use client";

import type { ReactNode } from "react";
import { useAccount } from "./AccountProvider";

/**
 * Shows controls that change data only to a coach or an administrator (P07-M01). A viewer sees
 * the optional note instead, so no control is shown that the API would refuse. The API checks the
 * role on every request regardless; this only keeps the page honest.
 */
export function CoachOnly({ children, note }: { children: ReactNode; note?: string }) {
  const { account, can } = useAccount();
  // Until the account is known (loading, or not readable: the account bar then offers a retry, audit #98) the role is
  // unknown, so neither the controls nor a "viewer" note are shown.
  if (!account) return null;
  if (can("coach")) return <>{children}</>;
  return note ? (
    <p className="text-sm" data-testid="view-only" style={{ color: "var(--text-2)" }}>
      ⓘ {note} Your role is viewer: ask an administrator for the coach role.
    </p>
  ) : null;
}

/** True when the signed-in role may change data (coach or administrator). */
export function useCanEdit(): boolean {
  return useAccount().can("coach");
}
