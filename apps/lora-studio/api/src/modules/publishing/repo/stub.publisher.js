// The test-mode PublisherPort adapter (../domain/publisher-port.js): no network, no
// account, no upload (specs/002-wrapper-api/spec.md "test-mode" — "publishers succeed with
// fake URLs"). It records what it was asked to publish so a test can assert the listing
// and files that would have travelled, and answers with a deterministic fake URL.
//
// It succeeds where the real adapters fail on purpose: the wizard's *own* publish flow —
// job rows, publish rows, the Deliver screen's state — is what these tests exercise, and
// that flow has to be drivable end to end even though neither destination has a public
// write API today (add-ons/test-mode/README.md "Stub the side effect, don't skip the flow").

/** @param {{ destination: string }} input */
export function makeStubPublisher({ destination }) {
  const published = [];

  return {
    destination,
    published,

    async publish(request) {
      published.push(request);
      const slug = String(request.listing?.name ?? "model")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      return {
        remoteUrl: `https://${destination}.test/models/${published.length}/${slug || "model"}`,
        detail: `test-mode: ${request.files.length} file(s) accepted`,
      };
    },
  };
}
