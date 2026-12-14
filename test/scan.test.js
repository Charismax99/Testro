import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { scanSite, formatReport } from "../src/index.js";

function site(files, config = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "testro-"));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return scanSite(root, { config });
}

const page = (head = "", body = "", attrs = 'lang="en" dir="ltr"') =>
  `<!doctype html><html ${attrs}><head><title>T</title>${head}</head><body>${body}</body></html>`;

test("a clean bilingual pair passes", () => {
  const report = site({
    "index.html": page(
      `<link rel="canonical" href="https://example.com/">
       <link rel="alternate" hreflang="en" href="https://example.com/">
       <link rel="alternate" hreflang="ar" href="https://example.com/ar/">`,
      `<a href="/ar/">Arabic</a>`,
    ),
    "ar/index.html": page(
      `<link rel="canonical" href="https://example.com/ar/">
       <link rel="alternate" hreflang="en" href="https://example.com/">
       <link rel="alternate" hreflang="ar" href="https://example.com/ar/">`,
      `<a href="/">English</a>`,
      'lang="ar" dir="rtl"',
    ),
  }, { siteUrl: "https://example.com", requireCanonical: true });

  assert.equal(report.errors, 0);
  assert.equal(report.warnings, 0);
});

test("exposed files in the publish folder are reported", () => {
  const report = site({
    "index.html": page(),
    ".env": "SMTP_PASSWORD=not-a-real-secret",
    "notes.md": "internal notes",
    "backup.sql": "-- dump",
  });

  const codes = report.findings.map((finding) => finding.file);
  assert.ok(codes.includes(".env"));
  assert.ok(codes.includes("notes.md"));
  assert.ok(codes.includes("backup.sql"));
  assert.equal(report.errors, 2);
});

test("blocked domains and blocked terms are errors", () => {
  const report = site({
    "index.html": page("", `<p>Compared with Rival Studio</p>
      <a href="https://www.rival.example/prices">their prices</a>`),
  }, { blockedDomains: ["rival.example"], blockedTerms: ["Rival Studio"] });

  assert.deepEqual(
    report.findings.map((finding) => finding.code).sort(),
    ["blocked-domain", "blocked-term"],
  );
});

