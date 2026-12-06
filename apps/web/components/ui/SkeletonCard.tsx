import { Skeleton } from "./Skeleton";

export function SkeletonCard() {
  return (
    <div
      aria-busy
      aria-label="Loading metric"
      className="rounded-[var(--pr-radius-lg)] border p-5"
      style={{
        borderColor: "var(--pr-border)",
        background: "var(--pr-surface)",
      }}
    >
      <div className="flex items-start justify-between mb-4">
        <Skeleton variant="text" width={90} height={11} />
        <Skeleton variant="circle" width={28} height={28} />
      </div>
      <Skeleton variant="text" width={120} height={28} />
      <div className="mt-3">
        <Skeleton variant="rect" height={36} />
      </div>
      <div className="mt-3">
        <Skeleton variant="text" width={70} height={10} />
      </div>
    </div>
  );
}
