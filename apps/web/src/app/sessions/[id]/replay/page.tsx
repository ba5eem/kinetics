import { Suspense } from "react";
import { ReplayView } from "@/components/replay/ReplayView";

export default function Page({ params }: PageProps<"/sessions/[id]/replay">) {
  return (
    <main className="flex-1">
      <Suspense fallback={<p className="p-6">Loading recording…</p>}>
        {params.then(({ id }) => (
          <ReplayView sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
