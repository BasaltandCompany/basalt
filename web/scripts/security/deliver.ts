#!/usr/bin/env bun
// Delivers a rendered report to the Basalt portal: uploads HTML + PDF to the
// private `security-reports` Supabase Storage bucket and inserts a row into
// `security_reports`. Plain fetch — no SDK, service-role key stays in CI secrets.
//   bun deliver.ts --client <slug> [--date YYYY-MM-DD] [--reports-dir DIR] [--verdict "..."]
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Exits 0 with a log line when the
// client has no basaltCompanyId (report stays repo-only); exits 1 on config/upload errors.
import fs from "node:fs/promises";
import path from "node:path";

async function main() {
  const argv = process.argv.slice(2);
  const argOf = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const slug = argOf("--client");
  if (!slug) {
    console.error("usage: bun deliver.ts --client <slug> [--date YYYY-MM-DD] [--reports-dir DIR] [--verdict \"...\"]");
    process.exit(1);
  }
  const date = argOf("--date") ?? new Date().toISOString().slice(0, 10);
  const verdict = argOf("--verdict") ?? "";
  const reportsDir = path.join(argOf("--reports-dir") ?? path.join(process.cwd(), "security-reports"), slug);

  const skillDir = import.meta.dir;
  // --manifest overrides the committed clients.json (matches scan.ts --manifest)
  const manifestPath = argOf("--manifest") ?? path.join(skillDir, "assets", "clients.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const client = manifest.clients.find((c: any) => c.slug === slug);
  if (!client) {
    console.error(`deliver: unknown client "${slug}"`);
    process.exit(1);
  }
  const companyId = client.basaltCompanyId as string | undefined;
  if (!companyId) {
    console.log(`deliver: ${slug} has no basaltCompanyId in clients.json — skipping portal delivery`);
    return;
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("deliver: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set");
    process.exit(1);
  }

  const html = await fs.readFile(path.join(reportsDir, `${date}.html`));
  const pdf = await fs.readFile(path.join(reportsDir, `${date}.pdf`));
  const htmlPath = `${companyId}/${date}/report.html`;
  const pdfPath = `${companyId}/${date}/report.pdf`;
  const headers = { Authorization: `Bearer ${key}`, "x-upsert": "true" };

  for (const [objectPath, body, type] of [
    [htmlPath, html, "text/html"],
    [pdfPath, pdf, "application/pdf"],
  ] as const) {
    const res = await fetch(`${url}/storage/v1/object/security-reports/${objectPath}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": type },
      body: body as unknown as BodyInit,
    });
    if (!res.ok) {
      console.error(`deliver: storage upload failed for ${objectPath}: HTTP ${res.status} ${await res.text()}`);
      process.exit(1);
    }
  }

  const findings = JSON.parse(await fs.readFile(path.join(reportsDir, `${date}.findings.json`), "utf8"));
  const d = findings.delta;
  const summary = {
    open: findings.findings.length,
    new: d.new.length,
    fixed: d.fixed.length,
    accepted: d.accepted.length,
    kev: findings.findings.filter((f: any) => /ACTIVELY EXPLOITED/.test(f.title)).length,
  };
  const row = {
    company_id: companyId,
    week_of: date,
    title: `Security report — week of ${date}`,
    verdict,
    summary,
    html_path: htmlPath,
    pdf_path: pdfPath,
  };
  // on_conflict + resolution=merge-duplicates = true upsert on uq_security_reports_company_week
  const res = await fetch(`${url}/rest/v1/security_reports?on_conflict=company_id,week_of`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      apikey: key,
      "Content-Type": "application/json",
      // upsert on uq_security_reports_company_week — same-week re-runs overwrite
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) {
    console.error(`deliver: row insert failed: HTTP ${res.status} ${await res.text()}`);
    process.exit(1);
  }
  console.log(`delivered: ${htmlPath} (+row in security_reports, summary ${JSON.stringify(summary)})`);
}

main();
