// Portal layout: standalone, no app shell, no nav (read-only doctor portal).
export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <main id="main-content" className="min-h-screen" style={{ background: "var(--pr-surface-raised)" }}>
      {children}
    </main>
  );
}
