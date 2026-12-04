# Client security onboarding

Everything a new client needs for the weekly security audit. One-time setup,
~10 minutes; after that the Monday cron (13:00 UTC,
`weekly-security-report` workflow) runs the whole loop automatically:
scan → AI triage → branded HTML+PDF → client portal → notification email.

## 1. Company + portal members

- `/admin/companies` → create the company.
- Open the company → add their **client members** (email invites). Only
  active members get the weekly "your review is ready" email.
- Optional: **Impersonate** from the company page to preview exactly what
  they'll see.

## 2. Tech footprint (the scan manifest)

- `/admin/tech` → add assets under the company:
  - **repo** — `owner/name` (scanned for dependency CVEs, leaked secrets,
    code issues, and GitHub security alerts).
  - **site** — public URL; toggle **active scan** per site (passive ZAP by
    default; active scans touch the site, so get client consent first).
  - **host** — on-prem/hosted system + its CPE string (feeds the NVD/KEV
    CVE watch).
- Nothing is committed to this repo — the page is the live manifest
  (`GET /api/security/targets`, cron-secret auth).

## 3. Repo access

The scanner reads repos with the `SECURITY_GH_TOKEN` Actions secret (needs
contents:read + security-events:read).

- Repos in **BasaltandCompany** — nothing to do.
- Repos in a **client's org** — they grant access one of two ways:
  invite the token's owner as a read collaborator, or install a read-only
  GitHub App. No repo access = website + infra sections still scan; the
  report states repos weren't covered.

## 4. Optional: PR reviews + approvals

- Install the **Basalt & Company PR Reviewer** GitHub App on the repo
  (org-wide install covers BasaltandCompany repos).
- Commit `.basalt/approval-policy.md` to their default branch (copy
  this repo's as a starting point). No policy file = reviews only,
  no approval decisions.
- Flip the installation's approvals mode on `/admin/github/installations`:
  `observe` (advisory) → `active` (real APPROVE/REQUEST_CHANGES).
  High-severity security findings always block. Clients enable GitHub's
  native auto-merge on PRs they want auto-merged.

## What the client gets

- Weekly branded report in `/portal/security` (HTML + PDF), week-over-week
  deltas (new / still open / fixed — accepted and false-positive decisions
  survive rescans).
- A Resend email to every active portal member when the report lands.
- PR reviews + (optional) approval decisions on their pull requests.

## Operations notes

- Findings POST to `/api/security/findings`; email notification POSTs to
  `/api/security/notify` — both authenticated by the `CRON_SECRET`.
- Scan state (fingerprints) persists in an Actions cache
  (`security-state-*`); if the slug changes, the baseline resets once.
- Reports are NOT committed to this repo — they live in the private
  `security-reports` storage bucket + workflow artifacts.
- Failure modes are fail-open: triage death ships the deterministic
  report; email/notify failures warn but never block delivery.
