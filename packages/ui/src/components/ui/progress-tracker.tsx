// ProgressTracker — the shipment-style node row that pairs with a Progress
// bar: one node per item, filled by that item's own percent, label underneath.
// No shadcn twin exists (Radix has no tracker), so this is an original built
// on the same token vocabulary; destructive marks items that are blocked, not
// merely unfinished.
import type { ClassValue } from "clsx"
import type { Component } from "solid-js";
import { For } from "solid-js";
import { splitProps } from "../../solid2-compat"

import { cn } from "../../lib/utils"

export type ProgressTrackerItem = {
  label: string
  /** 0–100 — how far this item is on its own (50 = half-filled node). */
  value: number
  /** destructive = blocked/attention, not simply unfinished. */
  variant?: "default" | "destructive"
}

type ProgressTrackerProps = {
  items: ProgressTrackerItem[]
  class?: ClassValue | undefined
}

const COLOR_VAR: Record<NonNullable<ProgressTrackerItem["variant"]>, string> = {
  default: "--primary",
  destructive: "--destructive",
}

const ProgressTracker: Component<ProgressTrackerProps> = (props) => {
  const [local, others] = splitProps(props, ["items", "class"])
  return (
    <div class={cn("flex gap-1", local.class)} role="list" {...others}>
      <For each={local.items}>
        {(item) => (
          <div
            role="listitem"
            title={`${item.label} — ${Math.round(item.value)}%`}
            class="flex min-w-0 flex-1 flex-col items-center gap-1.5"
          >
            <div
              class={cn(
                "size-3 rounded-full border-2",
                item.variant === "destructive" ? "border-destructive" : "border-primary"
              )}
              style={{
                "background-color": `color-mix(in srgb, var(${
                  COLOR_VAR[item.variant ?? "default"]
                }) ${Math.max(0, Math.min(100, item.value))}%, transparent)`
              }}
            />
            <div class="max-w-full truncate text-[11px] text-muted-foreground" title={item.label}>
              {item.label}
            </div>
          </div>
        )}
      </For>
    </div>
  )
}

export type { ProgressTrackerProps }
export { ProgressTracker }
