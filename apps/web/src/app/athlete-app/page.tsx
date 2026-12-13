import { redirect } from "next/navigation";
import { Suspense } from "react";

/** P08-M02: the athlete-app design previews open on concept A (keeping ?theme=); the page links to the others. */
export default function Page({ searchParams }: PageProps<"/athlete-app">) {
  return (
    <Suspense fallback={null}>
      {searchParams.then(({ theme }) => {
        redirect(`/athlete-app/guided${typeof theme === "string" && /^(light|dark|outdoor)$/.test(theme) ? `?theme=${theme}` : ""}`);
        return null;
      })}
    </Suspense>
  );
}
