import { Suspense } from "react";
import { LiveSession } from "@/components/LiveSession";

/** The walking-skeleton device table (P01): every device's raw state and data-quality counters. */
export default function Page({ params }: PageProps<"/sessions/[id]/data">) {
  return (
    <main className="flex-1">
      <Suspense fallback={<p className="p-6">Loading session…</p>}>
        {params.then(({ id }) => (
          <LiveSession sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
