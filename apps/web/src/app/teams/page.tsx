import { Suspense } from "react";
import { TeamsHome } from "@/components/teams/TeamsHome";

/** P07-M02: teams. */
export default function Page() {
  return (
    <Suspense fallback={<p className="p-6">Loading teams…</p>}>
      <TeamsHome />
    </Suspense>
  );
}
