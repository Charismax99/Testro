import { readFileSync } from "node:fs";
import path from "node:path";
import { readPathWithin } from "./inventory.js";

function expression(pattern, flags = "") {
  const inline = pattern.startsWith("(?i)");
  if (inline) pattern = pattern.slice(4);
  try {
    if (pattern.length > 256 || /\([^)]*[*+][^)]*\)[*+{]|\\[1-9]|\(\?(?!:)/.test(pattern)) return null;
    return new RegExp(pattern, inline || flags.includes("i") ? "i" : "");
  } catch {
    return null;
  }
}

function parseRules(text) {
  const rules = [];
  const sections = [];
  let condition = false;
  let uncertain = false;
  let rewriteBefore = false;
  let rewriteEnabled = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const open = line.match(/^<([a-z]+)\b(?:\s+(?:"([^"]+)"|(\S+)))?\s*>$/i);
    if (open) {
      const kind = open[1].toLowerCase();
      const arg = open[2] ?? open[3] ?? "";
      sections.push({ kind, arg });
      if (!["files", "filesmatch", "ifmodule"].includes(kind)) uncertain = true;
      continue;
    }
    if (/^<\/[a-z]+>$/i.test(line)) {
      sections.pop();
      continue;
    }
    if (/^RewriteCond\b/i.test(line)) {
      condition = true;
      continue;
    }
    const engine = line.match(/^RewriteEngine\s+(On|Off)$/i);
    if (engine && !sections.length) {
      rewriteEnabled = engine[1].toLowerCase() === "on";
      continue;
    }
    if (/^(?:AuthMerging|Satisfy|Allow\s+from)\b|^Require\b(?!\s+all\s+denied$)/i.test(line)) {
      uncertain = true;
      continue;
    }
    const section = sections.length === 1 ? sections[0] : null;
    if (/^(?:Require\s+all\s+denied|Deny\s+from\s+all)$/i.test(line)) {
      if (!sections.length) rules.push({ kind: "all" });
      else if (section?.kind === "files") {
        const escaped = section.arg.replace(/[.*+?^{}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*").replace(/\\\?/g, ".");
        rules.push({ kind: "name", pattern: expression("^" + escaped + "$") });
      } else if (section?.kind === "filesmatch") {
        rules.push({ kind: "name", pattern: expression(section.arg) });
      } else uncertain = true;
      continue;
    }
    const rewrite = line.match(/^RewriteRule\s+(?:"([^"]+)"|(\S+))\s+-\s+\[([^\]]+)\]$/i);
    if (/^RewriteRule\b/i.test(line)) {
      const flags = rewrite?.[3].split(",").map((flag) => flag.trim().toUpperCase()) ?? [];
      if (flags.includes("F")) {
        if (rewriteEnabled && !rewriteBefore && !condition && !sections.length) rules.push({ kind: "relative", pattern: expression(rewrite[1] ?? rewrite[2], flags.includes("NC") ? "i" : "") });
        else uncertain = true;
      }
      if (!flags.includes("F")) rewriteBefore = true;
      condition = false;
    }
    const redirect = line.match(/^Redirect(Match)?\s+403\s+(?:"([^"]+)"|(\S+))$/i);
    if (redirect && !sections.length) {
      const target = redirect[2] ?? redirect[3];
      rules.push(redirect[1] ? { kind: "url", pattern: expression(target) } : { kind: "prefix", target });
    }
  }
  return { rules, uncertain: uncertain || rules.some((rule) => "pattern" in rule && !rule.pattern) };
}

export function apacheAccess(root, filePaths) {
  const cache = new Map();
  const selected = filePaths ? new Set(filePaths) : null;
  function config(directory) {
    if (cache.has(directory)) return cache.get(directory);
    const rel = directory ? directory + "/.htaccess" : ".htaccess";
    const full = !selected || selected.has(rel) ? readPathWithin(root, rel) : null;
    let result = { rules: [], uncertain: false };
    if (full) {
      try { result = parseRules(readFileSync(full, "utf8")); }
      catch { result.uncertain = true; }
    }
    cache.set(directory, result);
    return result;
  }

  return (rel, { directory: isDirectory = false } = {}) => {
    const parts = rel.split("/");
    let result = "unrestricted";
    for (let depth = 0; depth < parts.length; depth += 1) {
      const directory = parts.slice(0, depth).join("/");
      const { rules, uncertain } = config(directory);
      if (uncertain) result = "unknown";
      else if (result !== "unknown" && rules.some((rule) => {
        if (rule.kind === "all") return true;
        if (rule.kind === "prefix") return "/" + rel === rule.target || ("/" + rel).startsWith(rule.target.replace(/\/$/, "") + "/");
        const value = rule.kind === "name" ? path.posix.basename(rel)
          : rule.kind === "url" ? "/" + rel : parts.slice(depth).join("/");
        if (isDirectory) {
          // A filename rule or an exact match on the directory URL cannot cover its contents.
          if (rule.kind === "name" || !rule.pattern) return false;
          // Require a prefix match independent of the characters after the slash.
          const prefix = rule.pattern.source.replaceAll("|$)", ")").replace(/\.\*\$$/, "");
          if (prefix.includes("$") || /\\[bB]/.test(prefix)) return false;
          return expression(prefix, rule.pattern.flags)?.test(value + "/") ?? false;
        }
        return rule.pattern?.test(value);
      })) result = "blocked";
    }
    return result;
  };
}
