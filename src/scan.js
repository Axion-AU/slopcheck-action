/* Local working-tree scanner for slopcheck-action.
 *
 * Collects the file list, samples it with the shared analysis logic and reads
 * the sampled files with fs. No network, no GitHub API: whatever is checked out
 * is what gets scanned.
 *
 * The file list comes from `git ls-files` when the target is a git work tree,
 * so .gitignore (node_modules, dist, .env) behaves the way the repository
 * intends. A plain fs walk is used for directories that are not git repos.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { analyse, pickFiles } from "./analysis.js";

export const MAX_TREE_FILES = 50000;
export const MAX_FILE_BYTES = 128 * 1024;
const BINARY_SNIFF_BYTES = 8192;

/* ------------------------------------------------------------------ */
/* File listing                                                        */
/* ------------------------------------------------------------------ */

function toPosix(value) {
  return value.split(path.sep).join("/");
}

/** Tracked + untracked-but-not-ignored files, relative to root. */
function gitListFiles(root) {
  const raw = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }
  );
  return raw.split("\0").filter(Boolean);
}

/** Fallback walk. Skips .git; does not follow symlinked directories. */
function walkFiles(root) {
  const out = [];
  const stack = [""];

  while (stack.length > 0) {
    const relDir = stack.pop();
    const absDir = path.join(root, relDir);
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push(rel);
      } else if (entry.isFile()) {
        out.push(rel);
      }
      // Symlinks are skipped entirely: they can point outside the checkout and
      // would let a scan read host files into a public PR comment.
    }
    if (out.length > MAX_TREE_FILES) break;
  }
  return out;
}

export function listTree(root) {
  let paths;
  let source = "walk";

  try {
    // `.git` is a directory in a normal clone and a file in a worktree or
    // submodule; either way git can list the tree.
    if (fs.existsSync(path.join(root, ".git"))) {
      paths = gitListFiles(root).map(toPosix);
      source = "git";
    }
  } catch {
    // Not a git work tree, or git is unavailable.
  }

  if (!paths) paths = walkFiles(root);

  const sorted = [...new Set(paths)].sort();
  const truncated = sorted.length > MAX_TREE_FILES;
  return { paths: truncated ? sorted.slice(0, MAX_TREE_FILES) : sorted, truncated, source };
}

/* ------------------------------------------------------------------ */
/* File reads                                                          */
/* ------------------------------------------------------------------ */

/**
 * Read a sampled file as UTF-8, or return null when it is too large, binary,
 * missing, a symlink, or otherwise not safe to include.
 */
export function readTextFile(root, relPath) {
  const abs = path.join(root, relPath);
  try {
    const stat = fs.lstatSync(abs);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_FILE_BYTES) return null;

    const fd = fs.openSync(abs, "r");
    try {
      const buffer = Buffer.alloc(Math.min(stat.size, BINARY_SNIFF_BYTES));
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
      if (buffer.subarray(0, read).includes(0)) return null;
    } finally {
      fs.closeSync(fd);
    }

    return fs.readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Scan                                                                */
/* ------------------------------------------------------------------ */

// Node 20 has no path.matchesGlob. Match whole path components so "app"
// doesn't also exclude "apple". A completed pattern covers its descendants.
function compileIgnore(input) {
  const patterns = input.split(/[,\n]/)
    .map((value) => value.trim().replace(/^(?:\.\/)+/, "").replace(/\/+$/, ""))
    .filter(Boolean)
    .map((pattern) => pattern.split("/").map((part) => {
      if (part === "**") return part;
      const literal = part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp("^" + literal.replace(/\*+/g, ".*") + "$");
    }));

  return (file) => {
    const parts = file.split("/");
    return patterns.some((pattern) => {
      // Track all possible positions after each component. A globstar can
      // consume zero or more components without recursive backtracking.
      let positions = [0];
      for (const part of pattern) {
        if (part === "**") {
          positions = Array.from({ length: parts.length - positions[0] + 1 }, (_, i) => positions[0] + i);
        } else {
          positions = positions.filter((i) => i < parts.length && part.test(parts[i])).map((i) => i + 1);
        }
        if (!positions.length) return false;
      }
      return true;
    });
  };
}

/**
 * Scan a directory.
 *
 * @param {string} rootDir
 * @param {string} [ignorePaths] Comma- or newline-separated patterns relative to the root
 * @returns {ReturnType<typeof analyse> & { meta: object }}
 */
export function scanDirectory(rootDir, ignorePaths = "") {
  const root = path.resolve(rootDir);

  let stat;
  try {
    stat = fs.statSync(root);
  } catch {
    throw new Error(`repository path does not exist: ${root}`);
  }
  if (!stat.isDirectory()) throw new Error(`repository path is not a directory: ${root}`);

  const tree = listTree(root);
  const ignore = compileIgnore(ignorePaths);
  const paths = ignorePaths ? tree.paths.filter((file) => !ignore(file)) : tree.paths;
  const sampled = pickFiles(paths);
  const files = {};

  for (const relPath of sampled) {
    const text = readTextFile(root, relPath);
    if (typeof text === "string") files[relPath] = text;
  }

  const result = analyse({
    meta: { truncated: tree.truncated },
    paths,
    files,
  });

  return {
    ...result,
    meta: {
      root,
      listingSource: tree.source,
      treeFiles: tree.paths.length,
      ignoredFiles: tree.paths.length - paths.length,
      treeTruncated: tree.truncated,
      sampledFiles: sampled.length,
      readFiles: Object.keys(files).length,
    },
  };
}
