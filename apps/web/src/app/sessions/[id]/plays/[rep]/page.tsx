import { Suspense } from "react";
import { RepView } from "@/components/execution/RepView";

/** P06-M04: one rep of a drawn play next to what was recorded. */
export default function Page({ params }: PageProps<"/sessions/[id]/plays/[rep]">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading the comparison…</p>}>
        {params.then(({ id, rep }) => (
          <RepView sessionId={id} repId={rep} />
        ))}
      </Suspense>
    </main>
  );
}
