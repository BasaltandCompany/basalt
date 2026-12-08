#!/usr/bin/env bun
// security-scanner: mechanical scan battery + dedupe + report scaffold.
// The agent does triage (see ../SKILL.md); this script never needs an API key.
//
//   bun scan.ts --client <slug> [--only deps,secrets,sast,rls,web,infra,gh] [--yes-active] [--selftest]
//
// Exit codes: 0 = ran (findings may exist, they live in the scaffold), 1 = config/tool error.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createSign } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { renderHtml } from "./report.ts";

const run = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

// ---------- types ----------

type Section = "deps" | "secrets" | "sast" | "rls" | "web" | "infra" | "gh";
type Severity = "critical" | "high" | "medium" | "low" | "info";
type Status = "new" | "open" | "fixed" | "accepted";

interface Finding {
  fingerprint: string;
  source: Section;
  severity: Severity;
  title: string;
  where: string; // repo/file/site the finding came from
  detail: string;
  fix: string; // deterministic fix text (agent may upgrade it)
}

interface StateRecord {
  status: Status;
  source: Section;
  severity: Severity;
  title: string;
  where: string;
  firstSeen: string;
  lastSeen: string;
  fixedSeen?: string;
}

type State = Record<string, StateRecord>;

interface ClientConfig {
  slug: string;
  label: string;
  repos: string[];
  sites: { url: string; activeScan?: boolean }[];
  // Declared on-prem/hosted systems for the keyless CVE watch (NVD + CISA KEV).
  infra?: { label: string; cpe: string }[];
  // Basalt portal company id — reports with this set are delivered to /portal/security.
  basaltCompanyId?: string;
}

interface Delta {
  newFps: string[];
  openFps: string[];
  fixedFps: string[];
  acceptedFps: string[];
}

// ---------- helpers ----------

const today = () => new Date().toISOString().slice(0, 10);

async function exists(p: string) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}


// Run a command; return stdout. `okCodes` = exit codes that still count as success
// (osv-scanner/gitleaks exit 1 when findings exist).
async function sh(cmd: string, args: string[], okCodes: number[] = [0], cwd?: string, extraEnv?: Record<string, string>) {
  try {
    const { stdout } = await run(cmd, args, {
      maxBuffer: MAX_BUFFER,
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...extraEnv },
      timeout: 900_000,
    });
    return { stdout, code: 0 };
  } catch (e: any) {
    const code = e.code ?? e.exitCode ?? 1;
    if (okCodes.includes(code) && (e.stdout !== undefined)) {
      return { stdout: e.stdout as string, code };
    }
    const err = ((e.stderr ?? "") + " " + (e.message ?? "")).trim().slice(0, 400);
    throw new Error(`${cmd} failed (exit ${code}): ${err}`);
  }
}

async function toolVersion(cmd: string): Promise<string | null> {
  try {
    const { stdout } = await run(cmd, ["--version"], { timeout: 30_000 });
    return stdout.trim();
  } catch {
    try {
      // gitleaks v2 prints version with `gitleaks version`
      const { stdout } = await run(cmd, ["version"], { timeout: 10_000 });
      return stdout.trim();
    } catch {
      return null;
    }
  }
}

const majorOf = (v: string | null) => {
  const m = v?.match(/(\d+)\.\d+/);
  return m ? parseInt(m[1], 10) : 0;
};

// ---------- dedupe (pure, selftestable) ----------

export function reconcile(
  state: State,
  current: Finding[],
  day: string,
  sectionsRun?: Set<Section>, // partial runs (--only) must not fixed-mark sections they skipped
): { state: State; delta: Delta } {
  const next: State = { ...state };
  const delta: Delta = { newFps: [], openFps: [], fixedFps: [], acceptedFps: [] };
  const cur = new Set(current.map((f) => f.fingerprint));
  for (const f of current) {
    const rec = next[f.fingerprint];
    if (!rec) {
      next[f.fingerprint] = {
        status: "new", source: f.source, severity: f.severity, title: f.title, where: f.where,
        firstSeen: day, lastSeen: day,
      };
      delta.newFps.push(f.fingerprint);
    } else if (rec.status === "accepted") {
      rec.lastSeen = day;
      delta.acceptedFps.push(f.fingerprint);
    } else {
      rec.status = "open"; // open, or reopened after fixed
      rec.lastSeen = day;
      rec.severity = f.severity;
      rec.title = f.title;
      delta.openFps.push(f.fingerprint);
    }
  }
  for (const [fp, rec] of Object.entries(state)) {
    if (!cur.has(fp) && rec.status !== "fixed" && (!sectionsRun || sectionsRun.has(rec.source))) {
      next[fp] = { ...rec, status: "fixed", fixedSeen: day };
      delta.fixedFps.push(fp);
    }
  }
  return { state: next, delta };
}

export function dedupeByFingerprint(findings: Finding[]): Finding[] {
  const seen = new Map<string, Finding>();
  for (const f of findings) if (!seen.has(f.fingerprint)) seen.set(f.fingerprint, f);
  return [...seen.values()];
}

export function depsFp(name: string, version: string, vulnId: string) {
  return `deps:${name}@${version}:${vulnId}`;
}

// ---------- battery sections ----------

function fixedFromVuln(vuln: any, pkgName: string): string | null {
  for (const aff of vuln.affected ?? []) {
    if (aff.package?.name !== pkgName) continue;
    for (const range of aff.ranges ?? []) {
      const events = range.events ?? [];
      const fixes = events.filter((e: any) => e.fixed).map((e: any) => e.fixed);
      if (fixes.length) return fixes[fixes.length - 1];
    }
  }
  return null;
}

function severityFromVuln(vuln: any): Severity {
	// OSV shapes vary: severity may be a string ("HIGH"), an array of typed
	// score objects ([{type:"CVSS_V3", score:"7.5"}]), or absent.
	const raw = vuln.database_specific?.severity ?? vuln.severity;
	let s = typeof raw === "string" ? raw.toLowerCase() : "";
	if (!s && Array.isArray(raw)) {
		for (const entry of raw) {
			const score = typeof entry?.score === "string" && entry.type?.startsWith("CVSS") ? Number.parseFloat(entry.score) : Number.NaN;
			if (Number.isFinite(score)) {
				// CVSS v3/v4 qualitative bands
				s = score >= 9 ? "critical" : score >= 7 ? "high" : score >= 4 ? "medium" : "low";
				break;
			}
		}
	}
	if (s.includes("critical")) return "critical";
	if (s.includes("high")) return "high";
  if (s.includes("low")) return "low";
  return "medium"; // moderate/medium/unknown
}

