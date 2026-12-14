function coverageLine(label, coverage) {
  return label + ": " + coverage.analyzed + " analyzed, " + coverage.metadata + " metadata only, "
    + coverage.excluded + " excluded, " + coverage.unreadable + " unreadable.";
}

export function formatAudit(report) {
  const lines = [
    "Testro " + report.mode + " check",
    "Result: " + report.errors + " error(s), " + report.warnings + " warning(s), "
      + report.pagesScanned + " page(s), " + report.filesScanned + " file(s)/URL(s).",
  ];
  if (report.coverage.project) lines.push(coverageLine("Project", report.coverage.project));
  if (report.coverage.publish) lines.push(coverageLine("Publish", report.coverage.publish));
  const http = report.coverage.live ?? (report.mode === "live" ? report.coverage : null);
  if (http && !report.internalFiles?.length) {
    lines.push("HTTP: " + http.requests + "/" + http.maxRequests + " requests, " + http.bytesRead
      + " bytes read, " + http.skipped + " limited/out-of-scope requests, " + http.externalSkipped
      + " external references skipped, " + (http.pageLimitSkipped + http.queueLimitSkipped) + " skipped by crawl limits.");
    if (http.formActionsSkipped) lines.push("Form actions left untouched: " + http.formActionsSkipped + ".");
  }
  if (report.manifest) lines.push("Manifest SHA-256: " + report.manifest.matched + "/" + report.manifest.expected + " matched.");
  if (report.baseline) lines.push("Baseline: " + report.baseline.new.length + " new, " + report.baseline.existing
    + " existing, " + report.baseline.resolved.length + " resolved.");
  if (report.exposure?.length) {
    lines.push("", "INTERNAL FILES");
    for (const item of report.exposure) {
      const evidence = item.evidence ? " (HTTP " + (item.evidence.status ?? "unavailable") + ")" : " (local rule assessment)";
      lines.push(item.path + " — " + item.access + evidence);
    }
  }
  if (report.internalFiles?.length) {
    const groups = [
      ["public", "PUBLIC FILES"], ["restricted", "RESTRICTED PATHS"],
      ["unavailable", "UNAVAILABLE PATHS"], ["fallback", "FALLBACK RESPONSES"],
      ["unverified", "UNVERIFIED PATHS"],
    ];
    for (const [state, title] of groups) {
      const items = report.internalFiles.filter((item) => item.access === state);
      if (!items.length) continue;
      lines.push("", "────────────────────────────────", title + " — " + items.length, "");
      for (const item of items) {
        lines.push("  HTTP " + (item.evidence.status ?? "unknown") + "  " + item.path);
        if (item.discovery) lines.push("    Discovered in " + item.discovery.source);
        if (item.evidence.reason) lines.push("    " + item.evidence.reason);
      }
      if (state === "public") lines.push("", "  Action: Review these files and restrict access where needed.");
      if (state === "restricted") lines.push("",
        "  Access is restricted. HTTP 403 does not confirm that a file exists at this path.");
    }
    lines.push("", "────────────────────────────────", "SCAN COVERAGE", "",
      "  Pages checked       " + report.pagesScanned,
      "  Linked URLs checked " + report.filesScanned,
      "  Internal paths      " + report.internalFiles.length,
      "  HTTP requests       " + http.requests + " / " + http.maxRequests,
      "  Downloaded          " + (http.bytesRead / 1048576).toFixed(1) + " MiB",
      "  External skipped    " + http.externalSkipped,
      "  Limited requests    " + http.skipped,
      "  Crawl-limit skipped " + (http.pageLimitSkipped + http.queueLimitSkipped),
      "", "  Internal checks cover common paths, configured additions, and paths discovered in site content.");
  }
  for (const level of ["error", "warning"]) {
    const groupedCodes = report.internalFiles?.length
      ? new Set(["live-internal-file", "live-internal-unverified"]) : new Set();
    const findings = report.findings.filter((finding) => finding.level === level && !groupedCodes.has(finding.code));
    if (!findings.length) continue;
    lines.push("", level.toUpperCase() + "S");
    for (const finding of findings) {
      const evidence = finding.evidence ?? {};
      const source = evidence.status ? "HTTP " + evidence.status : evidence.source ?? "local";
      lines.push(finding.file + " [" + finding.code + "; " + source + "] " + finding.message);
      if (finding.code === "confirmed-exposure" || finding.code === "exposed-file") {
        lines.push("  Fix: Remove this file from the publish output or restrict public access on the server.");
      } else if (finding.code.startsWith("manifest-")) {
        lines.push("  Fix: Publish the manifest and asset bytes from the same build.");
      } else if (finding.code === "possible-secret") {
        lines.push("  Fix: Move sensitive values out of deployable files and review their exposure.");
      } else if (finding.code === "missing-asset-reference" || finding.code === "live-resource-status") {
        lines.push("  Fix: Correct the reference or publish the expected resource.");
      }
    }
  }
  return lines.join("\n");
}
