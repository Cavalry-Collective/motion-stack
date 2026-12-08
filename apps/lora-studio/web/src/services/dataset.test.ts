import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import {
  deleteItem,
  expandWorkflow,
  listItems,
  listVersions,
  regenerateItem,
  revertItem,
  runCaptions,
  updateItem,
  uploadItems,
} from "./dataset";

const ITEM_ROW = {
  id: "item-1",
  workflowId: "wf-1",
  slotId: "S01",
  label: "Front · neutral",
  instruction: "face the camera straight on",
  caption: null,
  tags: [],
  sourceReferenceId: "ref-1",
  status: "generating",
  error: null,
  currentVersionId: null,
  captionEdited: false,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
  url: null,
};

function respondWith(body: unknown, init: ResponseInit = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const callOf = (fetchMock: ReturnType<typeof respondWith>, index = 0) =>
  fetchMock.mock.calls[index] as unknown as [string, RequestInit];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("listItems", () => {
  it("asks for the whole dataset in one page and passes an optional status filter", async () => {
    const fetchMock = respondWith({ data: [ITEM_ROW], page: 1, recordsPerPage: 200, totalRecords: 1 });

    const list = await listItems("wf-1", { status: "failed" });

    const [url] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/items?recordsPerPage=200&status=failed");
    expect(list.data[0].id).toBe("item-1");
  });

  it("rewrites a backend-scoped file URL onto the /api proxy so the browser can fetch it", async () => {
    respondWith({
      data: [{ ...ITEM_ROW, url: "/internal/v1/files/wf-1/items/S01/v1.png" }],
      page: 1,
      recordsPerPage: 200,
      totalRecords: 1,
    });

    const list = await listItems("wf-1");
    expect(list.data[0].url).toBe("/api/files/wf-1/items/S01/v1.png");
  });

  it("leaves an already-public blob URL alone", async () => {
    respondWith({
      data: [{ ...ITEM_ROW, url: "https://blob.example/wf-1/v1.png" }],
      page: 1,
      recordsPerPage: 200,
      totalRecords: 1,
    });

    const list = await listItems("wf-1");
    expect(list.data[0].url).toBe("https://blob.example/wf-1/v1.png");
  });
});

describe("updateItem", () => {
  it("PATCHes only what changed", async () => {
    const fetchMock = respondWith({ ...ITEM_ROW, caption: "a caption", captionEdited: true });

    await updateItem("item-1", { caption: "a caption" });

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/items/item-1");
    expect(options.method).toBe("PATCH");
    expect(JSON.parse(options.body as string)).toEqual({ caption: "a caption" });
  });
});

describe("listVersions", () => {
  it("unwraps the pagination envelope and keeps the current marker", async () => {
    respondWith({
      data: [
        {
          id: "ver-2",
          itemId: "item-1",
          pathname: "wf-1/items/S01/v2.png",
          seed: "900002",
          createdAt: "2026-07-01T00:00:00.000Z",
          current: true,
          url: "/internal/v1/files/wf-1/items/S01/v2.png",
        },
      ],
      page: 1,
      recordsPerPage: 50,
      totalRecords: 1,
    });

    const versions = await listVersions("item-1");

    expect(versions).toHaveLength(1);
    expect(versions[0].current).toBe(true);
    expect(versions[0].url).toBe("/api/files/wf-1/items/S01/v2.png");
  });
});

describe("revertItem", () => {
  it("accepts the plain repo row a mutation answers with — no `url` field on it", async () => {
    // Only the read paths resolve the current version's URL; revert/regenerate/PATCH
    // return dataset-items.repo.js `toItem` as-is (observed: a revert failing in the
    // drawer because the response was rejected as invalid).
    const rowWithoutUrl = { ...ITEM_ROW };
    delete (rowWithoutUrl as { url?: unknown }).url;
    respondWith({ ...rowWithoutUrl, currentVersionId: "ver-1" });

    await expect(revertItem("item-1", "ver-1")).resolves.toMatchObject({ url: null });
  });

  it("POSTs the version id under the API's own field name", async () => {
    const fetchMock = respondWith({ ...ITEM_ROW, currentVersionId: "ver-1" });

    await revertItem("item-1", "ver-1");

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/items/item-1/revert");
    expect(JSON.parse(options.body as string)).toEqual({ version_id: "ver-1" });
  });
});

describe("regenerateItem", () => {
  it("sends the instruction and the advanced overrides together", async () => {
    const fetchMock = respondWith(ITEM_ROW);

    await regenerateItem("item-1", { instruction: "warmer key light", advanced: { cfg: 5, seed: 7 } });

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/items/item-1/regenerate");
    expect(JSON.parse(options.body as string)).toEqual({
      instruction: "warmer key light",
      advanced: { cfg: 5, seed: 7 },
    });
  });

  it("maps the already-generating conflict onto a typed, user-facing error", async () => {
    respondWith(
      { error: { code: "ITEM_ALREADY_GENERATING", message: "This item is already being generated." } },
      { status: 409 },
    );

    const failure = await regenerateItem("item-1").catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).message).toBe("This item is already being generated.");
  });
});

describe("deleteItem", () => {
  it("DELETEs /items/:id", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteItem("item-1")).resolves.toBeUndefined();
    const [url, options] = callOf(fetchMock as unknown as ReturnType<typeof respondWith>);
    expect(url).toBe("/api/items/item-1");
    expect(options.method).toBe("DELETE");
  });
});

describe("expandWorkflow", () => {
  it("unwraps the created items", async () => {
    const fetchMock = respondWith({ data: [ITEM_ROW, { ...ITEM_ROW, id: "item-2" }] }, { status: 201 });

    const items = await expandWorkflow("wf-1");

    expect(callOf(fetchMock)[0]).toBe("/api/workflows/wf-1/expand");
    expect(items.map((item) => item.id)).toEqual(["item-1", "item-2"]);
  });
});

describe("uploadItems", () => {
  it("posts multipart form data with every file under the 'files' field", async () => {
    const fetchMock = respondWith({ data: [{ ...ITEM_ROW, status: "generated" }] }, { status: 201 });

    const file = new File([new Uint8Array([1])], "shoot04_0001.png", { type: "image/png" });
    await uploadItems("wf-1", [file]);

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/uploads");
    const body = options.body as FormData;
    expect(body instanceof FormData).toBe(true);
    expect((body.getAll("files")[0] as File).name).toBe("shoot04_0001.png");
    // The browser sets the multipart boundary itself.
    expect((options.headers as Record<string, string> | undefined)?.["content-type"]).toBeUndefined();
  });
});

describe("runCaptions", () => {
  it("POSTs the style, scope and overwrite flag, and parses the finished job", async () => {
    const fetchMock = respondWith({
      id: "job-1",
      status: "succeeded",
      progress: { completed: 12, total: 12, errors: [] },
      error: null,
    });

    const job = await runCaptions("wf-1", {
      style: "danbooru",
      scope: "missing",
      overwrite_edited: false,
    });

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/captions");
    expect(JSON.parse(options.body as string)).toEqual({
      style: "danbooru",
      scope: "missing",
      overwrite_edited: false,
    });
    expect(job.progress?.completed).toBe(12);
  });
});
