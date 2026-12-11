import { SessionList } from "@/components/SessionList";
import { StartSessionForm } from "@/components/StartSessionForm";

export default function Home() {
  return (
    <main className="flex-1 w-full max-w-3xl mx-auto p-6 flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-3xl font-bold tracking-tight">Kinetics</h1>
        <p style={{ color: "var(--text-2)" }}>by Cyclebyte · free, open-source sports intelligence · walking skeleton (P01-M03)</p>
      </header>
      <StartSessionForm />
      <section aria-labelledby="sessions" className="flex flex-col gap-3">
        <h2 id="sessions" className="text-lg font-semibold">Sessions</h2>
        <SessionList />
      </section>
    </main>
  );
}
