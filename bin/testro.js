#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { scanSite, formatReport, loadConfig } from "../src/index.js";
import { scanProject, compareReports } from "../src/project.js";
import { scanLive } from "../src/live-checks.js";
import { compareDeployment } from "../src/deploy-checks.js";
import { formatAudit } from "../src/audit-report.js";

const HELP = [
  "testro - inspect a project, publish folder, or live site",
  "",
  "Usage:",
  "  testro [folder] [options]                         Existing publish check",
  "  testro project [folder] [--publish <folder>]      Local inventory and checks",
  "  testro live <url>                                 Read-only HTTP audit",
  "  testro compare <folder> <url> [--publish <folder>] Local and live comparison",
  "",
  "Options:",
  "  --config <file>       Read the local project configuration file",
  "  --site-url <url>      Public site URL for local canonical and sitemap rules",
  "  --block <domain>      Blocked outbound domain for local checks (repeatable)",
  "  --git-tracked         Scope the publish scan to Git-tracked files",
  "  --hash-assets         Include SHA-256 and format inspection for local assets",
  "  --path <path>         Add a live seed path (repeatable)",
  "  --allow-origin <url>  Allow an additional origin (repeatable)",
  "  --external            Check external links on explicitly allowed origins",
  "  --max-requests <n>    Total HTTP request limit including redirects",
  "  --max-pages <n>       HTML page limit",
  "  --max-bytes <n>       Per-response byte limit",
  "  --total-bytes <n>     Total response byte limit",
  "  --timeout <ms>        Request timeout",
  "  --manifest <path>     Verify published files against a JSON SHA-256 manifest (compare)",
  "  --manifest-query <k>  Send the manifest version as this asset query parameter",
  "  --baseline <file>     Compare findings with an earlier JSON report",
  "  --json                Print the report as JSON",
  "  --fail-on <level>     Fail on error (default) or warning",
  "  -h, --help            Show this help",
].join("\n");

const modes = new Set(["project", "live", "compare"]);
const flags = new Map([
  ["--json", "json"], ["--git-tracked", "gitTracked"], ["--hash-assets", "hashAssets"], ["--external", "external"],
]);
const values = new Map([
  ["--config", "configPath"], ["--site-url", "siteUrl"], ["--fail-on", "failOn"], ["--publish", "publish"],
  ["--manifest", "manifest"], ["--manifest-query", "manifestQuery"], ["--baseline", "baseline"],
  ["--max-requests", "maxRequests"], ["--max-pages", "maxPages"], ["--max-bytes", "maxBytes"],
  ["--total-bytes", "totalBytes"], ["--timeout", "timeout"],
]);
const repeat = new Map([["--block", "blockedDomains"], ["--path", "paths"], ["--allow-origin", "allowOrigins"]]);

function parseArgs(input) {
  const argv = [...input];
  const mode = modes.has(argv[0]) ? argv.shift() : "publish";
  const args = { mode, blockedDomains: [], paths: [], allowOrigins: [] };
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") return { help: true };
    if (flags.has(arg)) args[flags.get(arg)] = true;
    else if (values.has(arg) || repeat.has(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(arg + " needs a value.");
      if (repeat.has(arg)) args[repeat.get(arg)].push(value);
      else args[values.get(arg)] = value;
    } else if (arg.startsWith("-")) throw new Error("Unknown option: " + arg);
    else positionals.push(arg);
  }
  if (args.failOn && !["error", "warning"].includes(args.failOn)) throw new Error("--fail-on must be error or warning.");
  if (mode === "compare" && positionals.length !== 2) throw new Error("compare needs a folder and a live URL.");
  if (mode === "live" && positionals.length !== 1) throw new Error("live needs a live URL.");
  if (["publish", "project"].includes(mode) && positionals.length > 1) throw new Error("Expected at most one folder.");
  if (args.manifest && mode !== "compare") throw new Error("--manifest requires compare mode.");
  if (args.manifestQuery && !args.manifest) throw new Error("--manifest-query requires --manifest.");
  args.folder = mode === "live" ? "." : positionals[0] ?? ".";
  args.url = mode === "live" ? positionals[0] : positionals[1];
  return args;
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
  } else {
    const config = {};
    if (args.siteUrl ?? (args.mode === "compare" ? args.url : undefined)) config.siteUrl = args.siteUrl ?? args.url;
    if (args.blockedDomains.length) config.blockedDomains = args.blockedDomains;
    if (args.gitTracked) config.gitTracked = true;
    const options = { ...args, config };
    let report;
    if (args.mode === "live") {
      options.config = loadConfig(process.cwd(), args.configPath);
      report = await scanLive(args.url, options);
    }
    else if (args.mode === "compare") report = await compareDeployment(args.folder, args.url, options);
    else if (args.mode === "project") report = scanProject(args.folder, options);
    else report = scanSite(args.folder, options);
    if (args.baseline) {
      const before = JSON.parse(readFileSync(args.baseline, "utf8"));
      if (before.mode && before.mode !== args.mode) throw new Error("Baseline was generated for a different scan mode.");
      report.baseline = compareReports(report, before);
    }

    if (args.json) console.log(JSON.stringify(report, null, 2));
    else if (args.mode === "publish") {
      console.log(formatReport(report));
      if (report.baseline) {
        console.log("Baseline: " + report.baseline.new.length + " new, " + report.baseline.existing
          + " existing, " + report.baseline.resolved.length + " resolved.");
      }
    } else console.log(formatAudit(report));
    process.exitCode = report.errors > 0 || (args.failOn === "warning" && report.warnings > 0) ? 1 : 0;
  }
} catch (error) {
  console.error("testro: " + error.message);
  process.exitCode = 2;
}
