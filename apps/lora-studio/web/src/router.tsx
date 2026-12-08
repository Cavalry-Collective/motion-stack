import { Outlet, ScrollRestoration, createBrowserRouter } from "react-router";

import { RedirectIfSignedIn, RequireSession, RequireSetup } from "@/components/organisms/auth/SessionProvider";
import { AppShell } from "@/components/templates/AppShell";
import { screenPath } from "@/lib/routes";
import { LoginPage } from "@/pages/LoginPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { RootRedirect } from "@/pages/RootRedirect";
import { RouteErrorPage } from "@/pages/RouteErrorPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { SetupPage } from "@/pages/SetupPage";
import { WorkflowsPage } from "@/pages/WorkflowsPage";
import { AtomsPage } from "@/pages/dev/AtomsPage";
import { LegacyStepRedirect } from "@/pages/studio/LegacyStepRedirect";
import { NewLoraPage } from "@/pages/studio/NewLoraPage";
import { StudioStagePage } from "@/pages/studio/StudioStagePage";
import { WizardRedirect } from "@/pages/wizard/WizardRedirect";

/**
 * THE ROUTE TABLE. Every `path` comes from the registry (src/lib/routes.ts) rather
 * than a literal, so the registry stays the one place a URL is written and renaming a
 * screen moves its route with it — `scripts/check-routes.mjs` fails the build on a
 * hand-written path or a registered screen with no route.
 *
 * Three nesting layers, each earning its place:
 *   - `AppShell` — the one shared layout, wrapped by the session guard. Login lives
 *     outside it, which is the whole chrome-less opt-out (apps/lora-studio/web/CLAUDE.md:
 *     chrome-less routes are a denylist, not an allowlist).
 *   - `StudioStagePage` — the studio shell for each `/w/:id/<stage>`; old step
 *     addresses redirect into it.
 *   - the pages themselves, which hold no business logic.
 */
export const router = createBrowserRouter([
  {
    path: screenPath("login"),
    element: (
      <RedirectIfSignedIn>
        <LoginPage />
      </RedirectIfSignedIn>
    ),
    errorElement: <RouteErrorPage />,
  },
  {
    path: screenPath("setup"),
    element: (
      <RequireSetup>
        <SetupPage />
      </RequireSetup>
    ),
    errorElement: <RouteErrorPage />,
  },
  {
    element: (
      <>
        {/* A new screen starts at the top; `router.push(href, { scroll: false })`
            opts a view change out (apps/lora-studio/web/CLAUDE.md "Navigation chrome,
            overlays & scroll"). */}
        <ScrollRestoration />
        {/* The shell is outside the guard so the top bar is on screen while the boot
            probe runs, rather than the whole document being blank until it answers.
            The guard still decides whether any screen renders inside it. */}
        <AppShell>
          <RequireSession>
            <Outlet />
          </RequireSession>
        </AppShell>
      </>
    ),
    errorElement: <RouteErrorPage />,
    children: [
      { path: "/", element: <RootRedirect /> },
      { path: screenPath("workflows"), element: <WorkflowsPage /> },
      { path: screenPath("settings"), element: <SettingsPage /> },
      // A dev harness, deliberately outside the product's route registry.
      { path: "/dev/atoms", element: <AtomsPage /> },
      // `/w/:id` resumes the LoRA where it stands; the step address it resolves to
      // redirects once more into the stage.
      { path: screenPath("wizard"), element: <WizardRedirect /> },
      { path: screenPath("new-lora"), element: <NewLoraPage /> },
      // The five studio stages. Each reads its stage off `handle`.
      {
        path: screenPath("studio-subject"),
        handle: { stage: "subject" },
        element: <StudioStagePage />,
      },
      {
        path: screenPath("studio-dataset"),
        handle: { stage: "dataset" },
        element: <StudioStagePage />,
      },
      {
        path: screenPath("studio-train"),
        handle: { stage: "train" },
        element: <StudioStagePage />,
      },
      {
        path: screenPath("studio-test"),
        handle: { stage: "test" },
        element: <StudioStagePage />,
      },
      {
        path: screenPath("studio-publish"),
        handle: { stage: "publish" },
        element: <StudioStagePage />,
      },
      // Step addresses from before the studio: each redirects into its stage with the
      // step in `?step=` (FR-004), so old links and every board's Next still land.
      {
        path: screenPath("wizard-start"),
        handle: { segment: "start" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-model"),
        handle: { segment: "model" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-source"),
        handle: { segment: "source" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-references"),
        handle: { segment: "references" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-plan"),
        handle: { segment: "plan" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-review"),
        handle: { segment: "review" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-upload"),
        handle: { segment: "upload" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-captions"),
        handle: { segment: "captions" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-trigger"),
        handle: { segment: "trigger" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-targets"),
        handle: { segment: "targets" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-preview"),
        handle: { segment: "preview" },
        element: <LegacyStepRedirect />,
      },
      {
        path: screenPath("wizard-deliver"),
        handle: { segment: "deliver" },
        element: <LegacyStepRedirect />,
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
