# Testro

**Check static sites before and after deployment.**

Scan a local folder for files that could be exposed, broken links, and SEO
issues. Check a live site for broken pages and assets, or compare it with your
local build to verify file access and deployment hashes.

Testro started on bilingual Arabic/English sites on shared hosting. It includes
checks for Arabic RTL, reciprocal `hreflang`, canonical URLs, and configurable
blocked domains and terms.

## ✅ Check your own project

Use Node.js 18 or newer with npm, and Git. Open a terminal in the folder you
want to check. `npx` runs Testro from the npm cache.

> [!TIP]
> On Windows PowerShell, use `npx.cmd` in place of `npx`.

| What you publish | Which scan to use |
| --- | --- |
| A build folder such as `dist` or `public` | Full folder scan |
| The Git repository root directly, for example on Hostinger | Git-tracked files only |

---

### 📂 Full folder scan

Run this inside the publish folder. From the project root, replace `.`
with `./dist` or the build folder you actually deploy.

**Show the report in your terminal**

```bash
npx --yes github:Charismax99/Testro .
```

<details>
<summary><b>💾 Save the full folder scan to a file</b></summary>

**PowerShell**

```powershell
npx.cmd --yes github:Charismax99/Testro . | Out-File -Encoding utf8 testro-report.txt
```

**macOS or Linux**

```bash
npx --yes github:Charismax99/Testro . > testro-report.txt
```

</details>

---

### 🌿 Git-tracked files only

Run this inside the repository. `--git-tracked` scans files Git tracks
in the chosen folder, so untracked drafts and local build artifacts stay out.

**Show the report in your terminal**

```bash
npx --yes github:Charismax99/Testro . --git-tracked
```

<details>
<summary><b>💾 Save the Git-tracked scan to a file</b></summary>

**PowerShell**

```powershell
npx.cmd --yes github:Charismax99/Testro . --git-tracked | Out-File -Encoding utf8 testro-report.txt
```

**macOS or Linux**

```bash
npx --yes github:Charismax99/Testro . --git-tracked > testro-report.txt
```

</details>

Both commands show `Testro publish check`. If it says `1 page(s) checked`,
that count is for HTML pages. Warnings list findings that need review.

For a JSON report, add `--json` before the pipe or redirect and use a `.json`
filename.

---

### 🌐 Check the live site after deployment

### Check public pages and assets

Run this from any folder. Replace the example URL with your published site.
The report starts with `Testro live check`.

Live mode also requests 11 common internal paths at the site's root, including
Git configuration, environment files, package metadata, and common GitHub workflows.
The report lists every probe and its HTTP status, including restricted,
missing, fallback, and unverified responses. A successful download with a
supported content type is flagged for review. This fixed list covers common
names, so custom filenames and other directories can require additional
checks. Use `--path /custom-file` to inspect another URL's response, or
`compare` to identify internal paths from a local project and compare their
contents with the server response. Requests share the scan's request, timeout,
and response-size limits.

Live discovery also follows same-site references in HTML and quoted paths in
JavaScript, CSS and JSON responses, plus source-map directives and file paths
listed in robots.txt. Internal paths discovered this way appear in their
access group with the URL that referenced them. Text discovery is limited to
responses up to 2 MiB and shares the overall request and byte budgets.
Runtime-generated paths and files without public references can remain
undiscovered. Use `compare` with a local checkout to cover internal paths
identified from the project files. If you already know a path you want live
mode to check, add it to `internalPaths` in the project's configuration.

```bash
npx --yes github:Charismax99/Testro live https://example.com/
```

For larger sites, raise the crawl limits to 100 pages and 400 HTTP requests:

```bash
npx --yes github:Charismax99/Testro live https://example.com/ --max-pages 100 --max-requests 400
```

### Check external links on approved sites

External page checks are off by default. Replace both URLs with sites you
have permission to check. Repeat `--allow-origin` for each additional origin.

```bash
npx --yes github:Charismax99/Testro live https://example.com/ --external --allow-origin https://docs.example.com
```

Testro checks each linked URL once per run, ignoring fragments such as
`#intro`. It follows redirects only within the allowed origins and stops
at the external response without crawling that site. External requests
share the HTTP request budget. A missing link produces a warning with
the referring pages under `Linked from` (`sources` in JSON). Reports omit
query strings and fragments.

---

<details>
<summary><b>Try automatic discovery locally in PowerShell</b></summary>

