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
> Open a terminal in your publish folder. Choose the full folder scan or the
> Git-tracked scan below. Both reports start with `Testro publish check`.

### 📂 Full folder scan

Use this to check the contents of your publish folder before uploading it.
The dot means the current folder. Replace it with `./dist` or another build
folder when that's what you deploy.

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

### 🌿 Git-tracked files only

Use this when Hostinger or another provider deploys the repository root from Git.
`--git-tracked` limits the scan to tracked files and skips local drafts and
temporary files that Git hasn't picked up.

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

Errors come first, followed by warnings. To save machine-readable output with
either command, add `--json` before the pipe or redirect and use a `.json`
filename.

## 🌐 Check the live site after deployment

Replace the example URL with your site's address. The report starts with
`Testro live check`.

```bash
npx --yes github:Charismax99/Testro live https://example.com/
```

To check whether your local files are reachable on the live site, run this from
the repository root. The report starts with `Testro compare check` and lists
HTTP statuses for internal files. A `403` means the server denied that request.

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

## Inventory your source and build folders

Run this from the project root. `--publish` identifies the built folder, and
the report starts with `Testro project check`.

```bash
npx --yes github:Charismax99/Testro project . --publish dist
```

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
