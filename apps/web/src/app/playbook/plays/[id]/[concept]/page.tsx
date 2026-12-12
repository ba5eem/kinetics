import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PlayCard } from "@/components/playbook/PlayCard";
import { Timeline } from "@/components/playbook/Timeline";
import { Whiteboard } from "@/components/playbook/Whiteboard";

const VIEWS = { whiteboard: Whiteboard, card: PlayCard, timeline: Timeline } as const;

/** P06-M03: one play in one of the three playbook design previews (A whiteboard, B play card, C timeline). */
export default function Page({ params }: PageProps<"/playbook/plays/[id]/[concept]">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading play…</p>}>
        {params.then(({ id, concept }) => {
          const View = VIEWS[concept as keyof typeof VIEWS];
          if (!View) notFound();
          return <View playId={id} />;
        })}
      </Suspense>
    </main>
  );
}
