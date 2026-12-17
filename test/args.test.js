import test from "node:test";
import assert from "node:assert/strict";

import { parseArgs } from "../src/args.js";

test("parses the supported flags in both forms", () => {
  assert.deepEqual(parseArgs(["--json", "--dry-run", "--path", "repo", "--threshold=55"]), {
    json: true,
    dryRun: true,
    path: "repo",
    threshold: "55",
  });
  assert.deepEqual(parseArgs(["--path=repo", "--threshold", "40"]), {
    json: false,
    dryRun: false,
    path: "repo",
    threshold: "40",
  });
});

test("rejects an unknown flag instead of ignoring it", () => {
  assert.throws(() => parseArgs(["--thresold", "70"]), /unknown argument --thresold/);
});

test("rejects a flag without its value", () => {
  assert.throws(() => parseArgs(["--threshold"]), /--threshold requires a value/);
  assert.throws(() => parseArgs(["--path", "--json"]), /--path requires a value/);
  assert.throws(() => parseArgs(["--threshold="]), /--threshold requires a value/);
});
