import { Title } from "@solidjs/meta";
import { createMemo, For, Show, Loading, createSignal, createEffect, latest } from "solid-js";
import { useNavigate, useAction, revalidate } from "@solidjs/router";

import CreateDialog from "~/components/CreateDialog";
import { appConfirm } from "~/components/ConfirmDialog";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import {
	getOutreachQuery,
	getCompaniesQuery,
	getPeopleQuery,
	createPersonAction,
	promoteProspectContactAction,
	createOutreachAction,
	setOutreachIcpAction,
	setOutreachBrainAction,
	setOutreachVideoAction,
	getBrainDigestQuery,
	getBrainActivityQuery,
	setOutreachContactAction,
	resetBrainActivityAction,
	getProspectEmailCardQuery,
	setProspectCampaignAction,
	getProspectTouchesQuery,
	type BrainActivity,
	type BrainDigestItem,
} from "~/lib/admin-queries";
import { OUTREACH_STAGES, stageLabel, type OutreachProspect, type OutreachStage, type SequenceTemplate, type Video, type ProspectTouch } from "~/db/schema";
import { STAGE_NEXT_DAYS, type ProspectEmailStatus } from "~/lib/admin-queries";
import { ingestKind } from "~/lib/sync/sync-client";
import { advanceTouch, applyTouch, touchLabel } from "~/lib/sequence";
import { transact } from "~/lib/sync/transactions";
import { poolRow, poolRows, poolSeeded } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { fmtDate, fmtDur, videoSummary } from "~/lib/video-summary";
import { Button } from "@basaltac/ui";
import SelectField from "~/components/select-field";

const STAGE_COLOR: Record<string, string> = {
	candidate: "var(--muted-foreground)",
	proposed: "#8e7cc3",
	sent: "var(--muted-foreground)",
	// ponytail: board dots are per-stage data-viz, not status badges — they keep
	// distinct hues inline now that --green/--orange vars are gone from the theme.
	watching: "#c4862a",
	replied: "#2980b9",
	meeting: "#2980b9",
	won: "#3d9970",
	shutdown: "var(--red)",
};


/** The one next stage an advance button moves a card to (with its preset
 *  next-action interval — see STAGE_NEXT_DAYS in admin-queries). */
const ADVANCE: Partial<Record<OutreachStage, { next: OutreachStage; label: string }>> = {
	candidate: { next: "proposed", label: "Invite → +3d" },
	proposed: { next: "sent", label: "Invite sent → +3d" },
	sent: { next: "watching", label: "Followed up → +4d" },
	watching: { next: "replied", label: "Replied → +1d" },
	replied: { next: "meeting", label: "Meeting set → +1d" },
};

