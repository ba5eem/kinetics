import type { Metadata } from "next";
import { EnrollDevice } from "@/components/enroll/EnrollDevice";

export const metadata: Metadata = { title: "Join a session · Kinetics", referrer: "no-referrer" };

/** P07-M04: a device joins a session with a code from its coach. Open without an account. */
export default function EnrollPage() {
  return (
    <main className="flex-1 w-full">
      <EnrollDevice />
    </main>
  );
}
