import * as ToastPrimitive from "@radix-ui/react-toast";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

/**
 * Transient, non-blocking confirmation of a background outcome — "Renamed",
 * "Mira deleted" (design guide → View states & feedback; design/studio-redesign.html
 * `.toast`). Radix owns the timer, pause-on-hover/focus, the F8 hotkey and the
 * announcement; this layer owns the look and the stack.
 *
 * `useToast()` returns a function that shows one message. The caller passes the
 * already-translated text, so this component holds no copy of its own.
 *
 * A toast may carry one action, such as Undo. `onClose` runs once when the toast goes
 * without its action being pressed: timed out, swiped away, or pushed off the stack. That
 * is the moment a deferred step, such as a delete waiting on Undo, is carried out.
 *
 * An action marked `undo` is also pressed by Ctrl+Z (⌘Z on a Mac) while its toast is
 * open, outside a text field, so a keyboard user need not travel to the toast. The
 * newest such toast takes the key.
 *
 * `showToast` returns a function that closes the toast without its close step, for a
 * caller that has carried the deferred step out itself.
 */
export const TOAST_DURATION_MS = 2500;
/** Long enough to read the message and reach Undo; Radix pauses it on hover and focus. */
export const TOAST_WITH_ACTION_DURATION_MS = 6000;
const MAX_STACKED = 3;

export type ToastOptions = {
  action?: { label: string; onAction: () => void; undo?: boolean };
  onClose?: () => void;
};

type ShowToast = (message: string, options?: ToastOptions) => () => void;

const ToastContext = createContext<ShowToast | null>(null);

type QueuedToast = { id: number; message: string; options?: ToastOptions };

export type ToastProviderProps = {
  children: ReactNode;
  /**
   * Names the notification region and prefixes each announcement. Pass translated
   * text; without it Radix falls back to its own English default.
   */
  label?: string;
};

export function ToastProvider({ children, label }: ToastProviderProps) {
  const [toasts, setToasts] = useState<QueuedToast[]>([]);
  const queue = useRef<QueuedToast[]>([]);
  const nextId = useRef(0);
  // Toasts whose action was pressed, so closing them does not also run `onClose`.
  const acted = useRef(new Set<number>());

  const close = useCallback((toast: QueuedToast) => {
    if (!queue.current.some((queued) => queued.id === toast.id)) return;
    queue.current = queue.current.filter((queued) => queued.id !== toast.id);
    setToasts(queue.current);
    if (acted.current.delete(toast.id)) return;
    toast.options?.onClose?.();
  }, []);

  const showToast = useCallback<ShowToast>(
    (message, options) => {
      const id = nextId.current;
      nextId.current += 1;
      const toast = { id, message, options };
      // The newest message wins a place; the oldest beyond the cap is dropped, and a
      // dropped toast has closed, so its deferred step runs.
      const next = [...queue.current, toast];
      const dropped = next.slice(0, Math.max(0, next.length - MAX_STACKED));
      queue.current = next.slice(-MAX_STACKED);
      setToasts(queue.current);
      for (const droppedToast of dropped) droppedToast.options?.onClose?.();
      return () => {
        acted.current.add(id);
        close(toast);
        if (!queue.current.some((queued) => queued.id === id)) acted.current.delete(id);
      };
    },
    [close],
  );

  const undoable = toasts.findLast((toast) => toast.options?.action?.undo);
  useEffect(() => {
    if (!undoable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable='true']")) return;
      event.preventDefault();
      acted.current.add(undoable.id);
      undoable.options?.action?.onAction();
      close(undoable);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undoable, close]);

  return (
    <ToastPrimitive.Provider duration={TOAST_DURATION_MS} swipeDirection="down" label={label}>
      <ToastContext.Provider value={showToast}>{children}</ToastContext.Provider>
      {toasts.map((toast) => (
        <ToastPrimitive.Root
          key={toast.id}
          // "background" is announced politely; a toast never interrupts.
          type="background"
          duration={toast.options?.action ? TOAST_WITH_ACTION_DURATION_MS : undefined}
          onOpenChange={(open) => {
            if (!open) close(toast);
          }}
          className={[
            "pointer-events-auto rounded-2 bg-foreground px-3 py-2 text-200 leading-tight text-foreground-inverse shadow-2",
            // Enter by rising into place. The duration token is zeroed under
            // prefers-reduced-motion (globals.css), and motion-reduce drops the
            // transition outright.
            "transition-[opacity,translate] duration-(--duration-base) ease-decelerate starting:translate-y-2 starting:opacity-0",
            "motion-reduce:transition-none",
          ].join(" ")}
        >
          <span className="flex items-center gap-3">
            <ToastPrimitive.Description>{toast.message}</ToastPrimitive.Description>
            {toast.options?.action ? (
              <ToastPrimitive.Action
                altText={toast.options.action.label}
                aria-keyshortcuts={toast.options.action.undo ? "Control+Z Meta+Z" : undefined}
                onClick={() => {
                  acted.current.add(toast.id);
                  toast.options?.action?.onAction();
                }}
                // The app's focus ring is the foreground colour, which is this toast's own
                // surface, so the ring on the action takes the toast's text colour.
                className="cursor-pointer rounded-1 border-0 bg-transparent p-[0px] font-medium text-foreground-inverse underline underline-offset-2 focus-visible:outline-foreground-inverse pointer-coarse:min-h-(--touch-target-min)"
              >
                {toast.options.action.label}
              </ToastPrimitive.Action>
            ) : null}
          </span>
        </ToastPrimitive.Root>
      ))}
      <ToastPrimitive.Viewport
        label={label}
        className={[
          "pointer-events-none fixed bottom-[calc(var(--spacing-4)+max(var(--floating-bar-clearance,0rem),var(--stage-action-clearance,0rem)))] left-1/2 z-toast m-0 flex -translate-x-1/2 list-none flex-col items-center gap-2 p-0",
          "w-max max-w-[calc(100vw-2*var(--gutter-screen))] outline-none",
        ].join(" ")}
      />
    </ToastPrimitive.Provider>
  );
}

export function useToast(): ShowToast {
  const showToast = useContext(ToastContext);
  if (!showToast) throw new Error("useToast must be called inside <ToastProvider>.");
  return showToast;
}
