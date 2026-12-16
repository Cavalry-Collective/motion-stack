import assert from "node:assert/strict";
import { test } from "node:test";

import { buildCheckpointLikenessPrompt, likenessByPathname } from "../../../src/modules/preview/domain/checkpoint-likeness.js";

// Domain-ring unit tests: pure rules, no mocks, no I/O (apps/lora-studio/api/CLAUDE.md "Testing
// the rings").

const renders = [
  { key: "C1", pathname: "samples/e4_0.png", epoch: 4, weight: 0.6 },
  { key: "C2", pathname: "samples/e4_1.png", epoch: 4, weight: 1 },
  { key: "C3", pathname: "samples/e4_2.png", epoch: 4, weight: 0.8 },
];

test("the judge is told each render's key, checkpoint and weight, and to ignore what the prompt asked for", () => {
  const prompt = buildCheckpointLikenessPrompt({ renders });
  assert.match(prompt, /^- C1: epoch 4, weight 0\.6$/m);
  assert.match(prompt, /^- C2: epoch 4, weight 1$/m);
  assert.match(prompt, /Ignore pose, framing, clothing/);
  assert.match(prompt, /set face_visible to false/);
});

test("scores are kept by render, clamped to 0-1 at two decimals, and a render with no face or no answer gets none", () => {
  const answer = {
    scores: [
      { key: "C1", face_visible: true, identity: 0.8649 },
      { key: "C2", face_visible: false, identity: 0 },
      { key: "C9", face_visible: true, identity: 0.9 },
    ],
  };
  assert.deepEqual(likenessByPathname({ answer, renders }), { "samples/e4_0.png": 0.86 });
  assert.deepEqual(
    likenessByPathname({ answer: { scores: [{ key: "C3", face_visible: true, identity: 1.4 }] }, renders }),
    { "samples/e4_2.png": 1 },
  );
  assert.deepEqual(likenessByPathname({ answer: null, renders }), {});
  assert.deepEqual(likenessByPathname({ answer: { scores: [{ key: "C1", face_visible: true, identity: "high" }] }, renders }), {});
});
