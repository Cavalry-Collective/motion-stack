import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * The "Advanced" reveal used across the wizard (design/app.css `.disclosure`).
 * Radix Collapsible carries the button semantics and `aria-expanded`; the content
 * stays in the accessibility tree only while open.
 */
export type DisclosureProps = {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  /** Controlled open state, for a reveal kept in the address. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Show the content with no way to collapse it. Read-only surfaces pass this: they
   * disable every control underneath them, which would otherwise disable this trigger
   * too and leave a button that cannot open what it names (review round 9).
   */
  forceOpen?: boolean;
  className?: string;
};

export function Disclosure({
  summary,
  children,
  defaultOpen = false,
  open,
  onOpenChange,
  forceOpen = false,
  className,
}: DisclosureProps) {
  if (forceOpen) {
    return (
      <div className={cn("border-t border-border pt-3", className)}>
        <p className="m-0 text-200 font-medium text-foreground">{summary}</p>
        <div className="mt-3 grid gap-3">{children}</div>
      </div>
    );
  }

  return (
    <Collapsible.Root
      defaultOpen={defaultOpen}
      open={open}
      onOpenChange={onOpenChange}
      className={cn("border-t border-border pt-3", className)}
    >
      <Collapsible.Trigger
        className="group flex w-full cursor-pointer items-center gap-2 text-200 font-medium text-foreground"
      >
        <ChevronRight
          aria-hidden
          className="size-(--icon-size-sm) text-muted-foreground group-data-[state=open]:hidden"
        />
        <ChevronDown
          aria-hidden
          className="hidden size-(--icon-size-sm) text-muted-foreground group-data-[state=open]:block"
        />
        {summary}
      </Collapsible.Trigger>
      <Collapsible.Content className="mt-3 grid gap-3">{children}</Collapsible.Content>
    </Collapsible.Root>
  );
}
