// Lexical rich-text editor wrapped for Solid — 100% vanilla Lexical (same
// editor + version macro uses; macro's app is Solid too, zero React).
// Loads markdown, autosaves markdown: $convertFrom/ToMarkdownString.
// Live markdown while typing (like macro docs): "# " → heading, "- " → list,
// "- [ ] " → checkbox, "> " → quote, **bold**, `code`, via
// registerMarkdownShortcuts. A floating format toolbar shows on selection,
// mirroring macro's selection toolbar.
// Node registry + markdown transformers (GFM tables, page breaks) live in
// ~/lib/doc-markdown so they stay testable headless.
import { onCleanup, onSettled, createEffect, createSignal, Show, For } from "solid-js";
import { DOC_NODES, DOC_TRANSFORMERS, $isAtEmptyListItemStart, MentionNode, $isMentionNode, normalizeDocMarkdown } from "~/lib/doc-markdown";
import { TableCellNode, TableRowNode, TableNode, $isTableNode, $createTableNode, $isTableCellNode, $isTableRowNode } from "@lexical/table";
import type { LexicalNode } from "lexical";
import { $convertFromMarkdownString, $convertToMarkdownString, registerMarkdownShortcuts } from "@lexical/markdown";
import {
	$getNearestNodeFromDOMNode,
	$getRoot,
	createEditor,
	FORMAT_TEXT_COMMAND,
	INSERT_PARAGRAPH_COMMAND,
		DELETE_CHARACTER_COMMAND,
		KEY_DOWN_COMMAND,
	KEY_ENTER_COMMAND,
	KEY_TAB_COMMAND,
	BEFORE_INPUT_COMMAND,
	SELECTION_CHANGE_COMMAND,
	COMMAND_PRIORITY_HIGH,
	COMMAND_PRIORITY_LOW,
	COMMAND_PRIORITY_EDITOR,
	$getNodeByKey,
	$isElementNode,
	$isTextNode,
	type RangeSelection,
	type TextFormatType,
	$getSelection,
	$isRangeSelection,
	$createParagraphNode,
	$createTextNode,
} from "lexical";
import { registerRichText, $isHeadingNode, $isQuoteNode, $createHeadingNode, $createQuoteNode } from "@lexical/rich-text";
import { ListNode, ListItemNode, INSERT_UNORDERED_LIST_COMMAND, registerList, $isListItemNode } from "@lexical/list";
import { registerHistory, createEmptyHistoryState } from "@lexical/history";
import { CodeNode, CodeHighlightNode, $isCodeNode } from "@lexical/code";
import { LinkNode, AutoLinkNode, TOGGLE_LINK_COMMAND, toggleLink } from "@lexical/link";
import { $setBlocksType } from "@lexical/selection";
import type { TableSplit } from "~/lib/doc-pages";
import type { LintViolation } from "~/lib/voice-lint";

// CHECK_LIST converts on Enter (triggerOnEnter), so "- [ ] item" + Enter
// becomes a checkbox while "- " alone becomes a plain bullet on space —
// stock regexes, same arrangement as macro's docs editor.
type ToolbarApi = {
	fmt: (f: TextFormatType) => void;
	toggleH2: () => void;
	toggleQuote: () => void;
	bulletList: () => void;
	link: () => void;
};

/** minimal card shape the picker/hover UI needs (from /api/components/card) */
type MentionCard = {
	kind: string;
	id: string;
	title: string;
	subtitle: string | null;
	statusLabel: string | null;
	adminUrl: string | null;
	publicUrl: string | null;
	updatedAt: string | null;
	deleted: boolean;
};
type ComponentSearchHit = { kind: string; id: string; title: string; subtitle: string | null; status: string | null; statusLabel: string | null; shortId?: string | null };

/** What the pager (DocEditor.runLayout) can ask the editor to do. */
export type DocEditorApi = {
	root: HTMLElement;
	/** current plain-text content (offsets match LintViolation.index) */
	text: () => string;
	/** split crossing tables at row boundaries (page pagination); returns true when any split */
	splitTables: (splits: TableSplit[]) => boolean;
};

