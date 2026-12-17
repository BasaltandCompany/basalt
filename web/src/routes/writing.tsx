// /writing removed; the Dispatch archive lives at /newsletter. External
// links and bookmarks still point here, so redirect instead of 404ing.
// A thrown redirect("/newsletter") SSRs as a 500 on the prod server (the
// thrown Response never becomes a 302), so this is a native meta refresh
// page — renders 200 and follows to /newsletter in the browser. Same
// pattern as /iu.
import { Meta, Title } from "@solidjs/meta"

export default function WritingRedirect() {
  return (
    <main class="mx-auto max-w-3xl px-6 pb-24 pt-14">
      <Title>Redirecting… | Basalt &amp; Company</Title>
      <Meta http-equiv="refresh" content="0;url=/newsletter" />
      <p>
        This page moved. <a href="/newsletter">Read the newsletter</a>.
      </p>
    </main>
  )
}
