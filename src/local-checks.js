import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { readPathWithin } from "./inventory.js";

const image = new Set([".avif", ".gif", ".ico", ".jpeg", ".jpg", ".png", ".webp"]);
const media = new Set([".mp3", ".mp4", ".ogg", ".ogv", ".wav", ".webm", ".mov"]);
const font = new Set([".otf", ".ttf", ".woff", ".woff2"]);
const textLimit = 2 * 1024 * 1024;
const sensitive = [
  ["private-key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ["git-token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ["aws-access-key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["env-secret", /^\s*(?:[A-Z0-9_]*_)?(?:PASSWORD|API_KEY|ACCESS_TOKEN|CLIENT_SECRET)\s*=\s*(?!example|changeme|placeholder|redacted)[A-Za-z0-9_+=./-]{20,}\s*$/i],
  ["generic-secret", /^\s*["']?(?:password|api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*(["'])(?!example|changeme|placeholder|redacted)[A-Za-z0-9_+=./-]{20,}\1/i],
];

export function decodeEntities(value) {
  return value.replace(/&(?:amp|quot|apos|lt|gt|#39);/g, (entity) => ({
    "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">", "&#39;": "'",
  })[entity]);
}

export function htmlDetails(text) {
  const references = [];
  const clean = text.replace(/<!--[\s\S]*?-->/g, "").replace(/(<(?:script|style|textarea)\b(?:[^>"']|"[^"]*"|'[^']*')*>)[\s\S]*?<\/(?:script|style|textarea)\s*>/gi, "$1");
  const details = { references, canonical: null, robots: null, alternates: [], lang: null, dir: null, base: null };
  for (const match of clean.matchAll(/<([a-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const tag = match[1].toLowerCase();
    const attrs = Object.fromEntries([...match[2].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].map(
      ([, name, double, single, bare]) => [name.toLowerCase(), decodeEntities(double ?? single ?? bare)],
    ));
    const rel = (attrs.rel ?? "").toLowerCase().split(/\s+/);
    const add = (value, kind, crawl = true) => { if (value) references.push({ value, kind, crawl }); };
    if (tag === "html") {
      details.lang = attrs.lang ?? null;
      details.dir = attrs.dir ?? null;
    } else if (tag === "base") details.base ??= attrs.href ?? null;
    else if (tag === "meta" && attrs.name?.toLowerCase() === "robots") details.robots = attrs.content ?? null;
    else if (tag === "a" || tag === "area") add(attrs.href, "page");
    else if (tag === "form") add(attrs.action, "form", false);
    else if (tag === "link") {
      if (rel.includes("canonical")) details.canonical ??= attrs.href ?? null;
      else if (rel.includes("alternate") && attrs.hreflang && attrs.href) {
        details.alternates.push({ language: attrs.hreflang, value: attrs.href });
        add(attrs.href, "page");
      } else if (rel.some((value) => ["stylesheet", "icon", "manifest", "preload", "modulepreload", "apple-touch-icon"].includes(value))) {
        add(attrs.href, rel.includes("stylesheet") ? "stylesheet" : "asset");
      }
    } else if (["script", "img", "source", "iframe", "video", "audio", "track", "input", "embed"].includes(tag)) {
      add(attrs.src, tag === "iframe" ? "page" : "asset");
      if (tag === "video") add(attrs.poster, "asset");
      if (attrs.srcset && !attrs.srcset.includes("data:")) {
        for (const item of attrs.srcset.split(",")) add(item.trim().split(/\s+/, 1)[0], "asset");
      }
    }
  }
  return details;
}

export function cssReferences(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...clean.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)|@import\s+(?:"([^"]+)"|'([^']+)')/gi)]
    .map(([, a, b, c, d, e]) => ({ value: a ?? b ?? c ?? d ?? e, kind: d || e ? "stylesheet" : "asset", crawl: true }));
}

function moduleReferences(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return [...clean.matchAll(/\b(?:import\s*(?:\(\s*|[^;"']{0,400}?\bfrom\s+)?|export\s+[^;"']{0,400}?\bfrom\s+|require\s*\(\s*)["'](\.{1,2}\/[^"'\n]+)["']/g)]
    .map(([, value]) => ({ value, kind: "module", crawl: true }));
}

function validXml(text) {
  const stack = [];
  let roots = 0;
  let end = 0;
  const tokens = text.matchAll(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?([A-Za-z_][\w:.-]*)(?:[^<>"']|"[^"]*"|'[^']*')*>/g);
  for (const token of tokens) {
    const gap = text.slice(end, token.index);
    if (gap.includes("<") || (!stack.length && gap.trim())) return false;
    end = token.index + token[0].length;
    if (!token[1]) {
      if (token[0].startsWith("<![CDATA[") && !stack.length) return false;
      continue;
    }
    if (token[0].startsWith("</")) {
      if (stack.pop() !== token[1]) return false;
    } else {
      if (!stack.length) roots += 1;
      if (!token[0].endsWith("/>")) stack.push(token[1]);
    }
  }
  return roots === 1 && !stack.length && !text.slice(end).trim();
}

function resolveReference(root, siteUrl, rel, reference, base) {
  const value = reference.value.trim();
  if (!value || value.startsWith("#") || value.includes("{{") || value.includes("$" + "{")) return true;
  try {
    const origin = siteUrl ? new URL(siteUrl).origin : "https://testro.invalid";
    const document = new URL("/" + rel.split("/").map(encodeURIComponent).join("/"), origin);
    const url = new URL(value, base ? new URL(base, document) : document);
    if (url.origin !== origin) return true;
    const requested = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const candidates = url.pathname.endsWith("/") ? [requested + "index.html"]
      : [requested, ...(reference.kind === "page" ? [requested + ".html", requested + "/index.html"] : [])];
    return candidates.some((file) => {
      const full = readPathWithin(root, file);
      return full && statSync(full).isFile();
    });
  } catch {
    return false;
  }
}

function detectMedia(buffer, ext) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "image/jpeg";
  const type = buffer.toString("ascii", 0, 12);
  if (type.startsWith("GIF8")) return "image/gif";
  if (type.startsWith("RIFF") && type.slice(8) === "WEBP") return "image/webp";
  if (type.startsWith("RIFF") && type.slice(8) === "WAVE") return "audio/wav";
  if (type.slice(4, 8) === "ftyp") return [".avif"].includes(ext) ? "image/avif" : "video/mp4";
  if (type.startsWith("wOFF")) return "font/woff";
  if (type.startsWith("wOF2")) return "font/woff2";
  return null;
}

export function inspectEntries(root, entries, { scope, siteUrl, hashAssets = false } = {}) {
  const findings = [];
  for (const entry of entries) {
    if (entry.status !== "metadata") continue;
    const rel = entry.path;
    const ext = path.extname(rel).toLowerCase();
    const basename = path.posix.basename(rel);
    const mediaType = image.has(ext) ? "image" : media.has(ext) ? "media" : font.has(ext) ? "font" : null;
    const textType = [".htm", ".html", ".css", ".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx",
      ".json", ".webmanifest", ".xml", ".svg", ".md", ".txt", ".log", ".yml", ".yaml", ".toml",
      ".ini", ".php", ".py", ".sh", ".cfg", ".conf", ".pem", ".key"].includes(ext)
      || /^\.env(?:\.|$)/.test(basename) || [".htaccess", ".gitignore"].includes(basename);
    const add = (level, code, message, detail = {}) => findings.push({ level, code, file: rel, message, scope, evidence: { source: "local", ...detail } });

    if (!mediaType && !textType) {
      entry.reason = "format has no content analyzer";
      continue;
    }
    entry.type = mediaType ?? "text";
    if (entry.bytes > (mediaType ? 24 * 1024 * 1024 : textLimit)) {
      entry.reason = "file exceeds content size limit";
      continue;
    }
    if (mediaType && !hashAssets) {
      entry.reason = "asset type and size recorded; byte inspection is enabled with --hash-assets";
      continue;
    }

    const full = readPathWithin(root, rel);
    let bytes;
    try { if (full) bytes = readFileSync(full); } catch { /* recorded below */ }
    if (!bytes) {
      entry.status = "unreadable";
      entry.reason = "could not read file within scan root";
      continue;
    }
    entry.status = "analyzed";
    if (mediaType) {
      entry.sha256 = createHash("sha256").update(bytes).digest("hex");
      entry.detectedType = detectMedia(bytes, ext);
      continue;
    }

    const androidXml = ext === ".xml" && bytes.length >= 8 && bytes.readUInt16LE(0) === 3
      && bytes.readUInt16LE(2) === 8 && bytes.readUInt32LE(4) === bytes.length;
    if (androidXml) {
      entry.status = "metadata";
      entry.type = "android-binary-xml";
      entry.reason = "compiled Android XML is not a text XML document";
      continue;
    }
    const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
    const reportedSecrets = new Set();
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      for (const [rule, pattern] of sensitive) {
        if (reportedSecrets.has(rule) || !pattern.test(line)) continue;
        reportedSecrets.add(rule);
        add(scope === "publish" ? "error" : "warning", "possible-secret",
          "A value matches a secret pattern. Its value is redacted.", { rule, line: index + 1 });
      }
    }
    if ([".json", ".webmanifest"].includes(ext)) {
      try { JSON.parse(text); } catch { add("error", "invalid-json", "The file could not be parsed as JSON."); }
    } else if ([".xml", ".svg"].includes(ext) && !validXml(text)) {
      if (/<!DOCTYPE\b/i.test(text)) {
        entry.status = "metadata";
        entry.reason = "XML with a document type is outside the lightweight XML analyzer";
      } else add("error", "invalid-xml", "The XML has unbalanced tags or invalid document structure.");
    }
    const html = /^\.html?$/.test(ext) ? htmlDetails(text) : null;
    const references = html?.references ?? (ext === ".css" ? cssReferences(text)
      : /^\.[cm]?[jt]sx?$/.test(ext) ? moduleReferences(text) : []);
    if (scope !== "publish") continue;
    for (const reference of references) {
      // Page links are already checked by the legacy SEO checker.
      if (reference.kind === "page" || resolveReference(root, siteUrl, rel, reference, html?.base)) continue;
      // Never include query strings or credentials from project source in a report.
      let target = reference.value.split(/[?#]/, 1)[0].replace(/\/\/[^/\s]*@/, "//[redacted]@");
      if (!target || target.length > 160) target = "[reference]";
      add("warning", "missing-asset-reference", "A local " + reference.kind + " target was not found.", { target });
    }
  }
  return findings;
}
