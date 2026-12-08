import { Navigate } from "react-router";

import { routes } from "@/lib/routes";

/** The app has no dashboard of its own — the workflows table is home. */
export function RootRedirect() {
  return <Navigate replace to={routes.workflows()} />;
}
