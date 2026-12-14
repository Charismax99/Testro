import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const DEFAULT_IGNORE = new Set(["node_modules", ".next", ".turbo", "coverage"]);

const EXPOSED_PATH_RULES = [
  { test: (rel) => rel === ".gitignore" || rel === ".gitattributes", level: "warning", label: "Git config file" },
  { test: (rel) => rel.startsWith(".github/"), level: "warning", label: "GitHub config file" },
  { test: (rel) => /^tools\/.*\.(mjs|cjs|js|sh|py)$/i.test(rel), level: "warning", label: "build or test script" },
];

const EXPOSED_RULES = [
  { test: (name) => name === ".env" || name.startsWith(".env."), level: "error", label: "environment file" },
  { test: (name) => /\.(pem|key|p12|pfx)$/i.test(name), level: "error", label: "key or certificate file" },
  { test: (name) => /credential|secret/i.test(name), level: "error", label: "file with a sensitive name" },
  { test: (name) => /\.(sql|bak|backup|dump)$/i.test(name), level: "error", label: "database or backup file" },
  { test: (name) => /\.md$/i.test(name), level: "warning", label: "Markdown file" },
  { test: (name) => /\.map$/i.test(name), level: "warning", label: "source map" },
  { test: (name) => /\.log$/i.test(name), level: "warning", label: "log file" },
];

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function decodeEntities(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function parseAttrs(tag) {
  const attrs = {};
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/g;
  for (const match of tag.matchAll(pattern)) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

function tags(html, name) {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((match) => parseAttrs(match[0]));
}

function visibleText(html) {
  return decodeEntities(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  );
}

function walk(root, config, findings) {
  const files = [];
  const ignored = new Set([...DEFAULT_IGNORE, ...(config.ignore ?? [])]);

  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = toPosix(path.relative(root, full));

      if (entry.isDirectory()) {
        if (entry.name === ".git") {
          findings.push({
            level: "warning",
            code: "exposed-git",
            file: rel,
            message: "A .git folder is inside the publish folder. Do not deploy this folder as-is.",
          });
          continue;
        }
        if (!ignored.has(entry.name) && !ignored.has(rel)) visit(full);
      } else if (entry.isFile() && !ignored.has(rel)) {
        files.push({ full, rel });
      }
    }
  }

  visit(root);
  return files;
}

function trackedFiles(root, config) {
  let output;
  try {
    output = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8" });
  } catch {
    throw new Error("git-tracked mode needs a Git repository and git on the PATH.");
  }
  const ignored = new Set([...DEFAULT_IGNORE, ...(config.ignore ?? [])]);
  return output.split("\0").filter(Boolean)
    .filter((rel) => !rel.split("/").some((part) => ignored.has(part)) && !ignored.has(rel))
    .map((rel) => ({ full: path.join(root, rel), rel }))
    .filter((file) => existsSync(file.full) && statSync(file.full).isFile());
}


// A file the server already blocks is not exposed. Read the root
// .htaccess for the common Apache deny shapes and skip those files:
//   <Files "AGENTS.md"> Require all denied </Files>
//   <FilesMatch "\.(md|log)$"> Deny from all </FilesMatch>
//   RedirectMatch 403 \.md$
//   RewriteRule \.md$ - [F]
function serverBlocked(root, files) {
  // Read the root .htaccess from disk even in git-tracked mode, where it
  // may be untracked and therefore missing from the file list.
  const htaccessPath = path.join(root, ".htaccess");
  if (!existsSync(htaccessPath)) return () => false;
  const text = readFileSync(htaccessPath, "utf8");
  const patterns = [];
  const addPattern = (raw) => {
    try { patterns.push(new RegExp(raw, "i")); } catch { /* skip bad regex */ }
  };
  for (const match of text.matchAll(/<Files(?:Match)?\s+"?([^"\s>]+)"?[^>]*>([\s\S]*?)<\/Files(?:Match)?>/gi)) {
    if (/Require\s+all\s+denied|Deny\s+from\s+all/i.test(match[2])) addPattern(match[1]);
  }
  for (const match of text.matchAll(/^\s*RedirectMatch\s+403\s+(\S+)/gim)) addPattern(match[1]);
  for (const match of text.matchAll(/^\s*Redirect\s+403\s+\/(\S+)/gim)) addPattern("^" + match[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
  for (const match of text.matchAll(/^\s*RewriteRule\s+(\S+)\s+\S+\s+\[[^\]]*F[^\]]*\]/gim)) addPattern(match[1]);
  if (patterns.length === 0) return () => false;
  return (rel) => patterns.some((pattern) => pattern.test(rel) || pattern.test(path.basename(rel)));
}

