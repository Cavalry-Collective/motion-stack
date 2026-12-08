import { Skeleton, SkeletonLine } from "@/components/atoms/Skeleton";
import { SectionHead } from "@/components/molecules/SectionHead";
import { SkeletonGroup } from "@/components/molecules/SkeletonGroup";
import { Page } from "@/components/templates/Page";
import { RailLayout } from "@/components/templates/RailLayout";
import type { WizardSegment } from "@/lib/routes";

import { WizardStepper } from "./WizardStepper";
import { WizardSubStepper } from "./WizardSubStepper";
import { subStepLabel, tabForSegment } from "./wizard-model";
import type { WizardProgress } from "./wizard-model";

/**
 * The wizard shell before its workflow has arrived. Everything that doesn't depend on
 * the fetch — the header band, the five tabs, the sub-step rail — draws immediately;
 * only the workflow's own name and the board wait behind a skeleton. The screen
 * therefore arrives whole and fills in, rather than appearing a round trip late.
 *
 * The steppers render inert (`workflowId={null}`, the same state `/w/new/start` uses)
 * against the step the URL names, which is what the workflow reports in every case but
 * a guard redirect — so the ticks and links settle in place instead of the layout
 * moving under them.
 */
export function WizardShellSkeleton({ segment }: { segment: WizardSegment }) {
  const progress: WizardProgress = { currentStep: segment, sourceMode: null };

  return (
    // Same frame as the loaded shell (WizardShell), so nothing moves when the workflow
    // lands: pinned band and rail on desktop, one scrolling board.
    <div className="flex min-h-full flex-col lg:h-full lg:min-h-[0px]">
      <div className="sticky top-[0px] z-chrome shrink-0 border-b border-border bg-card px-(--gutter-screen) pt-3 lg:static lg:min-h-(--wizard-band-height)">
        <div className="mx-auto grid max-w-content gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <SkeletonLine className="h-5 w-(--table-col-md)" />
            <SkeletonLine className="h-5 w-(--table-col-sm)" />
          </div>
          <WizardStepper workflowId={null} segment={segment} progress={progress} />
        </div>
      </div>

      <Page width="content" className="lg:flex lg:min-h-[0px] lg:flex-1 lg:flex-col lg:overflow-hidden lg:pb-[0px]">
        <RailLayout
          className="lg:min-h-[0px] lg:flex-1 lg:grid-rows-[minmax(0,1fr)] lg:items-stretch"
          rail={
            <WizardSubStepper
              workflowId={null}
              tab={tabForSegment(segment)}
              segment={segment}
              sourceMode={null}
              progress={progress}
            />
          }
        >
          <div className="lg:h-full lg:overflow-y-auto lg:pb-6">
            <StepContentSkeleton segment={segment} />
          </div>
        </RailLayout>
      </Page>
    </div>
  );
}

/**
 * Stands in for one step's board. The step's heading is not skeletoned: it comes from
 * the URL segment through the dictionary, so it is known before the fetch starts and a
 * placeholder would hide text we already have (design-guide.html → View states →
 * Loading: a skeleton box mirrors the element it holds space for, and only what is
 * genuinely still due). What waits is the board's data, and the nav, whose labels are
 * static but whose enabled state the workflow decides.
 */
export function StepContentSkeleton({ segment }: { segment: WizardSegment }) {
  return (
    <SkeletonGroup className="gap-4">
      <div className="flex items-center gap-3">
        <SectionHead as="h2" title={subStepLabel(segment)} />
        <SkeletonLine className="ml-auto h-(--control-height-sm) w-(--progress-min-width)" />
      </div>
      <Skeleton className="h-[calc(var(--spacing-6)*4)] w-full" />
    </SkeletonGroup>
  );
}
