import yauzl from "yauzl";

/**
 * Reads a zip buffer into `{ name: Buffer }`. The training archive's layout is a contract
 * (apps/lora-studio/workers/CONTRACTS.md "Dataset zip layout"), so the suite asserts against the actual
 * bytes rather than against the builder's intentions — which means genuinely unzipping it.
 *
 * @param {Buffer} buffer
 * @returns {Promise<Record<string, Buffer>>}
 */
export function readZipEntries(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (openError, zipFile) => {
      if (openError) return reject(openError);

      const entries = {};
      zipFile.on("entry", (entry) => {
        // Directory entries end in "/" and carry no content.
        if (entry.fileName.endsWith("/")) return zipFile.readEntry();

        zipFile.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks = [];
          stream.on("data", (chunk) => chunks.push(chunk));
          stream.on("end", () => {
            entries[entry.fileName] = Buffer.concat(chunks);
            zipFile.readEntry();
          });
          stream.on("error", reject);
        });
      });
      zipFile.on("end", () => resolve(entries));
      zipFile.on("error", reject);
      zipFile.readEntry();
    });
  });
}