function pageUrlPath(rel) {
  if (rel === "index.html") return "/";
  if (rel.endsWith("/index.html")) return `/${rel.slice(0, -"index.html".length)}`;
  return `/${rel}`;
}

function resolveLocalFile(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const clean = decoded.replace(/^\/+/, "");
  const candidates = clean === ""
    ? ["index.html"]
    : clean.endsWith("/")
      ? [`${clean}index.html`]
      : [clean, `${clean}.html`, `${clean}/index.html`];

  for (const candidate of candidates) {
    const full = path.join(root, candidate);
    // Refuse paths that escape the publish folder, for example /../secret.txt
    if (!full.startsWith(root + path.sep) && full !== root) continue;
    if (existsSync(full) && statSync(full).isFile()) return toPosix(candidate);
  }
  return null;
}

function parseUrl(value, base) {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

function isTemplateValue(value) {
  // Template placeholders such as {{blogPath}} or ${url} are filled in at
  // build time. They are not links yet, so there is nothing to check.
  return typeof value === "string" && (value.includes("{{") || value.includes("${"));
}

function isSkippableLink(href) {
  return !href || href.startsWith("#") || isTemplateValue(href)
    || /^(mailto:|tel:|sms:|javascript:|data:|blob:)/i.test(href);
}

function normalizePagePath(pathname) {
  const clean = pathname.endsWith("/index.html")
    ? pathname.slice(0, -"index.html".length)
    : pathname;
  // /ar and /ar/ are the same page. Only add the slash to directory-like
  // paths, never to file names such as /feed.xml
  const last = clean.split("/").pop();
  return clean.endsWith("/") || last.includes(".") ? clean : `${clean}/`;
}

function hostMatches(hostname, blocked) {
  const host = hostname.toLowerCase();
  const rule = blocked.toLowerCase().replace(/^www\./, "");
  return host === rule || host.endsWith(`.${rule}`);
}

export function loadConfig(root, configPath) {
  const candidates = configPath
    ? [path.resolve(configPath)]
    : [path.join(root, "testro.config.json"), path.join(root, "nashr.config.json")];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      if (configPath) throw new Error(`Config file not found: ${configPath}`);
      continue;
    }
    try {
      return JSON.parse(readFileSync(candidate, "utf8"));
    } catch (error) {
      throw new Error(`Could not read ${candidate}: ${error.message}`);
    }
  }
  return {};
}

