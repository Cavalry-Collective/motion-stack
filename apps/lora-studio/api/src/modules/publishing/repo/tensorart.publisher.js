import { PublishUnsupportedError } from "../domain/publisher-port.js";

// The tensor.art PublisherPort adapter.
//
// RESEARCHED 2026-07-26 against TAMS, TensorArt's official API programme
// (portal https://tams.tensor.art, docs https://tams-docs.tensor.art/docs/api/apis/tams-api/,
// base URL https://ap-east-1.tensorart.cloud).
//
// **The documented API is generation-side only.** It offers `POST /v1/jobs`,
// `v1/service/create-job`, `v1/service/workflow-template-job-create`,
// `v1/controlnet/detect`, `v1/service/img2prompt`, and `v1/service/create-resource-image`
// (which uploads an *image* resource, not a model). There is no model-create or
// model-file upload endpoint, and the integration FAQ says so directly: "You can upload
// models through the Tensor Model Page (https://tensor.art/models)". Private models are
// *consumed* through an `accessKey` copied off the model page — that is a read path, not
// a publish path. There is also no whoami endpoint (see ./rest-token-tests.js for how the
// token test probes instead).
//
// Auth, when we do call it: `Authorization: Bearer <token>`, or the RSA-signed
// `TAMS-SHA256-RSA app_id=…,nonce_str=…,timestamp=…,signature=…` form.

export const TENSORART_API_BASE = "https://ap-east-1.tensorart.cloud";
export const TENSORART_DOCS_URL = "https://tams-docs.tensor.art/docs/api/apis/tams-api/";
export const TENSORART_UPLOAD_URL = "https://tensor.art/models";

export function makeTensorartPublisher() {
  return {
    destination: "tensorart",

    async publish() {
      throw new PublishUnsupportedError({
        destination: "tensorart",
        message:
          "TensorArt's TAMS API covers image generation only — model upload is documented " +
          "as a web-UI action with no API equivalent.",
        docsUrl: TENSORART_DOCS_URL,
        manualUrl: TENSORART_UPLOAD_URL,
      });
    },
  };
}
