import { createHash } from "node:crypto";
import { cssReferences, decodeEntities, htmlDetails } from "./local-checks.js";
import { internalFile } from "./index.js";
import { buildReport, cleanUrl } from "./project.js";

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export function httpUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

export function limit(value, fallback, maximum, name) {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) throw new Error("Invalid " + name + ".");
  return parsed;
}

export function liveReader(start, options = {}) {
  const base = httpUrl(start);
  if (!base) throw new Error("Live scan needs an HTTP(S) URL without embedded credentials.");
  const allowed = new Set([base.origin]);
  for (const value of options.allowOrigins ?? []) {
    const url = httpUrl(value);
    if (!url || url.pathname !== "/" || url.search) throw new Error("Allowed origins must be HTTP(S) origins.");
    allowed.add(url.origin);
  }
  const coverage = {
    requests: 0, bytesRead: 0, skipped: 0,
    maxRequests: limit(options.maxRequests, 200, 2000, "max requests"),
    maxBytes: limit(options.maxBytes, 24 * 1024 * 1024, 128 * 1024 * 1024, "response byte limit"),
    totalBytes: limit(options.totalBytes, 256 * 1024 * 1024, 1024 * 1024 * 1024, "total byte limit"),
  };
  const timeout = limit(options.timeout, 10000, 60000, "timeout");
  const maxRedirects = limit(options.maxRedirects, 8, 20, "max redirects");

  async function get(value) {
    let url = httpUrl(value, base);
    const initial = url ? cleanUrl(url) : "[invalid URL]";
    const redirects = [];
    const visited = new Set();
    const result = { url: initial, redirects };
    const stop = (reason, status, extra = {}) => ({ ...result, reason, status, ...extra });
    for (;;) {
      if (!url || !allowed.has(url.origin)) {
        coverage.skipped += 1;
        return stop("outside allowed origins", redirects.at(-1)?.status);
      }
      if (visited.has(url.href)) return stop("redirect loop", redirects.at(-1)?.status);
      if (coverage.requests >= coverage.maxRequests || coverage.bytesRead >= coverage.totalBytes) {
        coverage.skipped += 1;
        return stop("request or total-byte limit reached");
      }
      visited.add(url.href);
      coverage.requests += 1;
      const timer = new AbortController();
      const cancel = setTimeout(() => timer.abort(), timeout);
      try {
        const response = await fetch(url, {
          method: "GET", redirect: "manual", signal: timer.signal,
          headers: { "User-Agent": "Testro/0.3 (read-only site audit)", "Cache-Control": "no-cache" },
        });
        const status = response.status;
        const location = response.headers.get("location");
        if (redirectStatuses.has(status)) {
          await response.body?.cancel();
          if (!location) return stop("redirect has no Location header", status);
          const next = httpUrl(location, url);
          redirects.push({ from: cleanUrl(url), status, to: next ? cleanUrl(next) : "[invalid URL]" });
          if (redirects.length > maxRedirects) return stop("redirect limit reached", status);
          url = next;
          continue;
        }
        const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.toLowerCase() ?? "";
        const meta = { status, contentType, finalUrl: cleanUrl(url), cacheControl: response.headers.get("cache-control"),
          robots: response.headers.get("x-robots-tag"), bytes: 0 };
        if (status === 401 || status === 403 || status === 429 || status >= 500) {
          await response.body?.cancel();
          return { ...result, ...meta };
        }
        const max = Math.min(coverage.maxBytes, coverage.totalBytes - coverage.bytesRead);
        if (Number(response.headers.get("content-length")) > max) {
          await response.body?.cancel();
          coverage.skipped += 1;
          return { ...result, ...meta, reason: "response or total-byte limit exceeded" };
        }
        const reader = response.body?.getReader();
        const chunks = [];
        for (;;) {
          const chunk = await reader?.read();
          if (!chunk || chunk.done) break;
          meta.bytes += chunk.value.length;
          coverage.bytesRead += chunk.value.length;
          if (meta.bytes > max) {
            await reader.cancel();
            coverage.skipped += 1;
            return { ...result, ...meta, reason: "response or total-byte limit exceeded" };
          }
          chunks.push(chunk.value);
        }
        const body = Buffer.concat(chunks);
        return { ...result, ...meta, body, sha256: createHash("sha256").update(body).digest("hex") };
      } catch {
        return stop(timer.signal.aborted ? "request timed out" : "connection failed");
      } finally {
        clearTimeout(cancel);
      }
    }
  }
  return { base, allowed, coverage, get };
}