test("broken internal links are errors, extensionless links resolve", () => {
  const report = site({
    "index.html": page("", `<a href="/about">About</a> <a href="/missing/">Missing</a>`),
    "about.html": page(),
  });

  assert.equal(report.errors, 1);
  assert.match(report.findings[0].message, /\/missing\//);
});

test("one-way hreflang is caught", () => {
  const report = site({
    "index.html": page(
      `<link rel="alternate" hreflang="en" href="/">
       <link rel="alternate" hreflang="ar" href="/ar/">`,
    ),
    "ar/index.html": page("", "", 'lang="ar" dir="rtl"'),
  });

  assert.ok(report.findings.some((finding) => finding.code === "hreflang-not-reciprocal"));
});

test("Arabic page without dir=rtl is an error", () => {
  const report = site({
    "index.html": page("", "", 'lang="ar"'),
  });

  assert.ok(report.findings.some((finding) => finding.code === "rtl-dir" && finding.level === "error"));
});

test("canonical and sitemap on the wrong host are errors", () => {
  const report = site({
    "index.html": page(`<link rel="canonical" href="https://www.example.com/">`),
    "sitemap.xml": `<urlset><url><loc>https://www.example.com/</loc></url></urlset>`,
  }, { siteUrl: "https://example.com" });

  const codes = report.findings.map((finding) => finding.code);
  assert.ok(codes.includes("canonical-host"));
  assert.ok(codes.includes("sitemap-host"));
});

test("x-default does not count as an hreflang link back", () => {
  const report = site({
    "index.html": page(
      `<link rel="alternate" hreflang="en" href="/">
       <link rel="alternate" hreflang="ar" href="/ar/">`,
    ),
    "ar/index.html": page(
      `<link rel="alternate" hreflang="ar" href="/ar/">
       <link rel="alternate" hreflang="x-default" href="/">`,
      "",
      'lang="ar" dir="rtl"',
    ),
  });

  assert.ok(report.findings.some((finding) => finding.code === "hreflang-not-reciprocal"));
});

test("hreflang self reference without a trailing slash still counts", () => {
  const report = site({
    "index.html": page(
      `<link rel="alternate" hreflang="en" href="https://example.com/">
       <link rel="alternate" hreflang="ar" href="https://example.com/ar">`,
    ),
    "ar/index.html": page(
      `<link rel="alternate" hreflang="en" href="https://example.com/">
       <link rel="alternate" hreflang="ar" href="https://example.com/ar">`,
      "",
      'lang="ar" dir="rtl"',
    ),
  }, { siteUrl: "https://example.com" });

  assert.equal(report.findings.length, 0);
});

test("template placeholders are not treated as broken links", () => {
  const report = site({
    "layout.html": page(
      `<link rel="canonical" href="{{canonical}}">`,
      `<a href="{{blogPath}}">Blog</a>`,
    ),
  }, { requireCanonical: true });

  assert.ok(!report.findings.some((finding) => finding.code === "broken-internal-link"));
  assert.ok(!report.findings.some((finding) => finding.code === "relative-canonical"));
});

test("git-tracked mode ignores untracked local preview files", async () => {
  const { execFileSync } = await import("node:child_process");
  const root = mkdtempSync(path.join(tmpdir(), "testro-git-"));
  writeFileSync(path.join(root, "index.html"), page(
    `<link rel="canonical" href="https://example.com/">`,
  ));
  writeFileSync(path.join(root, "hero-preview.html"), page(
    `<link rel="alternate" hreflang="ar" href="/ar/">`,
  ));
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "add", "index.html"]);

  const report = scanSite(root, {
    config: { siteUrl: "https://example.com", gitTracked: true },
  });

  assert.equal(report.pagesScanned, 1);
  assert.equal(report.findings.length, 0);
});

test("report groups errors first with fix hints", () => {
  const report = site({ "index.html": page("", '<a href="/gone.html">x</a>'), "notes.md": "hi" });
  const text = formatReport(report);
  assert.match(text, /Result: 1 error\(s\), 1 warning\(s\)/);
  assert.ok(text.indexOf("ERRORS (1)") < text.indexOf("WARNINGS (1)"));
  assert.match(text, /Fix: Fix the link target/);
});

test("files blocked in .htaccess are not reported as exposed", () => {
  const report = site({
    "index.html": page(),
    "AGENTS.md": "notes",
    "debug.log": "log",
    ".htaccess": '<Files "AGENTS.md">\n  Require all denied\n</Files>\n<FilesMatch "\\.log$">\n  Deny from all\n</FilesMatch>\n',
  });
  assert.equal(report.findings.filter((f) => f.code === "exposed-file").length, 0);
});

test("Apache case-insensitive FilesMatch rules suppress only matching files", () => {
  const report = site({
    "index.html": page(),
    "drafts/agents.md": "notes",
    "AGENTS.md": "notes",
    "notes.md": "public notes",
    ".gitignore": "node_modules",
    ".htaccess": '<FilesMatch "(?i)^AGENTS\\.md$">\n  Require all denied\n</FilesMatch>\n',
  });
  const exposed = report.findings.filter((f) => f.code === "exposed-file").map((f) => f.file);
  assert.deepEqual(exposed.sort(), [".gitignore", "notes.md"]);
});

test("unblocked markdown is still reported", () => {
  const report = site({ "index.html": page(), "AGENTS.md": "notes", ".htaccess": "RewriteEngine On\n" });
  assert.equal(report.findings.filter((f) => f.code === "exposed-file").length, 1);
});

test("git config, github workflows and tools scripts are exposed", () => {
  const report = site({
    "index.html": page(),
    ".gitignore": "node_modules",
    ".github/workflows/test.yml": "name: test",
    "tools/build.mjs": "console.log(1)",
  });
  assert.equal(report.findings.filter((f) => f.code === "exposed-file").length, 3);
});