async function scanDeps(repoDir: string, repoName: string): Promise<Finding[]> {
  const ver = await toolVersion("osv-scanner");
  const args = majorOf(ver ?? "") >= 2
    ? ["scan", "--recursive", "--format", "json", repoDir]
    : ["--recursive", "--format", "json", repoDir];
  // exit 1 = vulnerabilities found; JSON still on stdout
  const { stdout } = await sh("osv-scanner", args, [0, 1]);
  const out = JSON.parse(stdout || "{}");
  const findings: Finding[] = [];
  for (const result of out.results ?? []) {
    for (const pkg of result.packages ?? []) {
      const { name, version } = pkg.package ?? {};
      if (!name || !version) continue;
      for (const vuln of pkg.vulnerabilities ?? []) {
        const id = vuln.id ?? "UNKNOWN";
        const fixed = fixedFromVuln(vuln, name);
        findings.push({
          fingerprint: depsFp(name, version, id),
          source: "deps",
          severity: severityFromVuln(vuln),
          title: `${name}@${version} — ${id}${fixed ? ` (fixed in ${fixed})` : ""}`,
          where: repoName,
          detail: (vuln.summary ?? vuln.details ?? "vulnerable dependency").slice(0, 300),
          fix: fixed
            ? `Update \`${name}\` to **${fixed}** or later. Bump the version requirement, install, commit the updated lockfile, and redeploy.`
            : `No fixed release exists yet for \`${name}\`. Check upstream issues for a patch; consider removing or replacing the dependency.`,
        });
      }
    }
  }
  return findings;
}

async function scanSecrets(repoDir: string, repoName: string, tmp: string): Promise<Finding[]> {
  const ver = await toolVersion("gitleaks");
  const report = path.join(tmp, `gitleaks-${repoName}.json`);
  const args =
    majorOf(ver ?? "") >= 2
      ? ["git", repoDir, "--report-format", "json", "--report-path", report, "--redact", "--no-banner"]
      : ["detect", "--source", repoDir, "--report-format", "json", "--report-path", report, "--redact", "--no-banner"];
  // exit 1 = leaks found
  await sh("gitleaks", args, [0, 1]);
  const raw = await fs.readFile(report, "utf8").catch(() => "[]");
  const leaks = JSON.parse(raw || "[]");
  return leaks.map((l: any) => ({
    fingerprint: `secrets:${l.Fingerprint ?? `${l.RuleID}:${l.File}:${l.Commit}`}`,
    source: "secrets" as const,
    severity: "high" as Severity,
    title: `Secret in git history: ${l.Description ?? l.RuleID} (${l.File ?? "?"})`,
    where: repoName,
    detail: `Committed around ${l.Commit ?? "?"}. Value redacted — see the file/commit for context.`,
    fix: "Rotate this secret first (revoke at the provider, issue a new one, update the deploy environment). Then decide whether history rewrite is worth it — rotation alone removes the risk.",
  }));
}

const SEMGREP_SEV: Record<string, Severity> = { ERROR: "high", WARNING: "medium", INFO: "low" };

async function scanSast(repoDir: string, repoName: string): Promise<Finding[]> {
  const { stdout } = await sh(
    "semgrep",
    [
      "scan", "--json", "--metrics=off", "--quiet",
      "--config", "p/owasp-top-ten", "--config", "p/typescript", "--config", "p/dockerfile",
      "--config", "p/security-audit", "--config", "p/nodejs",
      repoDir,
    ],
    [0, 1, 2],
  );
  const out = JSON.parse(stdout || "{}");
  return (out.results ?? []).map((r: any) => {
    const rel = path.relative(repoDir, r.path ?? ""); // semgrep reports the absolute temp path
    return {
    fingerprint: `sast:${r.check_id}:${rel}`,
    source: "sast" as const,
    severity: SEMGREP_SEV[r.extra?.severity] ?? "medium",
    title: `${r.check_id} — ${rel}:${r.start?.line ?? "?"}`,
    where: repoName,
    detail: (r.extra?.message ?? "").slice(0, 300),
    fix: `Review ${repoName}/${rel} around line ${r.start?.line ?? "?"}. Confirm whether the flagged pattern is reachable with untrusted input; if yes, fix the code, if no, document why it is safe (triage note).`,
    };
  });
}

// ---------- RLS lint (pure TS, only when supabase/migrations exists) ----------

