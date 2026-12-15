import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { analyse, pickFiles } from "../src/analysis.js";
import { scanDirectory } from "../src/scan.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesRoot = path.join(here, "fixtures");

function fixtureDir(name) {
  return path.join(fixturesRoot, name);
}

/** Read a fixture tree into the in-memory shape analyse() consumes. */
function loadFixture(name) {
  const root = fixtureDir(name);
  const paths = [];
  const files = {};
  const stack = [""];
  while (stack.length > 0) {
    const relDir = stack.pop();
    const absDir = relDir ? path.join(root, relDir) : root;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push(rel);
      } else if (entry.isFile()) {
        paths.push(rel);
        files[rel] = fs.readFileSync(path.join(root, rel), "utf8");
      }
    }
  }
  return { paths: paths.sort(), files };
}

function findingIds(result) {
  return result.findings.map((finding) => finding.id);
}

for (const name of ["python-clean", "go-clean"]) {
  test(`${name}: scanDirectory finds no structural risks`, () => {
    const result = scanDirectory(fixtureDir(name));
    assert.equal(result.score, 0);
    assert.deepEqual(result.findings, []);
    assert.equal(result.grade.tone, "ok");
  });

  test(`${name}: analyse() on the picked files finds no structural risks`, () => {
    const { paths, files } = loadFixture(name);
    const picked = pickFiles(paths);
    const result = analyse({
      meta: { owner: "fixture", repo: name },
      paths,
      files: Object.fromEntries(picked.map((rel) => [rel, files[rel] ?? ""])),
    });
    assert.equal(result.score, 0);
    assert.deepEqual(result.findings, []);
    assert.equal(result.coverage.treeFiles, paths.length);
  });
}

test("python-clean carries the uv lockfile and a pytest test file", () => {
  const { paths } = loadFixture("python-clean");
  for (const expected of ["pyproject.toml", "uv.lock", "src/app.py", "tests/test_core.py"]) {
    assert.ok(paths.includes(expected), `${expected} is present`);
  }
  const result = scanDirectory(fixtureDir("python-clean"));
  assert.ok(!findingIds(result).includes("no-tests"), "pytest file counts as tests");
  assert.ok(!findingIds(result).includes("mixed-lockfiles"), "single uv lockfile is not mixed");
});

test("go-clean carries go.mod, go.sum and a Go test file", () => {
  const { paths } = loadFixture("go-clean");
  for (const expected of ["go.mod", "go.sum", "main.go", "main_test.go"]) {
    assert.ok(paths.includes(expected), `${expected} is present`);
  }
  const result = scanDirectory(fixtureDir("go-clean"));
  assert.ok(!findingIds(result).includes("no-tests"), "main_test.go counts as tests");
  assert.ok(!findingIds(result).includes("mixed-lockfiles"), "single go.sum is not mixed");
});

test("risky fixture still triggers the deterministic high findings", () => {
  const result = scanDirectory(fixtureDir("risky"));
  assert.equal(result.score, 83);
  const ids = findingIds(result);
  for (const expected of ["secret-pattern", "committed-env", "no-tests", "committed-build", "no-lockfile"]) {
    assert.ok(ids.includes(expected), `${expected} is reported`);
  }
});
