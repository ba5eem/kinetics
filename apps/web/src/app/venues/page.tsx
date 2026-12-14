import { Suspense } from "react";
import { VenuesHome } from "@/components/fields/VenuesHome";

/** P07-M03: venues and their fields. */
export default function Page() {
  return (
    <Suspense fallback={<p className="p-6">Loading venues…</p>}>
      <VenuesHome />
    </Suspense>
  );
}