async function walkCodeFiles(dir: string, out: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 6) return out;
  const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", ".turbo"]);
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) await walkCodeFiles(path.join(dir, e.name), out, depth + 1);
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|html)$/.test(e.name)) {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

export function lintRlsSql(sql: string): { missing: string[]; broad: string[] } {
  const missing: string[] = [];
  const broad: string[] = [];
  const tables = new Set<string>();
  const enabled = new Set<string>();
  const norm = (t: string) => t.replace(/["'`]/g, "").toLowerCase();

  for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?([\w."'`]+)/gi)) {
    tables.add(norm(m[1]));
  }
  for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w."'`]+)\s+enable\s+row\s+level\s+security/gi)) {
    enabled.add(norm(m[1]));
  }
  for (const t of tables) {
    if (!enabled.has(t)) missing.push(t);
  }
  // Broad policies: granted to anon/public/authenticated with using(true)/with check(true)
  for (const m of sql.matchAll(
    /create\s+policy\s+"([^"]+)"\s+on\s+([\w."'`]+)([^;]*?);/gis,
  )) {
    const [, policy, table, body] = m;
    const roles = body.match(/\bto\s+([\w\s,]+?)(?=\bfor\b|\busing\b|\bwith\b|$)/i)?.[1] ?? "";
    const openRole = /\b(anon|public|authenticated)\b/i.test(roles);
    const wideOpen = /using\s*\(\s*true\s*\)|with\s+check\s*\(\s*true\s*\)/i.test(body);
    if (openRole && wideOpen) broad.push(`${norm(table)}."${policy}"`);
  }
  return { missing, broad };
}

async function scanRls(repoDir: string, repoName: string): Promise<Finding[]> {
  const migDir = path.join(repoDir, "supabase", "migrations");
  if (!(await exists(migDir))) return [];
  const findings: Finding[] = [];
  const files = (await fs.readdir(migDir)).filter((f) => f.endsWith(".sql")).sort();
  let sql = "";
  for (const f of files) sql += `\n-- ${f}\n` + (await fs.readFile(path.join(migDir, f), "utf8"));
  const { missing, broad } = lintRlsSql(sql);
  for (const t of missing) {
    findings.push({
      fingerprint: `rls:${repoName}:${t}`,
      source: "rls",
      severity: "high",
      title: `Table ${t} has no ENABLE ROW LEVEL SECURITY`,
      where: repoName,
      detail: "Without RLS the table's rows follow each role's default table privileges — often wide open to anon/authenticated keys.",
      fix: `Run: \`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;\` then add restrictive policies (see fix-playbook.md).`,
    });
  }
  for (const b of broad) {
    findings.push({
      fingerprint: `rls-broad:${repoName}:${b}`,
      source: "rls",
      severity: "high",
      title: `Overly broad RLS policy: ${b}`,
      where: repoName,
      detail: "A policy granted to anon/public/authenticated uses using(true) or with check(true) — that role can read or write every row.",
      fix: "Narrow the policy to specific columns/rows (or a JWT claim check), or restrict it to the service role only. See fix-playbook.md for templates.",
    });
  }
  // service_role key referenced outside supabase/ — could leak a bypass-all key to clients
  for (const f of await walkCodeFiles(repoDir)) {
    const rel = path.relative(repoDir, f);
    if (rel.startsWith("supabase/") || rel.startsWith("docs/")) continue;
    const content = await fs.readFile(f, "utf8").catch(() => "");
    if (/service_role/i.test(content)) {
      findings.push({
        fingerprint: `rls-role:${repoName}:${rel}`,
        source: "rls",
        severity: "high",
        title: `service_role referenced in ${rel}`,
        where: repoName,
        detail: "The service role bypasses RLS entirely. If this file (or the key) can reach a browser bundle, RLS protections don't apply.",
        fix: "Verify this reference is server-only (API route / server component, key from env, never NEXT_PUBLIC_*). If it reaches client code, remove it and proxy through a server route.",
      });
    }
  }
  return findings;
}

const ZAP_RISK: Record<string, Severity> = { "3": "high", "2": "medium", "1": "low", "0": "info" };

async function scanSite(site: { url: string; activeScan?: boolean }, tmp: string): Promise<Finding[]> {
  const wrk = path.join(tmp, `zap-${site.url.replace(/[^a-z0-9]+/gi, "_")}`);
  await fs.mkdir(wrk, { recursive: true });
  await sh("docker", ["pull", "-q", "zaproxy/zap-stable"]);
  const script = site.activeScan ? "zap-full-scan.py" : "zap-baseline.py";
  const { stdout } = await sh(
    "docker",
    // --user 0:0: ZAP image runs as uid 1000 but can't write the host-mounted
    // runner-owned workdir (AccessDeniedException on zap.json) — root is fine in a throwaway --rm container
    ["run", "--rm", "--user", "0:0", "-v", `${wrk}:/zap/wrk/:rw`, "zaproxy/zap-stable", script,
      "-t", site.url, "-J", "zap.json", "-I"],
    [0, 1, 2, 3], // baseline exits nonzero when alerts found; we parse JSON instead
  );
  const report = path.join(wrk, "zap.json");
  const raw = await fs.readFile(report, "utf8").catch(() => {
    throw new Error(`ZAP produced no report for ${site.url}. Last output: ${stdout.slice(-300)}`);
  });
  const out = JSON.parse(raw);
  const findings: Finding[] = [];
  for (const s of out.site ?? []) {
    for (const a of s.alerts ?? []) {
      const risk = String(a.riskcode ?? "1");
      if (risk === "0" || a.riskdesc?.startsWith("Informational")) continue; // skip informational noise
      findings.push({
        fingerprint: `web:${a.pluginid}:${site.url}`,
        source: "web",
        severity: ZAP_RISK[risk] ?? "low",
        title: `${a.name} (risk ${risk}/3)`,
        where: site.url,
        detail: (a.desc ?? "").replace(/<[^>]+>/g, "").slice(0, 400),
        fix: (a.solution ?? "").replace(/<[^>]+>/g, "").slice(0, 400) || "See the OWASP reference for this alert and apply the recommended mitigation.",
      });
    }
  }
  return findings;
}

// ---------- infra CVE watch (keyless: NVD 2.0 + CISA KEV) ----------

const NVD_API = "https://services.nvd.nist.gov/rest/json/cves/2.0";
const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url: string, isNvd: boolean): Promise<any> {
  // NVD keyless allows 5 requests / 30 s — caller spaces calls 6 s apart; one 429 retry here.
  for (let attempt = 0; ; attempt++) {
    if (attempt > 0) {
      if (!isNvd) throw new Error(`${url} failed`);
      await sleep(30_000);
    }
    const res = await fetch(url, { headers: { "User-Agent": "basalt-security-scanner" } });
    if (res.status === 429 && isNvd && attempt === 0) continue;
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    return res.json();
  }
}

const cpeProduct = (cpe: string) => cpe.split(":").slice(3, 5).join(":").toLowerCase();

function cvssSeverity(vuln: any): Severity {
  const m = vuln.metrics ?? {};
  const first = [...(m.cvssMetricV31 ?? []), ...(m.cvssMetricV30 ?? []), ...(m.cvssMetricV2 ?? [])][0];
  const s: string = first?.cvssData?.baseSeverity ?? "";
  return severityFromVuln({ severity: s });
}

