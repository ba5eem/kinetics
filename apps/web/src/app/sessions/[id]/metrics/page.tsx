import { Suspense } from "react";
import { MetricsView } from "@/components/metrics/MetricsView";

/** P05-M01: foundational metrics for a session or a drill. */
export default function Page({ params }: PageProps<"/sessions/[id]/metrics">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading metrics…</p>}>
        {params.then(({ id }) => (
          <MetricsView sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
