import { Suspense } from "react";
import { TeamEditor } from "@/components/lab/TeamEditor";

export default function Page({ params }: PageProps<"/lab/teams/[id]">) {
  return (
    <Suspense fallback={<p className="p-6">Loading team…</p>}>
      {params.then(({ id }) => (
        <TeamEditor id={id} />
      ))}
    </Suspense>
  );
}
