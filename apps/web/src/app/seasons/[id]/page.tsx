import { Suspense } from "react";
import { SeasonView } from "@/components/teams/SeasonView";

/** P07-M02: a season's roster, practices and games. */
export default function Page({ params }: PageProps<"/seasons/[id]">) {
  return (
    <Suspense fallback={<p className="p-6">Loading season…</p>}>
      {params.then(({ id }) => (
        <SeasonView id={id} />
      ))}
    </Suspense>
  );
}
