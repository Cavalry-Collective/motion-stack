import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * The page frame — the single owner of the screen gutter, max width and page rhythm
 * (design/app.css `.page`; apps/lora-studio/web/CLAUDE.md "Page layout & design tokens").
 * A screen never re-composes `mx-auto max-w-… px-…` itself.
 */
export type PageProps = HTMLAttributes<HTMLElement> & {
  width?: "content" | "narrow";
};

export function Page({ className, width = "content", ...props }: PageProps) {
  return (
    <main
      id="main"
      className={cn(
        "mx-auto w-full px-(--gutter-screen) pt-5 pb-6",
        width === "narrow" ? "max-w-narrow" : "max-w-content",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The chrome-less variant behind login (design/app.css `.page--utility`): one
 * centred column, no topbar. `100svh` rather than `vh` so mobile browser UI can't
 * push the card off-screen (apps/lora-studio/web/CLAUDE.md "Responsive layout").
 *
 * `align="top"` pins the column near the top instead of the middle, for a card whose
 * height changes step by step (sign-in, setup): centred, each step would move the mark.
 */
export function UtilityPage({
  className,
  align = "center",
  ...props
}: HTMLAttributes<HTMLElement> & { align?: "center" | "top" }) {
  return (
    <main
      id="main"
      className={cn(
        "mx-auto grid min-h-[100svh] w-full max-w-narrow",
        align === "top" ? "content-start justify-items-center pt-[12svh] pb-6" : "place-items-center py-6",
        "px-(--gutter-screen)",
        className,
      )}
      {...props}
    />
  );
}

/**
 * design/app.css `.page-header` — the title block plus its trailing actions, with
 * the one page-title gap the archetype fixes.
 */
export function PageHeader({
  title,
  description,
  actions,
  headingLevel = "h1",
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  headingLevel?: "h1" | "h2";
  className?: string;
}) {
  const Heading = headingLevel;

  return (
    <div className={cn("mb-(--page-title-gap) flex flex-wrap items-start gap-3", className)}>
      <div className="min-w-0">
        <Heading className="m-0 font-display text-500 leading-tight font-bold tracking-tight text-balance max-sm:text-400">
          {title}
        </Heading>
        {description ? (
          <p className="mt-1 mb-0 max-w-(--measure) text-200 text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="ml-auto flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
