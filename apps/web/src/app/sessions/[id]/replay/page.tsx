import { Suspense } from "react";
import { Replay } from "@/components/Replay";

export default function Page({ params }: PageProps<"/sessions/[id]/replay">) {
  return (
    <main className="flex-1">
      <Suspense fallback={<p className="p-6">Loading recording…</p>}>
        {params.then(({ id }) => (
          <Replay sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
