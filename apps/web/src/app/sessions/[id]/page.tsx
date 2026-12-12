import { Suspense } from "react";
import { LiveView } from "@/components/live/LiveView";

/** P04-M01: the production live coaching view. */
export default function Page({ params }: PageProps<"/sessions/[id]">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading session…</p>}>
        {params.then(({ id }) => (
          <LiveView sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
