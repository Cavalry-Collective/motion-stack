/**
 * The type of a stage card's own heading and the line that introduces it, so every card on
 * a stage reads at one scale: the heading at --font-size-400, the intro at --font-size-200.
 */
export const CARD_HEADING = "m-[0px] text-400 font-semibold";
export const CARD_INTRO = "m-[0px] text-200 text-muted-foreground";

/**
 * The stage's one text-link look, for links and link-styled buttons alike: body-small
 * text, underlined, at least a fingertip tall on a phone.
 */
export const TEXT_LINK = "text-200 underline max-sm:inline-flex max-sm:min-h-(--touch-target-min) max-sm:items-center";
