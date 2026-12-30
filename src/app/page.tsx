export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-16">
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
          SignalFlow AI
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
          Foundation Initialized
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
          Core configuration, Tailwind v4 design tokens, and framework-agnostic shared
          primitives are ready. The full 6-page application shell renders in subsequent steps.
        </p>
      </div>
    </main>
  );
}
