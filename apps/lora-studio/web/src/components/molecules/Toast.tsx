import * as ToastPrimitive from "@radix-ui/react-toast";
import { createContext, useCallback, useContext, useRef, useState } from "react";
import type { ReactNode } from "react";

/**
 * Transient, non-blocking confirmation of a background outcome — "Renamed",
 * "Mira deleted" (design guide → View states & feedback; design/studio-redesign.html
 * `.toast`). Radix owns the timer, pause-on-hover/focus, the F8 hotkey and the
 * announcement; this layer owns the look and the stack.
 *
 * `useToast()` returns a function that shows one message. The caller passes the
 * already-translated text, so this component holds no copy of its own.
 */
export const TOAST_DURATION_MS = 2500;
const MAX_STACKED = 3;

type ShowToast = (message: string) => void;

const ToastContext = createContext<ShowToast | null>(null);

type QueuedToast = { id: number; message: string };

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
  const nextId = useRef(0);

  const showToast = useCallback<ShowToast>((message) => {
    const id = nextId.current;
    nextId.current += 1;
    // The newest message wins a place; the oldest beyond the cap is dropped.
    setToasts((current) => [...current, { id, message }].slice(-MAX_STACKED));
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  return (
    <ToastPrimitive.Provider duration={TOAST_DURATION_MS} swipeDirection="down" label={label}>
      <ToastContext.Provider value={showToast}>{children}</ToastContext.Provider>
      {toasts.map((toast) => (
        <ToastPrimitive.Root
          key={toast.id}
          // "background" is announced politely; a toast never interrupts.
          type="background"
          onOpenChange={(open) => {
            if (!open) dismiss(toast.id);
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
          <ToastPrimitive.Description>{toast.message}</ToastPrimitive.Description>
        </ToastPrimitive.Root>
      ))}
      <ToastPrimitive.Viewport
        label={label}
        className={[
          "pointer-events-none fixed bottom-[calc(var(--spacing-4)+var(--floating-bar-clearance,0rem))] left-1/2 z-toast m-0 flex -translate-x-1/2 list-none flex-col items-center gap-2 p-0",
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
