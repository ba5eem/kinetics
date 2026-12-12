import Link from "next/link";
import { SessionList } from "@/components/SessionList";
import { StartSessionForm } from "@/components/StartSessionForm";
import { CoachOnly } from "@/components/account/CoachOnly";

export default function Home() {
  return (
    <main className="flex-1 w-full max-w-3xl mx-auto p-6 flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-3xl font-bold tracking-tight">Kinetics</h1>
        <p style={{ color: "var(--text-2)" }}>by Cyclebyte · free, open-source sports intelligence · your organization’s sessions, plays and athletes</p>
      </header>
      <CoachOnly note="Starting a session needs the coach role.">
        <StartSessionForm />
      </CoachOnly>
      <p className="text-sm">
        <Link href="/teams" className="underline font-semibold" data-tip="Teams: your teams, seasons, rosters, device assignments, practices and games">Teams</Link>: seasons, rosters
        with school IDs and jersey numbers, device assignments, practices and games, attendance, notes and substitutions.
      </p>
      <p className="text-sm">
        <Link href="/venues" className="underline font-semibold" data-tip="Venues: your venues and fields, and where each field lies (calibration)">Venues</Link>: fields with their size and
        orientation, calibrated from measured corners, for sessions to start on.
      </p>
      <p className="text-sm">
        <Link href="/lab" className="underline font-semibold" data-tip="Simulation Lab: open the lab to build synthetic teams and run simulated sessions">Simulation Lab</Link>: virtual teams, scenarios, simulated
        devices and failures, speed control, export and reproducible runs (synthetic data only).
      </p>
      <p className="text-sm">
        <Link href="/athletes" className="underline font-semibold" data-tip="Athletes: open the list of athletes, each with their own history across sessions">Athletes</Link>: each athlete&apos;s own history across sessions, records, sprints
        and comparisons.
      </p>
      <p className="text-sm">
        <Link href="/team" className="underline font-semibold" data-tip="Team across sessions: a team's or position group's medians session by session, with sample sizes and uncertainty">Team across sessions</Link>: a
        group&apos;s workload and intensity session by session, with n, missing data and uncertainty.
      </p>
      <p className="text-sm">
        <Link href="/playbook" className="underline font-semibold" data-tip="Playbook: collections of plays, drawn in three design previews (P06-M03)">Playbook</Link>: formations, routes, notes and
        animated plays in collections (design previews A, B and C).
      </p>
      <section aria-labelledby="sessions" className="flex flex-col gap-3">
        <h2 id="sessions" className="text-lg font-semibold">Sessions</h2>
        <SessionList />
      </section>
    </main>
  );
}
