# Agent work (ASPTR-227, Pi-first)

Each settled Pi task is recorded separately: the models used, input/output/cache tokens, Pi's API-equivalent cost, and elapsed agent wall time. A Pi task is one user request through `agent_settled`, not an entire chat session. Multi-model tasks keep their model breakdown. Agent wall time includes tools/waiting, can overlap across simultaneous agents, and **is not human or billable time**. Subscription-plan charges are not inferred from API-equivalent prices. No time entries or invoices are created.

A deliverable, project, or issue is linked **only after you choose it** in Pi or on `/admin/agent-runs`. The end-of-task picker offers: the suggested deliverable, another `DEL-#`, a project, an **issue** (`ISS-n`), **Personal — don't count it** (raw usage recorded as dismissed and excluded from every total), or **Review later** (stays proposed on the admin page). If Pi is headless, offline, or you defer, the run stays proposed. A `DEL-123` in a branch name or Pi session name is offered as a suggestion, never silently assigned. Confirmed runs roll up their elapsed time, tokens, and cost on the admin deliverable card. A deleted target leaves the run for review. You can move runs later. No screen sampling or calendar collector runs in this version; manual time entries remain available for meetings, writing, and quoting.

## Setup

1. Create an **admin** `mc_` key at `/admin/api-keys`, then save `~/.config/basalt/agent-runs.json` with permissions `0600`:

   ```json
   { "baseUrl": "https://basalt.ac", "apiKey": "mc_..." }
   ```

2. Opt in across your Pi projects. The extension lives in its own repo, [`BasaltandCompany/pi-agent-runs`](https://github.com/BasaltandCompany/pi-agent-runs) (CI-tested there; this dashboard repo contains none of it):

   ```bash
   mkdir -p ~/.pi/agent/extensions
   curl -fsSL -o ~/.pi/agent/extensions/basalt-agent-runs.ts \
     https://raw.githubusercontent.com/BasaltandCompany/pi-agent-runs/main/pi-agent-run-extension.ts
   ```

   Then `/reload` or restart Pi. For a single trial, run `pi -e /absolute/path/to/pi-agent-runs/pi-agent-run-extension.ts`. The global copy covers client workspaces and won't break when this worktree is removed.
3. After a task finishes, choose the suggested deliverable or issue, mark it personal, or leave it for review. The `/admin/agent-runs` page also lets you assign or move a run. To replay stored records from *all* Pi sessions if uploads failed or you installed the key later, clone the standalone repo and run `bun sync-pi-runs.ts` from it. Replays are idempotent and never overwrite your later assignment.

Only session ID, run ID, timestamps, workspace **folder name**, optional Pi session name (or generic task label), model/usage and the confirmed target are sent. No prompt text, transcript, screenshots, or file contents leave the local Pi session. Pi persists the run in its session file before uploading; a failed upload retries on session resume or via the replay command. Tool-result usage is excluded because child Pi sessions can report those same tokens separately; if a nested tool does not create a Pi session, its usage is not yet modeled.