export function applyKev(f: Finding, dateAdded?: string): Finding {
  const listed = dateAdded ? ` (listed ${dateAdded})` : "";
  return {
    ...f,
    severity: "critical",
    title: `${f.title} — ACTIVELY EXPLOITED${listed}`,
    detail: `${f.detail} Present in CISA's Known Exploited Vulnerabilities catalog — attacks observed in the wild.`,
    fix: `Treat as urgent: this CVE is being exploited now, not just disclosed. Update ${f.where} to a patched release within days. ${f.fix}`,
  };
}

export function nvdToFindings(resp: any, entry: { label: string; cpe?: string }): Finding[] {
  const out: Finding[] = [];
  for (const item of resp.vulnerabilities ?? []) {
    const v = item.cve ?? {};
    if (!v.id) continue;
    const desc = (v.descriptions ?? []).find((d: any) => d.lang === "en")?.value ?? "No English description.";
    const published = String(v.published ?? "").slice(0, 10);
    out.push({
      fingerprint: `cve:${v.id}:${entry.cpe ?? entry.label}`,
      source: "infra",
      severity: cvssSeverity(v),
      title: `${v.id} — ${entry.label}`,
      where: entry.label,
      detail: `${desc.slice(0, 300)}${published ? ` (published ${published})` : ""}`,
      fix: `Check the vendor advisory for ${v.id} and update ${entry.label} to a patched release. If ${entry.label} does not actually run the affected component, mark it accepted in triage with a reason.`,
    });
  }
  return out;
}

async function scanInfra(client: ClientConfig, stateDir: string): Promise<Finding[]> {
  const entries = client.infra ?? [];
  if (!entries.length) return [];
  // Look back since the last successful infra scan (default 7 days). NVD keyless caps ranges at 120 days.
  const metaPath = path.join(stateDir, "meta.json");
  const meta = await fs.readFile(metaPath, "utf8").then(JSON.parse).catch(() => ({} as any));
  const prev = Date.parse(meta.lastInfraScan ?? "");
  const end = new Date();
  const start = new Date(
    Number.isFinite(prev) && prev < end.getTime()
      ? Math.max(prev, end.getTime() - 120 * 86400_000)
      : end.getTime() - 7 * 86400_000,
  );
  const iso = (d: Date) => d.toISOString();
  const kev = await fetchJson(KEV_URL, false);
  const kevByCve = new Map<string, string>((kev.vulnerabilities ?? []).map((k: any) => [k.cveID, k.dateAdded]));
  const kevRecent = [...kevByCve].filter(([, d]) => Date.parse(d) >= start.getTime()).map(([id]) => id);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const url = `${NVD_API}?cpeName=${encodeURIComponent(entry.cpe)}&lastModStartDate=${encodeURIComponent(iso(start))}&lastModEndDate=${encodeURIComponent(iso(end))}`;
    await sleep(6_000); // stay inside the keyless 5-per-30s window
    const resp = await fetchJson(url, true);
    for (const f of nvdToFindings(resp, entry)) {
      if (seen.has(f.fingerprint)) continue;
      seen.add(f.fingerprint);
      const cveId = f.fingerprint.split(":")[1];
      findings.push(kevByCve.has(cveId) ? applyKev(f, kevByCve.get(cveId)) : f);
    }
    // KEV additions inside the window that NVD's last-modified query may have missed.
    for (const id of kevRecent) {
      const fp = `cve:${id}:${entry.cpe}`;
      if (seen.has(fp)) continue;
      await sleep(6_000);
      const one = await fetchJson(`${NVD_API}?cveId=${encodeURIComponent(id)}`, true);
      const affected = (one.vulnerabilities?.[0]?.cve?.configurations ?? []).some((c: any) =>
        (c.nodes ?? []).some((n: any) => (n.cpeMatch ?? []).some((m: any) => cpeProduct(m.criteria ?? "") === cpeProduct(entry.cpe))),
      );
      if (!affected) continue;
      seen.add(fp);
      const [f] = nvdToFindings(one, entry);
      if (f) findings.push(applyKev(f, kevByCve.get(id)));
    }
  }
  return findings;
}

// ---------- GitHub-native alerts (secret scanning + code scanning) ----------

function ghSeverity(level?: string, fallback?: string): Severity {
  const l = (level ?? fallback ?? "").toLowerCase();
  if (l.includes("critical")) return "critical";
  if (l.includes("high") || l === "error") return "high";
  if (l.includes("medium") || l === "warning") return "medium";
  if (l.includes("low") || l === "note") return "low";
  return "medium";
}

// GH auth: prefer the Basalt & Company PR Reviewer GitHub App — installation
// tokens are scoped per org and rotate hourly, so no per-client PATs to juggle:
// a client's repos are scannable the moment they install the app.
// SECURITY_GH_TOKEN stays as the fallback for orgs that haven't installed it.
// In CI the private key lives only in the isolated mint step; this process
// receives pre-minted tokens via GH_APP_TOKENS_FILE and never sees the key.
type CachedToken = { token: string; exp: number };
const appTokenCache = new Map<string, CachedToken>();
const ghApiHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" });

type PreMinted = { login: string; token: string; expires_at?: string };
function preMintedTokens(): PreMinted[] {
	if (!process.env.GH_APP_TOKENS_FILE) return [];
	try {
		const rows = JSON.parse(require("node:fs").readFileSync(process.env.GH_APP_TOKENS_FILE, "utf8"));
		return Array.isArray(rows) ? rows : [];
	} catch (e) {
		// Loud, not silent: a missing/malformed file must not look like "no app installed".
		console.error(`GH_APP_TOKENS_FILE unreadable (${e instanceof Error ? e.message : e}) — falling back to SECURITY_GH_TOKEN`);
		return [];
	}
}

