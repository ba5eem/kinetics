import { Suspense } from "react";
import { TeamTrends } from "@/components/team/TeamTrends";

/** P05-M03: a team's sessions over time. */
export default function Page() {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading…</p>}>
        <TeamTrends />
      </Suspense>
    </main>
  );
}
