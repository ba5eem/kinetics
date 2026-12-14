import type { ConsentRecord, CredentialState, DeviceRegistration, EnrollmentRosterAthlete, EnrollmentStatus, PollResult } from "@kinetics/telemetry";

/** Words for enrollment (P07-M04): API errors, states and the device's own description of itself. */

const ERRORS: Record<string, string> = {
  code_not_found: "No code matches. Check the letters and try again, or ask your coach for the code.",
  code_used: "This invitation has already been used. If it was not you, tell your coach: they can remove that device and invite you again.",
  code_expired: "This code has expired. Ask your coach for a new one.",
  code_revoked: "This code was cancelled by the coach. Ask your coach for a new one.",
  session_ended: "This session has ended. Nothing more can be recorded in it.",
  too_many_attempts: "Too many wrong codes were tried recently. Wait a few minutes, then try again.",
  disclosure_changed: "What this device will share has changed since this page loaded. Open the code again and read it.",
  adult_self_test_required: "This session is an adult developer test: confirm that you are an adult testing on yourself.",
  athlete_not_available: "That athlete cannot join now (no current consent on record, or no longer on the roster). Ask your coach.",
  athlete_already_registered: "That athlete already has a device in this session.",
  athlete_required: "Choose your name.",
  participant_required: "Enter your name and marker.",
  consent_missing: "Record this athlete's consent first: devices are enrolled only for athletes with current consent on record.",
  not_a_season_session: "This session does not belong to a season, so it has no roster.",
  use_the_roster: "This session belongs to a season: invite athletes from its roster.",
  athlete_not_on_roster: "That athlete is not active on this season's roster.",
  synthetic_mismatch: "Synthetic athletes take synthetic consent records only, and real athletes never do.",
  request_expired: "This join waited too long and expired. The person can enter the session code again.",
  request_denied: "This join was already refused.",
  request_approved: "This join was already approved.",
  request_collected: "This join was already approved.",
  request_not_found: "This join no longer exists.",
  enrollment_not_found: "This code no longer exists.",
  consent_not_found: "This consent record no longer exists.",
  device_not_registered: "That device is not in this session.",
  request_cancelled: "This join was cancelled.",
  consent_not_scheduled: "Only an entry that has not taken effect yet can be withdrawn on its own. To stop a current consent, withdraw consent for the athlete.",
  device_replaced: "This device was replaced by a newer one for the same athlete; it cannot be given a permission again.",
  consent_overlaps: "This period overlaps consent already on record for this athlete. Review it below: replace it, or change the dates.",
};

/**
 * Why Devices and enrollment does not open (`GET /v1/sessions/:id/enrollment`, coach role; audit #168).
 * A viewer is told the role it needs and why, without any consent or device detail.
 */
export function enrollmentLoadError(message: string): string {
  if (message.startsWith("404")) return "This session does not exist, or belongs to another organization.";
  if (message.startsWith("403")) {
    return "Devices and enrollment is for coaches and administrators: it shows consent records and athletes' devices. Your role cannot open it; ask an administrator for the coach role.";
  }
  return `Cannot load enrollment (${message}).`;
}

export function enrollErrorText(status: number, body: unknown): string {
  const code = (body as { error?: string } | null)?.error;
  if (code && ERRORS[code]) return ERRORS[code];
  if (status === 400) {
    const issue = (body as { issues?: { path: string; message: string }[] } | null)?.issues?.[0];
    return issue ? `Check ${issue.path || "the form"}: ${issue.message}.` : "Some of what was entered is not valid.";
  }
  if (status === 404) return "Not found, or it belongs to another organization.";
  if (status >= 500) return "The server had a problem. Try again.";
  return `The server refused this (${code ?? status}).`;
}

export const ENROLLMENT_STATUS_LABEL: Record<EnrollmentStatus, string> = { open: "Open", used: "Used", expired: "Expired", revoked: "Cancelled" };

