import type { Metadata } from "next";
import { SignInForm } from "@/components/account/SignInForm";

export const metadata: Metadata = { title: "Sign in · Kinetics" };

export default function SignInPage() {
  return (
    <main className="flex-1 w-full max-w-md mx-auto p-6 flex flex-col gap-4 justify-center">
      <p className="text-sm font-semibold" style={{ color: "var(--text-2)" }}>Kinetics by Cyclebyte</p>
      <SignInForm />
    </main>
  );
}
