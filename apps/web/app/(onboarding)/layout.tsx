export default function OnboardingLayout({ children }: { children: React.ReactNode }) {
  return (
    <main
      id="main-content"
      className="pr-aurora-bg min-h-screen flex items-center justify-center px-4 py-10"
    >
      <div className="w-full max-w-2xl">{children}</div>
    </main>
  );
}