export function scanSite(inputDir, options = {}) {
  const root = path.resolve(inputDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Publish folder not found: ${inputDir}`);
  }

  const config = { ...loadConfig(root, options.configPath), ...options.config };
  const findings = [];
  // When the repository root is also the publish folder, untracked local
  // files (previews, screenshots, scratch work) never get pushed, so they
  // should not be reported as if they were about to go live.
  const files = config.gitTracked ? trackedFiles(root, config) : walk(root, config, findings);
  const siteUrl = config.siteUrl ? parseUrl(config.siteUrl) : null;
  if (config.siteUrl && !siteUrl) throw new Error(`Invalid siteUrl in config: ${config.siteUrl}`);

  const blockedDomains = config.blockedDomains ?? [];
  const blockedTerms = config.blockedTerms ?? [];
  const pages = new Map();
  const canonicalOwners = new Map();

  const add = (level, code, file, message) => findings.push({ level, code, file, message });

  const isBlocked = serverBlocked(root, files);
  for (const file of files) {
    if (isBlocked(file.rel)) continue;
    const name = path.basename(file.rel);
    for (const rule of EXPOSED_PATH_RULES) {
      if (rule.test(file.rel)) {
        add(rule.level, "exposed-file", file.rel,
          `This ${rule.label} will be publicly reachable if the folder is deployed as-is.`);
        break;
      }
    }
    for (const rule of EXPOSED_RULES) {
      if (rule.test(name)) {
        add(rule.level, "exposed-file", file.rel,
          `This ${rule.label} will be publicly reachable if the folder is deployed as-is.`);
        break;
      }
    }
  }

  for (const file of files.filter((item) => /\.html?$/i.test(item.rel))) {
    const html = readFileSync(file.full, "utf8");
    const base = `https://publish-check.invalid${pageUrlPath(file.rel)}`;
    const htmlAttrs = tags(html, "html")[0] ?? {};
    const links = tags(html, "link");
    const anchors = tags(html, "a");
    const assets = [...tags(html, "img"), ...tags(html, "script"), ...tags(html, "source")];

    const lang = (htmlAttrs.lang ?? "").toLowerCase();
    const dir = (htmlAttrs.dir ?? "").toLowerCase();
    if (!lang) {
      add("warning", "missing-lang", file.rel, "The <html> tag has no lang attribute.");
    } else if (/^(ar|fa|he|ur)(-|$)/.test(lang) && dir !== "rtl") {
      add("error", "rtl-dir", file.rel, `Page language is "${lang}" but dir is not "rtl".`);
    } else if (lang.startsWith("en") && dir === "rtl") {
      add("warning", "rtl-dir", file.rel, 'Page language is English but dir is "rtl".');
    }

    const rawCanonical = links.find((link) => (link.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"))?.href;
    const canonical = isTemplateValue(rawCanonical) ? null : rawCanonical;
    if (!canonical) {
      if (config.requireCanonical) add("warning", "missing-canonical", file.rel, "Page has no canonical link.");
    } else {
      const canonicalUrl = parseUrl(canonical, base);
      if (!/^https?:\/\//i.test(canonical)) {
        add("warning", "relative-canonical", file.rel, `Canonical should be an absolute URL: ${canonical}`);
      } else if (siteUrl && canonicalUrl && canonicalUrl.origin !== siteUrl.origin) {
        add("error", "canonical-host", file.rel,
          `Canonical host ${canonicalUrl.host} does not match siteUrl host ${siteUrl.host}.`);
      }
      if (canonicalUrl) {
        const key = canonicalUrl.href;
        if (canonicalOwners.has(key)) {
          add("warning", "duplicate-canonical", file.rel,
            `Canonical is also used by ${canonicalOwners.get(key)}: ${key}`);
        } else {
          canonicalOwners.set(key, file.rel);
        }
      }
    }

    const alternates = links
      .filter((link) => (link.rel ?? "").toLowerCase().split(/\s+/).includes("alternate") && link.hreflang && link.href && !isTemplateValue(link.href))
      .map((link) => ({ hreflang: link.hreflang.toLowerCase(), href: link.href, url: parseUrl(link.href, base) }));

    pages.set(file.rel, { alternates });

    if (alternates.length > 0) {
      const selfPath = pageUrlPath(file.rel);
      const hasSelf = alternates.some((alt) => {
        if (!alt.url) return false;
        return normalizePagePath(alt.url.pathname) === normalizePagePath(selfPath);
      });
      if (!hasSelf) {
        add("warning", "hreflang-self", file.rel, "hreflang alternates do not include this page itself.");
      }
    }

    for (const anchor of anchors) {
      const href = anchor.href;
      if (isSkippableLink(href)) continue;
      const url = parseUrl(href, base);
      if (!url) {
        add("warning", "bad-link", file.rel, `Could not parse link: ${href}`);
        continue;
      }

      for (const blocked of blockedDomains) {
        if (hostMatches(url.hostname, blocked)) {
          add("error", "blocked-domain", file.rel, `Link points to blocked domain ${url.hostname}: ${href}`);
        }
      }

      const isInternal = url.hostname === "publish-check.invalid" || (siteUrl && url.host === siteUrl.host);
      if (isInternal && !resolveLocalFile(root, url.pathname)) {
        add("error", "broken-internal-link", file.rel, `Internal link has no matching file: ${href}`);
      }
    }

    if (siteUrl?.protocol === "https:") {
      for (const item of [...anchors, ...assets]) {
        const value = item.href ?? item.src;
        if (value?.startsWith("http://")) {
          add("warning", "mixed-content", file.rel, `HTTPS site loads or links over HTTP: ${value}`);
        }
      }
    }

    if (blockedTerms.length > 0) {
      const text = visibleText(html).toLowerCase();
      const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").toLowerCase();
      for (const term of blockedTerms) {
        if (text.includes(term.toLowerCase()) || title.includes(term.toLowerCase())) {
          add("error", "blocked-term", file.rel, `Page mentions blocked term "${term}".`);
        }
      }
    }
  }

  // hreflang targets must exist and link back. One-way alternates are the
  // mistake that survives every visual check, because both pages look fine.
  for (const [rel, page] of pages) {
    for (const alt of page.alternates) {
      if (!alt.url) continue;
      const isInternal = alt.url.hostname === "publish-check.invalid" || (siteUrl && alt.url.host === siteUrl.host);
      if (!isInternal) continue;

      const target = resolveLocalFile(root, alt.url.pathname);
      if (!target) {
        add("error", "hreflang-missing-target", rel,
          `hreflang "${alt.hreflang}" points to a missing page: ${alt.href}`);
        continue;
      }
      if (target === rel || alt.hreflang === "x-default") continue;

      const backLinks = pages.get(target)?.alternates ?? [];
      // x-default is a fallback, not a language alternate, so it does not
      // count as linking back.
      const linksBack = backLinks.some((back) =>
        back.hreflang !== "x-default" && back.url && resolveLocalFile(root, back.url.pathname) === rel);
      if (!linksBack) {
        add("error", "hreflang-not-reciprocal", rel,
          `hreflang "${alt.hreflang}" points to ${target}, but that page does not link back.`);
      }
    }
  }

  for (const file of files.filter((item) => /(^|\/)sitemap[^/]*\.xml$/i.test(item.rel))) {
    const xml = readFileSync(file.full, "utf8");
    for (const match of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) {
      const url = parseUrl(decodeEntities(match[1]));
      if (!url) {
        add("warning", "sitemap-bad-url", file.rel, `Sitemap entry is not a valid URL: ${match[1]}`);
        continue;
      }
      if (siteUrl && url.host !== siteUrl.host) {
        add("error", "sitemap-host", file.rel, `Sitemap URL host ${url.host} does not match ${siteUrl.host}: ${url.href}`);
      } else if (!resolveLocalFile(root, url.pathname)) {
        add("warning", "sitemap-missing-page", file.rel, `Sitemap lists a page with no matching file: ${url.href}`);
      }
    }
  }

  if (config.requireSitemap && !files.some((file) => /(^|\/)sitemap[^/]*\.xml$/i.test(file.rel))) {
    add("warning", "missing-sitemap", ".", "No sitemap XML file was found in the publish folder.");
  }

  for (const file of files.filter((item) => path.basename(item.rel) === "robots.txt")) {
    const text = readFileSync(file.full, "utf8");
    for (const match of text.matchAll(/^sitemap:\s*(\S+)/gim)) {
      const url = parseUrl(match[1]);
      if (siteUrl && url && url.host !== siteUrl.host) {
        add("error", "robots-sitemap-host", file.rel,
          `robots.txt sitemap host ${url.host} does not match ${siteUrl.host}.`);
      }
    }
  }

  for (const file of files.filter((item) => /(feed|rss|atom)[^/]*\.xml$/i.test(path.basename(item.rel)))) {
    const xml = readFileSync(file.full, "utf8");
    const urls = [
      ...[...xml.matchAll(/<link>\s*([^<]+?)\s*<\/link>/gi)].map((match) => match[1]),
      ...[...xml.matchAll(/<atom:link\b[^>]*href="([^"]+)"/gi)].map((match) => match[1]),
    ];
    for (const value of urls) {
      const url = parseUrl(decodeEntities(value));
      if (siteUrl && url && url.host !== siteUrl.host) {
        add("warning", "feed-host", file.rel, `Feed URL host ${url.host} does not match ${siteUrl.host}: ${url.href}`);
      }
    }
  }

  findings.sort((a, b) =>
    a.file.localeCompare(b.file) || a.level.localeCompare(b.level) || a.code.localeCompare(b.code));

  return {
    root,
    filesScanned: files.length,
    pagesScanned: pages.size,
    errors: findings.filter((finding) => finding.level === "error").length,
    warnings: findings.filter((finding) => finding.level === "warning").length,
    findings,
  };
}

const FIX_HINTS = {
  "exposed-file": "Remove it from the publish folder, or block it on the server.",
  "exposed-git": "Do not deploy the repository folder as-is; publish only the built site files.",
  "blocked-domain": "Remove or replace this outbound link before publishing.",
  "blocked-term": "Remove this term from the page before publishing.",
  "broken-internal-link": "Fix the link target, or add the missing page.",
  "bad-link": "Check this link; it does not look like a valid URL.",
  "missing-lang": 'Add a lang attribute to the <html> tag, for example lang="en" or lang="ar".',
  "rtl-dir": 'Set dir="rtl" on the <html> tag for right-to-left languages.',
  "missing-canonical": "Add a canonical link with the page's public URL.",
  "relative-canonical": "Use the full public URL in the canonical link.",
  "canonical-host": "Point the canonical link at your own site host.",
  "duplicate-canonical": "Give each page its own canonical URL, or remove the duplicate page.",
  "hreflang-self": "Add an hreflang alternate that points to this page itself.",
  "hreflang-missing-target": "Fix the hreflang target, or add the missing language page.",
  "hreflang-not-reciprocal": "Add the matching hreflang link back on the other page.",
  "mixed-content": "Load this asset over https instead of http.",
  "missing-sitemap": "Add a sitemap.xml to the publish folder.",
  "sitemap-bad-url": "Fix this sitemap entry to a valid absolute URL.",
  "sitemap-host": "Use your own site host in every sitemap URL.",
  "sitemap-missing-page": "Remove the entry, or add the missing page.",
  "robots-sitemap-host": "Point robots.txt at the sitemap on your own host.",
  "feed-host": "Use your own site host in feed links.",
};

export function formatReport(report) {
  const lines = [];
  lines.push("Testro publish check");
  lines.push("====================");
  lines.push("");
  if (report.findings.length === 0) {
    lines.push(`Result: OK. ${report.pagesScanned} page(s) checked, nothing to fix before publishing.`);
    return lines.join("\n");
  }
  lines.push(`Result: ${report.errors} error(s), ${report.warnings} warning(s) in ${report.pagesScanned} page(s).`);
  lines.push("Errors must be fixed before publishing. Warnings should be reviewed.");
  for (const level of ["error", "warning"]) {
    const group = report.findings.filter((finding) => finding.level === level);
    if (group.length === 0) continue;
    lines.push("");
    lines.push(level === "error" ? `ERRORS (${group.length})` : `WARNINGS (${group.length})`);
    lines.push(level === "error" ? "--------" : "----------");
    let currentFile = null;
    for (const finding of group) {
      if (finding.file !== currentFile) {
        currentFile = finding.file;
        lines.push("");
        lines.push(currentFile);
      }
      lines.push(`  [${finding.code}] ${finding.message}`);
      const hint = FIX_HINTS[finding.code];
      if (hint) lines.push(`  Fix: ${hint}`);
    }
  }
  lines.push("");
  lines.push(`Summary: ${report.errors} error(s), ${report.warnings} warning(s), ${report.pagesScanned} page(s) checked.`);
  return lines.join("\n");
}
