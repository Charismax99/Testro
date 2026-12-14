# Testro

Catch exposed files, broken links, and Arabic/English mistakes before
you publish a static site.

Testro was born from maintaining
bilingual Arabic/English static sites on shared hosting, where the publish
folder is often the web root itself. That setup makes a few mistakes easy
and expensive:

- a Markdown note, backup, or config file sitting in the web root, readable
  by anyone who guesses the URL
- an article that links to, or even names, a competitor
- Arabic pages missing `dir="rtl"`, or English pages that kept it
- `hreflang` alternates that point one way only, so search engines ignore them
- canonical, sitemap, robots, and feed URLs that disagree about `www`
- internal links to pages that were renamed or never built

Visual checks do not catch most of these. Both language versions can look
perfect while the alternates between them are broken.

The original command checks a built folder locally. Project, live, and
comparison modes use the same install and run without additional dependencies.

## Project and live audits

```bash
# Inventory a repository and examine the files that will be deployed.
testro project . --publish dist --json

# Check public pages and resources using read-only HTTP requests.
testro live https://example.com --path /products.json --max-requests 100

# Compare what's on the server with a Git-tracked publish folder.
testro compare . https://example.com --git-tracked --manifest /app-ui.json --json
```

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

## Run it

Node 18 or newer.

```bash
npx --yes github:Charismax99/Testro path/to/your/publish-folder
```

Or clone it and run it directly:

```bash
git clone https://github.com/Charismax99/Testro.git
cd Testro
node bin/testro.js path/to/your/publish-folder
```

Point it at the folder you actually deploy (`dist`, `public`,
`public_html`, the generated blog output), not at your source files.

If your repository root is itself the publish folder, add `--git-tracked`.
Only files Git tracks are checked, so untracked local previews and
screenshots that will never be pushed do not drown the report.

Try the included example:

```bash
npm run check:example
```

## ✅ Check your own project

> [!TIP]
> One command is enough. Open a terminal inside the folder you are
> about to publish, then run:

```bash
npx --yes github:Charismax99/Testro .
```

- The dot means **"the folder I am in now"**.
- Publish folder has another name? Use it instead, like `./dist`.
- Folder does not exist? Testro says `Publish folder not found`.
- `npx` runs Testro from a temporary cache. **Nothing is added to your
  project**, and the report prints in the terminal.

> [!IMPORTANT]
> **Errors** come first and must be fixed before publishing.
> **Warnings** come after and should be reviewed.
> Every finding names the file, explains the problem, and gives a
> short **Fix** line.

<details>
<summary><b>💾 Save the report to a file (full folder scan)</b></summary>

Same full scan as the main command above: **everything** in the folder
is checked, including local junk like `.tmp`. Use it when the folder
contains only what will be published.

PowerShell:

```powershell
npx --yes github:Charismax99/Testro . | Out-File -Encoding utf8 testro-report.txt
```

macOS or Linux:

```bash
npx --yes github:Charismax99/Testro . > testro-report.txt
```

That creates `testro-report.txt` in the folder you ran the command from.

</details>

<details>
<summary><b>🌿 Only check files that will really be published</b></summary>

Use this when the repository root is also the publish folder.
`--git-tracked` checks **only files Git tracks**, so local junk that
never gets committed, like `.tmp` build folders and preview pages,
stays out of the report. The full scan above would report all of that
junk as errors.

```bash
npx --yes github:Charismax99/Testro . --git-tracked
```

Save that report to a file on PowerShell:

```powershell
npx --yes github:Charismax99/Testro . --git-tracked | Out-File -Encoding utf8 testro-report.txt
```

</details>

<details>
<summary><b>🛡️ Files your server already blocks</b></summary>

Testro reads selected `.htaccess` files in the publish folder and its
subdirectories for common Apache deny shapes
(`<Files>` / `<FilesMatch>` with `Require all denied` or `Deny from all`,
`RedirectMatch 403`, and simple enabled `RewriteRule ... [F]` rules).
Local checks explain potential exposure, while `compare` verifies the response
from the actual host. Rules with conditions or unsupported overrides can be
reported as uncertain.

</details>

### 👀 What the report looks like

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

## Configure it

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

## GitHub Action

```yaml
- uses: actions/checkout@v4
- uses: Charismax99/Testro@v0.2.0
  with:
    path: dist
    fail-on: warning
```

## What it checks

- Exposed files in the publish folder: `.env` files, keys and certificates,
  files with sensitive names, database dumps and backups (errors); Markdown
  files, source maps, and logs (warnings). A `.git` folder inside the
  publish folder is flagged too.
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

## Use it as a library

```js
import { scanSite } from "testro";

const report = scanSite("dist", {
  config: { siteUrl: "https://example.com", blockedDomains: ["competitor.example"] },
});
console.log(report.errors, report.warnings, report.findings);
```

## License

MIT
