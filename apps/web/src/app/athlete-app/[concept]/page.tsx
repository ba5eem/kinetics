import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AthleteAppPreview } from "@/components/athlete-app/AthleteAppPreview";
import { APP_CONCEPTS, type AppConceptId } from "@/components/athlete-app/catalog";

export const metadata: Metadata = { title: "Athlete app concepts · Kinetics" };

/** P08-M02: functional design concepts of the iPhone athlete app, in a simulated phone. Not the app itself. */
export default function Page({ params }: PageProps<"/athlete-app/[concept]">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading concept…</p>}>
        {params.then(({ concept }) => {
          if (!APP_CONCEPTS.some((c) => c.id === concept)) notFound();
          return <AthleteAppPreview concept={concept as AppConceptId} />;
        })}
      </Suspense>
    </main>
  );
}