1. Paste the whole block into PowerShell and leave that window open.

   ```powershell
   @'
   const http = require("node:http");

   http.createServer((req, res) => {
     if (req.url === "/") {
       res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
       res.end('<html lang="en"><a href="/internal/demo-notes.md">Demo notes</a></html>');
     } else if (req.url === "/internal/demo-notes.md") {
       res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
       res.end("Demo notes for Testro.");
     } else {
       res.writeHead(404);
       res.end();
     }
   }).listen(8765, "127.0.0.1", () => {
     console.log("Demo running at http://127.0.0.1:8765/");
   });
   '@ | node
   ```

2. Open another PowerShell window and run the scan.

   ```powershell
   npx.cmd --yes github:Charismax99/Testro live http://127.0.0.1:8765/
   ```

3. Look for the file under `PUBLIC FILES`.

   ```text
   PUBLIC FILES — 1

     HTTP 200  /internal/demo-notes.md
       Discovered in http://127.0.0.1:8765/
   ```

   `Discovered in` shows the page that linked to the file. `HTTP 200` is
   the status returned when Testro requested the file.

4. Press **Ctrl+C** in the first window to stop the demo server.

</details>

### Verify whether internal files are reachable

If your host deploys directly from Git, run this from the repository root.
The report starts with `Testro compare check`. It shows the HTTP status
for detected internal files. A `403` means the server denied that request.

```bash
npx --yes github:Charismax99/Testro compare . https://example.com/ --git-tracked
```

<details>
<summary><b>Compare a build folder or verify file hashes</b></summary>

For a separate build folder, use `--publish dist`. Include `--git-tracked`
only when Git tracks the built files.

```bash
npx --yes github:Charismax99/Testro compare . https://example.com/ --publish dist
```

To verify SHA-256 hashes, add your site's manifest path. This example uses
a Git-tracked publish folder.

```bash
npx --yes github:Charismax99/Testro compare . https://example.com/ --git-tracked --manifest /app-ui.json
```

If asset requests include the manifest version as a query parameter, add
`--manifest-query ui` or replace `ui` with the parameter your app uses.

</details>

---

## Inventory source and build files

Run this from the project root. `--publish` identifies the built folder, and
the report starts with `Testro project check`.

```bash
npx --yes github:Charismax99/Testro project . --publish dist
```

---

## Project and live audit details

- The project inventory distinguishes analyzed, metadata-only, excluded, and
  unreadable items. Excluded directories are recorded once. Symlinks and
  junctions are recorded without reading their targets. Use `--hash-assets` to
  hash supported asset files within the local size limit.
- Local analysis checks references in HTML, CSS, and common JavaScript import
  forms. It validates JSON and basic text XML structure, and redacts values
  when it reports potential secrets. Build-time references requiring arbitrary
  code execution and unsupported formats are outside this analysis.
- Live mode starts at the supplied URL, checks robots and sitemap discovery,
  and follows in-scope page and asset references. It uses bounded GET requests
  and records skipped and unverified URLs. It never submits form actions.
  Live checks operate on the HTML and HTTP responses returned by the server.
  Browser rendering and authenticated sessions are outside these modes.
- Redirects stay within the starting origin or explicitly configured
  `--allow-origin` values. `--external` permits checking linked pages on those
  additional origins without crawling them. Use `--max-pages`, `--max-requests`,
  `--max-bytes`, `--total-bytes`, and `--timeout` to cap a run.
- Comparison reports when the returned content matches a local internal file
  by SHA-256, or by UTF-8 text equality after normalizing line endings.
  Access restrictions, missing files, fallback pages, and inconclusive
  responses have distinct outcomes. Run comparisons against deployments you
  are authorized to audit.
- Local access checks read selected `.htaccess` files in the publish folder
  and its subdirectories. Supported patterns include `<Files>` and
  `<FilesMatch>` with a deny directive, `RedirectMatch 403`, and simple enabled
  `RewriteRule ... [F]` rules. Conditional rules or unsupported overrides can
  be reported as uncertain.
- The optional manifest format is `{"files":{"assets/main.css":"<64 hex SHA-256 digits>"}}`.
  Each entry can also be an object with `sha256`. Include a SHA-256 `version`
  and use `--manifest-query ui` when versioned requests require `?ui=<version>`.
  Manifest comparisons always use the exact response bytes.
- `--baseline previous.json` reports new, existing, and resolved findings.
  `--json` includes evidence and inventories for automated processing.
  Exit codes remain `0` for a pass, `1` when findings hit `--fail-on`, and `2`
  for invocation or configuration errors.

