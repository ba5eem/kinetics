import type { Metadata } from "next";
import { Publisher } from "@/components/Publisher";

export const metadata: Metadata = { title: "Phone publisher · Kinetics" };

export default function PublishPage() {
  return (
    <main className="flex-1 w-full">
      <Publisher />
    </main>
  );
}
