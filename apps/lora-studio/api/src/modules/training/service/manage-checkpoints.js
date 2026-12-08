import { badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import { checkpointSourceProblem } from "../domain/checkpoints.js";
import { FAMILY_DEFAULTS, enabledFamilies } from "../domain/training-params.js";

/**
 * The checkpoint catalogue's use cases (specs/014-checkpoint-catalogue): the Train
 * stage's read, and Settings → Checkpoints' list, create, update and delete. Built
 * together because they share one lookup and one base rule.
 *
 * A family's base is what a new target of that family starts from. It can move to another
 * checkpoint but never disappear, so a target created without a checkpoint always has one
 * to start from.
 */
export function makeManageCheckpoints({ checkpointsRepo, trainingTargetsRepo, withTransaction, env }) {
  async function requireCheckpoint(id, client) {
    const checkpoint = await checkpointsRepo.findById(id, client);
    if (!checkpoint) throw notFound("CHECKPOINT_NOT_FOUND", `No checkpoint with id "${id}".`);
    return checkpoint;
  }

  /** Writes one checkpoint, taking the family's base from whichever held it. */
  function save(write, fields) {
    const sourceProblem = checkpointSourceProblem(fields);
    if (sourceProblem) throw badRequest("CHECKPOINT_SOURCE_INVALID", sourceProblem.message, [sourceProblem]);

    return withTransaction(async (client) => {
      if (fields.base) await checkpointsRepo.clearBase(fields.family, client);
      return write(client);
    });
  }

  return {
    /**
     * The Train stage's picker and its per-family Advanced defaults. Only the families
     * this deployment trains are offered.
     */
    async trainingCatalogue() {
      const allowed = new Set(enabledFamilies(env));
      const checkpoints = await checkpointsRepo.list();
      const data = checkpoints
        .filter((checkpoint) => allowed.has(checkpoint.family))
        .map(({ id, display, family, base, note, pageUrl }) => ({
          id,
          display,
          family,
          base,
          note,
          pageUrl,
        }));
      const defaults = Object.fromEntries(
        Object.entries(FAMILY_DEFAULTS).filter(([family]) => allowed.has(family)),
      );
      return { data, defaults };
    },

    async listCheckpoints() {
      return { data: await checkpointsRepo.list() };
    },

    async createCheckpoint(fields) {
      return save((client) => checkpointsRepo.insert(fields, client), fields);
    },

    async updateCheckpoint(id, fields) {
      const current = await requireCheckpoint(id);
      if (current.base && (!fields.base || fields.family !== current.family)) {
        throw conflict(
          "CHECKPOINT_IS_BASE",
          `${current.display} is the ${current.family} base. Mark another ${current.family} checkpoint as base first.`,
        );
      }
      return save((client) => checkpointsRepo.update(id, fields, client), fields);
    },

    async deleteCheckpoint(id) {
      const checkpoint = await requireCheckpoint(id);
      if (checkpoint.base) {
        throw conflict(
          "CHECKPOINT_IS_BASE",
          `${checkpoint.display} is the ${checkpoint.family} base. Mark another ${checkpoint.family} checkpoint as base first.`,
        );
      }
      // A target keeps the id it trained on, and its runs, previews and requeues resolve
      // the checkpoint through it.
      const targetCount = await trainingTargetsRepo.countByCheckpoint(id);
      if (targetCount > 0) {
        throw conflict(
          "CHECKPOINT_IN_USE",
          `${checkpoint.display} is used by ${targetCount} training target${targetCount === 1 ? "" : "s"}, so it cannot be deleted.`,
        );
      }
      await checkpointsRepo.remove(id);
    },
  };
}
