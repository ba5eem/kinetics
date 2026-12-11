import { Suspense } from "react";
import { LiveSession } from "@/components/LiveSession";

export default function Page({ params }: PageProps<"/sessions/[id]">) {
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
