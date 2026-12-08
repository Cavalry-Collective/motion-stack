import { useState } from "react";

import { downscaleForUpload } from "../wizard/downscale-image";

export type ImageUploads = {
  uploading: boolean;
  /** File names still waiting, in send order. */
  pending: string[];
  done: number;
  total: number;
  /** Sends each file in turn. Rejects with the first failure; the files after it are not sent. */
  upload: (files: File[]) => Promise<void>;
};

/**
 * One file per request, downscaled first, for both Subject sources. A phone photo is
 * larger than the deployed backend accepts as a request body (../wizard/downscale-image.ts),
 * and sending files one at a time lets each tile settle as its own file lands, so one
 * rejected image does not fail the whole drop.
 */
export function useImageUploads(send: (file: File) => Promise<unknown>): ImageUploads {
  const [pending, setPending] = useState<string[]>([]);
  const [done, setDone] = useState(0);

  async function upload(files: File[]): Promise<void> {
    if (files.length === 0) return;
    setPending(files.map((file) => file.name));
    setDone(0);
    try {
      for (const [index, file] of files.entries()) {
        await send(await downscaleForUpload(file));
        setDone(index + 1);
        setPending(files.slice(index + 1).map((remaining) => remaining.name));
      }
    } finally {
      setPending([]);
    }
  }

  return { uploading: pending.length > 0, pending, done, total: done + pending.length, upload };
}
