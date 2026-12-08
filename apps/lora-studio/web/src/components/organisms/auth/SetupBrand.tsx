import { StackMark } from "@/components/organisms/chrome/StackMark";
import { t } from "@/i18n";

/**
 * The product mark at hero size, heading first-time setup. Each finished step sets one
 * piece and opening the studio lands the red block, so the mark builds as the studio
 * does. The pieces are decorative: the card's "Step n of 3" says the same in words.
 */
export function SetupBrand({ piecesSet }: { piecesSet: number }) {
  return (
    <h1 className="m-0 flex flex-col items-center gap-3 font-display text-400 font-bold tracking-tight text-foreground [view-transition-name:brand]">
      <StackMark set={piecesSet} className="size-[48px]" />
      <span className="text-center">
        {t("app.suite")} {t("app.name")}
      </span>
    </h1>
  );
}
