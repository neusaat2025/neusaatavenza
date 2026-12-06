import { Skeleton } from "./Skeleton";

export function SkeletonTable({
  rowCount = 6,
  colCount = 5,
}: {
  rowCount?: number;
  colCount?: number;
}) {
  return (
    <div
      aria-busy
      aria-label="Loading table"
      className="rounded-[var(--pr-radius-lg)] border overflow-hidden"
      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
    >
      <div
        className="grid gap-4 px-5 py-3 border-b"
        style={{
          gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))`,
          borderColor: "var(--pr-border)",
          background: "var(--pr-surface-raised)",
        }}
      >
        {Array.from({ length: colCount }).map((_, i) => (
          <Skeleton key={i} variant="text" width="60%" height={10} />
        ))}
      </div>
      {Array.from({ length: rowCount }).map((_, r) => (
        <div
          key={r}
          className="grid gap-4 px-5 py-4 border-b last:border-b-0"
          style={{
            gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))`,
            borderColor: "var(--pr-border)",
          }}
        >
          {Array.from({ length: colCount }).map((_, c) => (
            <Skeleton key={c} variant="text" width={c === 0 ? "80%" : "55%"} height={12} />
          ))}
        </div>
      ))}
    </div>
  );
}
