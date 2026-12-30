import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { compareDeployment, verifyManifest } from "../src/deploy-checks.js";
import { liveReader, scanLive } from "../src/live-checks.js";
import { compareReports, scanProject } from "../src/project.js";
import { scanSite, formatReport } from "../src/index.js";
import { formatAudit } from "../src/audit-report.js";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const html = (body = "") => '<!doctype html><html lang="en"><head><title>Test</title></head><body>' + body + "</body></html>";

async function fixture(t, files) {
  const root = await mkdtemp(path.join(tmpdir(), "testro-audit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

async function listen(t, routes) {
  const calls = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://testro.invalid");
    calls.push({ path: url.pathname, search: url.search, method: req.method });
    const [status, type, data, headers = {}] = routes[url.pathname] ?? [404, "text/html", html("missing")];
    res.writeHead(status, { "Content-Type": type, ...headers });
    res.end(data);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { url: "http://127.0.0.1:" + server.address().port, calls };
}

test("external links require opt-in, stay on allowed origins and report every referring page", async (t) => {
  const outside = await listen(t, {});
  const docs = await listen(t, {
    "/ok": [200, "text/html", html('<a href="/nested">Nested</a>')],
    "/away": [302, "text/plain", "", { Location: outside.url + "/blocked" }],
  });
  const link = '<a href="' + docs.url + '/missing?q=private';
  const site = await listen(t, {
    "/": [200, "text/html", html(link + '#a">A</a>' + link + '#b">B</a><a href="/more">More</a>'
      + '<a href="' + docs.url + '/ok">OK</a><a href="' + docs.url + '/away">Redirect</a>'
      + '<a href="' + outside.url + '/blocked">Blocked</a>')],
    "/more": [200, "text/html", html('<base href="/assets/">' + link + '">C</a>')],
  });
  const allowOrigins = [docs.url];
  await scanLive(site.url, { allowOrigins });
  await scanLive(site.url, { external: true });
  assert.equal(docs.calls.length, 0);
  const report = await scanLive(site.url, { external: true, allowOrigins, maxPages: 2 });
  assert.deepEqual(docs.calls.map((call) => call.path).sort(), ["/away", "/missing", "/ok"]);
  assert.equal(outside.calls.length, 0);
  assert.equal(report.pagesScanned, 2);
  const broken = report.findings.find((f) => f.file === docs.url + "/missing");
  assert.equal(broken.level, "warning");
  assert.equal(broken.evidence.status, 404);
  assert.deepEqual(broken.sources, [site.url + "/", site.url + "/more"]);
  const text = formatAudit(report);
  assert.ok(text.includes("Linked from " + site.url + "/more"));
  assert.ok(!JSON.stringify(report).includes("private"));
});

test("Git directory notices require a clear directory rule in the local publish folder", async (t) => {
  const root = await fixture(t, { "index.html": html(), ".git/HEAD": "local only" });
  for (const [rule, level] of [
    ["", "warning"],
    ["RewriteEngine On\nRewriteCond %{REQUEST_URI} test\nRewriteRule ^\\.git/ - [F]", "warning"],
    ["RewriteEngine On\nRewriteRule ^\\.git/HEAD$ - [F]", "warning"],
    ['<Files ".git">\nRequire all denied\n</Files>', "warning"],
    ["RewriteEngine On\nRewriteRule ^\\.git(/|$) - [F,L]", "info"],
    ["RedirectMatch 403 (^|/)\\.git(/|$)", "info"],
    ["RedirectMatch 403 ^/\\.git/(HEAD|objects/.*)?$", "warning"],
    ["RedirectMatch 403 ^/\\.git/.*$", "info"],
    ["Redirect 403 /.git", "info"],
  ]) {
    await writeFile(path.join(root, ".htaccess"), rule);
    const report = scanSite(root);
    const git = report.findings.filter((f) => f.file === ".git");
    assert.deepEqual(git.map((f) => f.level), [level], rule);
    assert.ok(!report.findings.some((f) => f.file.startsWith(".git/")));
    assert.match(formatReport(report), /Exclude \.git/);
    assert.equal(report.warnings, level === "info" ? 0 : 1);
    if (level === "info") {
      assert.match(formatReport(report), /INFO \(1\)/);
      assert.ok(!report.findings.some((f) => f.code === "exposed-git"));
    }
  }
  assert.match(formatAudit(scanProject(root)), /INFO\n\.git/);
});

test("Git status distinguishes denied requests, ordinary responses and Git content", async (t) => {
  const root = await fixture(t, { "index.html": html(), ".git/HEAD": "local only" });
  const routes = { "/": [200, "text/html", html()], "/.git/HEAD": [403, "text/plain", "denied"] };
  const site = await listen(t, routes);
  const denied = await compareDeployment(root, site.url);
  assert.match(formatAudit(denied), /HTTP 403 .*\.git\/HEAD/);
  assert.equal(denied.findings.find((f) => f.file === ".git").level, "info");
  assert.equal(denied.internalFiles.find((f) => f.path === "/.git/HEAD").access, "restricted");
  for (const [body, level] of [["ordinary text", "warning"], ["ref: refs/heads/demo\n", "error"]]) {
    routes["/.git/HEAD"] = [200, "text/plain", body];
    const live = await scanLive(site.url);
    assert.equal(live.findings.find((f) => f.file === "/.git/HEAD").level, level);
    assert.equal(live.internalFiles.find((f) => f.path === "/.git/HEAD").access,
      level === "error" ? "public" : "unverified");
    assert.ok(!JSON.stringify(live).includes(body.trim()));
    if (level === "error") {
      assert.match(formatAudit(live), /ERRORS\n\/\.git\/HEAD/);
      const compared = await compareDeployment(root, site.url);
      assert.equal(compared.findings.filter((f) => f.file.endsWith(".git") || f.file.endsWith(".git/HEAD")).length, 1);
    }
  }
});

test("project separates source and published files, records coverage, and redacts secret evidence", async (t) => {
  const secret = "ghp_" + "w".repeat(36);
  const root = await fixture(t, {
    "dist/index.html": html('<link rel="stylesheet" href="/style.css">'),
    "dist/style.css": "a { background: url('/absent.png'); }",
    "dist/module.js": 'import { name } from "./absent.js";',
    "dist/setup.json": "{",
    "dist/bad.xml": "<site></wrong>",
    "dist/config.js": 'const key = "' + secret + '";',
    "dist/snapshot.zip": "archive data",
    "dist/restricted/.htaccess": "Require all denied\n",
    "dist/restricted/AGENTS.md": "internal",
    "dist/notes.md": "public note",
    "source.js": 'const key = "' + secret + '";',
    "AndroidManifest.xml": Buffer.from([3, 0, 8, 0, 8, 0, 0, 0]),
    "node_modules/ignored.js": "ignored",
  });
  const outside = await fixture(t, { "external.md": "do not follow" });
  await symlink(outside, path.join(root, "dist", "external"), process.platform === "win32" ? "junction" : "dir");
  const report = scanProject(root, { publish: "dist" });
  const issues = report.findings;
  assert.ok(report.inventory.publish.some((item) => item.path === "external" && item.status === "excluded"));
  assert.ok(report.inventory.project.some((item) => item.path === "node_modules" && item.status === "excluded"));
  assert.ok(report.inventory.publish.some((item) => item.path === "snapshot.zip" && item.status === "metadata"));
  assert.ok(report.inventory.project.some((item) => item.path === "source.js" && item.status === "analyzed"));
  assert.ok(report.inventory.project.some((item) => item.path === "AndroidManifest.xml" && item.type === "android-binary-xml" && item.status === "metadata"));
  assert.ok(!issues.some((finding) => finding.file === "AndroidManifest.xml"));
  assert.ok(issues.some((finding) => finding.file === "setup.json" && finding.code === "invalid-json"));
  assert.ok(issues.some((finding) => finding.file === "bad.xml" && finding.code === "invalid-xml"));
  assert.ok(issues.some((finding) => finding.file === "style.css" && finding.evidence?.target === "/absent.png"));
  assert.ok(issues.some((finding) => finding.file === "module.js" && finding.evidence?.target === "./absent.js"));
  assert.ok(issues.some((finding) => finding.file === "source.js" && finding.level === "warning" && finding.code === "possible-secret"));
  assert.ok(issues.some((finding) => finding.file === "config.js" && finding.level === "error" && finding.code === "possible-secret"));
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.ok(report.exposure.some((item) => item.path === "restricted/AGENTS.md" && item.access === "blocked"));
  assert.ok(report.exposure.some((item) => item.path === "notes.md" && item.access === "unrestricted"));
});

test("a conditional Apache rule is reported as uncertain", async (t) => {
  const root = await fixture(t, {
    "index.html": html(),
    "AGENTS.md": "guidance",
    ".htaccess": "RewriteCond %{REMOTE_ADDR} ^10\\.\nRewriteRule ^AGENTS\\.md$ - [F]\n",
  });
  const report = scanProject(root);
  assert.equal(report.exposure[0].access, "unknown");
  assert.ok(report.findings.some((finding) => finding.code === "exposed-file"));
});

test("live crawl checks discovered pages, assets and redirects without submitting form actions", async (t) => {
  const external = await listen(t, { "/external": [200, "text/html", html("external")] });
  const site = await listen(t, {
    "/": [200, "text/html", html('<a href="/loop">loop</a><img src="/img"><a href="/away">off site</a>'
      + '<form action="/submit"></form><a href="/stale">stale</a><a href="/busy">busy</a>')],
    "/robots.txt": [200, "text/plain", "Sitemap: /sitemap.xml"],
    "/sitemap.xml": [200, "application/xml", "<urlset><url><loc>/ar</loc></url></urlset>"],
    "/ar": [200, "text/html", '<html lang="ar"><head><meta name="robots" content="noindex"></head></html>'],
    "/loop": [302, "text/plain", "", { Location: "/loop-2" }],
    "/loop-2": [301, "text/plain", "", { Location: "/loop" }],
    "/img": [404, "text/plain", "missing"],
    "/away": [302, "text/plain", "", { Location: external.url + "/external" }],
    "/stale": [410, "text/plain", "gone"],
    "/busy": [503, "text/plain", "unavailable"],
  });
  const report = await scanLive(site.url);
  assert.equal(report.pagesScanned, 2);
  assert.ok(report.findings.some((finding) => finding.file === "/loop" && finding.code === "live-redirect"));
  assert.ok(report.findings.some((finding) => finding.file === "/img" && finding.evidence.status === 404));
  assert.ok(report.findings.some((finding) => finding.file === "/away" && finding.evidence.reason === "outside allowed origins"));
  assert.ok(report.findings.some((finding) => finding.file === "/ar" && finding.code === "live-noindex"));
  assert.ok(report.findings.some((finding) => finding.file === "/ar" && finding.code === "live-rtl-dir"));
  assert.ok(report.findings.some((finding) => finding.file === "/busy" && finding.code === "live-unverified"));
  assert.ok(!site.calls.some((entry) => entry.path === "/submit" || entry.method !== "GET"));
  assert.equal(external.calls.length, 0);
});

test("comparison confirms matching public files, distinguishes access and fallback, and verifies manifests", async (t) => {
  const root = await fixture(t, {
    "index.html": html(), "AGENTS.md": "local instructions", "notes.md": "public notes", ".gitignore": "local\r\n",
    "closed.md": "locked", "missing.md": "gone", "soft.md": "soft", "different.md": "old",
    ".htaccess": '<FilesMatch "(?i)^AGENTS\\.md$">\nRequire all denied\n</FilesMatch>\n',
  });
  const version = digest("build");
  const fallback = html("app fallback");
  const routes = {
    "/": [200, "text/html", html()],
    "/AGENTS.md": [403, "text/plain", "denied"],
    "/notes.md": [200, "text/plain", "public notes"],
    "/.gitignore": [200, "text/plain", "local\n"],
    "/closed.md": [401, "text/plain", "sign in"],
    "/missing.md": [404, "text/plain", "gone"],
    "/.well-known/testro-missing-page-8ce41ea8": [200, "text/html", fallback],
    "/soft.md": [200, "text/html", fallback],
    "/different.md": [200, "text/plain", "different"],
    "/assets/ok.css": [200, "text/css", "a{}"],
    "/assets/bad.css": [200, "text/css", "b{}"],
    "/app-ui.json": [200, "application/json", JSON.stringify({ version, files: {
      "assets/ok.css": digest("a{}"), "assets/bad.css": { sha256: digest("invalid") },
    } })],
    "/invalid.json": [200, "application/json", JSON.stringify({ files: { "../outside": digest("bad") } })],
  };
  const site = await listen(t, routes);
  const report = await compareDeployment(root, site.url, { manifest: "/app-ui.json", manifestQuery: "ui" });
  const outcomes = Object.fromEntries(report.exposure.map((entry) => [entry.path, entry.access]));
  assert.deepEqual(outcomes, {
    ".gitignore": "public", "AGENTS.md": "restricted", "closed.md": "restricted", "different.md": "unverified",
    "missing.md": "unavailable", "notes.md": "public", "soft.md": "fallback",
  });
  assert.equal(report.manifest.expected, 2);
  assert.equal(report.manifest.matched, 1);
  assert.equal(report.manifest.results[1].matched, false);
  assert.ok(site.calls.some((entry) => entry.path === "/assets/ok.css" && entry.search === "?ui=" + version));
  assert.deepEqual(report.findings.filter((finding) => finding.code === "confirmed-exposure").map((finding) => finding.file), [".gitignore", "notes.md"]);
  assert.equal(report.exposure.find((entry) => entry.path === ".gitignore").evidence.matchedBy, "normalized-line-endings");
  const invalid = await verifyManifest(liveReader(site.url), "/invalid.json");
  assert.equal(invalid.findings[0].code, "manifest-unverified");
  assert.ok(!site.calls.some((entry) => entry.path === "/outside"));
  assert.equal(compareReports(report, report).new.length, 0);
});

test("live probes expose internal content and distinguish blocked, missing and fallback paths", async (t) => {
  const fallback = html("fallback");
  const site = await listen(t, {
    "/": [200, "text/html", html()],
    "/.gitignore": [200, "text/plain", "node_modules"],
    "/AGENTS.md": [403, "text/plain", "denied"],
    "/README.md": [200, "text/html", fallback],
    "/.well-known/testro-missing-page-8ce41ea8": [200, "text/html", fallback],
  });
  const report = await scanLive(site.url);
  const states = Object.fromEntries(report.internalFiles.map((item) => [item.path, item.access]));
  assert.equal(states["/.gitignore"], "public");
  assert.equal(states["/AGENTS.md"], "restricted");
  assert.equal(states["/README.md"], "fallback");
  assert.equal(states["/package.json"], "unavailable");
  assert.deepEqual(report.findings.filter((item) => item.code === "live-internal-file").map((item) => item.file), ["/.gitignore"]);
  const output = formatAudit(report);
  assert.ok(output.indexOf("PUBLIC FILES") < output.indexOf("RESTRICTED PATHS"));
  assert.ok(output.includes("UNAVAILABLE PATHS"));
  assert.ok(output.includes("HTTP 403 does not confirm that a file exists at this path."));
  assert.ok(output.includes("FALLBACK RESPONSES"));
  assert.equal(output.split("/.gitignore").length - 1, 1);
  assert.ok(output.includes("SCAN COVERAGE"));
});

test("live defaults omit project scripts and configuration adds custom paths once", async (t) => {
  const site = await listen(t, {
    "/": [200, "text/html", html()],
    "/tools/build.py": [200, "text/plain", "print('build')"],
  });
  const defaults = await scanLive(site.url);
  assert.equal(defaults.internalFiles.length, 11);
  assert.ok(!site.calls.some((call) => call.path.includes("app_ui") || call.path.includes("app_video") || call.path.includes("publish-app-ui")));
  const configured = await scanLive(site.url, { config: { internalPaths: ["/tools/build.py", "/tools/build.py"] } });
  assert.equal(configured.internalFiles.filter((item) => item.path === "/tools/build.py").length, 1);
  assert.equal(configured.internalFiles.find((item) => item.path === "/tools/build.py").access, "public");
  await assert.rejects(scanLive(site.url, { config: { internalPaths: ["//example.com/private"] } }), /internalPaths/);
});

test("live discovers custom internal paths from HTML, JavaScript, JSON, CSS and robots", async (t) => {
  const site = await listen(t, {
    "/": [200, "text/html", html('<script src="/app.js"></script><link rel="stylesheet" href="/style.css"><a href="/private/notes.md">notes</a>')],
    "/app.js": [200, "application/javascript", 'fetch("/data.json"); const config = "/tools/custom.py";'],
    "/data.json": [200, "application/json", '{"backup":"/database.backup"}'],
    "/style.css": [200, "text/css", "/*# sourceMappingURL=/style.css.map */"],
    "/robots.txt": [200, "text/plain", "Disallow: /private/server.log"],
    "/tools/custom.py": [200, "text/plain", "print(1)"],
    "/private/notes.md": [403, "text/plain", "denied"],
    "/database.backup": [200, "application/octet-stream", "backup"],
    "/style.css.map": [404, "text/plain", "missing"],
    "/private/server.log": [403, "text/plain", "denied"],
  });
  const report = await scanLive(site.url);
  const entry = (file) => report.internalFiles.find((item) => item.path === file);
  assert.equal(entry("/tools/custom.py").access, "public");
  assert.equal(entry("/database.backup").access, "public");
  assert.equal(entry("/style.css.map").access, "unavailable");
  assert.equal(entry("/private/server.log").access, "restricted");
  assert.equal(entry("/private/notes.md").access, "restricted");
  assert.ok(entry("/tools/custom.py").discovery.source.endsWith("/app.js"));
  assert.ok(!report.findings.some((finding) => finding.file === "/private/notes.md"));
});

test("live text report previews warnings and suggests raising limits only when the crawl skips pages", async (t) => {
  const site = await listen(t, {
    "/": [200, "text/html", html('<a href="/more">more</a>'), { "X-Robots-Tag": "noindex" }],
    "/more": [200, "text/html", html("more")],
  });
  const limited = await scanLive(site.url, { maxPages: 1 });
  assert.equal(limited.coverage.pageLimitSkipped, 1);
  const text = formatAudit(limited);
  const lines = text.split("\n");
  assert.match(lines[1], /1 warning\(s\)/);
  assert.equal(lines[2], "Warning summary:");
  assert.match(lines[3], /^  \/ \[live-noindex\] /);
  assert.match(text, /Crawl-limit skipped 1/);
  assert.match(text, /Crawl tip:[^\n]+\n  npx --yes github:Charismax99\/Testro live https:\/\/example\.com\/ --max-pages 100 --max-requests 400/);
  assert.match(text, /\nWARNINGS\n\/ \[live-noindex; HTTP 200\] /);

  const complete = await scanLive(site.url);
  assert.equal(complete.coverage.maxPages, 40);
  assert.equal(complete.coverage.maxRequests, 200);
  assert.equal(complete.coverage.pageLimitSkipped, 0);
  assert.doesNotMatch(formatAudit(complete), /Crawl tip:/);
});

test("request and response limits are visible in the result", async (t) => {
  const site = await listen(t, { "/": [200, "text/html", html("x".repeat(1024))] });
  const report = await scanLive(site.url, { maxRequests: 2, maxBytes: 256 });
  assert.equal(report.coverage.requests, 2);
  assert.ok(report.coverage.skipped >= 1);
  assert.ok(report.findings.some((finding) => /limit/.test(finding.evidence.reason)));
});
