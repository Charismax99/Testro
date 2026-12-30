# Changelog

## 0.4.4

- Report a local .git directory as information when supported .htaccess
  rules clearly block it. Keep a warning for missing or partial protection.
- Show direct access denials in comparison reports without claiming that
  the entire directory is protected or that the requested file exists.
- Treat public Git HEAD metadata as an error. A generic HTTP 200 response
  alone does not confirm exposure. Keep .git out of the publish output.

## 0.4.3

- Show each page that links to a broken external URL under Linked from
  in text reports and in the `sources` field in JSON. Repeated links to
  the same URL, including different fragments, share one check.
- Keep opt-in external checks separate from the site page limit. They
  use the shared HTTP request budget and stop at the external response.
- Document how to use `--external` with `--allow-origin` in the README.
  External page checks remain off by default.

## 0.4.2

- Show a warning summary immediately below the result in live text reports.
- Show a copy-ready command for higher crawl limits when the scan skips pages
  or queued items. The default limits remain 40 pages and 200 HTTP requests.

## 0.4.0

- Add `project`, `live`, and `compare` modes for local inventories,
  public HTTP checks, and comparisons against a deployed site.
- Discover internal paths from published references and show where each
  path was found. Use `internalPaths` to include known project-specific paths.
- Group live results by access status and show scan coverage. Compare
  published asset hashes against an optional SHA-256 manifest.
- Add GitHub Action inputs for the new modes and a PowerShell demo for
  trying automatic discovery locally.

## 0.3.0

- Clearer report: result first, errors grouped before warnings, and a
  short Fix line under every finding. Born from a real MinSo run where
  the old flat list was hard to read.
- README usage instructions rewritten as numbered steps with a sample
  report.
- Files already blocked in the root `.htaccess` (Files/FilesMatch deny,
  RedirectMatch 403, RewriteRule [F]) are no longer reported as exposed.
  Born from a real MinSo run: AGENTS.md was blocked on the server and
  returned 403 live, but the report still warned about it.
- `.gitignore`, `.github/` files and `tools/` build/test scripts are now
  reported as exposed too. Born from a real SysEra check that found five
  internal files still reachable.

## 0.2.0

- Renamed to Testro before the first public release. The old working name
  was nashr-check; `nashr.config.json` is still read as a fallback.

- New `--git-tracked` mode (also `gitTracked` in config, and a
  `git-tracked` GitHub Action input). When the repository root is also the
  publish folder, only files Git tracks are checked, so untracked local
  previews and screenshots that will never be pushed stop drowning the
  report. Born from a real run where every error came from local preview
  pages that were not tracked and not online.

## 0.1.1

Fixes from the first real run, on a bilingual site whose repository root is
also its publish folder:

- An hreflang self reference written as `/ar` now counts, not only `/ar/`
- Template placeholders such as `{{blogPath}}` are no longer reported as
  broken links or relative canonicals

## 0.1.0

First public version.

- Exposed file checks for publish folders (`.env`, keys, backups, Markdown, source maps, logs)
- Blocked outbound domains and blocked terms, for client content that must not link to or name competitors
- Broken internal link checks with extensionless and directory index resolution
- `lang` / `dir` checks for Arabic and other RTL pages
- Canonical host, duplicate canonical, and relative canonical checks
- hreflang checks: missing targets, missing self reference, and one-way alternates
- Sitemap, robots.txt, and feed host checks
- Text and JSON reports, plus a composite GitHub Action
