import { Suspense } from "react";
import { RunView } from "@/components/lab/RunView";

export default function Page({ params }: PageProps<"/lab/runs/[id]">) {
  return (
    <Suspense fallback={<p className="p-6">Loading simulation…</p>}>
      {params.then(({ id }) => (
        <RunView id={id} />
      ))}
    </Suspense>
  );
}