Use the action's `mode: project` before publishing. Run `mode: compare` in a
job that depends on your deployment job, with `url` and an optional `manifest`.
Pin your approved Testro version in CI. Existing action inputs retain their
publish-mode behavior.

### 👀 Local publish report example

```text
Testro publish check
====================

Result: 1 error(s), 1 warning(s) in 1 page(s).
Errors must be fixed before publishing. Warnings should be reviewed.

ERRORS (1)
--------

index.html
  [broken-internal-link] Internal link has no matching file: /missing.html
  Fix: Fix the link target, or add the missing page.

WARNINGS (1)
----------

AGENTS.md
  [exposed-file] This Markdown file may be publicly reachable if the folder is deployed as-is.
  Fix: Remove it from the publish folder, or block it on the server.

Summary: 1 error(s), 1 warning(s), 1 page(s) checked.
```

---

## Configure it

For live checks, Testro reads `testro.config.json` from the current folder,
or the file supplied with `--config`. Add project-specific internal paths:

```json
{
  "internalPaths": ["/tools/build.py", "/.github/workflows/release.yml"]
}
```

```bash
npx --yes github:Charismax99/Testro live https://example.com/ --config testro.config.json
```

These paths extend the common list and appear in the same access groups.
Use site-root paths beginning with a single slash. Up to 200 custom paths
are accepted, with duplicate paths checked once.

Put `testro.config.json` in the publish folder, or pass `--config`:

```json
{
  "siteUrl": "https://example.com",
  "requireCanonical": true,
  "requireSitemap": true,
  "blockedDomains": ["competitor.example"],
  "blockedTerms": ["Competitor Name"],
  "ignore": ["old-landing-page"]
}
```

- `siteUrl`: the one true public origin. Canonical, sitemap, robots, and
  feed URLs on any other host are reported.
- `blockedDomains`: outbound links to these domains (and their subdomains)
  are errors. Built for client content that must never send a visitor to a
  competitor.
- `blockedTerms`: names that must not appear in page text or titles.
- `ignore`: folder names or relative paths to skip.

You can also pass `--site-url` and repeat `--block domain` on the command
line. `--json` prints a machine-readable report, and `--fail-on warning`
makes warnings fail the run too. Exit code is `1` when the check fails and
`2` for usage or config errors, so it drops into CI as a publish gate.

---

## GitHub Action

Testro uses the Node.js version on the runner’s PATH and requires Node.js 18
or newer. Set up Node before your build and before the Testro step. If your
workflow already sets up a compatible version, keep using it. To set up Node
22, add this step:

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: "22"
```

Add Testro after your build step to check the generated files:

```yaml
- uses: Charismax99/Testro@v0.4.0
  with:
    path: dist
    fail-on: warning
```

For a post-deploy comparison, run the action after the new site is live:

```yaml
- uses: Charismax99/Testro@v0.4.0
  with:
    mode: compare
    path: .
    publish: dist
    url: https://example.com/
```

---

## What it checks

- Exposed files in the publish folder: `.env` files, keys and certificates,
  files with sensitive names, database dumps and backups (errors); Markdown
  files, source maps, and logs (warnings).
- A local `.git` directory produces an informational notice when supported
  `.htaccess` rules clearly deny the directory and a warning otherwise.
  A direct HTTP 403 in a live check means the requested path was blocked.
  It cannot establish whether the file exists or whether other paths are
  protected. Testro treats a public response matching Git HEAD metadata
  as an error. Always exclude `.git` from the publish output.
- Blocked outbound domains and blocked terms.
- Broken internal links, resolving extensionless URLs and directory
  `index.html` files.
- `lang` and `dir` agreement, including Arabic, Persian, Hebrew, and Urdu
  pages that are missing `dir="rtl"`.
- Canonical links: missing (when required), relative, on the wrong host,
  or duplicated across pages.
- `hreflang` alternates: targets that do not exist, a missing self
  reference, and alternates that do not link back.
- Sitemap entries on the wrong host or pointing at missing pages, the
  sitemap line in `robots.txt`, and feed URLs on the wrong host.
- `http://` links and assets on an `https://` site.

---

## Run from a checkout

From a local Testro checkout, run the included example or point the CLI at a
publish folder:

```bash
npm run check:example
node bin/testro.js /path/to/publish-folder
```

---

## Use it as a library

```js
import { scanSite } from "testro";

const report = scanSite("dist", {
  config: { siteUrl: "https://example.com", blockedDomains: ["competitor.example"] },
});
console.log(report.errors, report.warnings, report.findings);
```

---

## License

MIT
