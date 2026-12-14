import { Suspense } from "react";
import { AthleteView } from "@/components/athlete/AthleteView";

/** P05-M02: one athlete's history across sessions. */
export default function Page({ params }: PageProps<"/athletes/[id]">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading athlete…</p>}>
        {params.then(({ id }) => (
          <AthleteView athleteId={decodeURIComponent(id)} />
        ))}
      </Suspense>
    </main>
  );
}