export const CREDENTIAL_LABEL: Record<CredentialState, { code: string; label: string }> = {
  active: { code: "●", label: "Sending allowed" },
  expired: { code: "◌", label: "Permission expired" },
  revoked: { code: "✕", label: "Removed" },
  none: { code: "–", label: "No permission yet" },
  // Audit #268: after the end, a device may still upload what it measured before the end, until this expires or it is removed.
  upload_only: { code: "↑", label: "Upload only (what it measured before the end)" },
};

export const METHOD_LABEL: Record<DeviceRegistration["method"], string> = {
  coach: "Registered by a coach",
  invite: "Invitation",
  session_code: "Session code, approved",
};

/** "4 min 05 s", "45 s", "expired". */
export function timeLeft(untilIso: string, nowMs: number): string {
  const s = Math.floor((Date.parse(untilIso) - nowMs) / 1000);
  if (!(s > 0)) return "expired";
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/**
 * A coarse description of this device for the coach, from the browser's user agent: the kind of device and
 * the browser, nothing that identifies the device itself.
 */
export function describeBrowser(ua: string): string {
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone"
    : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows computer" : /Linux/.test(ua) ? "Linux computer" : "Device";
  const browser = /EdgA?\//.test(ua) ? "Edge" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /CriOS|Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari" : "browser";
  return `${device} · ${browser}`;
}

/** The code in the page address (/enroll#ABCD-EFGH), if any. */
export const codeFromHash = (hash: string): string => decodeURIComponent(hash.replace(/^#/, "")).trim().slice(0, 20);

/**
 * How a joining device names each roster choice (#159): "#23 Synthetic Twin", or the name alone without a jersey.
 * Choices whose name and number are the same (or the same name, both without a number) cannot be told apart on the
 * device, which never sees school identifiers: they are marked ambiguous and numbered "entry 1 of 2" in the order
 * the server lists them, and the coach, who sees which roster entry a request names, confirms it before approving.
 */
export function choiceLabels(choices: readonly { athleteId: string; label: string; jersey: string | null }[]): Map<string, { text: string; ambiguous: boolean }> {
  // The same form as the coach's lists ("#23 Name"), so the coach and the person compare the same text.
  const plain = (c: { label: string; jersey: string | null }) => (c.jersey ? `#${c.jersey} ${c.label}` : c.label);
  const key = (c: { label: string; jersey: string | null }) => plain(c).trim().toLowerCase().replace(/\s+/g, " ");
  const groups = new Map<string, string[]>();
  for (const c of choices) groups.set(key(c), [...(groups.get(key(c)) ?? []), c.athleteId]);
  const out = new Map<string, { text: string; ambiguous: boolean }>();
  for (const c of choices) {
    const g = groups.get(key(c))!;
    out.set(c.athleteId, g.length > 1 ? { text: `${plain(c)} (entry ${g.indexOf(c.athleteId) + 1} of ${g.length})`, ambiguous: true } : { text: plain(c), ambiguous: false });
  }
  return out;
}

/** The next wait before asking the server again (#155): 2 s normally, backing off to 15 s after failures in a row. */
export function pollDelayMs(failuresInARow: number): number {
  return failuresInARow <= 0 ? 2000 : Math.min(15_000, 2000 * 2 ** failuresInARow);
}
/** After this many failed checks in a row the page stops asking by itself and offers to check again. */
export const MAX_POLL_FAILURES = 8;

/**
 * Audit #163: the coach's enrollment page reads a snapshot every 3 s, on becoming visible and after each change.
 * Answers can arrive out of order, and a read that started before a change finished may describe the state before
 * it. The gate applies only the newest answer, and none from a read started before the last change finished, so an
 * old snapshot can never bring back a cancelled code, a decided request or a removed device.
 */
export class SnapshotGate {
  private started = 0;
  private applied = 0;
  private floor = 1;
  /** A read starts: its number. */
  begin(): number {
    return ++this.started;
  }
  /** A change finished: every read already started may predate it. */
  changed(): void {
    this.floor = this.started + 1;
  }
  /** Whether a read's answer may still be shown (it is the newest, and started after the last change). */
  current(n: number): boolean {
    return n >= this.floor && n > this.applied;
  }
  /** Apply this read's answer? If so it becomes the newest applied. */
  accept(n: number): boolean {
    if (!this.current(n)) return false;
    this.applied = n;
    return true;
  }
}
/** What the joining device says when its wait ends without a credential (audit #156: the session's end is named). */
export function pollClosedMessage(d: Exclude<PollResult, { status: "enrolled" } | { status: "pending" }>): string {
  switch (d.status) {
    case "denied":
      return "The coach did not approve this device. Nothing was shared.";
    case "expired":
      return d.reason === "session_ended"
        ? "The coach ended this session before your join was completed, so this device was not added. Nothing was shared. You do not need to wait any longer."
        : "This join expired before it was completed (not approved in time, or approved but not collected in time). Nothing was shared. Enter the session code again if you still need to join.";
    case "cancelled":
      return "The coach cancelled this join, or it can no longer go ahead (no current consent, or no longer on the roster). Nothing was shared.";
    case "collected":
      return "This join was already completed on another page.";
  }
}

const giver = (c: ConsentRecord) => (c.givenBy === "parent_guardian" ? "parent or guardian" : c.givenBy === "athlete" ? "athlete" : "participant");
const how = (c: ConsentRecord) => (c.method === "synthetic" ? "synthetic" : c.method.replace("_", " "));

/**
 * Audit #162: one line per consent state, so missing, scheduled, expired, withdrawn and current records never read
 * alike. Dates are the UTC calendar dates the server uses. Only "current" lets a device be enrolled.
 */
export function consentText(c: ConsentRecord | null): { code: string; text: string } {
  if (!c) return { code: "–", text: "None on record" };
  const until = c.expiresOn ? ` to ${c.expiresOn}` : " until withdrawn";
  switch (c.state) {
    case "current":
      return { code: "●", text: `Current · ${giver(c)} · ${how(c)} · since ${c.givenOn}${c.expiresOn ? ` to ${c.expiresOn}` : ""}` };
    case "scheduled":
      return { code: "◷", text: `Scheduled: takes effect on ${c.givenOn}${until} · ${giver(c)} · ${how(c)} · not current yet` };
    case "expired":
      return { code: "◌", text: `Expired: last day was ${c.expiresOn} · ${giver(c)} · ${how(c)}` };
    case "withdrawn":
      return { code: "✕", text: `Withdrawn on ${(c.withdrawnAt ?? "").slice(0, 10)}${c.withdrawnBy ? ` by ${c.withdrawnBy}` : ""} · was ${c.givenOn}${until}` };
    case "superseded":
      return { code: "↻", text: `Replaced by a newer record · was ${c.givenOn}${until}` };
  }
}

/** Audit #162: the message after recording consent, from the record the server stored. */
export function consentRecordedText(c: ConsentRecord, who: string): string {
  if (c.state === "current") return `Consent recorded for ${who}: current, devices can be enrolled.`;
  if (c.state === "scheduled") return `Consent recorded for ${who}: scheduled, it takes effect on ${c.givenOn}. Until then no device can be enrolled for them.`;
  if (c.state === "expired") return `Consent recorded for ${who}, but its last day (${c.expiresOn}) has passed: it is on record as expired, and no device can be enrolled for them.`;
  return `Consent recorded for ${who}.`;
}

/** Audit #154: the roster's device column: the device in use, or the removed one a new invitation replaces. */
export function rosterDeviceText(a: Pick<EnrollmentRosterAthlete, "enrolledDeviceId" | "removedDeviceId">): string {
  if (a.enrolledDeviceId) return a.enrolledDeviceId;
  if (a.removedDeviceId) return `${a.removedDeviceId} (removed; invite again to replace it)`;
  return "—";
}
