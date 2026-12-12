import { Suspense } from "react";
import { TeamView } from "@/components/teams/TeamView";

/** P07-M02: one team and its seasons. */
export default function Page({ params }: PageProps<"/teams/[id]">) {
  return (
    <Suspense fallback={<p className="p-6">Loading team…</p>}>
      {params.then(({ id }) => (
        <TeamView id={id} />
      ))}
    </Suspense>
  );
}