async function ghTokenFor(owner: string): Promise<string> {
	const lower = owner.toLowerCase();
	const pre = preMintedTokens().find((r) => r.login.toLowerCase() === lower);
	if (pre) {
		// Pre-minted tokens die ~60 min after job start; skip stale (or unknown-
		// expiry, e.g. written by the old mint script) ones so we fall back to
		// SECURITY_GH_TOKEN instead of 401-ing mid-scan.
		const exp = Date.parse(pre.expires_at ?? "");
		if (Number.isFinite(exp) && exp - 60_000 > Date.now()) return pre.token;
		console.error(`pre-minted GitHub App token for ${owner} expired or has no valid expires_at — falling back to SECURITY_GH_TOKEN`);
	}

	const cached = appTokenCache.get(lower);
	if (cached && Date.now() < cached.exp) return cached.token;

	const appId = process.env.GH_APP_ID;
	const key = (process.env.GH_APP_PRIVATE_KEY ?? "").replace(/\\n/g, "\n");
	if (!appId || !key) return process.env.SECURITY_GH_TOKEN ?? "";
	const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
	const now = Math.floor(Date.now() / 1000);
	const claim = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: appId })}`;
	const signer = createSign("RSA-SHA256");
	signer.update(claim);
	const jwt = `${claim}.${signer.sign(key).toString("base64url")}`;
	const H = ghApiHeaders(jwt);

	// Mint read-only tokens even though the app itself has write perms — the
	// scanner should never hold credentials that could push to client repos.
	const insts: { id: number; permissions?: Record<string, string>; account?: { login?: string } }[] = [];
	for (let page = 1; ; page++) {
		const res = await fetch(`https://api.github.com/app/installations?per_page=100&page=${page}`, { headers: H });
		if (!res.ok) throw new Error(`GitHub App installations fetch failed (HTTP ${res.status}): ${(await res.json().catch(() => ({}))).message ?? res.statusText}`);
		const batch = await res.json();
		if (!Array.isArray(batch)) throw new Error("GitHub App installations response was not a list");
		insts.push(...batch);
		if (batch.length < 100) break;
	}
	const inst = insts.find((i) => i.account?.login?.toLowerCase() === lower);
	if (!inst) return process.env.SECURITY_GH_TOKEN ?? ""; // org hasn't installed the app — PAT fallback

	// Read-only subset of what the installation has actually been granted —
	// requesting a pending (unapproved) permission gets HTTP 422.
	const granted = inst.permissions ?? {};
	const permissions: Record<string, string> = { metadata: "read" };
	for (const p of ["contents", "secret_scanning_alerts", "security_events"]) {
		if (granted[p]) permissions[p] = "read";
	}
	const res = await fetch(`https://api.github.com/app/installations/${inst.id}/access_tokens`, { method: "POST", headers: H, body: JSON.stringify({ permissions }) });
	if (!res.ok) throw new Error(`GitHub App token for ${owner} failed (HTTP ${res.status}): ${(await res.json().catch(() => ({}))).message ?? res.statusText}`);
	const tk = await res.json();
	if (!tk.token) throw new Error(`GitHub App token for ${owner}: no token returned`);
	const exp = Date.parse(tk.expires_at ?? "") - 5 * 60_000; // refresh 5 min before GitHub expires it
	appTokenCache.set(lower, { token: tk.token, exp: Number.isFinite(exp) ? exp : Date.now() + 30 * 60_000 });
	return tk.token;
}

async function ghApiJson(url: string, env: Record<string, string>): Promise<any[]> {
  try {
    const { stdout } = await sh("gh", ["api", url, "--paginate"], [0], undefined, env);
    const out = JSON.parse(stdout || "[]");
    return Array.isArray(out) ? out : [];
  } catch (e: any) {
    const msg = String(e.message ?? e);
    if (msg.includes("404")) return []; // feature not enabled on the repo — not a failure
    throw new Error(`gh api ${url}: ${msg}`);
  }
}

async function scanGh(repo: string, repoName: string, token: string): Promise<Finding[]> {
  if (!token) throw new Error("no GitHub token for repo alerts — install the Basalt & Company PR Reviewer app on the org, or set SECURITY_GH_TOKEN");
  const env = { GH_TOKEN: token };
  const findings: Finding[] = [];
  const secrets = await ghApiJson(`repos/${repo}/secret-scanning/alerts?state=open`, env);
  for (const a of secrets) {
    findings.push({
      fingerprint: `gh:secret:${repoName}:${a.number}`,
      source: "gh",
      severity: "high",
      title: `Open secret-scanning alert #${a.number}: ${a.secret_type_display_name ?? a.secret_type ?? "secret"}`,
      where: repoName,
      detail: `GitHub detected a ${a.secret_type_display_name ?? "secret"} in the repo (open since ${String(a.created_at ?? "").slice(0, 10)}). ${a.html_url ?? ""}`,
      fix: "Rotate the secret at its provider, update the deploy environment, then resolve the alert in the GitHub Security tab.",
    });
  }
  const code = await ghApiJson(`repos/${repo}/code-scanning/alerts?state=open`, env);
  for (const a of code) {
    const loc = a.most_recent_instance?.location ?? {};
    const rel = loc.path ?? "?";
    findings.push({
      fingerprint: `gh:code:${repoName}:${a.rule?.id}:${rel}`,
      source: "gh",
      severity: ghSeverity(a.rule?.security_severity_level, a.rule?.severity),
      title: `Code scanning #${a.number}: ${a.rule?.id ?? "rule"} — ${rel}:${loc.start_line ?? "?"}`,
      where: repoName,
      detail: `${(a.rule?.description ?? "").slice(0, 300)} ${a.html_url ?? ""}`.trim(),
      fix: `Review ${repoName}/${rel}:${loc.start_line ?? "?"} and fix or resolve alert #${a.number} in the GitHub Security tab.`,
    });
  }
  return findings;
}

// ---------- scaffold ----------
// ---------- scaffold ----------

function findingBlock(f: Finding): string {
  return [
    `### [${f.severity.toUpperCase()}] ${f.source}: ${f.title}`,
    `- **Where:** ${f.where}`,
    `- **Detail:** ${f.detail}`,
    ``,
    `**Fix:** ${f.fix}`,
    ``,
  ].join("\n");
}

