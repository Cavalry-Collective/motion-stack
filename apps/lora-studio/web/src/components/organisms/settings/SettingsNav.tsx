import { useEffect, useRef, useState } from "react";

import { StatusDot } from "@/components/atoms/StatusDot";
import { NavLink } from "@/components/molecules/NavLink";
import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { routes, SETTINGS_SECTIONS } from "@/lib/routes";
import type { SettingsSection } from "@/lib/routes";
import { cn } from "@/lib/cn";
import { FADE_RIGHT_EDGE_CLASS, revealSideways, useMoreToTheRight } from "@/lib/use-sideways-scroll";

const SECTION_LABEL_KEY: Record<SettingsSection, MessageKey> = {
  generate: "settings.section_generate",
  "coverage-axes": "settings.section_axes",
  captions: "settings.section_captions",
  listing: "settings.section_listing",
  training: "settings.section_training",
  connections: "settings.section_connections",
  checkpoints: "settings.section_checkpoints",
  workers: "settings.section_workers",
  appearance: "settings.section_appearance",
  access: "settings.section_access",
};

export function sectionLabel(section: SettingsSection): string {
  return t(SECTION_LABEL_KEY[section]);
}

/**
 * The section rail beside Settings, laid out on the same two-column grid as the
 * wizard's sub-step rail (WizardSubStepper) — plain destinations, so no step dots or
 * connector. From `lg` it is a column beside the content; below `lg` it is one row
 * above it that scrolls sideways, so a phone reaches the settings without first
 * scrolling past ten stacked links (NavLink `edge="rail"` moves the rule with it).
 *
 * Real links rather than buttons: a section is in the URL, so it is worth
 * right-clicking, bookmarking and going Back out of.
 *
 * `dirtySections` exists because tabs hide the thing a single page could not: edits
 * waiting in a section you are not looking at. Without the marker the one Save button
 * would appear to do nothing you asked for.
 *
 * Moving to another section runs as a view transition: the current marker slides to the
 * new entry and the section's card fades up (styles/globals.css). Sections share one
 * route, so the leave guard and the shared draft are not involved.
 */
export function SettingsNav({
  current,
  dirtySections,
}: {
  current: SettingsSection;
  dirtySections: ReadonlySet<SettingsSection>;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const currentRef = useRef<HTMLLIElement>(null);
  const moreToTheRight = useMoreToTheRight(listRef);

  useEffect(() => {
    if (listRef.current && currentRef.current) revealSideways(listRef.current, currentRef.current);
  }, [current]);

  return (
    // Offset 0: the shared layout scrolls the page under a pinned topbar, so the top of
    // this rail's scroller is already below the bar.
    <nav aria-label={t("settings.nav_aria")} className="min-w-[0px] lg:sticky lg:top-[0px]">
      <ul
        ref={listRef}
        className={cn(
          "m-0 flex list-none gap-1 overflow-x-auto border-b border-border p-0",
          "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          "lg:grid lg:overflow-visible lg:border-b-0",
          moreToTheRight && FADE_RIGHT_EDGE_CLASS,
        )}
      >
        {SETTINGS_SECTIONS.map((section) => {
          const active = section === current;
          const dirty = dirtySections.has(section);

          return (
            <li
              key={section}
              ref={active ? currentRef : undefined}
              data-settings-current={active || undefined}
              className="flex-none"
            >
              <NavLink href={routes.settings(section)} active={active} edge="rail" viewTransition>
                {sectionLabel(section)}
                <UnsavedDot dirty={dirty} />
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The marker for a section with unsaved edits. When a save clears it, it shrinks away
 * once instead of vanishing in one frame, then unmounts. Where the browser runs no
 * animation (reduced motion keeps the keyframe at 0 ms, which still ends), it goes at once.
 */
function UnsavedDot({ dirty }: { dirty: boolean }) {
  const [shown, setShown] = useState(dirty);
  const ref = useRef<HTMLSpanElement>(null);
  if (dirty && !shown) setShown(true);
  const leaving = shown && !dirty;

  useEffect(() => {
    if (!leaving) return;
    const dot = ref.current;
    const running = typeof dot?.getAnimations === "function" && dot.getAnimations().length > 0;
    if (!running) setShown(false);
  }, [leaving]);

  if (!shown) return null;
  return (
    <span
      ref={ref}
      className={cn("flex-none lg:ml-auto", leaving && "animate-dot-out")}
      onAnimationEnd={() => {
        if (leaving) setShown(false);
      }}
    >
      {leaving ? (
        <StatusDot intent="warn" />
      ) : (
        <StatusDot intent="warn" label={t("settings.section_unsaved")} />
      )}
    </span>
  );
}
