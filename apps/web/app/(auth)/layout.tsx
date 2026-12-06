import { AvenzaLogo } from "@/components/brand/AvenzaLogo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main
      id="main-content"
      className="pr-aurora-bg min-h-screen flex items-center justify-center px-4 py-6 lg:px-6"
    >
      <div className="pr-auth-stage">
        <section className="pr-auth-aside flex flex-col justify-between gap-10">
          <div>
            <div className="mb-6"><AvenzaLogo size={72} animated /></div>
            <div className="pr-auth-eyebrow inline-flex items-center gap-3 rounded-full border px-4 py-2 text-xs font-semibold tracking-[0.18em] uppercase">
              Neusaat Avenza
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--pr-accent-400)]" aria-hidden />
              Control Tower
            </div>
            <h1 className="mt-6 max-w-xl text-4xl font-semibold leading-[1.02] sm:text-5xl">
              Run the field force from one calm, modern operating view.
            </h1>
            <p className="pr-auth-description mt-5 max-w-lg text-sm leading-6 sm:text-base">
              Headquarter planning, doctor operations, HRMS sync, route intelligence, inventory control, and compliance signals in one place.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <AuthMetric value="24/7" label="Live rep visibility" />
            <AuthMetric value="GPS" label="Verified field visits" />
            <AuthMetric value="GPS" label="Integrity-backed execution" />
          </div>
        </section>

        <section className="pr-auth-panel">{children}</section>
      </div>
    </main>
  );
}

function AuthMetric({ value, label }: { value: string; label: string }) {
  return (
    <div className="pr-auth-metric rounded-(--pr-radius-sm) border px-4 py-3">
      <div className="text-xl font-semibold">{value}</div>
      <div className="pr-auth-metric-label mt-1 text-xs leading-5">{label}</div>
    </div>
  );
}
