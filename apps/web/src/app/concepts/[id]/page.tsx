import { redirect } from "next/navigation";
import { Suspense } from "react";

/** /concepts/<session> opens the refined A + B preview (P02-M03); the footer links to the others. */
export default function Page({ params }: PageProps<"/concepts/[id]">) {
  return (
    <Suspense fallback={null}>
      {params.then(({ id }) => {
        redirect(`/concepts/${encodeURIComponent(id)}/live`);
        return null;
      })}
    </Suspense>
  );
}
