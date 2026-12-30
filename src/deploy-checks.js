import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { readPathWithin } from "./inventory.js";
import { buildReport, scanProject } from "./project.js";
import { httpUrl, isFallback, liveEvidence, liveReader, missingControl, remoteFinding, scanLive } from "./live-checks.js";

function publishUrl(rel, base) {
  return new URL("/" + rel.split("/").map(encodeURIComponent).join("/"), base);
}

function pathInManifest(rel) {
  return typeof rel === "string" && rel.length <= 1000 && rel.split("/").every(
    (part) => part && part !== "." && part !== ".." && !/[\u0000-\u001F\\%?#:]/.test(part),
  );
}

function localBytes(root, rel) {
  const full = readPathWithin(root, rel);
  try {
    if (full && statSync(full).isFile() && statSync(full).size <= 8 * 1024 * 1024) {
      return readFileSync(full);
    }
  } catch { /* comparison remains unverified */ }
  return null;
}

function textWithNormalizedEndings(bytes) {
  if (bytes.includes(0)) return null;
  const text = bytes.toString("utf8");
  return Buffer.from(text).equals(bytes) ? text.replace(/\r\n/g, "\n") : null;
}

function matchingFile(local, response) {
  if (!local || !response.body) return null;
  if (createHash("sha256").update(local).digest("hex") === response.sha256) return "sha256";
  const textResponse = /^text\//.test(response.contentType) || /^(?:application\/(?:json|xml|javascript|yaml))$/.test(response.contentType);
  if (!textResponse) return null;
  const expected = textWithNormalizedEndings(local);
  return expected !== null && expected === textWithNormalizedEndings(response.body) ? "normalized-line-endings" : null;
}

export async function verifyManifest(reader, manifestPath, queryKey) {
  const url = httpUrl(manifestPath, reader.base);
  if (!url || !reader.allowed.has(url.origin)) throw new Error("Manifest URL is outside the allowed origins.");
  if (queryKey && !/^[A-Za-z0-9_-]+$/.test(queryKey)) throw new Error("Invalid manifest query key.");
  const response = await reader.get(url);
  const findings = [];
  const manifest = { path: url.pathname, results: [], expected: 0, matched: 0, evidence: liveEvidence(response) };
  function failure(message) {
    findings.push(remoteFinding("error", "manifest-unverified", url.pathname, message, response));
    return { manifest, findings };
  }
  if (response.status !== 200 || !response.body || response.reason) {
    return failure("Could not read the published deployment manifest.");
  }
  let data;
  try { data = JSON.parse(response.body.toString("utf8")); } catch { return failure("The deployed manifest is not valid JSON."); }
  const files = data?.files;
  if (!files || typeof files !== "object" || Array.isArray(files) || !Object.keys(files).length) {
    return failure("The manifest must contain a non-empty files object.");
  }
  const items = Object.entries(files).map(([rel, entry]) => [rel, typeof entry === "string" ? entry : entry?.sha256]);
  manifest.expected = items.length;
  if (items.length > 2000 || items.some(([rel, hash]) => !pathInManifest(rel) || !/^[a-f\d]{64}$/i.test(hash ?? ""))) {
    return failure("The manifest contains an invalid path, invalid SHA-256, or too many entries.");
  }
  if (queryKey && !/^[a-f\d]{64}$/i.test(data.version ?? "")) return failure("Versioned asset requests require a SHA-256 manifest version.");
  manifest.version = typeof data.version === "string" && /^[a-f\d]{64}$/i.test(data.version) ? data.version : null;
  for (const [rel, expected] of items) {
    const fileUrl = publishUrl(rel, url);
    if (queryKey) fileUrl.searchParams.set(queryKey, data.version);
    const file = await reader.get(fileUrl);
    const matched = file.status === 200 && !file.reason && file.sha256 === expected.toLowerCase();
    if (matched) manifest.matched += 1;
    else findings.push(remoteFinding("error", "manifest-file-unverified", rel,
      file.status === 200 && !file.reason ? "Published SHA-256 differs from the manifest." : "Could not verify the published file against the manifest.", file));
    manifest.results.push({ path: rel, expected: expected.toLowerCase(), matched, evidence: liveEvidence(file) });
  }
  return { manifest, findings };
}

export async function compareDeployment(publishFolder, start, options = {}) {
  const local = scanProject(publishFolder, options);
  const reader = liveReader(start, options);
  const control = await missingControl(reader);
  const findings = [];
  const exposure = [];
  for (const candidate of local.exposure) {
    const url = publishUrl(candidate.path, reader.base);
    const response = await reader.get(url);
    const file = localBytes(local.publishRoot, candidate.path);
    const matchedBy = response.status === 200 && !response.reason && matchingFile(file, response);
    let access = "unverified";
    if (!response.reason) {
      if ([401, 403].includes(response.status)) access = "restricted";
      else if ([404, 410].includes(response.status)) access = "unavailable";
      else if (isFallback(response, control)) access = "fallback";
      else if (matchedBy) access = "public";
    }
    exposure.push({ ...candidate, localAccess: candidate.access, access,
      evidence: { ...liveEvidence(response), ...(matchedBy ? { matchedBy } : {}) } });
    if (access === "public") {
      const finding = remoteFinding(candidate.risk, "confirmed-exposure", candidate.path, "The public response matches the internal project file.", response);
      finding.evidence.matchedBy = matchedBy;
      findings.push(finding);
    } else if (["unverified", "fallback"].includes(access)) {
      findings.push(remoteFinding("warning", "exposure-unverified", candidate.path,
        access === "fallback" ? "The URL serves a fallback page; file access remains unverified."
          : "HTTP did not confirm whether the returned content is this internal file.", response));
    }
  }

  const manifestCheck = options.manifest ? await verifyManifest(reader, options.manifest, options.manifestQuery) : null;
  const live = await scanLive(start, options, reader, control);
  const gitHead = live.internalFiles.find((item) => item.path === "/.git/HEAD");
  const gitError = live.findings.some((item) => item.code === "git-content-public");
  const localOther = local.findings.filter((finding) => finding.code !== "exposed-file"
    && !(gitError && finding.file === ".git")).map((finding) => {
    if (finding.file !== ".git" || gitHead?.access !== "restricted" || gitHead.evidence.redirects.length) return finding;
    return {
      level: "info", code: "git-restricted", file: ".git", scope: "live", evidence: gitHead.evidence,
      message: "Access to /.git/HEAD was denied. Other paths remain unverified. Exclude .git from the publish output.",
    };
  });
  const localCoverage = local.coverage;
  return buildReport("compare", [...localOther, ...findings, ...(manifestCheck?.findings ?? []), ...live.findings], {
    site: live.site, root: local.root, publishRoot: local.publishRoot,
    filesScanned: local.filesScanned, pagesScanned: live.pagesScanned,
    coverage: { ...localCoverage, live: live.coverage },
    inventory: local.inventory, internalFiles: live.internalFiles, responses: live.responses, exposure, manifest: manifestCheck?.manifest ?? null,
  });
}
