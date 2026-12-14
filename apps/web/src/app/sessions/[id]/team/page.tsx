import { Suspense } from "react";
import { TeamReport } from "@/components/team/TeamReport";

/** P05-M03: the team report for one session. */
export default function Page({ params }: PageProps<"/sessions/[id]/team">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading team report…</p>}>
        {params.then(({ id }) => (
          <TeamReport sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
