import { createEffect, createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import {
  Select,
  SelectContent,
  SelectHiddenSelect,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@basaltac/ui";

export type SelectOption = { value: string; label: string };

export default function SelectField(props: {
  id?: string;
  name?: string;
  placeholder?: string;
  options: SelectOption[] | (() => SelectOption[]);
  value?: string | null;
  onChange?: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
  class?: string;
  style?: JSX.CSSProperties;
  "aria-label"?: string;
}) {
  const opts = createMemo(() => Array.isArray(props.options) ? props.options : props.options());
  const labels = createMemo(() => new Map(opts().map((o) => [o.value, o.label])));
  const [selected, setSelected] = createSignal(props.value ?? "");
  createEffect(() => props.value ?? "", (value) => { setSelected(value); });
  let triggerEl: HTMLButtonElement;
  let form: HTMLFormElement | null = null;
  const reset = () => setSelected(props.value ?? "");
  onSettled(() => {
    if (typeof window === "undefined") return;
    form = triggerEl.form;
    form?.addEventListener("reset", reset);
    // Kobalte's HiddenSelectBase gives its focus-marshalling <input type=text>
    // `required` but never a value, so native validation always fails with
    // "Please fill out this field." even after choosing. The real hidden
    // <select required> keeps the constraint. ponytail: drop when Kobalte fixes
    // hidden-select-base (still broken in 2.1.0).
    const hiddenInput = triggerEl.parentElement?.querySelector<HTMLInputElement>("div[aria-hidden=\"true\"] > input[type=\"text\"][required]");
    if (props.required && !hiddenInput) console.warn("SelectField: Kobalte's hidden required input was not found; its DOM may have changed and the required-strip no-op'd.");
    hiddenInput?.removeAttribute("required");
  });
  onCleanup(() => form?.removeEventListener("reset", reset));
  let open = false;

  return (
    <Select
      options={opts().map((o) => o.value)}
      // Local selection survives a fixed initial value and temporarily missing options.
      value={selected()}
      defaultValue={props.value ?? undefined}
      onChange={(v) => {
        if (v == null && opts().length === 0) return;
        setSelected(v ?? "");
        props.onChange?.(v ?? "");
      }}
      placeholder={props.placeholder ?? "Select…"}
      itemComponent={(p) => (
        <SelectItem item={p.item}>{labels().get(p.item.rawValue) ?? p.item.rawValue}</SelectItem>
      )}
      name={props.name}
      required={props.required}
      disabled={props.disabled}
      onOpenChange={(openNow) => {
        // WebKit can scroll to the portaled listbox before the popper positions it.
        if (openNow && typeof window !== "undefined") {
          const x = window.scrollX;
          const y = window.scrollY;
          requestAnimationFrame(() => {
            if (open && window.scrollY !== y) window.scrollTo(x, y);
          });
        }
        open = openNow;
      }}
      class="w-full"
    >
      <Show when={props.name}>
        <SelectHiddenSelect />
      </Show>
      <SelectTrigger ref={(el) => { triggerEl = el; }} id={props.id} class={props.class} style={props.style} aria-label={props["aria-label"]}>
        <SelectValue>
          {(state) => {
            const v = state.selectedOption() as string;
            return labels().get(v) ?? v;
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
}
