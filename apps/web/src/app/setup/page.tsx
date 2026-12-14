import type { Metadata } from "next";
import { SetupForm } from "@/components/account/SetupForm";

export const metadata: Metadata = { title: "Set up · Kinetics" };

export default function SetupPage() {
  return (
    <main className="flex-1 w-full max-w-md mx-auto p-6 flex flex-col gap-4 justify-center">
      <p className="text-sm font-semibold" style={{ color: "var(--text-2)" }}>Kinetics by Cyclebyte · first run</p>
      <SetupForm />
    </main>
  );
}
