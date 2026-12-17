import React from "react";

export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-xl bg-[var(--surface-elevated)] ${className}`}
    />
  );
}

export function TableSkeletonRows({
  rows = 5,
  cols = 5,
  px = "px-5",
  py = "py-3.5",
}: {
  rows?: number;
  cols?: number;
  px?: string;
  py?: string;
}) {
  return (
    <>
      {Array.from({ length: rows }).map((_, rIdx) => (
        <tr key={rIdx} aria-hidden="true">
          {Array.from({ length: cols }).map((__, cIdx) => (
            <td key={cIdx} className={`${px} ${py}`}>
              <Skeleton
                className={`h-4 ${
                  cIdx === 0 ? "w-36" : cIdx === cols - 1 ? "w-20 ml-auto" : "w-24"
                }`}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function CardGridSkeleton({
  count = 4,
  cols = "grid-cols-1 md:grid-cols-2",
  height = "h-44",
}: {
  count?: number;
  cols?: string;
  height?: string;
}) {
  return (
    <div className={`grid ${cols} gap-4`} aria-hidden="true">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className={`border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 shadow-[var(--card-shadow)] space-y-3 ${height}`}
        >
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-6 w-16 rounded-full" />
          </div>
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}
