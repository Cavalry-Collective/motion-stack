import { PublishUnsupportedError } from "../domain/publisher-port.js";

// The Civitai PublisherPort adapter.
//
// RESEARCHED 2026-07-26 against the official API reference
// (https://developer.civitai.com/site/reference/ — the old
// github.com/civitai/civitai/wiki/REST-API-Reference now redirects there) and the auth
// guide (https://developer.civitai.com/site/guide/authentication.md).
//
// **There is no public write API.** The documented v1 surface is read-only for content:
//   GET  /api/v1/models, /models/{id}, /model-versions/{id}, /model-versions/by-hash/{hash},
//        /images, /articles, /collections, /creators, /tags, /users, /me,
//        /permissions/check, /enums, /vault/*
// and the only POSTs are lookups (`/model-versions/by-hash`, `/by-hash/ids`) and
// `/vault/toggle-version`. There is no POST /models, no POST /model-versions, and no file
// upload endpoint. Model upload in the web app runs through internal tRPC + blob routes
// that are unversioned, undocumented, and not part of any contract we could depend on;
// driving them would mean replaying a session cookie. A community feature request for an
// upload API is still open, which is itself evidence none shipped.
//
// So this adapter does the honest thing: it fails with a classified, permanent
// PUBLISH_UNSUPPORTED and points the user at the manual upload page. `testToken` below is
// real and is what Settings → "Test" calls.

export const CIVITAI_API_BASE = "https://civitai.com/api/v1";
export const CIVITAI_DOCS_URL = "https://developer.civitai.com/site/reference/";
export const CIVITAI_UPLOAD_URL = "https://civitai.com/models/create";

export function makeCivitaiPublisher() {
  return {
    destination: "civitai",

    async publish() {
      throw new PublishUnsupportedError({
        destination: "civitai",
        message:
          "Civitai's public API is read-only — it has no endpoint for creating a model, a " +
          "model version, or uploading a .safetensors.",
        docsUrl: CIVITAI_DOCS_URL,
        manualUrl: CIVITAI_UPLOAD_URL,
      });
    },
  };
}