function scaffold(
  client: ClientConfig,
  date: string,
  findings: Finding[],
  state: State,
  delta: Delta,
  failures: string[],
  sectionsWithNoSites: boolean,
): string {
  const bySev = (a: Finding, b: Finding) => {
    const order: Severity[] = ["critical", "high", "medium", "low", "info"];
    return order.indexOf(a.severity) - order.indexOf(b.severity);
  };
  const name = (fps: string[]) =>
    fps
      .map((fp) => findings.find((f) => f.fingerprint === fp)?.title ?? state[fp]?.title ?? fp)
      .map((t) => `- ${t}`)
      .join("\n") || "- (none)";

  const live = findings.filter((f) => !delta.fixedFps.includes(f.fingerprint));

  return `# Security scan — ${client.label} — ${date}

> SCAFFOLD: raw findings below. The agent now triages this into the final report:
> read each flagged file in context, drop false positives, rank by real exploitability,
> upgrade Fix blocks where you know the codebase, then apply the voice pass
> (plain English, short sentences, jargon explained once) on everything a client reads.

## Scope
- Repos: ${client.repos.join(", ") || "(none)"}
- Sites: ${client.sites.map((s) => s.url + (s.activeScan ? " (active)" : " (passive)")).join(", ") || (sectionsWithNoSites ? "(none configured — discover the production URL and add it to assets/clients.json)" : "(none)")}

## TRIAGE TODO (agent)
1. For each finding below, open the flagged file/site and confirm it is real (osv-scanner results are trustworthy; semgrep/ZAP hits need a reality check).
2. Read the auth surface end-to-end: API routes, middleware/proxy, auth helpers, webhook handlers, RLS SQL — tool gaps live here, not in the lists below.
3. Check commits since the last report (\`git log --oneline <last-scan>..HEAD\`) for new auth/security-relevant changes.
4. Order the Do-now section by real-world exploitability, not tool severity.
5. Voice pass, write the final \`<date>.md\` next to this scaffold, delete the scaffold, commit.

## Do now (untriaged order: tool severity)
${[...live].sort(bySev).map(findingBlock).join("\n") || "No findings — nothing to do. 🎉"}

## Deltas vs last run
- NEW (${delta.newFps.length}):
${name(delta.newFps)}
- STILL OPEN (${delta.openFps.length}):
${name(delta.openFps)}
- FIXED (${delta.fixedFps.length}):
${name(delta.fixedFps)}
- ACCEPTED (do not re-alarm, list under residuals) (${delta.acceptedFps.length}):
${name(delta.acceptedFps)}

## Scan failures (check these before trusting a clean section)
${failures.map((f) => `- ${f}`).join("\n") || "- (none)"}

## Raw appendix
Full machine-readable findings: \`~/.security-scanner/${client.slug}/findings.json\`. This scaffold is gitignored; the final report is the deliverable.
`;
}

// ---------- selftest ----------

