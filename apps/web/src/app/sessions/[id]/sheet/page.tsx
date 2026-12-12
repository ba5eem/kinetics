import { Suspense } from "react";
import { SessionSheetView } from "@/components/teams/SessionSheetView";

/** P07-M02: attendance, notes, substitutions and drills of one session. */
export default function Page({ params }: PageProps<"/sessions/[id]/sheet">) {
  return (
    <Suspense fallback={<p className="p-6">Loading session record…</p>}>
      {params.then(({ id }) => (
        <SessionSheetView sessionId={id} />
      ))}
    </Suspense>
  );
}
