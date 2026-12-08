# ICP Refinement Research Plan

Owner: agent (machine side) · Collin: director-level relationships
Started: 2026-12-04

## Goal

Work backwards from companies we know are good (MAPP winners/entrants, KnowledgeNet
clients, accepted connections) to the signals that predict buyers, per group
(injection molding / machine shops / aerospace suppliers — ICP scoped to 3
manufacturing groups, see decision below), then refine the three saved searches
and the outreach angles.

## Phases

1. **Roster** (people.csv this commit; companies.csv next commit): `companies.csv`
   (24 saved seeds, group+source tagged), `people.csv` (33 invited from
   CONNECTIONS.md, auto-generated from the tracker).
2. **Schema**: company 15 fields, person 10 fields - only fields a Sales Nav filter,
   an outreach hook, or a program decision can act on. Listed in `analyze.py` header.
3. **Data pull**: Sales Nav browser pass per company (account page + seniority/function
   mix) + Prospeo `enrich-company` pass (employee count, revenue, LinkedIn URL as the
   cross-check on Sales Nav's stale headcounts). All senior people at seed companies
   (Collin decision 12/4), ~100-150 rows.
4. **Analysis**: `analyze.py` - per-group and cross-group tables: headcount/growth
   distributions, buying-title concentration, tenure patterns (new-in-role =
   change-ready hypothesis), spotlight separation of accepted vs pending, AI-evidence
   overlap with MAPP engagement. ~35 companies produces HYPOTHESES ranked by
   confidence, each validated by a week of saved-search alerts before trusted.
5. **Apply**: rebuild the saved searches with discovered filters, write findings
   to a Basalt doc, update OUTREACH-PLAYBOOK.md.

## ICP scoping decision (Collin, 12/4)

ICP contained to 3 manufacturing groups: injection molding, machine shops, aerospace
suppliers. Engineering services DEPRIORITIZED (not manufacturing, weakest signal):
its lead search is retired and the group only re-enters if manufacturing proof
extends there. Add Industry filters to the three manufacturing lead searches so
alerts are manufacturing-only: injection molding = Plastics Manufacturing + Plastics
and Rubber Product Manufacturing + Packaging and Containers Manufacturing; machine
shop = Machinery Manufacturing + metal-fab industries; aerospace supplier = Aviation
and Aerospace Component Manufacturing + Defense and Space Manufacturing.

## Known flags

- Saved "Makuta Technics" and "Engineering Industries" accounts may be the wrong
  companies (people searches under those IDs returned unrelated firms). Re-verify
  before outreach touches them.
- RD Industries and ADMO have no seniority-tagged LinkedIn people; Eclipse Mold's
  Owner/President are anonymized profiles. Company-filtered people search fails when
  the LinkedIn page is unclaimed; fall back to main-site keyword search.
- Engineering services deprioritized (see ICP scoping decision above).
