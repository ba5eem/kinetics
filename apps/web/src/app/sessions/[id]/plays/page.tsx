import { Suspense } from "react";
import { PlayRepsView } from "@/components/execution/PlayRepsView";

/** P06-M04: the plays run in a session, compared with the playbook. */
export default function Page({ params }: PageProps<"/sessions/[id]/plays">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading the plays of this session…</p>}>
        {params.then(({ id }) => (
          <PlayRepsView sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
