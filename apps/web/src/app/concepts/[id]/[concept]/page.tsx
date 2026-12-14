import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ConceptPage } from "@/components/concepts/ConceptPage";
import { CONCEPTS, type ConceptId } from "@/components/concepts/catalog";

export default function Page({ params }: PageProps<"/concepts/[id]/[concept]">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading concept…</p>}>
        {params.then(({ id, concept }) => {
          if (!CONCEPTS.some((c) => c.id === concept)) notFound();
          return <ConceptPage sessionId={id} concept={concept as ConceptId} />;
        })}
      </Suspense>
    </main>
  );
}
