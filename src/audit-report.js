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
  if (http) {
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
    lines.push("", "COMMON INTERNAL PATHS (" + report.internalFiles.length + " checked)");
    for (const item of report.internalFiles) {
      lines.push(item.path + " — " + item.access + " (HTTP " + (item.evidence.status ?? "unavailable") + ")");
    }
    lines.push("Coverage uses a fixed list of common paths. Other internal filenames may exist.");
  }
  for (const level of ["error", "warning"]) {
    const findings = report.findings.filter((finding) => finding.level === level);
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
