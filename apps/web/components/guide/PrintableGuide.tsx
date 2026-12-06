import { ACTORS, GLOSSARY, PLATFORMS, type Chapter } from "@/lib/guide/workflows";

/**
 * The whole guide as plain numbered steps, for paper. Hidden on screen; the
 * interactive page hides itself when printing, so one prints in place of the
 * other.
 */
export function PrintableGuide({ appName, chapters }: { appName: string; chapters: Chapter[] }) {
  return (
    <div className="hidden space-y-8 text-black print:block">
      <h1 className="text-2xl font-semibold">How {appName} works</h1>
      {chapters.map((c) => (
        <section key={c.id} className="space-y-4">
          <h2 className="text-xl font-semibold">{c.title}</h2>
          <p className="text-sm">{c.summary}</p>
          {c.journeys.map((j) => (
            <div key={j.id} className="space-y-2" style={{ breakInside: "avoid" }}>
              <h3 className="text-base font-semibold">{j.title}</h3>
              <p className="text-sm italic">{j.purpose}</p>
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                {j.steps.map((s, i) => (
                  <li key={i}>
                    <strong>{ACTORS[s.actor].label}</strong> ({PLATFORMS[s.platform]}): {s.detail}
                    {s.state ? ` Status: ${s.state}.` : ""}
                    {s.branches ? ` Outcomes: ${s.branches.map((b) => `${b.label} → ${b.result}`).join("; ")}.` : ""}
                  </li>
                ))}
              </ol>
              <p className="text-sm"><strong>Outcome:</strong> {j.outcome}</p>
              <p className="text-sm"><strong>Why it matters:</strong> {j.benefit}</p>
            </div>
          ))}
        </section>
      ))}
      <section className="space-y-2" style={{ breakInside: "avoid" }}>
        <h2 className="text-xl font-semibold">Terms</h2>
        <dl className="space-y-1 text-sm">
          {GLOSSARY.map((g) => (
            <div key={g.term}><dt className="inline font-semibold">{g.term}: </dt><dd className="inline">{g.meaning}</dd></div>
          ))}
        </dl>
      </section>
    </div>
  );
}
