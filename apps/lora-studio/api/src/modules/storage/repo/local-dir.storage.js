import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

import { badRequest } from "../../../shared/utils/errors.js";
import { deriveFileSigKey, signPathname } from "../../../shared/utils/file-sig.js";
import { absoluteUrl } from "../../../shared/utils/urls.js";

// One of the two StoragePort adapters (../domain/storage-port.js): writes under a
// configurable directory and serves back through the authenticated
// /internal/v1/files/* route (../controller/routes.js) — selected in place of
// vercel-blob when BLOB_READ_WRITE_TOKEN is absent or the app is running in test mode
// (src/shared/utils/runtime-mode.js), so the wizard is fully drivable with zero
// external calls (specs/002-wrapper-api/spec.md "test-mode").

const META_SUFFIX = ".meta.json";

function resolveWithinBase(baseDir, locator) {
  // path.join normalizes ".." segments against baseDir's real path (it does not treat a
  // leading "/" in `locator` as an absolute reset the way path.resolve would) — so a
  // genuine escape attempt (e.g. "../../etc/passwd") lands outside baseDir and the
  // startsWith check below catches it, rather than silently stripping it into a
  // look-alike-safe subpath first.
  const full = join(baseDir, locator);
  if (full !== baseDir && !full.startsWith(baseDir + sep)) {
    throw badRequest("INVALID_STORAGE_LOCATOR", "That file path is not valid.");
  }
  return full;
}

/** @param {{ env: { LOCAL_STORAGE_DIR: string, SESSION_SECRET: string, APP_BASE_URL?: string } }} deps */
export function makeLocalDirStorage({ env }) {
  const baseDir = env.LOCAL_STORAGE_DIR;
  // Derived once per adapter, not per call — same shape as tokenCipher's key
  // (container.js), just keyed to a different salt (../../../shared/utils/file-sig.js).
  const fileSigKey = deriveFileSigKey(env.SESSION_SECRET);

  /**
   * `signed: true` is for job inputs handed to a session-less caller (a RunPod worker,
   * or an external publish destination) — never the default, so every existing caller
   * (the wizard's own reads through the session-gated /files/* route) is unaffected.
   *
   * @param {string} locator
   * @param {{ signed?: boolean }} [options]
   */
  function url(locator, { signed = false } = {}) {
    const relative = `/internal/v1/files/${locator}`;
    if (!signed) return relative;

    // APP_BASE_URL is a required config value (shared/aspects/env.js), so this is always
    // the absolute branch in practice — the relative fallback only matters to a caller
    // that constructs this adapter directly, without going through env validation (tests).
    const base = env.APP_BASE_URL ? absoluteUrl(env.APP_BASE_URL, relative) : relative;
    const joiner = base.includes("?") ? "&" : "?";
    return `${base}${joiner}sig=${signPathname(fileSigKey, locator)}`;
  }

  return {
    async put({ pathname, buffer, contentType }) {
      const full = resolveWithinBase(baseDir, pathname);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, buffer);
      await writeFile(`${full}${META_SUFFIX}`, JSON.stringify({ contentType }));
      return { locator: pathname, url: url(pathname) };
    },

    async remove(locator) {
      const full = resolveWithinBase(baseDir, locator);
      await rm(full, { force: true });
      await rm(`${full}${META_SUFFIX}`, { force: true });
    },

    async removeFolder(prefix) {
      await rm(resolveWithinBase(baseDir, prefix), { recursive: true, force: true });
    },

    url,

    async exists(locator) {
      try {
        await stat(resolveWithinBase(baseDir, locator));
        return true;
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    },

    /** Only the local adapter's own controller reads back through this. */
    async read(locator) {
      const full = resolveWithinBase(baseDir, locator);
      try {
        const buffer = await readFile(full);
        let contentType = "application/octet-stream";
        try {
          ({ contentType } = JSON.parse(await readFile(`${full}${META_SUFFIX}`, "utf8")));
        } catch {
          // No sidecar (or it's unreadable) — fall back to the generic content type.
        }
        return { buffer, contentType };
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
  };
}
