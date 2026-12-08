import { createContext, use } from "react";
import type { ReactNode } from "react";

/**
 * Whether the step on screen is finished, and so read-only.
 *
 * The shell already hands `locked` to each board, but the pieces that need it most are
 * nested a few components deep — a card's Advanced disclosure, for one — and threading a
 * boolean through three prop chains to reach them is how a cross-cutting concern turns
 * into noise (apps/lora-studio/web/CLAUDE.md "Cross-cutting concerns belong in shared hooks").
 *
 * It is never the enforcement: that is the shell's disabled fieldset. This only lets a
 * component present itself sensibly inside one.
 */
const WizardLockContext = createContext(false);

export function WizardLockProvider({ locked, children }: { locked: boolean; children: ReactNode }) {
  return <WizardLockContext value={locked}>{children}</WizardLockContext>;
}

export function useWizardLocked(): boolean {
  return use(WizardLockContext);
}
