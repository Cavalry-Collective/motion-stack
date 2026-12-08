import { paginate } from "../../../shared/utils/pagination.js";
import { buildStageLine, tabIndex, TOTAL_TABS } from "../domain/workflow.js";

function itemDetail(step, summary) {
  if (!summary || summary.total === 0) return null;
  if (step === "captions") return `${summary.captioned} of ${summary.total} captioned`;
  if (step === "review") return `${summary.byStatus.generated ?? 0} of ${summary.total} generated`;
  return null;
}

/**
 * The workflows-table row shape: current step (as a 1-of-5 tab position, the mockup's
 * "mini-stepper"), a stage line, and a per-workflow job count breakdown
 * (specs/002-wrapper-api/spec.md "chunk B scope").
 */
/** The only steps whose stage line quotes item counts, so the only ones worth scanning for. */
const STEPS_WITH_ITEM_DETAIL = ["review", "captions"];

/**
 * The columns the table's global search reads. Search matches what the user can see in
 * a row, so it spans the identity column and the two it carries as sub-rows — not the
 * ids and timestamps that are never displayed as text.
 */
function matchesSearch(row, term) {
  return [row.name, row.triggerWord, row.type, row.stageLine].some(
    (value) => typeof value === "string" && value.toLowerCase().includes(term),
  );
}

export function makeListWorkflows({ workflowsRepo, datasetItemsRepo, jobsRepo, referencesRepo, publishesRepo, storagePort }) {
  return async function listWorkflows(query) {
    const workflows = await workflowsRepo.list();

    // Three queries whatever the row count. Asking per workflow cost one round trip
    // each, which is invisible against a local database and dominates against a remote
    // one.
    const ids = workflows.map((workflow) => workflow.id);
    const [summaries, jobCounts, firstReferences, firstImages, published] = await Promise.all([
      datasetItemsRepo.summariesForWorkflows(
        workflows
          .filter((workflow) => STEPS_WITH_ITEM_DETAIL.includes(workflow.currentStep))
          .map((workflow) => workflow.id),
      ),
      jobsRepo.countsForWorkflows(ids),
      referencesRepo.firstForWorkflows(ids),
      datasetItemsRepo.firstImagesForWorkflows(ids),
      publishesRepo.publishedWorkflowIds(ids),
    ]);

    // Home's thumbnail: the first reference, else the first generated image (an uploaded
    // dataset has no references), favouring the small derivative (research R8).
    const thumbnailUrl = (workflowId) => {
      const source = firstReferences.get(workflowId) ?? firstImages.get(workflowId);
      return source ? storagePort.url(source.thumbnailPathname ?? source.pathname) : null;
    };

    const rows = workflows.map((workflow) => ({
      ...workflow,
      stepIndex: tabIndex(workflow.currentStep),
      totalSteps: TOTAL_TABS,
      stageLine: buildStageLine({
        currentStep: workflow.currentStep,
        detail: itemDetail(workflow.currentStep, summaries.get(workflow.id) ?? null),
      }),
      jobCounts: jobCounts.get(workflow.id) ?? {},
      thumbnailUrl: thumbnailUrl(workflow.id),
      published: published.has(workflow.id),
    }));

    // Search, sort, and pagination run together on one filtered set — a search that
    // saw only the current page would be broken (design-guide.html → Tables & grids →
    // Performance).
    const term = query.q?.toLowerCase();
    const inStatus =
      query.status === "published"
        ? rows.filter((row) => row.published)
        : query.status === "in_progress"
          ? rows.filter((row) => !row.published)
          : rows;
    const matching = term ? inStatus.filter((row) => matchesSearch(row, term)) : inStatus;

    const page = paginate(matching, query, {
      updated_at: "updatedAt",
      created_at: "createdAt",
      name: "name",
      type: "type",
    });

    // The footer must keep the unfiltered total visible, so a filtered table reads
    // "1–8 of 8 · filtered from 312" and never hides that more records exist. Only
    // sent while a filter is active, so the unfiltered envelope is unchanged.
    return term || query.status ? { ...page, unfilteredTotal: rows.length } : page;
  };
}
