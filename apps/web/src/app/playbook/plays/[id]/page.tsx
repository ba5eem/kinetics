import { Suspense } from "react";
import { PlayEditorPage } from "@/components/playbook/PlayEditorPage";

/** P06-M03: one play in the play editor (Field view, or Card with ?view=card). */
export default function Page({ params }: PageProps<"/playbook/plays/[id]">) {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading play…</p>}>{params.then(({ id }) => <PlayEditorPage playId={id} />)}</Suspense>
    </main>
  );
}
