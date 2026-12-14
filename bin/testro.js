#!/usr/bin/env node
import { scanSite } from "../src/index.js";

const HELP = `testro - check a static site folder before you publish it

Usage:
  testro [folder] [options]

Options:
  --config <file>     Config file (default: testro.config.json in the folder)
  --site-url <url>    Public site URL, for canonical and sitemap checks
  --block <domain>    Blocked outbound domain, repeatable
  --git-tracked       Only check files Git tracks, for repos whose root
                      is also the publish folder
  --json              Print the report as JSON
  --fail-on warning   Exit with code 1 on warnings too, not only errors
  -h, --help          Show this help

Examples:
  testro ./dist
  testro ./public --site-url https://example.com --block competitor.com
`;

function parseArgs(argv) {
  const args = { folder: ".", blockedDomains: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") args.help = true;
    else if (arg === "--json") args.json = true;
    else if (arg === "--git-tracked") args.gitTracked = true;
    else if (arg === "--config") args.configPath = argv[++i];
    else if (arg === "--site-url") args.siteUrl = argv[++i];
    else if (arg === "--block") args.blockedDomains.push(argv[++i]);
    else if (arg === "--fail-on") args.failOn = argv[++i];
    else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    else args.folder = arg;
  }
  if (args.failOn && !["error", "warning"].includes(args.failOn)) {
    throw new Error("--fail-on must be \"error\" or \"warning\"");
  }
  return args;
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    process.exit(0);
  }

  const config = {};
  if (args.siteUrl) config.siteUrl = args.siteUrl;
  if (args.blockedDomains.length > 0) config.blockedDomains = args.blockedDomains;
  if (args.gitTracked) config.gitTracked = true;

  const report = scanSite(args.folder, { configPath: args.configPath, config });

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.findings.length === 0) {
    console.log(`OK. ${report.pagesScanned} page(s) checked, nothing to fix before publishing.`);
  } else {
    let currentFile = null;
    for (const finding of report.findings) {
      if (finding.file !== currentFile) {
        currentFile = finding.file;
        console.log(`\n${currentFile}`);
      }
      console.log(`  ${finding.level === "error" ? "ERROR  " : "warning"} [${finding.code}] ${finding.message}`);
    }
    console.log(`\n${report.errors} error(s), ${report.warnings} warning(s) in ${report.pagesScanned} page(s).`);
  }

  const failed = report.errors > 0 || (args.failOn === "warning" && report.warnings > 0);
  process.exit(failed ? 1 : 0);
} catch (error) {
  console.error(`testro: ${error.message}`);
  process.exit(2);
}
