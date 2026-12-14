import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { apacheAccess } from "./apache.js";
import { inventory, isWithin, summarizeInventory } from "./inventory.js";
import { inspectEntries } from "./local-checks.js";
import { internalFile, loadConfig, scanSite } from "./index.js";

export function cleanUrl(raw) {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return "[invalid URL]";
  }
}

export function buildReport(mode, findings, details = {}) {
  const sorted = findings.sort((a, b) => a.file.localeCompare(b.file) || a.code.localeCompare(b.code));
  return {
    schemaVersion: 1,
    mode,
    filesScanned: 0,
    pagesScanned: 0,
    errors: sorted.filter((finding) => finding.level === "error").length,
    warnings: sorted.filter((finding) => finding.level === "warning").length,
    findings: sorted,
    ...details,
  };
}

function redactMessage(message) {
  return message.replace(/https?:\/\/[^\s<>"']+/gi, cleanUrl)
    .replace(/([^\s<>"']+)\?[^\s<>"']+/g, "$1?[redacted]");
}

export function scanProject(input, { publish = ".", configPath, config = {}, hashAssets = false } = {}) {
  const root = realpathSync(input);
  if (!statSync(root).isDirectory()) throw new Error("Project root is not a directory.");
  const publishRoot = realpathSync(path.resolve(root, publish));
  if (!isWithin(root, publishRoot) || !statSync(publishRoot).isDirectory()) {
    throw new Error("Publish folder must be a directory within the project root.");
  }
  const settings = { ...loadConfig(root, configPath), ...config };
  const projectEntries = inventory(root, { ignore: settings.ignore });
  const publishEntries = inventory(publishRoot, { ignore: settings.ignore, gitTracked: settings.gitTracked });
  const candidates = publishEntries.filter((entry) => entry.status === "metadata");
  const localAccess = apacheAccess(publishRoot, candidates.map((entry) => entry.path));
  const exposure = candidates.flatMap((entry) => {
    const rule = internalFile(entry.path);
    if (!rule) return [];
    return [{ path: entry.path, access: localAccess(entry.path), risk: rule.level }];
  });
  const legacy = scanSite(publishRoot, { config: settings, configPath });
  const findings = legacy.findings.map((finding) => ({
    ...finding, message: redactMessage(finding.message), scope: "publish",
    evidence: { source: "local", ...(finding.code === "exposed-file" ? { access: localAccess(finding.file) } : {}) },
  }));
  const extra = inspectEntries(publishRoot, publishEntries, { scope: "publish", siteUrl: settings.siteUrl, hashAssets });
  const prefix = path.relative(root, publishRoot).split(path.sep).join("/");
  const byPublishedPath = new Map(publishEntries.filter((entry) => entry.status !== "excluded")
    .map((entry) => [prefix ? prefix + "/" + entry.path : entry.path, entry]));
  const projectOnly = projectEntries.filter((entry) => !byPublishedPath.has(entry.path));
  const sourceFindings = inspectEntries(root, projectOnly, { scope: "project", hashAssets });
  for (const entry of projectEntries) {
    const counterpart = byPublishedPath.get(entry.path);
    if (counterpart && entry.status === "metadata") Object.assign(entry, { ...counterpart, path: entry.path });
  }
  const report = buildReport("project", [...findings, ...extra, ...sourceFindings], {
    root, publishRoot, pagesScanned: legacy.pagesScanned, filesScanned: candidates.length,
    inventory: { project: projectEntries, publish: publishEntries },
    coverage: { project: summarizeInventory(projectEntries), publish: summarizeInventory(publishEntries) },
    exposure,
  });
  return report;
}

export function compareReports(report, previous) {
  if (!previous || !Array.isArray(previous.findings)) throw new Error("Baseline must contain a findings array.");
  const key = (finding) => [finding.scope ?? "", finding.code, finding.file, finding.level,
    finding.evidence?.rule ?? "", finding.evidence?.target ?? ""].join("\0");
  const before = new Set(previous.findings.map(key));
  const after = new Set(report.findings.map(key));
  const newFindings = report.findings.filter((finding) => !before.has(key(finding)));
  return {
    new: newFindings,
    existing: report.findings.length - newFindings.length,
    resolved: previous.findings.filter((finding) => !after.has(key(finding))),
  };
}
