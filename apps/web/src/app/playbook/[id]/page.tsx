import { Suspense } from "react";
import { CollectionView } from "@/components/playbook/CollectionView";

/** P06-M03: the plays of one collection. */
export default function Page({ params }: PageProps<"/playbook/[id]">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading collection…</p>}>
        {params.then(({ id }) => (
          <CollectionView collectionId={id} />
        ))}
      </Suspense>
    </main>
  );
}
