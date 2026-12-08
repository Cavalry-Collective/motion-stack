import type { ReactNode } from "react";

import { cn } from "@/lib/cn";
import { Link } from "@/lib/navigation";

/**
 * The lit-tab destination link the chrome uses (design/app.css `.mainnav`): quiet
 * until hovered, on the accent surface with an inset rule when it is the current page.
 * Current is a selected state, so it takes neutral emphasis, as the studio's stage rail
 * does (specs/010-redesign FR-030).
 * `edge` is which side the rule runs along — `bottom` in a horizontal bar,
 * `start` when the same language is turned on its side in a vertical rail (a
 * background shift alone is invisible against `--muted`). `rail` is a rail that lies as
 * a row on a narrow screen and stands as a column from `lg`, so its rule moves with it.
 * `viewTransition` runs the move inside the browser's View Transition API, for a rail
 * whose current marker slides to the new entry (styles/globals.css).
 */
export function NavLink({
  href,
  active,
  edge = "bottom",
  viewTransition,
  className,
  children,
}: {
  href: string;
  active: boolean;
  edge?: "bottom" | "start" | "rail";
  viewTransition?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      viewTransition={viewTransition}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 rounded-1 px-2 text-200 leading-tight font-medium",
        "text-muted-foreground no-underline hover:bg-muted hover:text-foreground",
        "aria-[current=page]:bg-accent aria-[current=page]:text-foreground",
        edge === "bottom" && "py-1 aria-[current=page]:shadow-[inset_0_calc(-1*var(--border-2))_0_var(--foreground)]",
        edge === "start" && "py-2 aria-[current=page]:shadow-[inset_var(--border-2)_0_0_var(--foreground)]",
        edge === "rail" && [
          "py-2 whitespace-nowrap aria-[current=page]:shadow-[inset_0_calc(-1*var(--border-2))_0_var(--foreground)]",
          "lg:whitespace-normal lg:aria-[current=page]:shadow-[inset_var(--border-2)_0_0_var(--foreground)]",
        ],
        className,
      )}
    >
      {children}
    </Link>
  );
}
