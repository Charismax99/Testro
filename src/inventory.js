import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";

const skippedDirectories = new Set([".git", "node_modules", ".next", ".turbo", "coverage"]);

export function isWithin(root, full) {
  const relative = path.relative(root, full);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

export function inventory(root, { gitTracked = false, ignore = [] } = {}) {
  const ignored = new Set(ignore);
  let tracked;
  const trackedDirectories = new Set();
  if (gitTracked) {
    try {
      const output = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      tracked = new Set(output.split("\0").filter(Boolean));
      for (const rel of tracked) {
        for (let parent = path.posix.dirname(rel); parent !== "."; parent = path.posix.dirname(parent)) {
          trackedDirectories.add(parent);
        }
      }
    } catch {
      throw new Error("git-tracked mode needs a Git repository and git on the PATH.");
    }
  }
  const entries = [];
  const visited = new Set();

  function visit(directory, prefix = "") {
    let children;
    try {
      children = readdirSync(directory, { withFileTypes: true });
    } catch {
      entries.push({ path: prefix || ".", status: "unreadable", reason: "directory could not be read" });
      return;
    }
    for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = prefix ? prefix + "/" + child.name : child.name;
      const full = path.join(directory, child.name);
      if (child.isDirectory()) {
        if (skippedDirectories.has(child.name) || ignored.has(rel) || ignored.has(child.name)) {
          entries.push({ path: rel, status: "excluded", reason: "ignored directory; descendants were not enumerated" });
        } else if (!tracked || trackedDirectories.has(rel)) {
          visit(full, rel);
        } else {
          entries.push({ path: rel, status: "excluded", reason: "directory has no Git-tracked files" });
        }
        continue;
      }
      visited.add(rel);
      if (ignored.has(rel) || ignored.has(child.name) || (tracked && !tracked.has(rel))) {
        entries.push({ path: rel, status: "excluded", reason: "ignored or outside Git-tracked selection" });
      } else if (child.isSymbolicLink() || !child.isFile()) {
        entries.push({ path: rel, status: "excluded", reason: "symbolic link or special file; target was not followed" });
      } else {
        try {
          entries.push({ path: rel, status: "metadata", bytes: lstatSync(full).size });
        } catch {
          entries.push({ path: rel, status: "unreadable", reason: "file metadata could not be read" });
        }
      }
    }
  }

  visit(root);
  for (const rel of tracked ?? []) {
    if (visited.has(rel) || entries.some((entry) => rel === entry.path || rel.startsWith(entry.path + "/"))) continue;
    entries.push({ path: rel, status: "unreadable", reason: "Git-tracked file is missing from the working tree" });
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

export function readPathWithin(root, relative) {
  const full = path.resolve(root, relative);
  if (!isWithin(root, full)) return null;
  try {
    const actual = realpathSync(full);
    return actual === full && isWithin(root, actual) ? actual : null;
  } catch {
    return null;
  }
}

export function summarizeInventory(entries) {
  return Object.fromEntries(["analyzed", "metadata", "excluded", "unreadable"].map(
    (status) => [status, entries.filter((entry) => entry.status === status).length],
  ));
}
