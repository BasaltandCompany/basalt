# Brain MCP tool surface — audit

Written 2026-12-09 during ISS-180 (PR #287). Purpose: for every tool on `POST /api/brain-mcp`, say **when an agent would use it and why**, flag what was removed or simplified in ISS-180, and park the remaining simplification candidates so future passes are deliberate decisions, not drift.

Ground rule (Collin, ISS-180 review): **specific named tools beat generic parameterized ones.** A transcript line `get_issue(id="ISS-180")` is auditable at a glance; `get_component(kind="issue", id="<uuid>")` takes parsing. Renames that make the surface legible are the point — the generic read is gone entirely; when the kind arrives as data (a search hit, a link card), the agent maps it mechanically to the named read (kind `email-thread` → `get_email_thread`), which `list_component_types` teaches.

## Removed in ISS-180

| Tool | Why it went | What replaces it |
|---|---|---|
| `get_component(kind, id)` | One generic read behind a kind string; the audit-unfriendly shape. Its per-kind extras (quote items+totals, full draft body, issue comments) moved into the named reads. | `get_<kind>` for all 28 kinds — same card/row/links payload, teaching description, and per-kind extras where they exist (`get_quote`, `get_email_draft`, `get_issue`). A stale `get_component` call now returns `unknown kind "component"`, never silently resurrects. |

## The surface, by use-when

### Memory & search (start of session)
| Tool | Use when | Why this tool |
|---|---|---|
| `query` | Any client/business question that needs distilled knowledge | Brain pages, facts, takes, open loops — pre-reasoned, not raw rows |
| `get_entity` | "What do we know about ACME" | Company dossier + aliases resolution; ambiguity returns candidates, never a guess |
| `search_workspace` | Recent raw specifics (emails, docs, projects) | Full-text over raw material the brain hasn't distilled |
| `get_recent_activity` | "What changed lately" | One snapshot instead of N list calls |
| `list_open_loops` | "What's waiting on whom" | Cross-client commitments in one read |

### Components (the registry map)
| Tool | Use when | Why this tool |
|---|---|---|
| `list_component_types` | Before any component work | THE map: kinds, teaching descriptions, status vocabularies |
| `get_<kind>` (28) | You have an id (or ISS key) | Card + row + links both directions; per-kind extras; ISS keys resolve; secrets omitted (secure-share token/DEK, meeting transcript) |
| `search_components` | You have words, not an id | Kind+id+title hits across every kind; issue keys resolve exactly |
| `link_components` / `list_links` | References/mentions and their backlinks | Ownership is FKs; this is the cross-reference layer, both directions |
| `get_person` | Anything about a human | Crosses email/companies/projects/outreach/meetings/brain in one dossier; attachment ids reachable |
| `get_email_attachment` | You need the file bytes | Sync stores metadata only; this is the one content path |

### Writes (each packages its policy in the name)
| Tool | Use when | Hard rule |
|---|---|---|
| `create_issue` / `update_issue` / `add_issue_comment` | Dev-loop work items | ISS keys work; done/canceled need reopen |
| `create_doc` / `write_doc` / `create_post` / `create_newsletter` / `set_newsletter_subject` / `set_channel_appendix` | Writing anything | Voice gates are hard; agent writes land as draft for human review |
| `create_email_draft` | Outbound email for review | Attachments fail closed; scheduling is explicit |
| `create_quote` / `update_quote` | Drafting money documents | DRAFTS ONLY; sent quotes immutable via MCP |
| `create_video` / `create_short_link` | Outreach/link assets | — |
| `set_outreach_brain` / `create_campaign` / `set_campaign_templates` / `add_campaign_company` | Outreach machinery | ai_interest comes from behavior only; icpApproved is human |
| `create_funnel` / `create_funnel_run` / `add_funnel_items` / `record_funnel_verdict` / `run_funnel_stage` / `set_funnel_schedule` / funnel reads | ICP pipeline | `set_funnel_schedule` flips paid enrichment — explicit true/false required |
| `create_<kind>` / `update_<kind>` (registry whitelist: company, contact, project, deliverable, video, campaign, tech_asset) | Simple record writes | Field whitelist = advertised schema; read-before-write gate; tech assets can never enable active scans; contacts get no invite |
| `create_oauth_app` / `update_oauth_app` / `list_oauth_apps` | OAuth client admin | client_secret returned once |

### Kept despite overlap (deliberate)
| Pair | Decision |
|---|---|
| `query` vs `search_workspace` | Different layers: distilled vs raw. Merging would make one answer mushy. |
| `list_clients` vs `search_components` | `get_entity` hints and cheap id/name resolution; 3 fields. |
| `get_person` vs `get_contact` | `get_person` is the dossier (fuzzy name/email too); `get_contact` is the row+links view. Both stay. |
| `get_email` vs `list_emails` | List = thread discovery; get = one thread's messages. |

### Parked candidates (not in this PR)
- `get_voice_lessons` / `lint_voice_text` / `lint_voice_check` — three entry points to one lesson system; could collapse to `lint_voice_text` + lessons-in-rejection (the auto-no already returns ranked lessons).
- `get_brain_cycle` vs `run_brain_cycle` — fine as-is, but cycle polling could ride query freshness.
- `create_post` vs `create_doc(kind=...)` vs `create_newsletter` — three names for doc-rows with different defaults; a single `create_doc` with a kind field would shrink the surface, at the cost of Collin's explicit names (his call).
- Project-update posting has no MCP tool (admin-only by design) — leave.

## Contract tests

`web/src/lib/mcp-contract.test.ts` pins: named reads validate ids before queries, carry per-kind payloads, redact secure-share/meeting fields, and the write whitelist stays exactly as agreed. If a tool here changes contract, change the test in the same PR.
