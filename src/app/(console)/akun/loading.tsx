import { Skeleton, SkeletonRows } from "@/components/console/ui";

export default function ConsoleAccountLoading() {
  return (
    <div role="status" aria-live="polite" className="cx-fade-in space-y-5">
      <span className="sr-only">Memuat halaman dashboard…</span>
      <Skeleton className="h-9 w-48 rounded-lg" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="cx-panel space-y-3 p-5">
          <Skeleton className="h-3.5 w-28 rounded-md" />
          <Skeleton className="h-8 w-36 rounded-md" />
          <Skeleton className="h-3 w-44 rounded-md" />
        </div>
        <div className="cx-panel space-y-3 p-5">
          <Skeleton className="h-3.5 w-28 rounded-md" />
          <Skeleton className="h-8 w-32 rounded-md" />
          <Skeleton className="h-3 w-40 rounded-md" />
        </div>
        <div className="cx-panel hidden space-y-3 p-5 lg:block">
          <Skeleton className="h-3.5 w-28 rounded-md" />
          <Skeleton className="h-8 w-36 rounded-md" />
          <Skeleton className="h-3 w-40 rounded-md" />
        </div>
      </div>
      <div className="cx-panel overflow-hidden">
        <div className="border-b border-stone-200 px-5 py-4 sm:px-6">
          <Skeleton className="h-4 w-40 rounded-md" />
        </div>
        <SkeletonRows rows={4} />
      </div>
    </div>
  );
}
