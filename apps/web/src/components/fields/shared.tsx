import Link from "next/link";
import type { ReactNode } from "react";
import type { VenueField } from "@kinetics/telemetry";
import { qualityText } from "@/lib/fields";

/** Shared pieces of the venue and field screens (P07-M03): walking-skeleton styling, light theme, Direction D type. */

export function VenuesHeader({ trail, title, chips }: { trail: { href: string; label: string; tip: string }[]; title: string; chips?: ReactNode }) {
  return (
    <header className="flex flex-col gap-1 min-w-0 [overflow-wrap:anywhere]">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm">
        <Link href="/" className="min-h-11 inline-flex items-center font-bold no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions, teams and venues)">Kinetics</Link>
        <span aria-hidden="true" style={{ color: "var(--text-2)" }}>›</span>
        <Link href="/venues" className="min-h-11 min-w-11 px-1 inline-flex items-center underline" data-tip="Venues: all of your organization's venues and fields">Venues</Link>
        {trail.map((t) => (
          <span key={t.href} className="inline-flex items-center gap-1">
            <span aria-hidden="true" style={{ color: "var(--text-2)" }}>›</span>
            <Link href={t.href} className="min-h-11 min-w-11 px-1 inline-flex items-center underline" data-tip={t.tip}>{t.label}</Link>
          </span>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight min-w-0 max-w-full">{title}</h1>
        {chips}
      </div>
    </header>
  );
}

export function VenuesNotice() {
  return (
    <p className="text-xs rounded-xl px-3 py-2" style={{ color: "var(--warn-fg)", background: "var(--warn-bg)" }} data-testid="venues-notice">
      <b>WHERE YOUR FIELDS ARE.</b> A venue&apos;s field positions belong to your organization: they place athletes on the field and
      are never sent anywhere else. A <b>synthetic</b> venue is fictional and takes synthetic positions only. Sessions stay
      synthetic (or an adult developer&apos;s own test) until the owner authorizes real student data.
    </p>
  );
}

/** A field's calibration state as a symbol and words (never colour alone). */
export function CalibrationBadge({ field }: { field: Pick<VenueField, "calibration"> }) {
  const c = field.calibration;
  const q = c ? qualityText(c) : { symbol: "–", label: "Not calibrated", detail: "Where this field lies is not known yet." };
  const tone = !c ? "var(--text-2)" : c.quality === "check_points" || c.quality === "no_bearing" ? "var(--down)" : c.quality === "consistent" ? "var(--up)" : "var(--text-2)";
  return (
    <span className="inline-flex items-center gap-1 text-sm" data-testid="calibration-badge" title={q.detail}>
      <span aria-hidden="true" className="font-bold" style={{ color: tone }}>{q.symbol}</span>
      <span>{q.label}</span>
    </span>
  );
}
