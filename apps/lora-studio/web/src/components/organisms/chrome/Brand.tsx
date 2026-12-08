import { t } from "@/i18n";
import { cn } from "@/lib/cn";
import { Link } from "@/lib/navigation";
import { routes } from "@/lib/routes";

import { StackMark } from "./StackMark";

/**
 * The product mark. A heading on the login screen, a home link in the topbar, so the
 * mark and wordmark never drift apart. LoRA Studio is a Motion Stack tool in Cavalry's
 * stack family, so it borrows Visual Stack's mark and its "<suite> <tool>" name.
 */
export function Brand({ asHeading = false, className }: { asHeading?: boolean; className?: string }) {
  const content = (
    <>
      <StackMark />
      {/* On a phone the suite word is left to screen readers, so the top bar keeps to
          one line. */}
      <span>
        <span className="max-sm:sr-only">{t("app.suite")} </span>
        {t("app.name")}
      </span>
    </>
  );

  const shared = cn(
    "inline-flex items-center gap-2 whitespace-nowrap font-display font-bold tracking-tight",
    "text-foreground no-underline",
    // One brand is on screen at a time, so after sign-in the mark glides from the card
    // to the top bar.
    "[view-transition-name:brand]",
    className,
  );

  if (asHeading) {
    return <h1 className={cn(shared, "m-0 justify-center text-400")}>{content}</h1>;
  }

  return (
    <Link href={routes.workflows()} className={cn(shared, "hover:text-foreground")}>
      {content}
    </Link>
  );
}
