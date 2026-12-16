import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { RouterProvider, createMemoryRouter } from "react-router";
import type { InitialEntry } from "react-router";

import { ConfirmProvider } from "@/components/molecules/ConfirmDialog";
import { ToastProvider } from "@/components/molecules/Toast";

/**
 * Test-only. Any component that renders a `Link` (src/lib/navigation.tsx) needs a
 * router above it, anything destructive needs the confirm dialog's provider, and an
 * action that offers Undo needs the toast stack (in the app all three come from the
 * router layout / AppShell) — so the specs that
 * exercise organisms mount them inside both rather than each file rolling its own
 * wrapper.
 */
/**
 * `route` may carry navigation state, for a screen that reads `useNavigationState`.
 * A data router, as in the app, so a screen that guards against leaving (useBlocker)
 * runs under test too. Every path renders `ui`; `router` lets a test navigate away.
 */
export function renderRouted(ui: ReactNode, { route = "/" }: { route?: InitialEntry } = {}) {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <ToastProvider label="Notifications">
            <ConfirmProvider>{ui}</ConfirmProvider>
          </ToastProvider>
        ),
      },
    ],
    { initialEntries: [route] },
  );
  return { ...render(<RouterProvider router={router} />), router };
}