function selftest(): number {
  const mk = (fp: string, sev: Severity = "high"): Finding => ({
    fingerprint: fp, source: "deps", severity: sev, title: fp, where: "r", detail: "d", fix: "f",
  });
  let failures = 0;
  const assert = (cond: boolean, msg: string) => {
    if (!cond) {
      failures++;
      console.error(`FAIL: ${msg}`);
    }
  };

  const day = "2026-01-01";
  // 1: brand-new fingerprint → new
  let { state, delta } = reconcile({}, [mk("A"), mk("B")], day);
  assert(delta.newFps.length === 2 && state.A?.status === "new", "first sighting = new");
  // 2: same again → open
  ({ state, delta } = reconcile(state, [mk("A"), mk("B")], "2026-01-08"));
  assert(delta.openFps.length === 2 && state.A?.status === "open", "second sighting = open");
  // 3: disappears → fixed
  ({ state, delta } = reconcile(state, [mk("A")], "2026-01-15"));
  assert(delta.fixedFps.includes("B") && state.B?.status === "fixed" && state.B?.fixedSeen === "2026-01-15", "absent = fixed");
  // 4: reappears → reopened as open
  ({ state, delta } = reconcile(state, [mk("A"), mk("B")], "2026-01-22"));
  assert(state.B?.status === "open", "reappearing fixed = reopened");
  // 5: accepted persists across presence
  state.C = { status: "accepted", source: "deps", severity: "low", title: "C", where: "r", firstSeen: day, lastSeen: day };
  ({ state, delta } = reconcile(state, [mk("A"), mk("B"), mk("C")], "2026-01-29"));
  assert(state.C.status === "accepted" && delta.acceptedFps.includes("C"), "accepted stays accepted");
  // 6: fingerprints are stable strings
  assert(depsFp("next", "16.3.1", "GHSA-x") === "deps:next@16.3.1:GHSA-x", "deps fingerprint format");
  // 7: RLS lint
  const sql = `
    create table public.things (id uuid);
    create table public.safe_things (id uuid);
    alter table public.safe_things enable row level security;
    create policy "everyone" on public.safe_things for select to anon using (true);
  `;
  const lint = lintRlsSql(sql);
  assert(lint.missing.includes("public.things"), "RLS lint catches missing RLS");
  assert(!lint.missing.includes("public.safe_things"), "RLS lint respects enabled tables");
  assert(lint.broad.some((b) => b.includes("safe_things") && b.includes("everyone")), "RLS lint catches broad anon policy");
  // 8: partial runs don't fixed-mark sections they skipped
  const partialState: State = {
    W: { status: "open", source: "web", severity: "low", title: "W", where: "s", firstSeen: day, lastSeen: day },
    D: { status: "open", source: "deps", severity: "high", title: "D", where: "r", firstSeen: day, lastSeen: day },
  };
  const partial = reconcile(partialState, [], "2026-02-05", new Set<Section>(["deps"]));
  assert(partial.state.W.status === "open", "partial run leaves skipped sections alone");
  assert(partial.state.D.status === "fixed", "partial run fixes sections it ran");
  // 9: dedupeByFingerprint keeps first occurrence
  assert(dedupeByFingerprint([mk("X"), mk("X"), mk("Y")]).length === 2, "dedupe by fingerprint");

  // 10: infra CVE parsing — CVSS severity, fingerprint shape, KEV escalation
  const nvdResp = {
    vulnerabilities: [
      { cve: {
        id: "CVE-2026-1234", published: "2026-01-02T00:00:00.000",
        descriptions: [{ lang: "en", value: "Heap overflow in ExampleDaemon allows RCE." }],
        metrics: { cvssMetricV31: [{ cvssData: { baseSeverity: "HIGH" } }] },
      } },
      { cve: {
        id: "CVE-2026-9999", published: "2026-01-03T00:00:00.000",
        descriptions: [{ lang: "en", value: "Privilege escape in ExampleKernel." }],
        metrics: {},
      } },
    ],
  };
  const entry = { label: "Ubuntu 22.04 (office server)", cpe: "cpe:2.3:o:canonical:ubuntu_linux:22.04" };
  const cves = nvdToFindings(nvdResp, entry);
  assert(cves.length === 2, "NVD fixture parses to two findings");
  assert(cves[0].fingerprint === `cve:CVE-2026-1234:${entry.cpe}`, "CVE fingerprint format");
  assert(cves[0].severity === "high", "CVSS HIGH maps to high");
  assert(cves[1].severity === "medium", "missing CVSS defaults to medium");
  assert(cves[0].detail.includes("Heap overflow"), "English description carried into detail");
  const kevHit = applyKev(cves[0], "2026-01-05");
  assert(kevHit.severity === "critical", "KEV escalates to critical");
  assert(kevHit.title.includes("ACTIVELY EXPLOITED") && kevHit.title.includes("2026-01-05"), "KEV title flags active exploitation");
  assert(applyKev(cves[1]).severity === "critical", "KEV escalation does not depend on dateAdded");
  // 11: CPE product matching ignores version so KEV cross-checks still hit
  assert(cpeProduct("cpe:2.3:o:canonical:ubuntu_linux:22.04:*:*:*:*:*:*:*") === cpeProduct(entry.cpe), "CPE vendor:product match ignores version");
  assert(cpeProduct("cpe:2.3:o:debian:debian_linux:12") !== cpeProduct(entry.cpe), "CPE mismatch across vendors");
  // 12: gh alert severity mapping
  assert(ghSeverity("CRITICAL") === "critical" && ghSeverity("error") === "high" && ghSeverity("warning") === "medium", "gh severity mapping");

  // 13: branded HTML render carries client, verdict, deltas, KEV styling
  const brand = {
    company: "Basalt & Company", background: "#0A0A0A", foreground: "#FAFAFA", card: "#111113",
    muted: "#1A1A1C", mutedForeground: "rgba(250,250,250,0.55)", border: "rgba(250,250,250,0.12)",
    signal: "#C8102E", fontSerif: "serif", fontSans: "sans-serif", footerNote: "Prepared by Basalt & Company",
  };
  const html = renderHtml(
    {
      client: { slug: "demo", label: "Demo Client" },
      date: "2026-01-08",
      scope: { repos: ["demo/web"], sites: [{ url: "https://demo.test", active: false }] },
      findings: [kevHit, cves[1]],
      delta: { new: [kevHit.fingerprint], open: [cves[1].fingerprint], fixed: [{ fp: "deps:old@1:GHSA-1", title: "old dep", severity: "high", source: "deps" }], accepted: [] },
      failures: ["NVD API → HTTP 503"],
      sectionsRun: ["infra"],
      infraDeclared: true,
    } as any,
    brand as any,
  );
  assert(html.includes("Basalt &amp; Company") && html.includes("Demo Client"), "HTML carries brand + client");
  assert(html.includes("ACTIVELY EXPLOITED"), "HTML renders KEV finding");
  assert(html.includes("old dep"), "HTML lists fixed findings");
  assert(html.includes("NVD API → HTTP 503"), "HTML lists scan failures");

  // severityFromVuln: OSV string and array-of-CVSS-objects shapes
  assert(severityFromVuln({ database_specific: { severity: "HIGH" } }) === "high", "string severity maps");
  assert(severityFromVuln({ severity: [{ type: "CVSS_V3", score: "9.8" }] }) === "critical", "CVSS array 9.8 → critical");
  assert(severityFromVuln({ severity: [{ type: "CVSS_V3", score: "5.4" }, { type: "CVSS_V4", score: "8.1" }] }) === "medium", "CVSS array bands the first score");
  assert(severityFromVuln({ severity: [{ type: "ECOSYSTEM", score: "1.2" }] }) === "medium", "non-CVSS array falls back to medium");
  assert(severityFromVuln({}) === "medium", "absent severity → medium");

  if (failures === 0) {
    console.log("selftest: all assertions passed");
    return 0;
  }
  console.error(`selftest: ${failures} assertion(s) failed`);
  return 1;
}

