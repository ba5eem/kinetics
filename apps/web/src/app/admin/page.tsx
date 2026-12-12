import type { Metadata } from "next";
import { AdminView } from "@/components/account/AdminView";

export const metadata: Metadata = { title: "Administration · Kinetics" };

export default function AdminPage() {
  return (
    <main className="flex-1 w-full max-w-5xl mx-auto p-6 flex flex-col gap-4">
      <h1 className="text-3xl font-bold tracking-tight">Administration</h1>
      <AdminView />
    </main>
  );
}