/** datetime-local value for an existing date (local wall clock). */
function toInputValue(d: Date | string | null): string {
	if (!d) return "";
	const p = (n: number) => String(n).padStart(2, "0");
	const x = new Date(d);
	return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`;
}

/** datetime-local submits wall clock; pin it to an instant (ISO+Z) in the
 *  browser's tz so the server (which may run UTC) stores what was meant. */
function withInstantIso(fd: FormData): FormData {
	const v = String(fd.get("next_action_at") || "");
	fd.set("next_action_at", v ? new Date(v).toISOString() : "");
	return fd;
}

/** Local-day window for the Due today queue — computed client-side so the
 *  day boundary follows the user, not the server's UTC clock. */
function startOfToday(): Date {
	const d = new Date();
	d.setHours(0, 0, 0, 0);
	return d;
}
function endOfToday(): Date {
	const d = new Date();
	d.setHours(23, 59, 59, 999);
	return d;
}

/** board card shape — a prospect row plus the email/video joins. */
type ProspectCard = OutreachProspect & { emailStatus?: ProspectEmailStatus | null; video?: Video | null };

/** sequence template as shipped by getOutreachQuery — enough to schedule */
type SeqTemplate = Pick<SequenceTemplate, "id" | "name" | "steps">;

/** Due first, then by next action (no date sinks to bottom), then newest. */
function sortCards(a: ProspectCard, b: ProspectCard, dueIds: Set<string>): number {
	const d = Number(dueIds.has(b.id)) - Number(dueIds.has(a.id));
	if (d) return d;
	const an = a.nextActionAt?.getTime() ?? Infinity;
	const bn = b.nextActionAt?.getTime() ?? Infinity;
	if (an !== bn) return an - bn;
	return b.createdAt.getTime() - a.createdAt.getTime();
}

function DigestSection(props: { brainUrl: string }) {
	const digest = createMemo(() => getBrainDigestQuery(props.brainUrl), {
		deferStream: true,
	});
	return (
		<Loading fallback={<p class="muted" style={{ "font-size": "12px" }}>Loading digest…</p>}>
			<Show when={digest()} fallback={<p class="muted" style={{ "font-size": "12px" }}>No digest available.</p>}>
				{(d) => (
					<Show
						when={!d().error}
						fallback={<p class="muted" style={{ "font-size": "12px", "font-style": "italic" }}>brain unreachable</p>}
					>
						<div style={{ "font-size": "12px" }}>
							<div class="muted" style={{ "margin-bottom": "4px" }}>What to mention:</div>
							<ul style={{ margin: "0", "padding-left": "18px" }}>
								<For each={(d() as { items: BrainDigestItem[] }).items}>
									{(item) => (
										<li style={{ "margin-bottom": "3px" }}>
											<span class="badge" style={{ color: "var(--muted-foreground)", "margin-right": "6px" }}>{item.kind}</span>
											<Show when={item.citationUrl} fallback={<span>{item.headline}</span>}>
												<a href={item.citationUrl} target="_blank" rel="noreferrer">{item.headline}</a>
											</Show>
											<Show when={item.occurredOn}>
												<span class="muted"> · {item.occurredOn}</span>
											</Show>
										</li>
									)}
								</For>
							</ul>
						</div>
					</Show>
				)}
			</Show>
		</Loading>
	);
}

function ActivityDetails(props: { prospect: OutreachProspect }) {
	const activity = createMemo(() => getBrainActivityQuery(props.prospect.id));
	const reset = useAction(resetBrainActivityAction);
	const [resetMsg, setResetMsg] = createSignal("");
	async function handleReset() {
		const ok = await appConfirm({
			title: `Reset ${props.prospect.company} brain metrics?`,
			description: "Wipes visits, clicks, scroll, dwell and tool history on the brain. Cannot be undone.",
			confirmLabel: "Reset",
		});
		if (!ok) return;
		setResetMsg("");
		const fd = new FormData();
		fd.set("id", props.prospect.id);
		const r = (await reset(fd)) as { error?: string; success?: string };
		setResetMsg(r.error ?? r.success ?? "");
	}
	return (
		<Loading fallback={<p class="muted" style={{ "font-size": "12px" }}>Loading…</p>}>
			<Show when={activity()}>
				{(a) => (
					<Show
						when={!a().error}
						fallback={
							<p class="muted" style={{ "font-size": "12px", "font-style": "italic" }}>
								{a().error === "no key" ? "no activity key configured for this brain" : "brain unreachable"}
							</p>
						}
					>
						<ActivityMetrics activity={(a() as { activity: BrainActivity }).activity} />
						<ActivityChart days={(a() as { activity: BrainActivity }).activity.days} />
						<div style={{ display: "flex", gap: "8px", "align-items": "center", "margin-top": "6px", "flex-wrap": "wrap" }}>
							<Button variant="outline" size="sm" type="button"  onClick={handleReset}>
								reset metrics
							</Button>
							<Show when={resetMsg()}>
								<span class="muted" style={{ "font-size": "12px" }}>{resetMsg()}</span>
							</Show>
						</div>
					</Show>
				)}
			</Show>
		</Loading>
	);
}

/** Touch history — the audit record. Recent tail in the dialog; the table
 *  holds the full list. */
function TouchHistory(props: { prospectId: string }) {
	const touches = createMemo(() => getProspectTouchesQuery(props.prospectId));
	return (
		<details style={{ "margin-top": "8px" }}>
			<summary class="muted" style={{ cursor: "pointer", "font-size": "12px" }}>Touch history</summary>
			<Loading fallback={<p class="muted" style={{ "font-size": "12px" }}>Loading…</p>}>
				<Show when={touches()}
					fallback={<p class="muted" style={{ "font-size": "12px" }}>No touches logged yet.</p>}
				>
					<For each={touches() as unknown as ProspectTouch[]}>
						{(t) => (
							<div class="muted" style={{ "font-size": "12px", margin: "3px 0" }}>
								{new Date(t.completedAt as unknown as string).toLocaleDateString()} · {t.channel}
								<Show when={t.subject}>: {t.subject}</Show>
							</div>
						)}
					</For>
				</Show>
			</Loading>
		</details>
	);
}

function ActivityChart(props: { days: { dd: string; v: number; t: number }[] }) {
	// brains only report days with activity — fill a 14-slot window ending today
	// so "gaps" read as gaps, not as a shorter chart
	const byDay = new Map(props.days.map((d) => [d.dd, d]));
	const slots = Array.from({ length: 14 }, (_, i) => {
		const dd = new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10);
		return byDay.get(dd) ?? { dd, v: 0, t: 0 };
	});
	const max = Math.max(1, ...slots.map((s) => s.v + s.t));
	return (
		<div>
			<svg
				viewBox="0 0 140 30"
				style={{ width: "100%", height: "34px", display: "block", "margin-top": "4px" }}
				role="img"
				aria-label="visits and agent tool calls per day, last 14 days"
			>
				<For each={slots}>
					{(s, i) => {
						const x = i() * 10;
						const vh = (s.v / max) * 26;
						const th = (s.t / max) * 26;
						return (
							<>
								<rect x={x} y={28 - vh} width={6} height={vh} fill="#2980b9" rx={1} />
								<rect x={x + 6.5} y={28 - th} width={3} height={th} fill="#8e7cc3" rx={1} />
							</>
						);
					}}
				</For>
				<line x1={0} y1={28.5} x2={140} y2={28.5} stroke="rgba(127,127,127,0.35)" stroke-width={1} />
			</svg>
			<div class="muted" style={{ "font-size": "11px" }}>
				last 14 days — <span style={{ color: "#2980b9" }}>▮</span> visits <span style={{ color: "#8e7cc3" }}>▮</span> agent tool calls
			</div>
		</div>
	);
}

function ActivityMetrics(props: { activity: BrainActivity }) {
	const a = () => props.activity;
	return (
		<Show
			when={a().visits > 0 || a().toolCalls > 0}
			fallback={<p class="muted" style={{ "font-size": "12px", "font-style": "italic" }}>no brain activity yet</p>}
		>
			<div class="muted" style={{ "font-size": "12px", margin: "5px 0", display: "grid", gap: "2px" }}>
				<div>
					{a().visits} visit{a().visits === 1 ? "" : "s"}
					<Show when={a().visitDays > 1}> across {a().visitDays} days</Show>
					<Show when={a().lastVisit}> · last {fmtDate(new Date(a().lastVisit!))}</Show>
				</div>
				<div>
					read to {a().maxDepth}% · dwell {a().maxDwell ? fmtDur(a().maxDwell) : "0s"} · {a().clicks} click{a().clicks === 1 ? "" : "s"}
				</div>
				<Show when={a().toolCalls > 0}>
					<div>
						MCP: {a().toolCalls} call{a().toolCalls === 1 ? "" : "s"}
						<Show when={a().lastToolAt}> · last {fmtDate(new Date(a().lastToolAt!))}</Show>
						<Show when={a().tools.length}> — {a().tools.join(", ")}</Show>
					</div>
				</Show>
				<Show when={a().agent}>
					<div>agent: {a().agent}</div>
				</Show>
			</div>
		</Show>
	);
}

/** Opening the brain from here auto-sets the me-cookie (?key=) so Collin's
 * demo visits never pollute prospect tracking — no ritual to forget. */
function brainHref(p: OutreachProspect): string {
	const base = (p.brainUrl ?? "").replace(/\/+$/, "");
	return p.brainActivityKey ? `${base}/?key=${p.brainActivityKey}` : base;
}

/** Email preview card: latest synced thread for the prospect's address,
 *  who-has-the-ball badge, one-click address linking from thread history. */
function EmailSection(props: { prospect: OutreachProspect }) {
	const p = () => props.prospect;
	const data = createMemo(() => getProspectEmailCardQuery(p().id));
	const setContact = useAction(setOutreachContactAction);
	const navigate = useNavigate();
	const [linkMsg, setLinkMsg] = createSignal("");
	async function linkAddress(addr: string) {
		setLinkMsg("");
		const fd = new FormData();
		fd.set("id", p().id);
		fd.set("contact_name", p().contactName ?? "");
		fd.set("email", addr);
		const r = (await setContact(fd)) as { error?: string };
		if (r.error) setLinkMsg(r.error);
	}
	return (
		<Loading fallback={<p class="muted" style={{ "font-size": "12px" }}>Loading email…</p>}>
			<Show when={data()}>
				{(d) => (
					<div
						title="open in emails tab"
						style={{
							background: "rgba(0, 0, 0, 0.04)",
							"border-radius": "6px",
							padding: "8px",
							margin: "5px 0",
							display: "grid",
							gap: "4px",
							cursor: "pointer",
						}}
						onClick={(e) => {
							// the whole card jumps to the thread; chips/buttons keep their own behavior
							if ((e.target as HTMLElement).closest("a,button")) return;
							navigate(`/admin/email?q=${encodeURIComponent((d() as { email: string }).email)}`);
						}}
					>
						<div style={{ display: "flex", "align-items": "baseline", gap: "6px" }}>
							<span style={{ "font-weight": "600", "font-size": "12px" }}>Email</span>
							<Show
								when={(d() as { card: unknown }).card}
								fallback={<span class="muted" style={{ "font-size": "12px" }}>no synced threads with this address</span>}
							>
								<span
									class="badge"
									style={{
										color: (d() as { card: { replied: boolean } }).card.replied ? "var(--foreground)" : "var(--muted-foreground)",
										"margin-left": "auto",
									}}
								>
									{(d() as { card: { replied: boolean } }).card.replied ? "they replied" : "waiting on them"}
								</span>
							</Show>
						</div>
						<Show when={(d() as { card: { subject: string; lastMessageAt: Date } }).card}>
							{(c) => (
								<>
									<div class="muted" style={{ "font-size": "12px" }}>
										{c().subject} · {fmtDate(c().lastMessageAt)}
									</div>
									<div class="muted" style={{ "font-size": "12px", "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis" }}>
										{((d() as { card: { snippet: string | null } }).card.snippet ?? "").replace(/\s+/g, " ")}
									</div>
								</>
							)}
						</Show>
						<Show when={(d() as { suggestions: { email: string }[] }).suggestions.length}>
							<div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap", "margin-top": "4px" }}>
								<span class="muted" style={{ "font-size": "12px", "align-self": "center" }}>link:</span>
								<For each={(d() as { suggestions: { email: string; lastAt: Date }[] }).suggestions}>
									{(s) => (
										<Button variant="outline" size="sm" type="button"  title={fmtDate(s.lastAt)} onClick={() => linkAddress(s.email)}>
											{s.email}
										</Button>
									)}
								</For>
							</div>
						</Show>
						<Show when={linkMsg()}>
							<span class="login-error" style={{ "font-size": "12px" }}>{linkMsg()}</span>
						</Show>
					</div>
				)}
			</Show>
		</Loading>
	);
}

/** Boxed video block: description + copy email/test buttons + cap link. */
function VideoSection(props: { videoUrl?: string | null; videoId: string; description?: string | null }) {
	return (
		<Show when={props.videoUrl}>
			<div
				style={{
					background: "rgba(0, 0, 0, 0.04)",
					"border-radius": "6px",
					padding: "8px",
					margin: "5px 0",
					display: "grid",
					gap: "6px",
					"justify-items": "start",
				}}
			>
				<div style={{ "font-weight": "600" }}>Video</div>
				<Show when={props.description}>
					<div class="muted">{props.description}</div>
				</Show>
				<Button variant="outline" size="sm" type="button"
					
					onClick={() => navigator.clipboard.writeText(`${location.origin}/v/${props.videoId}`)}
				>
					copy email link
				</Button>
				<Button variant="outline" size="sm" type="button"
					
					onClick={() => navigator.clipboard.writeText(`${location.origin}/v/${props.videoId}?test=1`)}
				>
					copy test email link
				</Button>
				<Button as="a" variant="outline" size="sm" href={props.videoUrl!} target="_blank" rel="noreferrer">cap ↗</Button>
			</div>
		</Show>
	);
}

function BoardCard(props: {
		prospect: ProspectCard;
		due: boolean;
		overdue?: boolean;
		onDragStart?: (id: string | undefined) => void;
		onHoverStage?: (stage: string | undefined) => void;
		onDrop?: (stage: OutreachStage, id: string) => void;
		campaigns?: { id: string; name: string }[];
		templates?: SeqTemplate[];
	}) {
	const p = () => props.prospect;
	const setIcp = useAction(setOutreachIcpAction);
	const setBrain = useAction(setOutreachBrainAction);
	const setVideo = useAction(setOutreachVideoAction);
	const setContact = useAction(setOutreachContactAction);
	const promote = useAction(promoteProspectContactAction);
	const setCampaign = useAction(setProspectCampaignAction);
	const [editing, setEditing] = createSignal(false);
	const [error, setError] = createSignal("");
	const [dragging, setDragging] = createSignal(false);
	const [open, setOpen] = createSignal(false);
	let dialogRef!: HTMLDialogElement;

	// pointer-based drag (not HTML5 DnD): native drag is a black box across
	// browsers/touch — link-steal, no auto-scroll, dead zones. With pointer
	// events: <5px move = click (opens dialog), more = drag; drop target is
	// resolved from elementFromPoint, so columns just need a data-stage attr.
	let drag: { startX: number; startY: number; active: boolean } | null = null;
	let cardRef!: HTMLDivElement;

	function stageAt(x: number, y: number): string | undefined {
		const el = document.elementFromPoint(x, y)?.closest?.("[data-stage]") as HTMLElement | null;
		return el?.dataset.stage;
	}

	function onPointerDown(e: PointerEvent) {
		if (e.button !== 0) return;
		// buttons/inputs keep press semantics; links are allowed — preventDefault
		// stops the browser from dragging the link URL instead of the card
		if ((e.target as HTMLElement).closest("button,input,select,textarea,form,dialog")) return;
		e.preventDefault();
		drag = { startX: e.clientX, startY: e.clientY, active: false };
		window.addEventListener("pointermove", onPointerMove);
		window.addEventListener("pointerup", onPointerUp, { once: true });
		window.addEventListener("pointercancel", onPointerCancel, { once: true });
	}

	function onPointerMove(e: PointerEvent) {
		if (!drag) return;
		if (!drag.active) {
			if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
			drag.active = true;
			setDragging(true);
			props.onDragStart?.(p().id);
		}
		e.preventDefault();
		props.onHoverStage?.(stageAt(e.clientX, e.clientY));
		// horizontal auto-scroll when the pointer nears the board's edges
		const board = cardRef.closest(".board") as HTMLElement | null;
		if (board) {
			const r = board.getBoundingClientRect();
			if (e.clientX > r.right - 56) board.scrollLeft += 14;
			else if (e.clientX < r.left + 56) board.scrollLeft -= 14;
		}
	}

	function finish() {
		window.removeEventListener("pointermove", onPointerMove);
		setDragging(false);
		drag = null;
		props.onHoverStage?.(undefined);
	}

	function onPointerCancel() {
		if (drag?.active) props.onDragStart?.(undefined);
		finish();
	}

	function onPointerUp(e: PointerEvent) {
		const wasDrag = drag?.active;
		finish();
		if (!wasDrag) {
			// it was a click: links/buttons keep their own behavior
			if (!(e.target as HTMLElement).closest("a,button,input,select,textarea,form")) {
				setOpen(true);
				if (!dialogRef.open) dialogRef.showModal();
			}
			return;
		}
		props.onDragStart?.(undefined);
		const stage = stageAt(e.clientX, e.clientY);
		if (stage && stage !== p().stage) props.onDrop?.(stage as OutreachStage, p().id);
	}

	// advance button: on a sequence it completes the current touch (next step +
	// re-stamped nextActionAt/note, one tx); otherwise one click to the next
	// stage WITH its next-action preset (STAGE_NEXT_DAYS).
	const seqSteps = () => props.templates?.find((t) => t.id === p().sequenceTemplateId)?.steps ?? null;
	const seqAdvance = () => {
		const steps = seqSteps();
		const step = p().sequenceStep;
		return steps && step ? advanceTouch(steps, step) : null;
	};
	const currentTouch = () => seqSteps()?.[(p().sequenceStep ?? 1) - 1] ?? null;

	// manual Prospeo reveal — email 1 cr, mobile 10 cr, never automatic
	const [revealNote, setRevealNote] = createSignal("");
	const [revealing, setRevealing] = createSignal<"" | "email" | "phone">("");
	async function reveal(kind: "email" | "phone") {
		setRevealNote("");
		setRevealing(kind);
		try {
			const r = await fetch("/api/outreach/reveal", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ prospectId: p().id, kind }),
			});
			const d = (await r.json()) as { error?: string; note?: string };
			setRevealNote(r.ok ? (d.note ?? (kind === "email" ? "email revealed" : "phone revealed")) : (d.error ?? "reveal failed"));
			await revalidate("admin-outreach");
		} catch {
			setRevealNote("reveal failed — check your connection");
		} finally {
			setRevealing("");
		}
	}
	async function advance() {
		const sa = seqAdvance();
		if (sa) {
			const done = seqSteps()?.[(p().sequenceStep ?? 1) - 1]; // the touch being completed
			const r = await transact({
				kind: "prospect",
				rowId: p().id,
				patch: {
					sequenceStep: sa.step,
					nextActionAt: new Date(Date.now() + sa.days * 86_400_000),
					nextActionNote: sa.touch.subject ?? sa.touch.note ?? null,
				},
				label: "Sequence advance",
			});
			if (r === "synced" && done) {
				// touch history — the audit record lives beside the row, not in notes
				try {
					const res = await fetch("/api/outreach/touch", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							prospectId: p().id,
							step: p().sequenceStep,
							channel: done.channel,
							subject: done.subject ?? null,
							note: done.note ?? null,
						}),
					});
					// a 500 here means the log row never landed — say so, don't swallow it
					if (!res.ok) throw new Error("log insert failed");
				} catch {
					setError("Touch advanced but not logged — check your connection");
				}
			}
			return;
		}
		const a = ADVANCE[p().stage as OutreachStage];
		if (!a) return;
		const days = STAGE_NEXT_DAYS[a.next];
		await transact({
			kind: "prospect",
			rowId: p().id,
			patch: days ? { stage: a.next, nextActionAt: new Date(Date.now() + days * 86_400_000) } : { stage: a.next },
			label: "Stage change",
		});
	}
	// one-click promote of the inline contact into the People system (idempotent)
	async function makePerson() {
		setError("");
		const ok = await appConfirm({
			title: `Make ${p().contactName ?? "this contact"} a person?`,
			description: "Creates their profile and links/creates the company so the People tab can link them.",
			confirmLabel: "Make person",
		});
		if (!ok) return;
		const fd = new FormData();
		fd.set("id", p().id);
		const r = (await promote(fd)) as { error?: string } | undefined;
		if (r?.error) setError(r.error);
	}


	// candidate review: the fit gate the connect automation checks
	async function approveIcp() {
		setError("");
		const fd = new FormData();
		fd.set("id", p().id);
		fd.set("icp_approved", p().icpApproved ? "0" : "1");
		const r = (await setIcp(fd)) as { error?: string };
		if (r.error) setError(r.error);
	}

	async function handleSave(e: Event) {
		e.preventDefault();
		setError("");
		const fd = new FormData(e.target as HTMLFormElement);
		const stage = String(fd.get("stage"));
		// stage + next action are plain whitelisted prospect fields — one optimistic tx
		const inst = String(withInstantIso(fd).get("next_action_at") || "");
		const patch: Record<string, unknown> = {
			nextActionAt: inst ? new Date(inst) : null,
			nextActionNote: String(fd.get("next_action_note") || "").trim() || null,
		};
		if (stage !== p().stage) {
			if (!OUTREACH_STAGES.includes(stage as OutreachStage)) {
				setError("Unknown stage.");
				return;
			}
			patch.stage = stage;
		}
		const r = await transact({ kind: "prospect", rowId: p().id, patch, label: "Save stage + next action" });
		if (r === "failed") {
			setError("Save failed — check your connection and try again.");
			return;
		}
		const contactName = String(fd.get("contact_name") || "").trim();
		const email = String(fd.get("email") || "").trim();
		if (contactName !== (p().contactName ?? "") || email !== (p().email ?? "")) {
			const rc = (await setContact(fd)) as { error?: string };
			if (rc.error) {
				setError(rc.error);
				return;
			}
		}
		const brainUrl = String(fd.get("brain_url") || "").trim();
		const brainKey = String(fd.get("brain_activity_key") || "").trim();
		if (brainUrl !== (p().brainUrl ?? "") || brainKey !== (p().brainActivityKey ?? "")) {
			const r2 = (await setBrain(fd)) as { error?: string };
			if (r2.error) {
				setError(r2.error);
				return;
			}
		}
		const videoUrl = String(fd.get("video_url") || "").trim();
		const videoDesc = String(fd.get("video_description") || "").trim();
		if (videoUrl !== (p().video?.url ?? "") || videoDesc !== (p().video?.description ?? "")) {
			const r3 = (await setVideo(fd)) as { error?: string };
			if (r3.error) {
				setError(r3.error);
				return;
			}
		}
		const campaignId = String(fd.get("campaign_id") || "").trim();
		if (campaignId !== (p().campaignId ?? "")) {
			const r4 = (await setCampaign(fd)) as { error?: string };
			if (r4.error) {
				setError(r4.error);
				return;
			}
		}
		const icpChanged =
			String(fd.get("region")) !== p().region ||
			String(fd.get("revenue_band")) !== p().revenueBand ||
			String(fd.get("tech_team")) !== p().techTeam ||
			String(fd.get("ai_interest")) !== p().aiInterest ||
			String(fd.get("icp_approved")) !== (p().icpApproved ? "1" : "0");
		if (icpChanged) {
			const r5 = (await setIcp(fd)) as { error?: string };
			if (r5.error) {
				setError(r5.error);
				return;
			}
		}
		setEditing(false);
	}

	return (
		<div
			class={["board-card", { dragging: dragging() }]}
			ref={cardRef}
			style={{ "border-color": props.overdue ? "var(--red)" : undefined }}
			onPointerDown={onPointerDown}
		>
			<div style={{ display: "flex", "align-items": "baseline", gap: "6px" }}>
				<span style={{ "font-weight": "600", "font-size": "13px" }}>{p().company}</span>
				<Show when={p().icpApproved}>
					<span class="badge badge-active" style={{ "white-space": "nowrap" }}>ICP ✓</span>
				</Show>
				<Show when={props.due}>
					<span class="badge" style={{ "margin-left": "auto", "white-space": "nowrap" }}>due</span>
				</Show>
			</div>
			<Show when={p().stage === "candidate"}>
				<Button variant="outline" size="sm" type="button"  style={{ margin: "4px 0" }} onClick={() => void approveIcp()}>
					{p().icpApproved ? "Un-approve" : "Approve fit"}
				</Button>
			</Show>
			<Show when={p().contactName || p().email || p().title || p().phone || p().linkedinUrl}>
				<div class="muted" style={{ "font-size": "12px" }}>
					<Show when={p().contactName}>{p().contactName}</Show>
					<Show when={p().contactName && p().email}> · </Show>
					<Show when={p().email}>
						<a href={`mailto:${p().email}`} class="muted">{p().email}</a>
					</Show>
				</div>
				{/* person-card fields — saved-search imports land here (title, phone, LinkedIn) */}
				<div class="muted" style={{ "font-size": "12px" }}>
					<Show when={p().title}>{p().title}</Show>
					<Show when={p().title && (p().phone || p().linkedinUrl)}> · </Show>
					<Show when={p().phone}><a href={`tel:${p().phone}`}>{p().phone}</a></Show>
					<Show when={(p().title || p().phone) && p().linkedinUrl}> · </Show>
					<Show when={p().linkedinUrl}><a href={p().linkedinUrl!} target="_blank" rel="noreferrer">LinkedIn</a></Show>
				</div>
			</Show>
			<Show when={!p().email || !p().phone}>
				<div style={{ display: "flex", gap: "6px", margin: "4px 0", "flex-wrap": "wrap" }}>
					<Show when={!p().email}>
						<Button variant="outline" size="sm" type="button" disabled={revealing() !== ""} onClick={() => void reveal("email")}>
							{revealing() === "email" ? "Revealing…" : "Reveal email · 1 cr"}
						</Button>
					</Show>
					<Show when={!p().phone}>
						<Button variant="outline" size="sm" type="button" disabled={revealing() !== ""} onClick={() => void reveal("phone")}>
							{revealing() === "phone" ? "Revealing…" : "Reveal phone · 10 cr"}
						</Button>
					</Show>
				</div>
			</Show>
			<Show when={revealNote()}>
				<div class="muted" style={{ "font-size": "11px" }}>{revealNote()}</div>
			</Show>

			<div class="muted" style={{ "font-size": "12px", margin: "5px 0", color: props.due ? "var(--foreground)" : undefined }}>
				→ {fmtDate(p().nextActionAt)}
				<Show when={p().nextActionNote}> — {p().nextActionNote}</Show>
			</div>
			<Show when={seqSteps() && p().sequenceStep}>
				<div class="muted" style={{ "font-size": "11px" }}>
					seq {p().sequenceStep}/{seqSteps()!.length} · {touchLabel(seqSteps()!, p().sequenceStep ?? 1)}
				</div>
			</Show>
			{/* the touch's actual copy — what you work from when the card is due */}
			<Show when={props.due && currentTouch()?.body}>
				<div style={{ margin: "6px 0", padding: "8px", background: "var(--muted)", "border-radius": "6px", "font-size": "12px", "white-space": "pre-wrap" }}>
					{currentTouch()!.body}
				</div>
			</Show>
			{/* the daily queue is one-click: the advance button lives on the card face
			    whenever the row is due, not only inside the detail dialog. On a
			    sequence the button completes the current touch and re-stamps. */}
			<Show when={props.due && (seqAdvance() || ADVANCE[p().stage as OutreachStage])}>
				<Button size="sm" type="button" style={{ margin: "4px 0" }} onClick={() => void advance()}>
					{seqAdvance()
						? `Done → ${touchLabel(seqSteps()!, seqAdvance()!.step)}`
						: ADVANCE[p().stage as OutreachStage]!.label}
				</Button>
			</Show>

			{/* email status — matched by the prospect's address against the synced
		    corpus; "view" opens the Email tab pre-filtered to that address */}
			<Show when={p().emailStatus?.lastSentAt}>
				<div class="muted" style={{ "font-size": "12px", margin: "5px 0" }}>
					sent {fmtDate(p().emailStatus!.lastSentAt!)}
				</div>
			</Show>


			{/* edit form lives in the detail dialog only — the card stays minimal.
			    stage select covers touch + keyboard — HTML5 drag doesn't fire there */}

			{/* detail dialog: email, brain digest + activity live here, not on the card */}
			<dialog
				class="prospect-modal"
				ref={dialogRef}
				onClick={(e) => e.stopPropagation()}
				onClose={() => setOpen(false)}
			>
				<Show when={open()}>
				<Show when={error()}>
					<p class="login-error">{error()}</p>
				</Show>
					<div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
						<h2 style={{ margin: "0", "font-size": "15px" }}>{p().company}</h2>
						<div style={{ "margin-left": "auto", display: "flex", gap: "6px" }}>
						<Show when={seqAdvance() || ADVANCE[p().stage as OutreachStage]}>
							<Button size="sm" type="button"  onClick={() => void advance()}>
								{seqAdvance()
									? `Done → ${touchLabel(seqSteps()!, seqAdvance()!.step)}`
									: ADVANCE[p().stage as OutreachStage]!.label}
							</Button>
						</Show>
						<Button variant="outline" size="sm" type="button"
							
							onClick={() => setEditing(!editing())}
						>
							{editing() ? "Close editor" : "Edit"}
						</Button>
								<Button variant="outline" size="sm" type="button"  onClick={() => dialogRef.close()}>
									Close
								</Button>
							</div>
					</div>
					<Show when={p().contactName || p().email}>
						<p style={{ margin: "10px 0", "font-size": "13px" }}>
							<Show when={p().contactName}>{p().contactName} · </Show>
							<Show when={p().email}>
								<a href={`mailto:${p().email}`}>{p().email}</a>
							</Show>
						</p>
					</Show>
					<Show when={p().contactId} fallback={
						<Show when={p().contactName && p().email}>
							<Button variant="outline" size="sm" type="button" onClick={() => void makePerson()}>Make person</Button>
						</Show>
					}>
						<span class="muted" style={{ "font-size": "12px" }}>person ✓</span>
					</Show>
					<Show when={p().email}>
						<EmailSection prospect={p()} />
					</Show>
					<div class="muted" style={{ "font-size": "12px", margin: "8px 0", color: props.due ? "var(--foreground)" : undefined }}>
						→ {fmtDate(p().nextActionAt)}
						<Show when={p().nextActionNote}> — {p().nextActionNote}</Show>
					</div>
					<div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", margin: "12px 0" }}>
						<Show when={p().brainUrl}>
							<Button as="a" variant="outline" size="sm" href={brainHref(p())} target="_blank" rel="noreferrer">brain ↗</Button>
						</Show>
						<VideoSection videoUrl={p().video?.url} videoId={p().video?.id ?? p().id} description={p().video?.description} />
					</div>
					<Show when={p().brainUrl}>
						<ActivityDetails prospect={p()} />
						<details style={{ "margin-top": "8px" }}>
							<summary class="muted" style={{ cursor: "pointer", "font-size": "12px" }}>What to mention (digest)</summary>
							<DigestSection brainUrl={p().brainUrl!} />
						</details>
					</Show>
					<Show when={(() => { const v = p().video; return v ? videoSummary(v) : null; })()}>
						{(s) => <div class="muted" style={{ "font-size": "12px", margin: "8px 0" }}>{s()}</div>}
					</Show>
					<TouchHistory prospectId={p().id} />
					<Show when={p().notes}>
						<p class="muted" style={{ "font-size": "12px", margin: "8px 0" }}>{p().notes}</p>
					</Show>
				</Show>
				<Show when={editing()}>
					<form onSubmit={handleSave} style={{ display: "grid", gap: "8px", "margin-top": "12px" }}>
						<input type="hidden" name="id" value={p().id} />
						<input type="text" name="contact_name" placeholder="Contact name" value={p().contactName ?? ""} />
						<input type="email" name="email" placeholder="Email (sent-to address)" value={p().email ?? ""} spellcheck={false} />
						<SelectField
							name="stage"
							value={p().stage}
							options={OUTREACH_STAGES.map((s) => ({ value: s, label: stageLabel(s) }))}
						/>
						<input type="datetime-local" name="next_action_at" value={toInputValue(p().nextActionAt)} />
						<input type="url" name="video_url" placeholder="Video URL (cap.so share link)" value={p().video?.url ?? ""} spellcheck={false} />
						<input type="text" name="video_description" placeholder="Video description (what it shows / why)" value={p().video?.description ?? ""} />
						<input type="text" name="next_action_note" placeholder="Next action note" value={p().nextActionNote ?? ""} />
						<input type="url" name="brain_url" placeholder="Brain URL (https://….madcactus.org)" value={p().brainUrl ?? ""} spellcheck={false} />
						<input type="text" name="brain_activity_key" placeholder="Brain activity key" value={p().brainActivityKey ?? ""} spellcheck={false} />
						<SelectField
							name="campaign_id"
							value={p().campaignId ?? ""}
							options={() => [
								{ value: "", label: "— no campaign —" },
								...(props.campaigns ?? []).map((c) => ({ value: c.id, label: c.name })),
							]}
						/>
						{/* ICP fields — researched, never asked of the lead */}
						<div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
							<SelectField
								name="region"
								value={p().region}
								options={["unknown", "Midwest", "other"].map((v) => ({ value: v, label: "region: " + v }))}
							/>
							<SelectField
								name="revenue_band"
								value={p().revenueBand}
								options={["unknown", "low", "mid", "high"].map((v) => ({ value: v, label: "revenue: " + v }))}
							/>
							<SelectField
								name="tech_team"
								value={p().techTeam}
								options={["unknown", "none", "small", "large"].map((v) => ({ value: v, label: "tech team: " + v }))}
							/>
							<SelectField
								name="ai_interest"
								value={p().aiInterest}
								options={["unknown", "none", "some", "high"].map((v) => ({ value: v, label: "AI interest: " + v }))}
							/>
							<SelectField
								name="icp_approved"
								value={p().icpApproved ? "1" : "0"}
								options={[
									{ value: "0", label: "ICP: not approved" },
									{ value: "1", label: "ICP: approved" },
								]}
							/>
						</div>
						<Button size="sm" type="submit">Save</Button>
					</form>
				</Show>
			</dialog>
		</div>
	);
}

function Board(props: { all: ProspectCard[]; dueIds: Set<string>; campaigns: { id: string; name: string }[]; templates?: SeqTemplate[] }) {
	const [hoverStage, setHoverStage] = createSignal<string | undefined>();
	const [error, setError] = createSignal("");

	const columns = createMemo(() => {
		return OUTREACH_STAGES.map((stage) => ({
			stage,
			cards: props.all.filter((p) => p.stage === stage).sort((a, b) => sortCards(a, b, props.dueIds)),
		}));
	});

	async function handleDrop(stage: OutreachStage, id: string) {
		setHoverStage(undefined);
		const p = props.all.find((x) => x.id === id);
		if (!p || p.stage === stage) return;
		await transact({ kind: "prospect", rowId: id, patch: { stage }, label: "Stage change" });
		setError("");
	}


	return (
		<div>
			<Show when={error()}>
				<p class="login-error">{error()}</p>
			</Show>
			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show when={props.all.length} fallback={<p class="muted">No prospects yet — add one above.</p>}>
					<div class="board">
						<For each={columns()}>
							{(col) => (
								<div
									class={["board-col", { "drag-over": hoverStage() === col.stage }]}
									data-stage={col.stage}
								>
									<div class="board-col-head">
										<span class="dot" style={{ background: STAGE_COLOR[col.stage] }} />
										{stageLabel(col.stage)}
										<span class="board-col-count">{col.cards.length}</span>
									</div>
									<div class="board-cards">
										<For each={col.cards}>
											{(p) => (
												<BoardCard
													prospect={p}
													due={props.dueIds.has(p.id)}
													onHoverStage={setHoverStage}
													onDrop={handleDrop}
													campaigns={props.campaigns}
													templates={props.templates}
												/>
											)}
										</For>
										<Show when={!col.cards.length}>
											<p class="muted" style={{ "font-size": "12px", margin: "0" }}>drop here</p>
										</Show>
									</div>
								</div>
							)}
						</For>
					</div>
				</Show>
			</Loading>
		</div>
	);
}

/** Due today — the daily execution list: every row whose next action falls
 *  before end of today and isn't won/shutdown, oldest first. Cards carry a
 *  one-click advance button; click anywhere else for the detail dialog. */
function DueTab(props: { rows: ProspectCard[]; overdueIds: Set<string>; campaigns: { id: string; name: string }[]; templates?: SeqTemplate[] }) {
	return (
		<Show when={props.rows.length} fallback={<p class="muted">Nothing due — the queue is clear.</p>}>
			<div style={{ display: "grid", gap: "10px", "max-width": "640px" }}>
				<For each={props.rows}>
					{(p) => <BoardCard prospect={p} due={true} overdue={props.overdueIds.has(p.id)} campaigns={props.campaigns} templates={props.templates} />}
				</For>
			</div>
		</Show>
	);
}

/** Sequence cell — apply a template, complete the current touch, or stop.
 *  Applying/completing stamps nextActionAt + note from the template (tx). */
function SequenceCell(props: { p: ProspectCard; templates: SeqTemplate[] }) {
	const save = (patch: Record<string, unknown>, label: string) =>
		transact({ kind: "prospect", rowId: props.p.id, patch, label });
	const tpl = () => props.templates.find((t) => t.id === props.p.sequenceTemplateId) ?? null;
	const stamp = (t: SeqTemplate, step: number) => {
		const a = advanceTouch(t.steps, step);
		if (!a) return;
		save(
			{
				sequenceTemplateId: t.id,
				sequenceStep: a.step,
				nextActionAt: new Date(Date.now() + a.days * 86_400_000),
				nextActionNote: a.touch.subject ?? a.touch.note ?? null,
			},
			"Sequence",
		);
	};
	return (
		<Show
			when={tpl() && props.p.sequenceStep}
			fallback={
				<select
					value=""
					style={{ "font-size": "12px" }}
					onChange={(e) => {
						const t = props.templates.find((x) => x.id === e.currentTarget.value);
						// applyTouch (NOT advance) stamps step 1 with its own D-offset
						// — advanceTouch(steps, 1) would skip the first touch
						const a = t ? applyTouch(t.steps) : null;
						if (t && a)
							save(
								{
									sequenceTemplateId: t.id,
									sequenceStep: a.step,
									nextActionAt: new Date(Date.now() + a.days * 86_400_000),
									nextActionNote: a.touch.subject ?? a.touch.note ?? null,
								},
								"Sequence applied",
							);
					}}
				>
					<option value="">Apply sequence…</option>
					<For each={props.templates}>{(t) => <option value={t.id}>{t.name}</option>}</For>
				</select>
			}
		>
			<div style={{ display: "flex", gap: "4px", "align-items": "center" }}>
				<span class="muted" style={{ "font-size": "12px", "white-space": "nowrap" }}>
					{touchLabel(tpl()!.steps, props.p.sequenceStep ?? 1)}
				</span>
				<Button variant="outline" size="sm" type="button" title="Touch done → next step" onClick={() => stamp(tpl()!, props.p.sequenceStep!)}>
					✓
				</Button>
				<Button
					variant="outline"
					size="sm"
					type="button"
					title="Stop sequence (manual scheduling)"
					onClick={() => save({ sequenceTemplateId: null, sequenceStep: null }, "Sequence stopped")}
				>
					×
				</Button>
			</div>
		</Show>
	);
}

/** One editable table row — stage/next-action/notes/source commit per change
 *  via transact(); contact name + email stay in the detail dialog (they live
 *  in the notes column's company cell here, one row per company). */
function ProspectRow(props: { p: ProspectCard; templates: SeqTemplate[] }) {
	const p = () => props.p;
	const save = (patch: Record<string, unknown>, label: string) =>
		transact({ kind: "prospect", rowId: p().id, patch, label });
	return (
		<tr>
			<td>
				<div style={{ "font-weight": "600", "font-size": "13px" }}>{p().company}</div>
				<Show when={p().contactName || p().email}>
					<div class="muted" style={{ "font-size": "12px" }}>
						<Show when={p().contactName}>{p().contactName}<Show when={p().email}> · </Show></Show>
						<Show when={p().email}><a href={`mailto:${p().email}`}>{p().email}</a></Show>
					</div>
				</Show>
			</td>
			<td>
				<select
					value={p().stage}
					style={{ "font-size": "12px" }}
					onChange={(e) => void save({ stage: e.currentTarget.value }, "Stage change")}
				>
					<For each={OUTREACH_STAGES}>{(s) => <option value={s}>{stageLabel(s)}</option>}</For>
				</select>
			</td>
			<td>
				<input
					type="datetime-local"
					value={toInputValue(p().nextActionAt)}
					style={{ "font-size": "12px" }}
					onChange={(e) => {
						const v = e.currentTarget.value;
						void save({ nextActionAt: v ? new Date(v) : null }, "Next action");
					}}
				/>
			</td>
			<td>
				<SequenceCell p={p()} templates={props.templates} />
			</td>
			<td>
				<input
					type="text"
					value={p().notes ?? ""}
					placeholder="notes — contact details, thread log"
					style={{ width: "100%", "min-width": "200px", "font-size": "12px" }}
					onChange={(e) => void save({ notes: e.currentTarget.value }, "Notes")}
				/>
			</td>
			<td>
				<input
					type="text"
					value={p().sourceNote ?? ""}
					placeholder="source tag"
					style={{ width: "100%", "min-width": "150px", "font-size": "12px" }}
					onChange={(e) => void save({ sourceNote: e.currentTarget.value }, "Source")}
				/>
			</td>
		</tr>
	);
}

/** All people + companies as one editable table (one row per company,
 *  contact lives in the company cell / notes). Native inputs keep it
 *  keyboard-first; edits are optimistic txs. */
function TableTab(props: { rows: ProspectCard[]; templates: SeqTemplate[] }) {
	const [q, setQ] = createSignal("");
	const rows = () => {
		const t = q().trim().toLowerCase();
		if (!t) return props.rows;
		return props.rows.filter((p) =>
			[p.company, p.contactName, p.email, p.notes, p.sourceNote, p.stage].some((v) => v?.toLowerCase().includes(t)),
		);
	};
	return (
		<div>
			<div style={{ display: "flex", gap: "8px", "align-items": "baseline", "margin-bottom": "8px" }}>
				<input
					type="search"
					placeholder="Filter company, contact, notes, source…"
					value={q()}
					onInput={(e) => setQ(e.currentTarget.value)}
					style={{ "max-width": "340px", width: "100%" }}
				/>
				<span class="muted" style={{ "font-size": "12px" }}>{rows().length} of {props.rows.length}</span>
			</div>
			<Show when={rows().length} fallback={<p class="muted">No matches.</p>}>
				<div style={{ "overflow-x": "auto" }}>
				<table class="table">
					<thead>
						<tr><th>Company / contact</th><th>Stage</th><th>Next action</th><th>Sequence</th><th>Notes</th><th>Source</th></tr>
					</thead>
					<tbody>
						<For each={rows()}>{(p) => <ProspectRow p={p} templates={props.templates} />}</For>
					</tbody>
				</table>
				</div>
			</Show>
		</div>
	);
}


/** All people, one row per person — a company can hold many. Company cell
 *  links to the CRM org; Outreach cell shows the prospect stage(s) they're
 *  the contact for. Add/link/unlink edits reuse the people actions; deep
 *  editing lives on the dossier page. */

function PeopleTab() {
	const people = createMemo(() => getPeopleQuery(), { deferStream: true });
	const companies = createMemo(() => getCompaniesQuery(), { deferStream: true });
	const createPerson = useAction(createPersonAction);
	const [q, setQ] = createSignal("");
	const list = () => {
		const all = people() ?? [];
		const t = q().trim().toLowerCase();
		if (!t) return all;
		return all.filter((m) =>
			[m.name, m.email, ...m.companies.map((c) => c.name), ...m.prospects.map((pr) => pr.company)].some((v) =>
				v?.toLowerCase().includes(t),
			),
		);
	};
	return (
		<div>
			<div style={{ display: "flex", gap: "8px", "align-items": "baseline", "margin-bottom": "8px" }}>
				<input
					type="search"
					placeholder="Filter person, company, stage…"
					value={q()}
					onInput={(e) => setQ(e.currentTarget.value)}
					style={{ "max-width": "340px", width: "100%" }}
				/>
				<span class="muted" style={{ "font-size": "12px" }}>
					{list().length} of {(people() ?? []).length}
				</span>
				<span style={{ "margin-left": "auto" }}>
					<CreateDialog
						label="New person"
						title="Add a person"
						submitLabel="Add"
						onSubmit={(fd) => createPerson(fd) as Promise<{ error?: string } | undefined>}
					>
						<div class="form-group">
							<label for="new_person_name">Name</label>
							<input type="text" id="new_person_name" name="name" required placeholder="Eric Brownell" />
						</div>
						<div class="form-group">
							<label for="new_person_email">Email</label>
							<input type="email" id="new_person_email" name="email" required spellcheck={false} />
						</div>
						<div class="form-group">
							<label for="new_person_company">Company (optional)</label>
							<select id="new_person_company" name="company_id">
								<option value="">None</option>
								<For each={companies() ?? []}>{(c) => <option value={c.id}>{c.name}</option>}</For>
							</select>
						</div>
						<p class="muted" style={{ "font-size": "12px" }}>
							No portal invite is sent — invite from the company page when they need portal access.
						</p>
					</CreateDialog>
				</span>
			</div>
			<Show when={list().length} fallback={<p class="muted">No people yet. Add one, or promote a contact from the board.</p>}>
				<div style={{ "overflow-x": "auto" }}>
				<table class="table">
					<thead>
						<tr>
							<th>Person</th>
							<th>Company</th>
							<th>Email</th>
							<th>Outreach</th>
						</tr>
					</thead>
					<tbody>
						<For each={list()}>
							{(m) => (
								<tr>
									<td style={{ "font-size": "13px" }}>
										<a href={`/admin/contacts/${m.shortId}`}>{m.name}</a>
									</td>
									<td style={{ "font-size": "12px" }}>
										<Show when={m.companies.length} fallback={<span class="muted">—</span>}>
											<For each={m.companies}>
												{(c, i) => (
													<>
														<Show when={i() > 0}> · </Show>
														<a href={`/admin/companies/${c.shortId}`}>{c.name}</a>
													</>
												)}
											</For>
										</Show>
									</td>
									<td class="muted" style={{ "font-size": "12px" }}>
										<a href={`mailto:${m.email}`}>{m.email}</a>
									</td>
									<td style={{ "font-size": "12px" }}>
										<Show when={m.prospects.length} fallback={<span class="muted">—</span>}>
											<For each={m.prospects}>
												{(pr) => (
													<div>
													<Show when={pr.companyId} fallback={<span>{pr.company}</span>}>
														<a href={`/admin/companies/${pr.shortId}`}>{pr.companyName ?? pr.company}</a>
													</Show>
														<span class="badge" style={{ "margin-left": "6px", color: "var(--muted-foreground)" }}>{stageLabel(pr.stage)}</span>
													</div>
												)}
											</For>
										</Show>
									</td>
								</tr>
							)}
						</For>
					</tbody>
				</table>
				</div>
			</Show>
		</div>
	);
}

const TABS = [
	{ key: "due", label: "Due today" },
	{ key: "table", label: "All companies" },
	{ key: "people", label: "People" },
	{ key: "board", label: "Funnel board" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

export default function AdminOutreach() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const createProspect = useAction(createOutreachAction);
	const outreach = createMemo(() => getOutreachQuery(), { deferStream: true });
	const [tab, setTab] = createSignal<TabKey>("due");

	// pool seed moved out of Board — every tab reads the same pool; drag-to-stage
	// and table edits are txs (pool applies instantly, server syncs in background)
	createEffect(
		() => outreach()?.all,
		(all) => {
			if (!all) return;
			ingestKind("prospect", all as unknown as PoolRow[], {
				reconcile: true,
				refetch: () => void revalidate("admin-outreach"),
			});
		},
	);

	const all = () => (poolSeeded("prospect") ? poolRows<ProspectCard>("prospect") : outreach()?.all ?? []);

	// due = next action before end of local today, stage not won/shutdown.
	// Computed from the pool so advancing a row pulls it off the queue instantly.
	const dueIds = createMemo(
		() => {
			const end = endOfToday();
			return new Set(
				all()
					.filter((p) => p.nextActionAt && new Date(p.nextActionAt) <= end && p.stage !== "won" && p.stage !== "shutdown")
					.map((p) => p.id),
			);
		},
	);
	const overdueIds = createMemo(
		() => {
			const start = startOfToday();
			return new Set(all().filter((p) => p.nextActionAt && new Date(p.nextActionAt) < start && dueIds().has(p.id)).map((p) => p.id));
		},
	);
	// oldest first — the spec of the daily list
	const dueRows = createMemo(() =>
		all()
			.filter((p) => dueIds().has(p.id))
			.sort((a, b) => new Date(a.nextActionAt!).getTime() - new Date(b.nextActionAt!).getTime()),
	);

	return (
		<Layout user={latest(user)}>
			<Title>Outreach — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "gap": "16px", "margin-bottom": "16px" }}>
				<div>
					<h1 class="page-title">Outreach Pipeline</h1>
					<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
						Work the queue, edit the table, or drag the board. Manual follow-ups — no email is sent from here. ·{" "}
						<a href="/admin/saved-searches">Saved searches</a> · <a href="/admin/sequence-templates">Sequence scripts</a>
					</p>
				</div>
				<CreateDialog
					label="Add prospect"
					title="Add prospect"
					submitLabel="Add"
					onSubmit={(fd) => createProspect(withInstantIso(fd)) as Promise<{ error?: string; success?: string }>}
				>
					<div class="form-row">
						<div class="form-group">
							<label for="prospect_company">Company *</label>
							<input type="text" id="prospect_company" name="company" required />
						</div>
						<div class="form-group">
							<label for="prospect_contact">Contact name</label>
							<input type="text" id="prospect_contact" name="contact_name" />
						</div>
					</div>
					<div class="form-group">
						<label for="prospect_email">Email</label>
						<input type="email" id="prospect_email" name="email" spellcheck={false} />
					</div>
					<div class="form-row">
						<div class="form-group">
							<label for="prospect_brain">Brain URL</label>
							<input type="url" id="prospect_brain" name="brain_url" placeholder="https://…" spellcheck={false} />
						</div>
						<div class="form-group">
							<label for="prospect_brain_key">Brain activity key</label>
							<input type="text" id="prospect_brain_key" name="brain_activity_key" spellcheck={false} />
						</div>
					</div>
					<div class="form-row">
						<div class="form-group">
							<label for="prospect_video">Video URL</label>
							<input type="url" id="prospect_video" name="video_url" spellcheck={false} />
						</div>
						<div class="form-group">
							<label for="prospect_stage">Stage</label>
							<SelectField
								id="prospect_stage"
								name="stage"
								value={OUTREACH_STAGES[0]}
								options={OUTREACH_STAGES.map((s) => ({ value: s, label: stageLabel(s) }))}
							/>
						</div>
					</div>
					<div class="form-group">
						<label for="prospect_next">First next action</label>
						<input type="datetime-local" id="prospect_next" name="next_action_at" />
						<span class="muted" style={{ "font-size": "12px" }}>Defaults to 5 days from now.</span>
					</div>
				</CreateDialog>
			</div>

			<div style={{ display: "flex", gap: "6px", "margin-bottom": "16px" }}>
				<For each={TABS}>
					{(t) => (
						<Button variant={tab() === t.key ? "default" : "outline"} size="sm" type="button" onClick={() => setTab(t.key)}>
							{t.label}
							<Show when={t.key === "due" && dueRows().length}> · {dueRows().length}</Show>
						</Button>
					)}
				</For>
			</div>

			<Show when={tab() === "due"}>
				<DueTab rows={dueRows()} overdueIds={overdueIds()} campaigns={outreach()?.campaigns ?? []} templates={outreach()?.templates ?? []} />
			</Show>
			<Show when={tab() === "table"}>
				<TableTab rows={all()} templates={outreach()?.templates ?? []} />
			</Show>
			<Show when={tab() === "people"}>
				<PeopleTab />
			</Show>
			<Show when={tab() === "board"}>
				<Board all={all()} dueIds={dueIds()} campaigns={outreach()?.campaigns ?? []} templates={outreach()?.templates ?? []} />
			</Show>
		</Layout>
	);
}
