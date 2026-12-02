// shadcn Progress, converted from the React/Radix original to Solid/Kobalte
// (the libraries map 1:1 — Kobalte Root/Track/Fill mirror Radix's parts).
// The composed <Progress value={n} /> is what surfaces use; the subparts
// stay exported for custom composites (trackers, labeled meters).
import type { ClassValue } from "clsx"
import type { ValidComponent } from "@solidjs/web";
import { splitProps } from "../../solid2-compat"

import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import * as ProgressPrimitive from "@kobalte/core/progress"

import { cn } from "../../lib/utils"

type ProgressProps = ProgressPrimitive.ProgressRootProps & {
  class?: ClassValue | undefined
}

const ProgressTrack = ProgressPrimitive.Track
const ProgressFill = ProgressPrimitive.Fill
const ProgressLabel = ProgressPrimitive.Label
const ProgressValueLabel = ProgressPrimitive.ValueLabel

const Progress = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ProgressProps>
) => {
  const [local, others] = splitProps(props as ProgressProps, ["class"])
  return (
    <ProgressPrimitive.Root
      class={cn(
        "relative h-2 w-full overflow-hidden rounded-full bg-primary/20",
        local.class
      )}
      {...others}
    >
      <ProgressPrimitive.Track class="h-full w-full overflow-hidden rounded-full">
        {/* Kobalte sets --kb-progress-fill-width on Fill; width transitions
            like the Radix translateX trick but reads directly as a width. */}
        <ProgressPrimitive.Fill
          class="h-full bg-primary transition-[width] duration-500"
          style={{ width: "var(--kb-progress-fill-width, 0%)" }}
        />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  )
}

export type { ProgressProps }
export { Progress, ProgressTrack, ProgressFill, ProgressLabel, ProgressValueLabel }
