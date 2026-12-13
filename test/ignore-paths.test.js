import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { renderComment } from "../src/report.js";
import { scanDirectory } from "../src/scan.js";

function fixture(t, names) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopcheck-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of names) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export const value = 1;\n");
  }
  return root;
}

test("ignore paths are relative, count overlaps once and respect directory boundaries", (t) => {
  const root = fixture(t, ["app/a.js", "apple/b.js", "generated.js", "src/generated.js", "src/generatedXjs"]);
  const result = scanDirectory(root, "./app/, app/a.js\r\n**/generated.js, ");
  assert.equal(result.meta.ignoredFiles, 3);
  assert.equal(scanDirectory(root, "./app").meta.ignoredFiles, 1);
  assert.equal(result.meta.treeFiles, 5);
  assert.equal(result.meta.readFiles, 1);
  assert.match(renderComment(result), /3 files ignored/);
  assert.deepEqual(scanDirectory(root, " ,\n "), scanDirectory(root));
});

test("ignores apply before the 40-file sample and before tree analysis", (t) => {
  const js = Array.from({ length: 41 }, (_, i) => String(i) + ".js");
  const root = fixture(t, [...js, "src/nested/keep.js"]);
  const result = scanDirectory(root, "*.js");
  assert.equal(result.meta.ignoredFiles, 41);
  assert.equal(result.meta.sampledFiles, 1);
  assert.equal(result.coverage.treeFiles, 1);
  assert.equal(result.meta.readFiles, 1);
  assert.equal(scanDirectory(root, "**/*.js").meta.sampledFiles, 0);
});
