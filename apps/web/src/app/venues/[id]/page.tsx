import { Suspense } from "react";
import { VenueView } from "@/components/fields/VenueView";

/** P07-M03: one venue and its fields. */
export default function Page({ params }: PageProps<"/venues/[id]">) {
  return (
    <Suspense fallback={<p className="p-6">Loading venue…</p>}>
      {params.then(({ id }) => (
        <VenueView id={id} />
      ))}
    </Suspense>
  );
}
