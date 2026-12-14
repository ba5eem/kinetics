import { Suspense } from "react";
import { ObservationsView } from "@/components/observations/ObservationsView";

/** P05-M04: explainable coaching observations for one session. */
export default function Page({ params }: PageProps<"/sessions/[id]/observations">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading observations…</p>}>
        {params.then(({ id }) => (
          <ObservationsView sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
