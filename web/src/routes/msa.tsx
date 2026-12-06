// /msa — the Master Services Agreement. Every signed quote incorporates this
// page by reference (the quote terms link here); the quote controls scope and
// price. Business document drafted from the quote standard terms — Collin
// reviews before any client-facing change ships.
import { Page } from "@/components/site"

const SECTIONS: { title: string; paragraphs: string[] }[] = [
  {
    title: "1. How this works",
    paragraphs: [
      "This agreement is between Mad Cactus LLC, doing business as Basalt & Company (\"Basalt\"), and you, our client. It covers every engagement between us.",
      "Each quote we issue describes the work, the price, and the hours. When you sign a quote in the client portal (or anywhere else in writing), that quote becomes a binding contract and incorporates this agreement. If a quote and this agreement disagree about scope or price, the quote controls. Everything else follows this agreement.",
    ],
  },
  {
    title: "2. Services and changes",
    paragraphs: [
      "We perform the services described in your quote with professional skill and care.",
      "Work outside the quote needs a change order that both of us sign before we start it. Change-order hours are billed at the rate the quote names for extra work.",
    ],
  },
  {
    title: "3. Payment",
    paragraphs: [
      "Invoices are due within 15 days. A quote can set different terms, and then the quote wins.",
      "Past-due balances accrue a charge of 1.5% per month, or the maximum the law allows, whichever is less. If an account is 30 days past due, we can pause all work until it is current. On long-overdue amounts, you also cover our reasonable collection costs.",
      "Work we build stays Basalt's property until the invoice covering it is paid in full. After that, section 4 says what's yours.",
    ],
  },
  {
    title: "4. What's yours, what's ours",
    paragraphs: [
      "Your business data is always yours. We never sell it and never share it except to deliver your services.",
      "Custom deliverables built for you under a quote (your forms, your reports, your integrations, your automations) are yours to use under the license that quote describes.",
      "Basalt keeps ownership of its own platform, frameworks, templates, agent tooling, prompt libraries, and anything we built before or beyond your engagement. You may not resell, redistribute, or rebrand Basalt's own tools.",
    ],
  },
  {
    title: "5. Confidentiality",
    paragraphs: [
      "This section protects both of us. Each side protects the other's confidential information with at least reasonable care, uses it only for the engagement, and returns or destroys it on request.",
      "The usual exceptions apply: information that is public, already known without restriction, or developed independently.",
      "This section survives for two years after an engagement ends.",
    ],
  },
  {
    title: "6. Your data and AI",
    paragraphs: [
      "We use your data only to deliver the services in your quotes. We do not use your data to train third-party foundation models.",
      "Where AI drafts output for your business, a human approves anything before it reaches your customers unless your quote says otherwise. AI output is draft-grade: it is a starting point, not a guarantee.",
    ],
  },
  {
    title: "7. Marketing rights",
    paragraphs: [
      "After the work ships, Basalt may use your company's name and logo, and describe the engagement and the work performed, in Basalt's posts, newsletters, website, and social media — no approval needed each time.",
      "Basalt may publish performance metrics of the work that both parties agreed on in writing; an email or a note in the client portal counts. Basalt never publishes your confidential information, your internal details, your customers' data, or any numbers we haven't agreed on.",
      "If you ask us to stop, we won't use your name or logo in anything new. Quoted words from a named person still need that person's OK.",
    ],
  },
  {
    title: "8. Warranty and acceptance",
    paragraphs: [
      "We perform the services in a good and workmanlike manner, according to the standards of the industry we work in.",
      "Within 10 business days after delivery, you can reject work that doesn't match the quote, in writing, with enough detail for us to fix it. We correct confirmed non-conformance at no charge. After that window, the work is accepted, and correction is your exclusive remedy for it.",
      "Beyond that warranty, each side disclaims the implied warranties the law lets it disclaim.",
    ],
  },
  {
    title: "9. Limits of liability",
    paragraphs: [
      "Neither party owes the other indirect, incidental, or consequential damages, including lost profits or lost business.",
      "Each side's total liability under an engagement is capped at the fees paid under that engagement in the twelve months before the claim. This section doesn't limit what the law says can't be limited.",
    ],
  },
  {
    title: "10. Term and termination",
    paragraphs: [
      "An engagement runs until the work in its quotes is done.",
      "Either party can end an engagement with 30 days' written notice. Either party can end it sooner for a material breach that isn't cured within 15 days of notice.",
      "Work performed through the termination date is billable. Amounts prepaid for work we haven't performed are refunded.",
    ],
  },
  {
    title: "11. General",
    paragraphs: [
      "Indiana law governs this agreement, and the parties consent to the state and federal courts in Marion County, Indiana.",
      "We are independent contractors, not each other's employees or agents. Basalt may use subcontractors and stays responsible for their work. For one year after an engagement, neither side will solicit the other's employees.",
      "Any amendment to this agreement must be in writing and signed. Email is a valid way to give notice under it. This agreement, together with signed quotes and change orders, is the whole agreement between us.",
    ],
  },
]

export default function Msa() {
  return (
    <Page
      title="Master Services Agreement | Basalt & Company"
      description="The terms that govern every Basalt engagement: payment, ownership, confidentiality, AI data handling, marketing rights, and limits."
    >
      <section class="mx-auto max-w-2xl px-6 pb-24 pt-14">
        <h1 class="font-serif text-5xl leading-[1.05] tracking-[-0.01em]">
          Master Services Agreement
        </h1>
        <p class="mt-4 font-serif text-base italic text-muted-foreground">
          Mad Cactus LLC d/b/a Basalt &amp; Company. Every signed quote incorporates
          this agreement; the quote controls scope and price.
        </p>

        <div class="mt-12 space-y-10">
          {SECTIONS.map((s) => (
            <section>
              <h2 class="font-serif text-3xl leading-tight">{s.title}</h2>
              {s.paragraphs.map((p) => (
                <p class="mt-4 font-sans text-base leading-relaxed text-muted-foreground">{p}</p>
              ))}
            </section>
          ))}

          <p class="mt-12 font-sans text-sm text-muted-foreground">
            Questions about this agreement?{" "}
            <a class="underline hover:text-foreground" href="mailto:cpfeifer@basalt.ac">
              cpfeifer@basalt.ac
            </a>
          </p>
        </div>
      </section>
    </Page>
  )
}
