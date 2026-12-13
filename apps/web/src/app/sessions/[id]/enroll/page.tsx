import { Suspense } from "react";
import { EnrollmentView } from "@/components/enroll/EnrollmentView";

/** P07-M04: invitations, session codes, approvals, consent records and the session's devices. */
export default function Page({ params }: PageProps<"/sessions/[id]/enroll">) {
  return (
    <Suspense fallback={<p className="p-6">Loading enrollment…</p>}>
      {params.then(({ id }) => (
        <EnrollmentView sessionId={id} />
      ))}
    </Suspense>
  );
}
