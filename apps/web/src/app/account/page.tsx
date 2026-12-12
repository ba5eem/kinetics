import type { Metadata } from "next";
import { AccountView } from "@/components/account/AccountView";

export const metadata: Metadata = { title: "Account · Kinetics" };

export default function AccountPage() {
  return (
    <main className="flex-1 w-full max-w-2xl mx-auto p-6 flex flex-col gap-4">
      <h1 className="text-3xl font-bold tracking-tight">Account</h1>
      <AccountView />
    </main>
  );
}
