#!/usr/bin/env bun
// Renders a scan run's findings.json into the client-facing Basalt-branded HTML report.
//   bun report.ts --client <slug> [--date YYYY-MM-DD] [--reports-dir DIR] [--verdict "..."]
// PDF comes separately from headless chrome (--print-to-pdf), see .github/workflows.
import fs from "node:fs/promises";
import path from "node:path";

type Severity = "critical" | "high" | "medium" | "low" | "info";

interface Finding {
  fingerprint: string;
  source: string;
  severity: Severity;
  title: string;
  where: string;
  detail: string;
  fix: string;
}

interface DeltaItem {
  fp: string;
  title: string;
  severity: Severity;
  source: string;
}

export interface ReportData {
  client: { slug: string; label: string };
  date: string;
  generatedAt?: string;
  scope: { repos: string[]; sites: { url: string; active: boolean }[] };
  sectionsRun: string[];
  findings: Finding[];
  delta: { new: DeltaItem[]; open: DeltaItem[]; fixed: DeltaItem[]; accepted: DeltaItem[] };
  failures: string[];
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// Minimal markdown for finding text: **bold** and `code`, after escaping.
const md = (s: string) =>
  esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");

const SEV_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

export function renderHtml(data: ReportData, brand: any, verdict?: string): string {
  const live = data.findings.filter((f) => !data.delta.accepted.some((a) => a.fp === f.fingerprint));
  const bySev = (a: Finding, b: Finding) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity);
  const doNow = live.filter((f) => f.source !== "infra").sort(bySev);
  const cveWatch = live.filter((f) => f.source === "infra").sort(bySev);
  const kevCount = data.findings.filter((f) => /ACTIVELY EXPLOITED/.test(f.title)).length;
  const newFps = new Set(data.delta.new.map((d) => d.fp));
  const firstRun = data.delta.fixed.length === 0 && data.delta.open.length === 0 && data.delta.new.length > 0;
  const verdictLine =
    verdict ??
    (kevCount > 0
      ? `${kevCount} actively-exploited CVE${kevCount === 1 ? "" : "s"} affect${kevCount === 1 ? "s" : ""} your systems — patch this week.`
      : `Automated scan: ${live.length} open finding${live.length === 1 ? "" : "s"}, ${data.delta.new.length} new this week, ${data.delta.fixed.length} fixed.`);
  const urgent = kevCount > 0 || doNow.some((f) => f.severity === "critical");

  const chip = (f: Finding) => `<span class="chip sev-${f.severity}">${f.severity.toUpperCase()}</span>`;
  const statusChip = (f: Finding) =>
    newFps.has(f.fingerprint) ? `<span class="chip status-new">NEW</span>` : `<span class="chip status-open">STILL OPEN</span>`;
  const srcChip = (f: Finding) => `<span class="chip src">${esc(f.source.toUpperCase())}</span>`;

  const findingCard = (f: Finding, showStatus: boolean) => `
  <div class="finding">
    <div class="fhead">
      ${chip(f)}${srcChip(f)}${showStatus ? statusChip(f) : ""}
    </div>
    <div class="ftitle">${md(f.title)}</div>
    <div class="fmeta">${esc(f.where)}</div>
    <p class="fdetail">${md(f.detail)}</p>
    <div class="fix"><span class="fixlabel">Fix</span><p>${md(f.fix)}</p></div>
  </div>`;

  const stat = (num: string | number, label: string, cls = "") =>
    `<div class="stat ${cls}"><div class="statnum">${num}</div><div class="statlabel">${esc(label)}</div></div>`;

  const sectionCounts = Object.fromEntries(
    data.sectionsRun.map((s) => [s, data.findings.filter((f) => f.source === s).length]),
  );

  const cveSection =
    !data.infraDeclared
      ? ""
      : `
  <h2>Infrastructure CVE watch</h2>
  <p class="sectionnote">CVEs updated this week against the systems declared for you in the scan manifest.</p>` +
        (cveWatch.length ? cveWatch.map((f) => findingCard(f, true)).join("") : `<p class="clean">No new CVEs affected your declared systems this week. ✔</p>`);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(brand.company)} — Security Report — ${esc(data.client.label)} — ${esc(data.date)}</title>
