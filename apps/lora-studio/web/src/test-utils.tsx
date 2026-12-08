import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { RouterProvider, createMemoryRouter } from "react-router";
import type { InitialEntry } from "react-router";

import { ConfirmProvider } from "@/components/molecules/ConfirmDialog";

/**
 * Test-only. Any component that renders a `Link` (src/lib/navigation.tsx) needs a
 * router above it, and anything destructive needs the confirm dialog's provider
 * (in the app both come from the router layout / AppShell) — so the specs that
 * exercise organisms mount them inside both rather than each file rolling its own
 * wrapper.
 */
/**
 * `route` may carry navigation state, for a screen that reads `useNavigationState`.
 * A data router, as in the app, so a screen that guards against leaving (useBlocker)
 * runs under test too. Every path renders `ui`; `router` lets a test navigate away.
 */
export function renderRouted(ui: ReactNode, { route = "/" }: { route?: InitialEntry } = {}) {
  const router = createMemoryRouter([{ path: "*", element: <ConfirmProvider>{ui}</ConfirmProvider> }], {
    initialEntries: [route],
  });
  return { ...render(<RouterProvider router={router} />), router };
}