export default function LexicalDocEditor(props: {
	markdown: string;
	onMarkdownChange: (md: string) => void;
	onSave?: (md: string) => void;
	readOnly?: boolean;
	/** content changed — pager should re-measure (debounced by caller) */
	onLayoutDirty?: () => void;
	/** caret left the editor — pager reconciles frozen pushes */
	onBlur?: () => void;
	/** live pager API: root + break/sanitize operations (see DocEditorApi) */
	onReady?: (api: DocEditorApi) => void;
	/** voice-lint hits against the editor's PLAIN TEXT (api.text() offsets) —
	 *  painted as wavy-underline overlays; editor state is never touched, so
	 *  undo history and markdown round-trips stay clean */
	violations?: LintViolation[];
}) {
	let host!: HTMLDivElement;
	let lintOverlay!: HTMLDivElement;
	let api: ToolbarApi | undefined;
	const [tbShown, setTbShown] = createSignal(false);
	const [tbPos, setTbPos] = createSignal({ x: 0, y: 0 });
	const [tbFmt, setTbFmt] = createSignal({ bold: false, italic: false, strike: false, code: false, h2: false, quote: false });
	// ── @-mention picker + hover cards (registry-backed) ─────────────
	const [picker, setPicker] = createSignal<{
		triggerId: number;
		nodeKey: string;
		/** offset of the "@" inside its text node */
		at: number;
		/** caret offset inside the same text node (query end) */
		caret: number;
		q: string;
		x: number;
		y: number;
	} | null>(null);
	const [pickerHits, setPickerHits] = createSignal<ComponentSearchHit[]>([]);
	const [pickerIdx, setPickerIdx] = createSignal(0);
	const [hover, setHover] = createSignal<{ x: number; y: number; card: MentionCard | null } | null>(null);
	const cardCache = new Map<string, Promise<MentionCard | null>>();
	const cardFor = (kind: string, id: string): Promise<MentionCard | null> => {
		const key = `${kind}:${id}`;
		if (!cardCache.has(key)) {
			cardCache.set(
				key,
				fetch(`/api/components/card?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`)
					.then((r) => (r.ok ? r.json() : { card: null }))
					.then((d) => (d.card as MentionCard | null) ?? null)
					.catch(() => null),
			);
		}
		return cardCache.get(key)!;
	};
	let triggerSeq = 0;
	// set inside onSettled (needs the editor closure); the dropdown calls this
	let insertMentionFn: ((hit: ComponentSearchHit) => void) | undefined;

	// solid 2: onCleanup is forbidden inside onSettled (it re-runs on every
	// transition and throws CLEANUP_IN_FORBIDDEN_SCOPE, halting reactivity).
	// Bind once per instance via a guard; teardown stays in the component body.
	let disposeEditor: (() => void) | undefined;
	onCleanup(() => disposeEditor?.());
	onSettled(() => {
		if (typeof window === "undefined" || disposeEditor) return;
		const ed = createEditor({
			namespace: "madcactus-docs",
			nodes: DOC_NODES,
			editable: !props.readOnly,
			onError: (e) => console.error(e),
		});
		ed.setRootElement(host);

		// pager API — DocEditor.runLayout drives these
		const splitTables = (candidates: TableSplit[]): boolean => {
			let progress = false;
			for (const { el, avail } of candidates) {
				const rows = Array.from(el.querySelectorAll("tr"));
				if (rows.length < 2) continue;
				// find how many leading rows fit in `avail` px (keep at least one)
				let acc = 0;
				let cut = 0;
				for (const r of rows) {
					const h = r.getBoundingClientRect().height;
					if (acc + h > avail && cut > 0) break;
					acc += h;
					cut++;
				}
				if (cut === 0 || cut >= rows.length || acc > avail) continue;
				ed.update(
					() => {
						const table = $getNearestNodeFromDOMNode(el);
						if (!$isTableNode(table)) {
							// stale el (Lexical replaced the DOM during an earlier split):
							// report progress so the caller re-measures fresh DOM and
							// retries, instead of breaking with stale-simulation pushes
							progress = true;
							return;
						}
						const allRows = table.getChildren().filter($isTableRowNode);
						const moved = allRows.slice(cut);
						if (!moved.length) return;
						const rest = $createTableNode();
						for (const r of moved) rest.append(r);
						table.insertAfter(rest);
						progress = true;
					},
					// discrete: commit + reconcile synchronously so the pager can
					// re-measure in the same pass; history-merge: the split rides
					// the paste's undo entry instead of its own
					{ discrete: true, tag: "history-merge" },
				);
			}
			return progress;
		};

		props.onReady?.({
			root: host,
			splitTables,
			text: () => {
				let t = "";
				ed.read(() => {
					t = $getRoot().getTextContent();
				});
				return t;
			},
		});
		// the JSX host must not carry contenteditable=false — Lexical manages the
		// attribute itself, and a stale "false" leaves the doc uneditable
		ed.setEditable(!props.readOnly);
		registerMarkdownShortcuts(ed, DOC_TRANSFORMERS);
		// Vanilla Lexical ships commands without implementations — the React
		// plugins normally register these. Solid app: register them ourselves.
		// registerRichText: paste (PASTE_COMMAND), select-all (SELECT_ALL),
		// copy/cut, and the delete/format/insert-paragraph impls.
		// registerHistory: UNDO/REDO impls so ⌘Z / ⇧⌘Z work — core's keydown
		// handler dispatches those commands; without registration they no-op.
		registerList(ed);
		registerRichText(ed);
		registerHistory(ed, createEmptyHistoryState(), 1000);
		ed.registerCommand(
			TOGGLE_LINK_COMMAND,
			(url) => {
				ed.update(() => {
					toggleLink(url as string);
				});
				return true;
			},
			COMMAND_PRIORITY_EDITOR,
		);

		// ── voice-lint underline overlay ──────────────────────────────────
		// Zero editor-state mutation: DOM ranges over the host's text nodes are
		// measured, and absolutely-positioned <mark>s are painted in a sibling
		// overlay (host-relative rects survive window scroll). Re-painted on
		// lint results, editor updates (debounced), and layout shifts.
		const paintLint = () => {
			if (!lintOverlay) return;
			lintOverlay.replaceChildren();
			const vs = props.violations ?? [];
			if (!vs.length) return;
			const hostRect = host.getBoundingClientRect();
			const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
			const spans: { node: Text; start: number; len: number }[] = [];
			let off = 0;
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				const t = n as Text;
				spans.push({ node: t, start: off, len: t.data.length });
				off += t.data.length;
			}
			for (const v of vs) {
				if (v.index < 0 || v.index + v.length > off || v.length <= 0) continue;
				const s = v.index;
				const e = v.index + v.length;
				for (const sp of spans) {
					const a = Math.max(s, sp.start);
					const b = Math.min(e, sp.start + sp.len);
					if (a >= b) continue;
					const r = document.createRange();
					r.setStart(sp.node, a - sp.start);
					r.setEnd(sp.node, b - sp.start);
					for (const rect of Array.from(r.getClientRects())) {
						if (rect.width < 1 || rect.height < 1) continue;
						const m = document.createElement("mark");
						m.className = "lint-underline-overlay";
						m.title = v.rule;
						m.style.left = `${rect.left - hostRect.left}px`;
						m.style.top = `${rect.top - hostRect.top}px`;
						m.style.width = `${rect.width}px`;
						m.style.height = `${rect.height}px`;
						lintOverlay.appendChild(m);
					}
				}
			}
		};
		let lintTimer: ReturnType<typeof setTimeout> | undefined;
		const scheduleLintPaint = () => {
			clearTimeout(lintTimer);
			lintTimer = setTimeout(paintLint, 400);
		};
		const ro = new ResizeObserver(scheduleLintPaint);
		ro.observe(host);
		const onWinResize = () => scheduleLintPaint();
		window.addEventListener("resize", onWinResize);
		// violations prop changes repaint (rAF: let the render settle first)
		createEffect(
			() => props.violations?.length,
			() => {
				requestAnimationFrame(paintLint);
			},
		);

		const currentMd = () => {
			let md = "";
			ed.read(() => {
				// normalize on the way out, mirroring import: pager table splits
				// (separate TableNodes) must never persist as blank-line fragments,
				// and legacy fragmented docs heal on the next save
				md = normalizeDocMarkdown($convertToMarkdownString(DOC_TRANSFORMERS));
			});
			return md;
		};

		// seed + react to markdown prop changes; skip when the change came from
		// our own typing (md equals what's already in the editor) so we never
		// clobber the user's in-flight edits
		createEffect(
			() => ({ md: props.markdown, cur: currentMd() }),
			(v) => {
				if (v.md === v.cur) return;
				ed.update(() => {
					$convertFromMarkdownString(normalizeDocMarkdown(v.md), DOC_TRANSFORMERS);
				});
			},
		);

		// ── @-mention picker ─────────────────────────────────────────
		// typing "@query" before the caret opens a registry-backed typeahead;
		// Enter inserts a MentionNode chip. Detection runs on every update
		// (cheap text-node read); the fetch is debounced + race-guarded.
		const closePicker = () => {
			setPicker(null);
			setPickerHits([]);
		};
		const detectPicker = () => {
			if (props.readOnly) return;
			let next: Parameters<typeof setPicker>[0] = null;
			ed.read(() => {
				const s = $getSelection();
				if (!$isRangeSelection(s) || !s.isCollapsed()) return;
				const n = s.anchor.getNode();
				if (!$isTextNode(n)) return;
				const textBefore = n.getTextContent().slice(0, s.anchor.offset);
				const m = /(^|[^\w@])@([\w:.-]*)$/.exec(textBefore);
				if (!m) return;
				const dom = window.getSelection();
				const r = dom && dom.rangeCount > 0 ? dom.getRangeAt(0).getBoundingClientRect() : null;
				next = {
					triggerId: triggerSeq,
					nodeKey: n.getKey(),
					at: s.anchor.offset - m[2].length - 1,
					caret: s.anchor.offset,
					q: m[2],
					x: Math.max(180, Math.min(r?.left ?? 200, window.innerWidth - 200)),
					y: Math.min((r?.bottom ?? 200) + 6, window.innerHeight - 40),
				};
			});
			if (next) setPicker(next);
			else closePicker();
		};
		let pickerFetchTimer: ReturnType<typeof setTimeout> | undefined;
		createEffect(
			() => picker(),
			(p) => {
				if (!p) return;
				clearTimeout(pickerFetchTimer);
			pickerFetchTimer = setTimeout(async () => {
				if (!p.q) return;
				try {
					const r = await fetch(`/api/components/search?q=${encodeURIComponent(p.q)}`);
					if (!r.ok) return;
					const d = (await r.json()) as { hits?: ComponentSearchHit[] };
					// stale-guard: only the still-open trigger may apply results
					if (picker()?.triggerId === p.triggerId) {
						setPickerHits(d.hits ?? []);
						setPickerIdx(0);
					}
				} catch {
					/* offline/search error — picker just stays empty */
				}
			}, 180);
			},
		);
		/** insert a chip, splicing the "@query" trigger text out of its node */
		const insertMention = (hit: ComponentSearchHit) => {
			const p = picker();
			if (!p) return;
			closePicker();
			ed.update(() => {
				const node = $getNodeByKey(p.nodeKey);
				if (!$isTextNode(node)) return;
				const text = node.getTextContent();
				// the caret may have moved since open — splice by remembered offsets
				const before = text.slice(0, Math.min(p.at, text.length));
				const after = text.slice(Math.max(p.caret, p.at));
				// short id when the search hit has one — @[kind:id] refs stay short; uuid fallback keeps old chips valid
				const mention = new MentionNode(hit.kind, hit.shortId ?? hit.id, hit.title, hit.statusLabel, false);
				const parts: LexicalNode[] = [];
				if (before) parts.push($createTextNode(before));
				parts.push(mention);
				if (after) parts.push($createTextNode(after));
				node.replace(parts[0], true);
				let cursor = parts[0];
				for (const part of parts.slice(1)) {
					cursor.insertAfter(part);
					cursor = part;
				}
				const last = parts[parts.length - 1];
				if ($isTextNode(last)) last.selectEnd();
				else mention.selectNext();
			});
		};
		insertMentionFn = insertMention;
		const offPickerKeys = ed.registerCommand(
			KEY_DOWN_COMMAND,
			(event) => {
				const p = picker();
				if (!p) return false;
				const hits = pickerHits();
				if (event.key === "Escape") {
					event.preventDefault();
					closePicker();
					return true;
				}
				if (event.key === "ArrowDown" || event.key === "ArrowUp") {
					event.preventDefault();
					setPickerIdx((i) => (hits.length ? (i + (event.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length : 0));
					return true;
				}
				if ((event.key === "Enter" || event.key === "Tab") && hits.length) {
					event.preventDefault();
					insertMention(hits[Math.min(pickerIdx(), hits.length - 1)]);
					return true;
				}
				return false;
			},
			COMMAND_PRIORITY_HIGH,
		);

		// live chip labels: unresolved mentions fetch their card and re-render
		// with the registry's current title/status (markdown never changes —
		// export stores only kind:id)
		const refreshMentions = () => {
			const stale: { key: string; kind: string; id: string }[] = [];
			ed.read(() => {
				const walk = (n: LexicalNode) => {
					if ($isMentionNode(n)) stale.push({ key: n.getKey(), kind: n.__kind, id: n.__id });
					else if ($isElementNode(n)) n.getChildren().forEach(walk);
				};
				walk($getRoot());
			});
			if (!stale.length) return;
			Promise.all(stale.map(async (s) => ({ ...s, card: await cardFor(s.kind, s.id) }))).then((items) => {
				ed.update(() => {
					for (const it of items) {
						const node = $getNodeByKey(it.key);
						if (!$isMentionNode(node)) continue;
						const label = it.card?.title ?? `${it.kind}:${it.id}`;
						const status = it.card?.statusLabel ?? null;
						const missing = !it.card || it.card.deleted;
						if (node.__label !== label || node.__status !== status || node.__missing !== missing) {
							node.replace(new MentionNode(it.kind, it.id, label, status, missing), true);
						}
					}
				});
			});
		};
		let mentionTimer: ReturnType<typeof setTimeout> | undefined;
		const scheduleMentionRefresh = () => {
			clearTimeout(mentionTimer);
			mentionTimer = setTimeout(refreshMentions, 500);
		};

		// hover cards: delegated mouseover on chips — fetch once per ref (cache),
		// popover shows title/status/subtitle/updated + admin link
		let hoverTimer: ReturnType<typeof setTimeout> | undefined;
		let hoverHideTimer: ReturnType<typeof setTimeout> | undefined;
		const showPopoverFor = (chip: HTMLElement) => {
			const kind = chip.getAttribute("data-kind") ?? "";
			const id = chip.getAttribute("data-id") ?? "";
			if (!kind || !id) return;
			const r = chip.getBoundingClientRect();
			setHover({ x: Math.max(180, Math.min(r.left, window.innerWidth - 200)), y: r.bottom + 6, card: null });
			cardFor(kind, id).then((card) => {
				// still hovering the same chip? then land the card
				const cur = hover();
				if (cur) setHover({ ...cur, card });
			});
		};
		const onHostOver = (e: MouseEvent) => {
			const chip = (e.target as HTMLElement).closest?.(".doc-mention") as HTMLElement | null;
			clearTimeout(hoverHideTimer);
			if (!chip) return;
			clearTimeout(hoverTimer);
			hoverTimer = setTimeout(() => showPopoverFor(chip), 250);
		};
		const onHostOut = (e: MouseEvent) => {
			const chip = (e.target as HTMLElement).closest?.(".doc-mention") as HTMLElement | null;
			if (!chip) return;
			clearTimeout(hoverTimer);
			hoverHideTimer = setTimeout(() => setHover(null), 150);
		};
		host.addEventListener("mouseover", onHostOver);
		host.addEventListener("mouseout", onHostOut);

		// Autosave ~1.2s after typing stops.
		let timer: ReturnType<typeof setTimeout> | undefined;
		const offUpdate = ed.registerUpdateListener(() => {
			syncToolbar();
			scheduleLintPaint();
			detectPicker();
			scheduleMentionRefresh();
			props.onLayoutDirty?.();
			clearTimeout(timer);
			timer = setTimeout(() => props.onMarkdownChange(currentMd()), 1200);
		});

		// Floating selection toolbar, macro-style.
		const syncToolbar = () => {
			let show = false;
			let x = 0;
			let y = 0;
			let fmts = { bold: false, italic: false, strike: false, code: false, h2: false, quote: false };
			ed.getEditorState().read(() => {
				const s = $getSelection();
				if (!$isRangeSelection(s) || s.isCollapsed() || props.readOnly) return;
				const dom = window.getSelection();
				if (!dom || dom.rangeCount === 0) return;
				const r = dom.getRangeAt(0).getBoundingClientRect();
				if (r.width === 0 && r.height === 0) return;
				show = true;
				x = Math.max(180, Math.min(r.left + r.width / 2, window.innerWidth - 180));
				y = Math.max(8, r.top - 46);
				const top = s.anchor.getNode().getTopLevelElement?.() ?? null;
				fmts = {
					bold: s.hasFormat("bold"),
					italic: s.hasFormat("italic"),
					strike: s.hasFormat("strikethrough"),
					code: s.hasFormat("code"),
					h2: $isHeadingNode(top) && top.getTag() === "h2",
					quote: $isQuoteNode(top),
				};
			});
			setTbShown(show);
			if (show) setTbPos({ x, y });
			setTbFmt(fmts);
		};
		const offSel = ed.registerCommand(
			SELECTION_CHANGE_COMMAND,
			() => {
				syncToolbar();
				return false;
			},
			COMMAND_PRIORITY_LOW,
		);
		const hideOnBlur = () => {
			setTbShown(false);
			closePicker();
			setHover(null);
		};
		host.addEventListener("blur", hideOnBlur);
		host.addEventListener("scroll", hideOnBlur, true);

		// selection-flag reconcile (toggleFormat) doesn't reach the DOM in this
		// environment — formatText marks the nodes themselves dirty, which does.
		// formatText still toggles: it strips the format when all selected text
		// already has it.
		api = {
			fmt: (f) =>
				ed.update(() => {
					const sel = $getSelection();
					if ($isRangeSelection(sel)) sel.formatText(f);
				}),
			toggleH2: () =>
				ed.update(() => {
					const s = $getSelection();
					if (!$isRangeSelection(s)) return;
					const top = s.anchor.getNode().getTopLevelElement?.();
					if (top && $isHeadingNode(top) && top.getTag() === "h2") $setBlocksType(s, () => $createHeadingNode("h3"));
					else $setBlocksType(s, () => $createHeadingNode("h2"));
				}),
			toggleQuote: () =>
				ed.update(() => {
					const s = $getSelection();
					if (!$isRangeSelection(s)) return;
					const top = s.anchor.getNode().getTopLevelElement?.();
					if (top && $isQuoteNode(top)) $setBlocksType(s, $createParagraphNode);
					else $setBlocksType(s, $createQuoteNode);
				}),
			bulletList: () => ed.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined),
			link: () => {
				const url = window.prompt("Link URL");
				if (url) ed.dispatchCommand(TOGGLE_LINK_COMMAND, url);
			},
		};

		// Lexical's built-in beforeinput handler preventDefaults controlled input
		// events and then drops them in this app's environment (verified live: event
		// arrives, state never changes, no error — applies to insertText AND
		// insertParagraph and deletes). Handling them ourselves at HIGH priority —
		// before the built-in EDITOR-priority handler — makes typing work. Anything
		// exotic (IME composition, drag-drop) still falls through.
		const controlled = (apply: (s: RangeSelection) => void) => {
			ed.update(() => {
				const sel = $getSelection();
				if ($isRangeSelection(sel)) apply(sel);
			});
		};
		const offBeforeInput = ed.registerCommand(
			BEFORE_INPUT_COMMAND,
			(event: InputEvent) => {
				switch (event.inputType) {
					case "insertText": {
						if (!event.data) return false;
						const data = event.data;
						event.preventDefault();
						controlled((s) => s.insertText(data));
						return true;
					}
					case "insertParagraph":
					case "insertLineBreak": {
						event.preventDefault();
						if (event.inputType === "insertParagraph") {
							// Route through the command, not s.insertParagraph():
							// registerList's INSERT_PARAGRAPH handler (LOW priority)
							// unwraps an empty list item into a paragraph — Enter on
							// an empty "- " exits the bullet. s.insertParagraph()
							// copies the empty item instead, spawning endless bullets.
							ed.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined);
						} else {
							controlled((s) => s.insertLineBreak());
						}
						return true;
					}
					case "deleteContentBackward":
					case "deleteWordBackward":
					case "deleteContentForward": {
						event.preventDefault();
						controlled((s) => {
							if (event.inputType === "deleteContentForward") s.deleteCharacter(false);
							else if (event.inputType === "deleteWordBackward") s.deleteWord(true);
							else s.deleteCharacter(true);
						});
						return true;
					}
					default:
						return false;
				}
			},
			COMMAND_PRIORITY_HIGH,
		);

		// Enter on an empty last line of a code block exits the block (playground
		// behavior) — otherwise there is no way out from the end of a code block.
		ed.registerCommand(
			KEY_ENTER_COMMAND,
			(event: KeyboardEvent | null) => {
				const sel = $getSelection();
				if (!$isRangeSelection(sel) || !sel.isCollapsed()) return false;
				const anchor = sel.anchor.getNode();
				const code = $isCodeNode(anchor) ? anchor : $isCodeNode(anchor.getTopLevelElement?.()) ? (anchor.getTopLevelElement() as CodeNode) : null;
				if (!code || !code.getTextContent().endsWith("\n")) return false;
				if (event) event.preventDefault();
				ed.update(() => {
					const p = $createParagraphNode();
					code.insertAfter(p);
					p.selectStart();
				});
				return true;
			},
			COMMAND_PRIORITY_EDITOR,
		);

		// Backspace on an empty list item exits the list (Google Docs behavior).
		// Desktop Backspace never reaches BEFORE_INPUT — registerRichText's
		// KEY_BACKSPACE handler preventDefaults keydown and dispatches
		// DELETE_CHARACTER_COMMAND, whose stock impl merges the empty item into
		// the previous one and stays numbered, leaving Enter as the only escape.
		// Intercept above it (LOW > EDITOR) and reuse registerList's INSERT_PARAGRAPH
		// exit, which replaces the empty item with a plain paragraph.
		ed.registerCommand(
			DELETE_CHARACTER_COMMAND,
			(isBackward: boolean) => {
				if (!isBackward || !$isAtEmptyListItemStart($getSelection())) return false;
				ed.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined);
				return true;
			},
			COMMAND_PRIORITY_LOW,
		);

		// Tab / Shift+Tab move between table cells (0.45's applyTableHandlers
		// is internal-API shaped; this covers the navigation users expect)
		ed.registerCommand(
			KEY_TAB_COMMAND,
			(event: KeyboardEvent | null) => {
				const backwards = !!event?.shiftKey;
				let handled = false;
				ed.update(() => {
					const sel = $getSelection();
					if (!$isRangeSelection(sel)) return;
					let n: LexicalNode | null = sel.anchor.getNode();
					while (n && !$isTableCellNode(n)) n = n.getParent();
					if (!$isTableCellNode(n)) return;
					const row = n.getParent();
					if (!$isTableRowNode(row)) return;
					let next = backwards ? n.getPreviousSibling() : n.getNextSibling();
					if (!next) {
						const nextRow = backwards ? row.getPreviousSibling() : row.getNextSibling();
						if (!$isTableRowNode(nextRow)) return;
						next = backwards ? nextRow.getLastChild() : nextRow.getFirstChild();
					}
					if (next) {
						(event as KeyboardEvent | null)?.preventDefault();
						handled = true;
						(next as TableCellNode).selectStart();
					}
				});
				return handled;
			},
			COMMAND_PRIORITY_LOW,
		);

		// "- [ ] task" + Enter → checkbox. "- " already became a bullet on space
		// (stock UNORDERED_LIST), and stock CHECK_LIST can't fire inside an
		// existing list, so handle the Enter case ourselves — same arrangement
		// as macro's markdownShortcutsPlugin.
		ed.registerCommand(
			KEY_ENTER_COMMAND,
			(event: KeyboardEvent | null) => {
				const sel = $getSelection();
				if (!$isRangeSelection(sel) || !sel.isCollapsed()) return false;
				const anchor = sel.anchor.getNode();
				const li = $isListItemNode(anchor) ? anchor : $isListItemNode(anchor.getParent()) ? (anchor.getParent() as ListItemNode) : null;
				if (!li) return false;
				const list = li.getParent();
				if (!list || !("getListType" in list) || (list as ListNode).getListType() !== "bullet") return false;
				const m = /^\s*\[([xX ])\]\s?(.*)$/.exec(li.getTextContent());
				if (!m) return false;
				if (event) event.preventDefault();
				ed.update(() => {
					li.clear();
					const text = $createTextNode(m[2]);
					li.append(text);
					li.setChecked(m[1].toLowerCase() === "x");
					(list as ListNode).setListType("check");
					text.selectEnd();
				});
				return true;
			},
			COMMAND_PRIORITY_LOW,
		);

		// Macro-style format shortcuts + ⌘S save.
		const offKeys = ed.registerCommand(
			KEY_DOWN_COMMAND,
			(event: KeyboardEvent) => {
				if (!(event.metaKey || event.ctrlKey)) return false;
				if (event.key.toLowerCase() === "s") {
					event.preventDefault();
					props.onSave?.(currentMd());
					return true;
				}
				if (event.shiftKey && event.key.toLowerCase() === "x") {
					event.preventDefault();
					ed.dispatchCommand(FORMAT_TEXT_COMMAND, "strikethrough");
					return true;
				}
				if (event.shiftKey && event.key.toLowerCase() === "h") {
					event.preventDefault();
					ed.dispatchCommand(FORMAT_TEXT_COMMAND, "highlight");
					return true;
				}
				if (event.key.toLowerCase() === "e") {
					event.preventDefault();
					ed.dispatchCommand(FORMAT_TEXT_COMMAND, "code");
					return true;
				}
				return false;
			},
			4, // COMMAND_PRIORITY_HIGH
		);

		disposeEditor = () => {
			clearTimeout(timer);
			clearTimeout(lintTimer);
			clearTimeout(mentionTimer);
			clearTimeout(pickerFetchTimer);
			clearTimeout(hoverTimer);
			clearTimeout(hoverHideTimer);
			ro.disconnect();
			window.removeEventListener("resize", onWinResize);
			offUpdate();
			offKeys();
			offSel();
			offBeforeInput();
			offPickerKeys();
			host.removeEventListener("blur", hideOnBlur);
			host.removeEventListener("scroll", hideOnBlur, true);
			host.removeEventListener("mouseover", onHostOver);
			host.removeEventListener("mouseout", onHostOut);
			ed.setRootElement(null);
		};
	});

 return (
		<>
			<div style={{ position: "relative" }}>
			<div ref={lintOverlay} class="lint-overlay" aria-hidden="true" />
			<div
				ref={host}
				class={["doc-editor", { readonly: !!props.readOnly }]}
				onBlur={() => props.onBlur?.()}
				// Lexical toggles contenteditable itself only on setEditable() CHANGES —
				// the app owns the initial attribute, and a missing/false one leaves the
				// doc permanently uneditable
				contenteditable={!props.readOnly}
				// Grammarly's beforeinput hijack silently eats every keystroke under
				// Lexical (event arrives, defaultPrevented, no text lands)
				data-gramm="false"
				data-gramm_editor="false"
			/>
			</div>
				<Show when={!props.readOnly}>
				<div
					class="doc-toolbar"
					style={{ display: tbShown() ? "flex" : "none", top: `${tbPos().y}px`, left: `${tbPos().x}px` }}
					// preventDefault keeps the text selection alive when clicking buttons
					onMouseDown={(e) => e.preventDefault()}
				>
					<button type="button" title="Bold (⌘B)" class={{ active: tbFmt().bold }} onClick={() => api?.fmt("bold")}>
						<b>B</b>
					</button>
					<button type="button" title="Italic (⌘I)" class={{ active: tbFmt().italic }} onClick={() => api?.fmt("italic")}>
						<i>i</i>
					</button>
					<button type="button" title="Strikethrough (⌘⇧X)" class={{ active: tbFmt().strike }} onClick={() => api?.fmt("strikethrough")}>
						<s>S</s>
					</button>
					<button type="button" title="Inline code (⌘E)" class={{ active: tbFmt().code }} onClick={() => api?.fmt("code")}>
						{"</>"}
					</button>
					<button type="button" title="Heading" class={{ active: tbFmt().h2 }} onClick={() => api?.toggleH2()}>
						H
					</button>
					<button type="button" title="Bullet list" onClick={() => api?.bulletList()}>
						•
					</button>
					<button type="button" title="Quote" class={{ active: tbFmt().quote }} onClick={() => api?.toggleQuote()}>
						❝
					</button>
					<button type="button" title="Link" onClick={() => api?.link()}>
						↗
					</button>
				</div>
			</Show>
			{/* @-mention typeahead — registry-backed (kind label · title · status) */}
			<Show when={picker() && pickerHits().length}>
				<div class="mention-picker" style={{ top: `${picker()!.y}px`, left: `${picker()!.x}px` }}>
					<For each={pickerHits()}>
						{(hit, i) => (
							<button
								type="button"
								class={{ selected: i() === pickerIdx() }}
								onMouseDown={(e) => {
									e.preventDefault(); // keep editor focus/selection
									insertMentionFn?.(hit);
							}}
							>
								<span class="mention-picker-kind">{hit.kind}</span>
								<span class="mention-picker-title">{hit.title}</span>
								<Show when={hit.statusLabel}>
									<span class="mention-picker-status">{hit.statusLabel}</span>
								</Show>
							</button>
						)}
					</For>
				</div>
			</Show>
			{/* hover card — live from /api/components/card */}
			<Show when={hover()}>
				{(h) => (
					<div class="mention-popover" style={{ top: `${h().y}px`, left: `${h().x}px` }}>
						<Show when={h().card} fallback={<div class="mention-popover-loading">…</div>}>
							{(card) => (
								<>
									<div class="mention-popover-head">
										<span class="mention-popover-kind">{card().kind}</span>
										<Show when={card().deleted} fallback={<Show when={card().statusLabel}><span class="mention-popover-status">{card()!.statusLabel}</span></Show>}>
											<span class="mention-popover-status mention-popover-deleted">deleted</span>
										</Show>
									</div>
									<div class="mention-popover-title">{card().deleted ? `${card().kind}:${card().id.slice(0, 8)}…` : card().title}</div>
									<Show when={card().subtitle}>
										<div class="mention-popover-subtitle">{card()!.subtitle}</div>
									</Show>
									<div class="mention-popover-meta">
										<Show when={card().updatedAt}>{new Date(card()!.updatedAt!).toLocaleDateString()}</Show>
										<Show when={card().adminUrl}>
											<a href={card()!.adminUrl!} target="_blank" rel="noreferrer">open ↗</a>
										</Show>
									</div>
								</>
							)}
						</Show>
					</div>
				)}
			</Show>
		</>
	);
}
