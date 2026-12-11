# LinkedIn initial-message workflow — as-is (mined from screenpipe) and to-be (the automation)

Source of truth: screenpipe recordings. This document was mined from Collin's live session on
**Dec 11, 2026, 11:12am–3:26pm ET** (362 LinkedIn frames in Helium) plus a same-day messaging-hub
read that surfaced three later sends (11 total). If a future session contradicts anything here,
update this document FIRST, then `outreach/LINKEDIN-MESSENGER.md`.

## As-is: how Collin does it manually

```mermaid
flowchart TD
    A["Open connections queue<br>/mynetwork/invite-connect/connections/"] --> B["Pick next accepted person"]
    B --> C["Open profile:<br>title/role fit? (bar v3)"]
    C -- "no fit" --> B
    C -- "fit" --> D{"Enough for a<br>personalization line?"}
    D -- "no" --> E["Research: LinkedIn company page/about<br>+ external news (E-REP etc.)<br>+ quoting dossier"]
    E --> F{"Found something real?"}
    F -- "no" --> G["Role-reference line only<br>(tier 1)"]
    F -- "yes" --> H["Company-event line<br>(tier 2)"]
    G --> I["Draft message in Orca<br>fill the anatomy"]
    H --> I
    I --> J["Open messaging/compose/?profileUrn=…"]
    J --> K["Type with human mess:<br>lowercase companies, loose caps"]
    K --> L["Send"]
    L --> M["Back to connections list<br>next person"]
```

### Evidence from the Dec 11 session (times ET)

| Step | Evidence |
| ---- | -------- |
| Queue | `/mynetwork/grow/` + `/mynetwork/invite-connect/connections/` visited 13+ times, returning between people |
| Verification | thomas-fowler 60s, imtiyazshaik 20s → passed over; matthew-wuescher 3min, jerry-grangier 3 separate visits → messaged. Roles targeted: "running the sales show", "the coo", "general manager", "sales ops director" (bar v3 behavior) |
| Deep research | unicast company home; Harbinger Motors about page 11:13–11:28am (15 min); Jerry's message cites an E-REP write-up on his Boonville plant — an external news source, not LinkedIn. "Dossier: machine shops — quoting, sellability, and the exit buyer" Basalt doc open all session |
| Generation | Helium and Orca used side by side; Orca's accessibility capture only exposes its dashboard sidebar, so drafts didn't leak into the recording — voice reconstructed from the 11 sent messages below |
| Send | `messaging/compose/?profileUrn=…` — Jerry's message landed 2:29pm |

## The 11 verbatim sent messages (captured Dec 11)


1. **Jerry Grangier** (short-run shop, Boonville plant) — 2:29pm:
   > Hi Jerry, nice to connect with you. Saw the E-REP write-up on your Boonville plant. AI-supported quality inspection and 6-axis robots is not what you expect from a short-run shop. Love to see a team actually putting AI to work on the floor. I saw you were the manager and thought you would be the right person to ask. How much time do you spend on quoting work day-to-day?
2. **Manav Singh** (polyplex):
   > Hi Manav, nice to connect with you! I saw you were running the sales show at polyplex and thought you would be the right person to ask. How much time do you spend on quoting work day-to-day?
3. **Lashawn** (redwire):
   > Hi Lashawn, nice to connect with someone in the space industry. I saw you were the coo at redwire and thought you would be the right person to ask. Do you usually spend most of your time on? Quoting/sales or shop-floor/ops work?
4. **Matthew Wuescher** (unicast):
   > Hi Matthew, nice to connect with you! I saw you were running the show at unicast and thought you would be the right person to ask. What do you usually spend most of your time on? More time quoting/sales or shop-floor/ops work day-to-day?
5. **Matti** (cryopak):
   > Hi Matti , Nice to connect with you! I saw you were the general manager at cryopak and thought you would be the right person to ask. Do you usually spend more time quoting or shop-floor/ops work day-to-day?
6. **Michael** (epac):
   > Hi Michael, Nice to connect with you! I saw you were the sales ops director at epac and I was wondering how much time does your team spend quoting day-to-day?
7. **Callie** (deluxe plastics):
   > Hi Callie, Nice to connect with you! I saw you were the engineering manager at deluxe plastics and I had a question. Do you usually spend more time quoting or shop-floor/ops work day-to-day?
8. **Monica** (davken):
   > Hi Monica, Nice to connect with you! I saw you were the ops and billing manager at davken and I had a question. Do you usually spend more time quoting or shop-floor/ops work day-to-day?
9. **Tao Jiang** — 3:21pm (hub preview, tail truncated):
   > Hi Tao, nice to connect with you. Saw you came across my profile recently. Figured that was a good enough reason to say hello. Congrats on the $138M Air Force award! I noticed the engineering org is hiring across the board to absorb it, so 2027 looks like a big build year. I saw you were the director and thought you would be the right person to ask. With a 10-year requirements contract spinning up, quoting on new work has to be steady. How much of that lands …
10. **Tyler Phillips** — 3:10pm (hub preview, tail truncated):
   > Hi Tyler, nice to connect with you. Congrats on the expansion, OCBJ says Forge 1 just leased the building next door, so your shop more than doubles in January right as production ramps 10x. That's a wild first quarter ahead. I saw you were the manager and thought you would be the right person to ask. I know the HB shop feeds your own programs, but with Mach selling components to outside customers now, do you ever get pulled into pri…
11. **Jeremiah Anderson** — 2:37pm:
   > Hi Jeremiah, nice to connect with you. Having almost two decades in plastics, from shift supervisor to running maintenance and manufacturing engineering at AMT. You know these presses from every angle, which is rare. I saw you were the manager and thought you would be the right person to ask. How much time do you spend on quoting work day-to-day?

## To-be: the linkedin messenger automation

```mermaid
flowchart TD
    A["Orca automation fires daily ~10:00am ET"] --> B["Reply sweep FIRST:<br>check threads of ledger rows"]
    B --> C{"Reply?"}
    C -- "yes" --> D["Ledger: replied<br>set_outreach_brain stage=replied<br>STOP for that person — Collin takes over"]
    C -- "no" --> E["Discover acceptances<br>invite-connect/connections + Sent tab"]
    E --> F["Qualify: bar v3 title gate<br>+ CONNECTIONS.md Good/Bad<br>+ ledger not-already-messaged"]
    F -- "fail" --> G["Ledger row: passed<br>never message"]
    F -- "pass" --> H["Deep research for the line:<br>profile + company about + external news<br>+ basalt_query"]
    H --> I["Compose from LINKEDIN-VOICE.md anatomy<br>(tier 2 when research found something,<br>tier 1 otherwise) + anti-AI-tell lint"]
    I --> J{"Ledger mode flag?"}
    J -- "DRAFT" --> K["Park draft text in MESSAGES.md<br>no send"]
    J -- "AUTO" --> L{"Sends today < 10?"}
    L -- "no" --> M["Queue rest, stop sends"]
    L -- "yes" --> N["Open compose, type with anti-AI-tell style,<br>send, verify by reopening thread"]
    N --> O["Ledger row: sent (full text)<br>set_outreach_brain source_note"]
    K --> P["Digest doc: sent / drafted / replied / passed / failures"]
    M --> P
    O --> Q{"More qualified people?"}
    Q -- "yes" --> E
    Q -- "no" --> P
    G --> Q
```

Process spec: `outreach/LINKEDIN-MESSENGER.md` · Voice: `outreach/LINKEDIN-VOICE.md` ·
State: `outreach/linkedin/MESSAGES.md` · Good/Bad judgments: `outreach/linkedin/CONNECTIONS.md`