<style>
  :root {
    --bg: ${brand.background}; --fg: ${brand.foreground}; --card: ${brand.card};
    --muted: ${brand.muted}; --mutedfg: ${brand.mutedForeground}; --border: ${brand.border};
    --signal: ${brand.signal};
    --serif: ${brand.fontSerif}; --sans: ${brand.fontSans};
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { background: var(--bg); color: var(--fg); font-family: var(--sans); font-size: 15px; line-height: 1.55; }
  .page { max-width: 820px; margin: 0 auto; padding: 48px 28px 64px; }
  .brand { font-size: 12px; letter-spacing: 0.22em; text-transform: uppercase; color: var(--mutedfg); }
  .rule { border: 0; border-top: 1px solid var(--border); margin: 14px 0 28px; }
  h1 { font-family: var(--serif); font-weight: 500; font-size: 40px; line-height: 1.1; }
  .docline { color: var(--mutedfg); margin-top: 6px; font-size: 14px; }
  .verdict { border-left: 3px solid ${urgent ? "var(--signal)" : "var(--border)"}; background: var(--card); padding: 16px 18px; margin: 28px 0 32px; font-size: 16px; }
  h2 { font-family: var(--serif); font-weight: 500; font-size: 26px; margin: 40px 0 12px; padding-bottom: 8px; border-bottom: 1px solid var(--border); }
  .sectionnote { color: var(--mutedfg); font-size: 13px; margin-bottom: 14px; }
  .clean { color: var(--mutedfg); }
  .glance { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1px; background: var(--border); border: 1px solid var(--border); margin: 8px 0 10px; }
  .stat { background: var(--card); padding: 14px 16px; }
  .statnum { font-family: var(--serif); font-size: 30px; line-height: 1; }
  .statlabel { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--mutedfg); margin-top: 6px; }
  .baselinenote { color: var(--mutedfg); font-size: 13px; margin-bottom: 6px; }
  .finding { background: var(--card); border: 1px solid var(--border); padding: 18px; margin: 14px 0; }
  .fhead { display: flex; gap: 8px; flex-wrap: wrap; }
  .chip { font-size: 10px; letter-spacing: 0.14em; padding: 3px 8px; border: 1px solid var(--border); color: var(--mutedfg); }
  .chip.sev-critical { background: var(--signal); border-color: var(--signal); color: #fff; font-weight: 600; }
  .chip.sev-high { border-color: var(--fg); color: var(--fg); }
  .chip.sev-medium { background: var(--muted); }
  .chip.sev-low, .chip.sev-info { color: var(--mutedfg); }
  .chip.status-new { border-color: var(--fg); color: var(--fg); font-weight: 600; }
  .chip.src { border-style: dashed; }
  .ftitle { margin-top: 10px; font-size: 16px; }
  .fmeta { color: var(--mutedfg); font-size: 12px; margin-top: 2px; }
  .fdetail { margin-top: 10px; font-size: 14px; color: var(--fg); }
  .fix { margin-top: 12px; border-top: 1px solid var(--border); padding-top: 10px; }
  .fixlabel { font-size: 10px; letter-spacing: 0.2em; text-transform: uppercase; color: var(--mutedfg); }
  .fix p { margin-top: 4px; font-size: 14px; }
  code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 13px; background: var(--muted); padding: 1px 5px; }
  ul.deltalist { list-style: none; }
  ul.deltalist li { padding: 6px 0; border-bottom: 1px solid var(--border); font-size: 14px; }
  ul.deltalist li.ok::before { content: "✓ "; color: var(--mutedfg); }
  .appendix { margin-top: 48px; font-size: 13px; color: var(--mutedfg); }
  .appendix h2 { font-size: 20px; color: var(--fg); }
  .appendix li { margin: 4px 0 4px 18px; }
  .footer { margin-top: 56px; padding-top: 16px; border-top: 1px solid var(--border); color: var(--mutedfg); font-size: 12px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
  @media print { @page { margin: 12mm; } body { font-size: 13px; } .page { padding: 0; max-width: none; } }
</style>
</head>
<body>
<div class="page">
  <div class="brand">${esc(brand.company)}</div>
  <hr class="rule">
  <h1>Security Report</h1>
  <div class="docline">${esc(data.client.label)} · week of ${esc(data.date)}</div>
  <div class="verdict">${esc(verdictLine)}</div>

  <h2>This week at a glance</h2>
  ${firstRun ? `<p class="baselinenote">First report — every finding below is new; this is your baseline.</p>` : ""}
  <div class="glance">
    ${stat(live.length, "open findings")}
    ${stat("+" + data.delta.new.length, "new this week")}
    ${stat(data.delta.fixed.length, "fixed")}
    ${stat(data.delta.accepted.length, "accepted residuals")}
  </div>

  <h2>Do now</h2>
  <p class="sectionnote">Highest real-world risk first. Every finding carries a concrete fix.</p>
  ${doNow.length ? doNow.map((f) => findingCard(f, true)).join("") : `<p class="clean">No code or website findings this week. ✔</p>`}
${cveSection}
${data.delta.fixed.length ? `
  <h2>Fixed this week</h2>
  <ul class="deltalist">${data.delta.fixed.map((d) => `<li class="ok">${esc(d.title)}</li>`).join("")}</ul>` : ""}
${data.delta.accepted.length ? `
  <h2>Accepted residuals</h2>
  <p class="sectionnote">Known and deliberately accepted — listed so they stop re-alarming. No action needed.</p>
  <ul class="deltalist">${data.delta.accepted.map((d) => `<li>${esc(d.title)}</li>`).join("")}</ul>` : ""}

  <div class="appendix">
    <h2>Appendix — scan coverage</h2>
    <ul>
      <li>Repos: ${data.scope.repos.map(esc).join(", ") || "none"}</li>
      <li>Sites: ${data.scope.sites.map((s) => esc(s.url) + (s.active ? " (active)" : " (passive)")).join(", ") || "none"}</li>
      <li>Sections run: ${data.sectionsRun.map((s) => `${esc(s)} (${sectionCounts[s] ?? 0} findings)`).join(", ")}</li>
    </ul>
    <h2>Appendix — scan failures</h2>
    ${data.failures.length ? `<ul>${data.failures.map((f) => `<li>${esc(f)}</li>`).join("")}</ul><p>A failed scan is not a clean scan — treated as unknown, not passed.</p>` : `<p class="clean">None — all scans completed.</p>`}
  </div>

  <div class="footer">
    <span>${esc(brand.footerNote ?? brand.company)}</span>
    <span>Generated ${esc(data.generatedAt ?? data.date)} · passive scans only, active scans require consent</span>
  </div>
</div>
</body>
</html>`;
}

async function main() {
  const argv = process.argv.slice(2);
  const argOf = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const slug = argOf("--client");
  if (!slug) {
    console.error("usage: bun report.ts --client <slug> [--date YYYY-MM-DD] [--reports-dir DIR] [--verdict \"...\"]");
    process.exit(1);
  }
  const date = argOf("--date") ?? new Date().toISOString().slice(0, 10);
  const reportsDir = path.join(argOf("--reports-dir") ?? path.join(process.cwd(), "security-reports"), slug);
  const skillDir = import.meta.dir;
  const brand = JSON.parse(await fs.readFile(path.join(skillDir, "assets", "brand.json"), "utf8"));
  const data: ReportData = JSON.parse(await fs.readFile(path.join(reportsDir, `${date}.findings.json`), "utf8"));
  const html = renderHtml(data, brand, argOf("--verdict"));
  const outPath = path.join(reportsDir, `${date}.html`);
  await fs.writeFile(outPath, html);
  console.log(`report: ${outPath}`);
}

if (import.meta.main) main();
