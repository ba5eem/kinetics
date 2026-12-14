import { Suspense } from "react";
import { FieldView } from "@/components/fields/FieldView";

/** P07-M03: one field: where it lies, and calibrating it. */
export default function Page({ params }: PageProps<"/fields/[id]">) {
  return (
    <Suspense fallback={<p className="p-6">Loading field…</p>}>
      {params.then(({ id }) => (
        <FieldView id={id} />
      ))}
    </Suspense>
  );
}