export function liveEvidence(response) {
  const { body, ...metadata } = response;
  return { source: "http", ...metadata };
}

export async function missingControl(reader) {
  const url = new URL("/.well-known/testro-missing-page-8ce41ea8", reader.base);
  return reader.get(url);
}

export function isFallback(response, control) {
  if (!control || response.status !== 200 || control.reason) return false;
  return Boolean(control.status === 200 && response.sha256 && (control.sha256 === response.sha256
    || (response.redirects.length && control.redirects.length && response.finalUrl === control.finalUrl)));
}

export function remoteFinding(level, code, file, message, response) {
  return { level, code, file, message, scope: "live", evidence: liveEvidence(response) };
}

function listSitemap(text) {
  return [...text.matchAll(/<loc\b[^>]*>([^<]+)<\/loc\s*>/gi)].map((match) => decodeEntities(match[1].trim()));
}

export const commonInternalPaths = [
  "/.gitignore", "/.gitattributes", "/.git/HEAD", "/.env", "/.env.local",
  "/AGENTS.md", "/README.md", "/package.json", "/package-lock.json",
  "/.github/workflows/deploy.yml", "/.github/workflows/test.yml",
];

async function probeInternalFiles(reader, control, findings, extraPaths = []) {
  if (!Array.isArray(extraPaths) || extraPaths.length > 200 || extraPaths.some((value) =>
    typeof value !== "string" || !/^\/(?!\/)/.test(value) || /[?#\\\s]/.test(value)
    || new URL(value, reader.base).origin !== reader.base.origin)) {
    throw new Error("internalPaths must contain at most 200 absolute URL paths on the scanned site.");
  }
  const results = [];
  for (const file of new Set([...commonInternalPaths, ...extraPaths])) {
    const response = await reader.get(new URL(file, reader.base));
    let access = "unverified";
    if (!response.reason) {
      if ([401, 403].includes(response.status)) access = "restricted";
      else if ([404, 410].includes(response.status)) access = "unavailable";
      else if (isFallback(response, control)) access = "fallback";
      else if (response.status === 200 && response.body?.length
        && response.redirects.length === 0
        && /^(text\/plain|application\/(json|octet-stream|yaml|x-yaml|javascript))$/.test(response.contentType)) {
        access = "public";
      }
    }
    // A generic success response is insufficient evidence of Git metadata.
    const gitHead = file === "/.git/HEAD";
    if (gitHead && access === "public" && (response.body.length > 1024
      || !/^(?:ref: refs\/heads\/[^\s\x00-\x1f]+|[a-f0-9]{40}|[a-f0-9]{64})\r?\n?$/.test(response.body.toString("utf8")))) {
      access = "unverified";
    }
    results.push({ path: file, access, evidence: liveEvidence(response) });
    if (gitHead && access === "public") {
      findings.push(remoteFinding("error", "git-content-public", file,
        "The response contains Git HEAD metadata. Exclude .git from the publish output and restrict access.", response));
    } else if (access === "public") findings.push(remoteFinding("warning", "live-internal-file", file,
      "A common internal-file path returned downloadable content. Review whether it should be public.", response));
    else if (access === "unverified" || access === "fallback") findings.push(remoteFinding("warning",
      "live-internal-unverified", file, "Could not establish internal-file access from this response.", response));
  }
  return results;
}

export async function scanLive(start, options = {}, reader = liveReader(start, options), control) {
  control ??= await missingControl(reader);
  const { base, allowed } = reader;
  const maxPages = limit(options.maxPages, 40, 500, "max pages");
  const queue = [];
  const seen = new Set();
  const responses = [];
  const findings = [];
  const internalFiles = await probeInternalFiles(reader, control, findings, options.config?.internalPaths ?? options.internalPaths);
  const coverage = { pages: 0, externalSkipped: 0, formActionsSkipped: 0, pageLimitSkipped: 0, queueLimitSkipped: 0 };
  const maxQueue = reader.coverage.maxRequests * 3;
  const queued = new Map();
  const discovered = new Map();
  function add(value, from, kind, optional = false, source = from) {
    if (!value || value.startsWith("#")) return;
    const url = httpUrl(value, from);
    if (!url) return;
    const external = url.origin !== base.origin;
    let internal = false;
    try { internal = !external && Boolean(internalFile(decodeURIComponent(url.pathname).replace(/^\/+/, ""))); }
    catch { return; }
    if (internal && !internalFiles.some((entry) => entry.path === url.pathname)) {
      discovered.set(url.pathname, { source: cleanUrl(from ?? base), kind });
      kind = "internal";
      optional = true;
    }
    if (!allowed.has(url.origin) || (external && kind === "page" && !options.external)) {
      coverage.externalSkipped += 1;
      return;
    }
    const existing = queued.get(url.href);
    if (existing) {
      if (source) existing.sources?.add(cleanUrl(source));
      return;
    }
    if (queued.size >= maxQueue) {
      coverage.queueLimitSkipped += 1;
      return;
    }
    const item = { url, kind, optional, external };
    if (external && options.external) {
      item.sources = new Set();
      if (source && kind !== "seed") item.sources.add(cleanUrl(source));
    }
    queued.set(url.href, item);
    queue.push(item);
  }
  add(base.href, undefined, "homepage");
  for (const value of options.paths ?? []) {
    if (!httpUrl(value, base) || !allowed.has(httpUrl(value, base).origin)) throw new Error("A requested path is outside the allowed origins or invalid.");
    add(value, base.href, "seed");
  }
  add("/robots.txt", base, "robots", true);
  add("/sitemap.xml", base, "sitemap", true);

  for (const item of queue) {
    if (seen.has(item.url.href)) continue;
    if (!item.external && item.kind === "page" && coverage.pages >= maxPages) {
      coverage.pageLimitSkipped += 1;
      continue;
    }
    seen.add(item.url.href);
    const result = await reader.get(item.url);
    const evidence = liveEvidence(result);
    evidence.kind = item.kind;
    responses.push(evidence);
    if (item.kind === "internal") {
      const existing = internalFiles.some((entry) => entry.path === item.url.pathname);
      if (!existing) {
        const access = result.reason ? "unverified"
          : [401, 403].includes(result.status) ? "restricted"
          : [404, 410].includes(result.status) ? "unavailable"
          : isFallback(result, control) ? "fallback"
          : result.status === 200 && result.body?.length && !result.redirects.length
            && /^(text\/plain|application\/(json|octet-stream|yaml|x-yaml|javascript))$/.test(result.contentType) ? "public" : "unverified";
        internalFiles.push({ path: item.url.pathname, access, discovery: discovered.get(item.url.pathname), evidence });
        if (access === "public") findings.push(remoteFinding("warning", "live-internal-file", item.url.pathname,
          "An internal path discovered in site content returned downloadable content.", result));
        else if (["unverified", "fallback"].includes(access)) findings.push(remoteFinding("warning", "live-internal-unverified",
          item.url.pathname, "Access to a discovered internal path could not be established.", result));
      }
      continue;
    }
    const file = item.url.origin === base.origin ? item.url.pathname : cleanUrl(item.url);
    const emit = (level, code, message) => {
      const finding = remoteFinding(level, code, file, message, result);
      if (item.sources) item.finding = finding;
      findings.push(finding);
    };
    if (result.reason) {
      const structural = /redirect (?:loop|limit|has no)/.test(result.reason);
      emit(structural && !item.external ? "error" : "warning", structural ? "live-redirect" : "live-unverified", result.reason);
      continue;
    }
    if (result.status === 429 || result.status >= 500) {
      emit("warning", "live-unverified", "The server returned HTTP " + result.status + ".");
      continue;
    }
    if (result.status < 200 || result.status >= 300) {
      if (!item.optional || ![404, 410].includes(result.status)) emit(item.external ? "warning" : "error", "live-resource-status", "The URL returned HTTP " + result.status + ".");
      continue;
    }
    // External checks stop at the HTTP result, including allowed redirects.
    if (options.external && (item.external || new URL(result.finalUrl).origin !== base.origin)) continue;
    if (isFallback(result, control) && item.url.origin === base.origin) {
      if (!item.optional) emit("warning", "live-soft-404", "The response matches the site's missing-page response.");
      continue;
    }
    // Use the actual response URL for relative links; strip it only in the report.
    const documentUrl = result.redirects.length ? result.finalUrl : item.url.href;
    const html = result.contentType === "text/html" || result.contentType === "application/xhtml+xml";
    if (!item.external && result.body.length <= 2 * 1024 * 1024
      && /^(?:text\/|application\/(?:json|javascript|xml|x-javascript))/.test(result.contentType)) {
      const text = result.body.toString("utf8");
      for (const match of text.matchAll(/["']((?:https?:\/\/|\/{1}|\.{1,2}\/)[^"'\s<>]{1,1000})["']/g)) {
        const candidate = httpUrl(match[1], documentUrl);
        if (!candidate || candidate.origin !== base.origin) continue;
        const rel = candidate.pathname.replace(/^\/+/, "");
        if (internalFile(rel) || /\.(?:m?js|css|json)$/i.test(rel)) add(match[1], documentUrl, "asset");
      }
      for (const match of text.matchAll(/(?:sourceMappingURL=|^(?:Allow|Disallow):\s*)([^\s*]+\.[a-z0-9]+)(?=\s|$)/gim)) {
        add(match[1], documentUrl, "asset");
      }
    }
    if (item.kind === "robots") {
      if (!html) for (const match of result.body.toString("utf8").matchAll(/^sitemap:\s*(\S+)/gim)) add(match[1], documentUrl, "sitemap");
    } else if (item.kind === "sitemap") {
      if (!html) for (const url of listSitemap(result.body.toString("utf8"))) {
        add(url, documentUrl, /<sitemapindex\b/i.test(result.body.toString("utf8", 0, 1024)) ? "sitemap" : "page");
      }
    } else if (html && ["homepage", "page", "seed"].includes(item.kind)) {
      if (coverage.pages >= maxPages) {
        coverage.pageLimitSkipped += 1;
        continue;
      }
      coverage.pages += 1;
      const details = htmlDetails(result.body.toString("utf8"));
      evidence.metadata = {
        canonical: details.canonical ? cleanUrl(httpUrl(details.canonical, documentUrl)) : null,
        robots: details.robots, language: details.lang, direction: details.dir,
      };
      if (details.canonical && !httpUrl(details.canonical, documentUrl)) emit("warning", "live-canonical", "The page declares an invalid canonical URL.");
      else if (details.canonical && !allowed.has(httpUrl(details.canonical, documentUrl).origin)) emit("warning", "live-canonical", "The canonical points outside the allowed site origins.");
      if (/\bnoindex\b/i.test([details.robots, result.robots].join(" "))) emit("warning", "live-noindex", "The page declares noindex in HTML or an HTTP header.");
      if (/^(ar|fa|he|ur)(-|$)/i.test(details.lang ?? "") && details.dir?.toLowerCase() !== "rtl") {
        emit("warning", "live-rtl-dir", "The page language is right-to-left, but its direction is not rtl.");
      }
      const referenceBase = httpUrl(details.base ?? documentUrl, documentUrl) ?? documentUrl;
      for (const reference of details.references) {
        if (!reference.crawl) {
          coverage.formActionsSkipped += 1;
          continue;
        }
        const url = httpUrl(reference.value, referenceBase);
        if (url && base.protocol === "https:" && url.protocol === "http:") emit("warning", "live-mixed-content", "A reference on this HTTPS site uses HTTP.");
        add(reference.value, referenceBase, reference.kind, false, documentUrl);
      }
    } else if (result.contentType === "text/css") {
      for (const reference of cssReferences(result.body.toString("utf8"))) {
        const url = httpUrl(reference.value, documentUrl);
        if (url && base.protocol === "https:" && url.protocol === "http:") emit("warning", "live-mixed-content", "A stylesheet reference uses HTTP.");
        add(reference.value, documentUrl, reference.kind);
      }
    } else if (item.kind === "homepage") emit("error", "live-resource-type", "The requested site page did not return HTML.");
    else if (html && (item.kind === "asset" || item.kind === "stylesheet")) {
      emit("warning", "live-resource-type", "An asset URL returned HTML.");
    } else if (item.url.pathname.endsWith(".json") || result.contentType === "application/json") {
      try { JSON.parse(result.body.toString("utf8").replace(/^\uFEFF/, "")); }
      catch { emit("error", "live-invalid-json", "The deployed response could not be parsed as JSON."); }
    }
  }

  // Later pages may reference a URL that has already been checked.
  for (const item of queue) {
    if (item.finding && item.sources.size) item.finding.sources = [...item.sources];
  }
  return buildReport("live", findings, {
    internalFiles,
    site: cleanUrl(base), pagesScanned: coverage.pages, filesScanned: responses.length,
    coverage: { ...coverage, ...reader.coverage, maxPages }, responses,
  });
}
