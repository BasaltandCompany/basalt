# LinkedIn message voice — Collin Pfeifer, quoting-angle outreach

Frozen voice for the linkedin messenger automation. The agent fills verified facts into this
skeleton and changes nothing else. Mined from the 8 verbatim messages Collin sent Dec 11, 2026
(evidence + examples: `outreach/linkedin/WORKFLOW.md`). Screenpipe is the source of truth:
re-mine on new sessions and refine here (queries at the bottom).

## Message anatomy (fill in order)

1. **Greeting** — `Hi <First>, nice to connect with you` — exclamation mark on some, never all.
   Never "Hello", never "I hope this finds you well".
2. **Personalization line** — exactly one of:
   - **Tier 1 (role reference)**: `I saw you were <plain restatement of their role/company from the profile>` — e.g. "you were running the sales show at polyplex", "you were the general manager at cryopak", "you were the ops and billing manager at davken".
   - **Tier 2 (company event, preferred when research found something real)**: `Saw <specific external item>: <one plain fact about it>` — e.g. "Saw the E-REP write-up on your Boonville plant. AI-supported quality inspection and 6-axis robots is not what you expect from a short-run shop."
   - **Tier 0 (they came to you)**: when the Sales Nav insight shows they viewed Collin's profile — `Saw you came across my profile recently. Figured that was a good enough reason to say hello.` — then continue with tier 1 or 2 (the Tao Jiang send).
   An optional one-to-two sentences of genuine reaction is allowed on tier 2 ("Love to see a team actually putting AI to work on the floor", "That's a wild first quarter ahead"); a second research fact may replace the reaction (Tao's hiring note).
4. **Qualifying probe** (the quoting question — this message doubles as the fit check):
   - `How much time do you spend on quoting work day-to-day?`
   - `Do you usually spend more time quoting or shop-floor/ops work day-to-day?`
   - `How much time does your team spend quoting day-to-day?` (for directors/leads)

Total: tier 1 = 3–4 sentences; tier 2 may run to 6 short ones (Tao/Tyler sends). Nothing else.

## Anti-AI-tell lint (reject and rewrite if any fires)

- Lowercase company names and titles ("coo at redwire", "polyplex", "epac") — required, Collin never capitalizes them.
- Loose capitalization mid-message is fine ("Nice to connect" after a comma in some sends).
- No em-dashes. No semicolons. No "delve", "leverage", "vibrant", "seamless", "I'm reaching out", "I came across your profile".
- Exclamation marks inconsistent across a batch — some greetings end "!", some ".".
- Zero marketing adjectives, zero praise-sandwich, no bullet points, no sign-off name ("–Collin" never appears).
- Occasional human imperfection is authentic (stray double space) — do not add fake typos deliberately, just do not over-polish.
- The message never mentions AI outreach, automation, or that a bot wrote it. It reads like one operator asking another a work question.

## Re-mining runbook (weekly or when Collin says the voice drifted)

```bash
cp ~/.screenpipe/db.sqlite /tmp/sp-voice.sqlite   # read-only copy (live db is locked)
sqlite3 /tmp/sp-voice.sqlite \
  "select time(timestamp), accessibility_text from frames \
   where browser_url like '%messaging/compose%' \
   order by timestamp" > /tmp/compose.txt
# Thread previews carry 'You: <text>' — every distinct message is a voice sample.
# Diff consecutive frames of one compose session to see edits (what he typed vs kept).
# Token: npx screenpipe auth token ; live search API: /search with Authorization: Bearer <token>.
```

Update WORKFLOW.md examples and this anatomy with any new patterns; note the session date.
