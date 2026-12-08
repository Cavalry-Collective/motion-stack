import type { ReactNode } from "react";

import { Skeleton } from "@/components/atoms/Skeleton";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

import { TileGrid } from "./Tile";

/**
 * The loading-state wrappers every data-backed section shares: an announced
 * status for assistive tech plus skeleton blocks that match the final layout
 * (apps/lora-studio/web/CLAUDE.md "Interaction feedback & perceived performance").
 */
function LoadingStatus() {
  return (
    <span className="sr-only" role="status">
      {t("state.loading")}
    </span>
  );
}

/** Block skeletons in the page's vertical rhythm — pass children shaped like the final content. */
export function SkeletonGroup({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("grid gap-3", className)}>
      <LoadingStatus />
      {children}
    </div>
  );
}

/** The tile-grid loading state every gallery screen uses. */
export function SkeletonTiles({
  count = 6,
  size,
  className,
}: {
  count?: number;
  size?: "md" | "sm" | "xs";
  className?: string;
}) {
  return (
    <TileGrid size={size} className={className}>
      <LoadingStatus />
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} className="aspect-square" />
      ))}
    </TileGrid>
  );
}
