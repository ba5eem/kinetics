import Link from "next/link";
import type { ReactNode } from "react";

/** Shared pieces of the team screens (P07-M02): walking-skeleton styling, light theme, Direction D type. */

export function TeamsHeader({ trail, title, chips }: { trail: { href: string; label: string; tip: string }[]; title: string; chips?: ReactNode }) {
  return (
    <header className="flex flex-col gap-1 min-w-0 [overflow-wrap:anywhere]">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm">
        <Link href="/" className="min-h-11 inline-flex items-center font-bold no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
        <span aria-hidden="true" style={{ color: "var(--text-2)" }}>›</span>
        <Link href="/teams" className="min-h-11 min-w-11 px-1 inline-flex items-center underline" data-tip="Teams: all of your organization's teams">Teams</Link>
        {trail.map((t) => (
          <span key={t.href} className="inline-flex items-center gap-1 min-w-0 max-w-full">
            <span aria-hidden="true" style={{ color: "var(--text-2)" }}>›</span>
            <Link href={t.href} className="min-h-11 min-w-11 px-1 inline-flex items-center underline" data-tip={t.tip}>{t.label}</Link>
          </span>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight min-w-0">{title}</h1>
        {chips}
      </div>
    </header>
  );
}

export function TeamsNotice() {
  return (
    <p className="text-xs rounded-xl px-3 py-2" style={{ color: "var(--warn-fg)", background: "var(--warn-bg)" }} data-testid="teams-notice">
      <b>SYNTHETIC ROSTERS ONLY.</b> Until the owner authorizes real student data, every team, athlete and session here is
      synthetic: do not enter real students’ names or IDs. Athletes are identified by a school ID the school controls; no
      email address is ever asked for.
    </p>
  );
}