// ---------- main ----------

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) process.exit(selftest());

  const clientIdx = argv.indexOf("--client");
  const slug = clientIdx >= 0 ? argv[clientIdx + 1] : null;
  if (!slug) {
    console.error("usage: bun scan.ts --client <slug> [--only deps,secrets,sast,rls,web,infra,gh] [--yes-active] [--selftest]");
    process.exit(1);
  }
  const onlyArg = argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : null;
  const wanted = new Set<Section>(onlyArg ? (onlyArg.split(",") as Section[]) : ["deps", "secrets", "sast", "rls", "web", "infra", "gh"]);
  const yesActive = argv.includes("--yes-active");

  const skillDir = import.meta.dir; // scripts/security — assets live alongside
  // --manifest overrides the committed clients.json (the workflow fetches the
  // live /api/security/targets manifest so /admin/tech stays the source of truth)
  const manifestPath = argv.includes("--manifest") ? argv[argv.indexOf("--manifest") + 1] : path.join(skillDir, "assets", "clients.json");
  const manifest: { clients: ClientConfig[] } = JSON.parse(
    await fs.readFile(manifestPath, "utf8"),
  );
  const client = manifest.clients.find((c) => c.slug === slug);
  if (!client) {
    console.error(`unknown client "${slug}". Known: ${manifest.clients.map((c) => c.slug).join(", ")}`);
    process.exit(1);
  }

  // preflight — fail before touching repos
  const required: Record<Section, string[]> = {
    deps: ["osv-scanner"], secrets: ["gitleaks"], sast: ["semgrep"], rls: [], web: ["docker"], infra: [], gh: ["gh"],
  };
  const missingTools: string[] = [];
  for (const t of [...wanted].flatMap((s) => required[s])) {
    if (!(await toolVersion(t))) missingTools.push(t);
  }
  if (missingTools.length) {
    console.error(`missing tools: ${missingTools.join(", ")}\ninstall:  brew install ${missingTools.join(" ")}`);
    process.exit(1);
  }

  // Reports land in the repo the agent works from (default ./security-reports), not inside the tool.
  const reportsArg = argv.includes("--reports-dir") ? argv[argv.indexOf("--reports-dir") + 1] : path.join(process.cwd(), "security-reports");
  // State dir overridable so CI can persist dedupe history inside the repo (runners are ephemeral).
  const stateDir = argv.includes("--state-dir")
    ? path.join(process.cwd(), argv[argv.indexOf("--state-dir") + 1], client.slug)
    : path.join(os.homedir(), ".security-scanner", client.slug);
  await fs.mkdir(stateDir, { recursive: true });
  const statePath = path.join(stateDir, "findings.json");
  const state: State = (await fs.readFile(statePath, "utf8").then(JSON.parse).catch(() => ({}))) as State;

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), `security-scan-${client.slug}-`));
  const findings: Finding[] = [];
  const failures: string[] = [];
  const activeSitesSkipped: string[] = [];

  try {
    for (const repo of client.repos) {
      const repoName = repo.split("/").pop() ?? repo;
      const repoDir = path.join(tmp, repoName);
      const ghToken = await ghTokenFor(repo.split("/")[0]).catch((e: unknown) => {
        failures.push(`auth ${repo.split("/")[0]}: ${e instanceof Error ? e.message : String(e)}`);
        return "";
      });
      const ghEnv = ghToken ? { GH_TOKEN: ghToken } : {};
      try {
        await sh("gh", ["repo", "clone", repo, repoDir, "--", "--quiet"], [0], undefined, ghEnv);
      } catch (e: any) {
        failures.push(`clone ${repo}: ${e.message}`);
        continue;
      }
      if (wanted.has("deps")) await scanDeps(repoDir, repoName).then((f) => findings.push(...f)).catch((e) => failures.push(`deps ${repoName}: ${e.message}`));
      if (wanted.has("secrets")) await scanSecrets(repoDir, repoName, tmp).then((f) => findings.push(...f)).catch((e) => failures.push(`secrets ${repoName}: ${e.message}`));
      if (wanted.has("sast")) await scanSast(repoDir, repoName).then((f) => findings.push(...f)).catch((e) => failures.push(`sast ${repoName}: ${e.message}`));
      if (wanted.has("rls")) await scanRls(repoDir, repoName).then((f) => findings.push(...f)).catch((e) => failures.push(`rls ${repoName}: ${e.message}`));
      if (wanted.has("gh")) await scanGh(repo, repoName, ghToken).then((f) => findings.push(...f)).catch((e) => failures.push(`gh ${repoName}: ${e.message}`));
    }

    if (wanted.has("web")) {
      for (const site of client.sites) {
        if (site.activeScan && !yesActive) {
          activeSitesSkipped.push(`${site.url} — activeScan is on for this site; requires client consent + --yes-active`);
          continue;
        }
        await scanSite(site, tmp).then((f) => findings.push(...f)).catch((e) => failures.push(`web ${site.url}: ${e.message}`));
      }
    }

    if (wanted.has("infra")) {
      try {
        const before = findings.length;
        const infra = await scanInfra(client, stateDir);
        findings.push(...infra);
        await fs.writeFile(path.join(stateDir, "meta.json"), JSON.stringify({ lastInfraScan: new Date().toISOString() }, null, 2));
        if (!client.infra?.length) console.log("infra: no systems declared in clients.json — CVE watch skipped (add an \"infra\" block)");
        else console.log(`infra: ${findings.length - before} new CVE(s) affecting declared systems`);
      } catch (e: any) {
        failures.push(`infra CVE watch: ${e.message}`);
      }
    }
    // dedupe + persist state
    const { state: next, delta } = reconcile(state, dedupeByFingerprint(findings), today(), wanted);
    await fs.writeFile(statePath, JSON.stringify(next, null, 2));

    // merge delta statuses into displayed findings (accepted → keep title visible in residuals)
    const reportsDir = path.join(reportsArg, client.slug);
    await fs.mkdir(reportsDir, { recursive: true });
    const scaffoldPath = path.join(reportsDir, `${today()}.scaffold.md`);
    const md = scaffold(client, today(), findings, next, delta, failures, wanted.has("web") && client.sites.length === 0);
    await fs.writeFile(scaffoldPath, md);
    if (activeSitesSkipped.length) {
      await fs.appendFile(scaffoldPath, `\n## Active scans skipped\n${activeSitesSkipped.map((s) => `- ${s}`).join("\n")}\n`);
    }

    const findingsPath = path.join(reportsDir, `${today()}.findings.json`);
    const enrich = (fps: string[]) => fps.map((fp) => {
      const f = findings.find((x) => x.fingerprint === fp);
      const r = next[fp];
      return { fp, title: f?.title ?? r?.title ?? fp, severity: f?.severity ?? r?.severity ?? "info", source: f?.source ?? r?.source };
    });
    const payload = {
      client: { slug: client.slug, label: client.label, basaltCompanyId: client.basaltCompanyId ?? null },
      date: today(),
      generatedAt: new Date().toISOString(),
      scope: { repos: client.repos, sites: client.sites.map((s) => ({ url: s.url, active: !!s.activeScan })) },
      sectionsRun: [...wanted],
      infraDeclared: !!client.infra?.length,
      findings,
      delta: {
        new: enrich(delta.newFps), open: enrich(delta.openFps),
        fixed: enrich(delta.fixedFps), accepted: enrich(delta.acceptedFps),
      },
      failures,
    };
    await fs.writeFile(findingsPath, JSON.stringify(payload, null, 2));

    console.log(`findings: ${findings.length} live, +${delta.newFps.length} new, ${delta.fixedFps.length} fixed`);
    console.log(`scaffold: ${scaffoldPath}`);
    console.log(`report data: ${findingsPath}`);
    console.log(`state:    ${statePath}`);
    if (failures.length) console.log(`failures: ${failures.length} (see scaffold)`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

if (import.meta.main) main();
