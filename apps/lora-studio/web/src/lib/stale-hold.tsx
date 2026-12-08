import { createContext, use, useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";

/**
 * A screen drawn from stored answers (lib/use-resource.ts `cacheKey`) shows at once, but
 * the state it shows may have moved since it was stored: a job finished, an image was
 * captioned, a run was queued in another tab. Pressing a button on that picture could
 * act on a state that no longer holds, so the area stays inert until every stored
 * answer inside it has been refreshed. `inert`, not `disabled`: the controls keep their
 * look for the few hundred milliseconds a refresh takes, instead of flashing grey.
 */
const HoldContext = createContext<(() => () => void) | null>(null);
const HeldContext = createContext(false);

export function StaleHoldArea({ stale, children }: { stale: boolean; children: ReactNode }) {
  const [holders, setHolders] = useState(0);
  const hold = useCallback(() => {
    setHolders((count) => count + 1);
    return () => setHolders((count) => count - 1);
  }, []);
  const held = stale || holders > 0;

  return (
    <HoldContext value={hold}>
      <HeldContext value={held}>
        <div inert={held} className="contents">
          {children}
        </div>
      </HeldContext>
    </HoldContext>
  );
}

/**
 * Whether the surrounding area still shows a stored answer. A resource registers in an
 * effect, so on its first render only the area's own `stale` is counted: a component
 * guarding an automatic action on its own resource reads that resource's `isStale`.
 */
export function useStaleHeld(): boolean {
  return use(HeldContext);
}

/** Holds the surrounding area while `active`. Outside a hold area it does nothing. */
export function useStaleHold(active: boolean): void {
  const hold = use(HoldContext);
  useEffect(() => (active && hold ? hold() : undefined), [active, hold]);
}
