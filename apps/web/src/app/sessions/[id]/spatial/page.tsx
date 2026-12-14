import { Suspense } from "react";
import { SpatialView } from "@/components/spatial/SpatialView";

/** P06-M02: spatial analytics for one session, drill or time range. */
export default function Page({ params }: PageProps<"/sessions/[id]/spatial">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading spatial analysis…</p>}>
        {params.then(({ id }) => (
          <SpatialView sessionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
