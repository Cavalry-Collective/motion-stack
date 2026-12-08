import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { createContext, use, useCallback, useRef, useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/atoms/Button";
import {
  dialogContentClassName,
  dialogLayerClassName,
  dialogLayerStyle,
  scrimClassName,
} from "@/components/molecules/Dialog";
import { t } from "@/i18n";
import { cn } from "@/lib/cn";

/**
 * The app's confirm step (apps/lora-studio/web/CLAUDE.md "Forms": a destructive action
 * gets an explicit confirm that names the consequence). Radix AlertDialog owns the
 * focus trap and Esc; the promise API keeps call sites as simple as the
 * `window.confirm` they replace:
 *
 *   if (!(await confirm({ title: t("…") }))) return;
 *
 * `notice` is the one-button variant — an error the user must acknowledge where no
 * inline surface exists (ambient chrome).
 *
 * Closing puts focus back on the control that asked. If a confirmed action removed that
 * control, focus is left alone so the caller can move it to the next sensible place.
 */
export type ConfirmOptions = {
  title: ReactNode;
  body?: ReactNode;
  /**
   * The confirming button's words: the action itself, verb first ("Rewrite 12
   * captions", "Stop training"). "Confirm" is only the fallback, and it tells the
   * user nothing about what pressing it does.
   */
  confirmLabel?: string;
  /** The way out, when "Cancel" would misread, as in "Keep editing" beside "Discard". */
  cancelLabel?: string;
  /** Styles the confirming action as destructive. Default true — that's what confirms are for. */
  destructive?: boolean;
};

type DialogRequest = ConfirmOptions & { kind: "confirm" | "notice" };

type ConfirmContextValue = {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  notice: (options: Pick<ConfirmOptions, "title" | "body">) => Promise<void>;
};

const ConfirmContext = createContext<ConfirmContextValue | null>(null);

export function useConfirm(): ConfirmContextValue {
  const value = use(ConfirmContext);
  if (!value) throw new Error("useConfirm requires a <ConfirmProvider> above it");
  return value;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<DialogRequest | null>(null);
  const resolveRef = useRef<(confirmed: boolean) => void>(null);
  // The provider has no Radix trigger (one dialog serves every call site), so Radix
  // has nothing to return focus to and drops it on <body>. The asking control is kept here.
  const openerRef = useRef<HTMLElement | null>(null);

  const open = useCallback((next: DialogRequest) => {
    return new Promise<boolean>((resolve) => {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      resolveRef.current = resolve;
      setRequest(next);
    });
  }, []);

  const confirm = useCallback(
    (options: ConfirmOptions) => open({ ...options, kind: "confirm" }),
    [open],
  );
  const notice = useCallback(
    async (options: Pick<ConfirmOptions, "title" | "body">) => {
      await open({ ...options, kind: "notice" });
    },
    [open],
  );

  // The dialog keeps its content while it animates out, after the request has settled,
  // so it sinks away whole instead of emptying first.
  const [shown, setShown] = useState<DialogRequest | null>(null);
  if (request && request !== shown) setShown(request);

  function settle(confirmed: boolean) {
    resolveRef.current?.(confirmed);
    resolveRef.current = null;
    setRequest(null);
  }

  return (
    <ConfirmContext value={{ confirm, notice }}>
      {children}
      <AlertDialog.Root
        open={request !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) settle(false);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={scrimClassName} />
          <AlertDialog.Content
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (openerRef.current?.isConnected) openerRef.current.focus();
              openerRef.current = null;
            }}
            className={dialogContentClassName}
          >
            <AlertDialog.Title
              className={cn("m-0 font-display text-300 leading-tight font-bold tracking-tight", dialogLayerClassName)}
              style={dialogLayerStyle(0)}
            >
              {shown?.title}
            </AlertDialog.Title>
            {shown?.body ? (
              // A div, not Radix's default <p>, so a body may hold a list.
              <AlertDialog.Description asChild>
                <div className={cn("mt-2 mb-0 text-200 text-muted-foreground", dialogLayerClassName)} style={dialogLayerStyle(1)}>
                  {shown.body}
                </div>
              </AlertDialog.Description>
            ) : null}
            <div className={cn("mt-4 flex flex-wrap justify-end gap-2", dialogLayerClassName)} style={dialogLayerStyle(2)}>
              {shown?.kind === "confirm" ? (
                <>
                  <AlertDialog.Cancel asChild>
                    <Button>{shown.cancelLabel ?? t("dialog.cancel")}</Button>
                  </AlertDialog.Cancel>
                  <AlertDialog.Action asChild>
                    <Button
                      variant={shown.destructive === false ? "primary" : "destructive"}
                      onClick={() => settle(true)}
                    >
                      {shown.confirmLabel ?? t("dialog.confirm")}
                    </Button>
                  </AlertDialog.Action>
                </>
              ) : (
                <AlertDialog.Action asChild>
                  <Button variant="primary" onClick={() => settle(true)}>
                    {t("dialog.ok")}
                  </Button>
                </AlertDialog.Action>
              )}
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </ConfirmContext>
  );
}
