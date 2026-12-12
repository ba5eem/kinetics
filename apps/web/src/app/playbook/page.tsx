import { Suspense } from "react";
import { PlaybookHome } from "@/components/playbook/PlaybookHome";

/** P06-M03: play collections. */
export default function Page() {
  return (
    <main className="flex-1 flex flex-col">
      <Suspense fallback={<p className="p-6">Loading playbook…</p>}>
        <PlaybookHome />
      </Suspense>
    </main>
  );
}
