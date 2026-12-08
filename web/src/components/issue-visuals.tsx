// Shared issue visual language (list rows + detail header): Linear-style
// status dots, priority marks, and the label maps both pages render with.
// Props are ACCESSORS: Solid 2 props are plain values, so a value prop would
// freeze at first render — getters keep these live when the pool changes.
import { createMemo, For, Show } from "solid-js";
import { ISSUE_STATUSES } from "~/db/schema";

// Ink palette: fill degree encodes progress, the one red is reserved for
// blocked (app.css law) — and urgent, the destructive-of-priorities.
const STATUS_STYLE: Record<string, { color: string; fill: number; dashed?: boolean; dim?: boolean }> = {
	backlog: { color: "var(--muted-foreground)", fill: 0, dashed: true },
	todo: { color: "var(--muted-foreground)", fill: 0 },
	in_progress: { color: "var(--foreground)", fill: 50 },
	in_review: { color: "var(--foreground)", fill: 85 },
	blocked: { color: "var(--red)", fill: 100 },
	done: { color: "var(--foreground)", fill: 100 },
	canceled: { color: "var(--muted-foreground)", fill: 100, dim: true },
};

export function StatusDot(props: { status: () => string }) {
	const s = createMemo(() => STATUS_STYLE[props.status()] ?? STATUS_STYLE.todo);
	return (
		<svg width="12" height="12" viewBox="0 0 12 12" style={{ flex: "none" }} aria-hidden="true">
			<Show
				when={s().fill > 0}
				fallback={
					<circle
						cx="6"
						cy="6"
						r="4"
						fill="none"
						stroke={s().color}
						stroke-width="1.5"
						opacity={s().dim ? 0.45 : 1}
						stroke-dasharray={s().dashed ? "2 2" : undefined}
					/>
				}
			>
				{/* pie fill: r + half stroke-width must stay inside the viewBox or the disc clips square */}
				<circle
					cx="6"
					cy="6"
					r="2.2"
					fill="none"
					stroke={s().color}
					stroke-width="5.6"
					pathLength="100"
					stroke-dasharray={`${s().fill} ${100 - s().fill}`}
					transform="rotate(-90 6 6)"
					opacity={s().dim ? 0.45 : 1}
				/>
			</Show>
			<Show when={props.status() === "canceled"}>
				<path d="M4 4l4 4M8 4l-4 4" stroke="var(--background)" stroke-width="1.3" />
			</Show>
		</svg>
	);
}

// Linear priority marks: red circle for urgent, filled bar count for the rest.
const PRIORITY_BARS: Record<number, number> = { 2: 3, 3: 2, 4: 1 };

export function PriorityIcon(props: { priority: () => number }) {
	return (
		<Show when={props.priority() === 1} fallback={<PriorityBars priority={props.priority} />}>
			<svg width="12" height="12" viewBox="0 0 12 12" style={{ flex: "none" }} aria-hidden="true">
				<circle cx="6" cy="6" r="6" fill="var(--red)" />
				<path d="M3.5 4.7h5M3.5 7.3h5" stroke="var(--background)" stroke-width="1.4" />
			</svg>
		</Show>
	);
}

function PriorityBars(props: { priority: () => number }) {
	const filled = createMemo(() => PRIORITY_BARS[props.priority()] ?? 0);
	const bars = [
		{ x: 1.5, y: 7, h: 4 },
		{ x: 5, y: 4.5, h: 6.5 },
		{ x: 8.5, y: 2, h: 9 },
	];
	return (
		<svg width="12" height="12" viewBox="0 0 12 12" style={{ flex: "none" }} aria-hidden="true">
			<For each={bars}>
				{(b, i) => (
					<rect x={b.x} y={b.y} width="2" height={b.h} rx="1" fill={i() < filled() ? "var(--foreground)" : "var(--border)"} />
				)}
			</For>
		</svg>
	);
}

export function Avatar(props: { name: () => string | null }) {
	return (
		<Show when={props.name()} fallback={<span class="muted">—</span>}>
			<span
				title={props.name()!}
				style={{
					display: "inline-flex",
					"align-items": "center",
					"justify-content": "center",
					width: "20px",
					height: "20px",
					"border-radius": "50%",
					background: "var(--muted)",
					border: "1px solid var(--border)",
					"font-size": "11px",
					"font-weight": "600",
					"text-transform": "uppercase",
					flex: "none",
				}}
			>
				{props.name()!.charAt(0)}
			</span>
		</Show>
	);
}

export const STATUS_LABEL: Record<string, string> = Object.fromEntries(
	ISSUE_STATUSES.map((s) => [s, s.replace("_", " ").replace(/^./, (c) => c.toUpperCase())]),
);

export const PRIORITY_LABEL: Record<number, string> = { 0: "No priority", 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };
