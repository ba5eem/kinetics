import { redirect } from "next/navigation";
import { Suspense } from "react";

/** /concepts/<session> opens concept A; the header switches between A, B and C. */
export default function Page({ params }: PageProps<"/concepts/[id]">) {
  return (
    <Suspense fallback={null}>
      {params.then(({ id }) => {
        redirect(`/concepts/${encodeURIComponent(id)}/instrument`);
        return null;
      })}
    </Suspense>
  );
}
