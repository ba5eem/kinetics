import Link from "next/link";
import { AthleteList } from "@/components/athlete/AthleteList";

/** P05-M02: every athlete id seen in a session. */
export default function Page() {
  return (
    <main className="flex-1 w-full max-w-3xl mx-auto p-6 flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <Link href="/" className="min-h-11 inline-flex items-center self-start font-bold no-underline" style={{ color: "var(--text)" }} data-tip="Kinetics: go to the start page (sessions and teams)">Kinetics</Link>
        <h1 className="text-2xl font-bold tracking-tight">Athletes</h1>
        <p className="text-sm" style={{ color: "var(--text-2)" }}>
          Each athlete is the anonymous id their device was registered with. Open one to see their own history across sessions. Listed by
          name, not by any measurement.
        </p>
      </header>
      <AthleteList />
    </main>
  );
}
