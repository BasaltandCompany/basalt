import { createMemo, createSignal, For, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";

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
  const [selected, setSelected] = createSignal(props.value ?? "");
  const current = () => props.onChange && props.value !== undefined ? props.value ?? "" : selected();
  let selectEl: HTMLSelectElement;
  let form: HTMLFormElement | null = null;
  const reset = () => setSelected(props.value ?? "");
  onSettled(() => {
    if (typeof window === "undefined") return;
    form = selectEl.form;
    form?.addEventListener("reset", reset);
  });
  onCleanup(() => form?.removeEventListener("reset", reset));

  return (
    <select
      ref={(el) => { selectEl = el; }}
      id={props.id}
      name={props.name}
      aria-label={props["aria-label"]}
      required={props.required}
      disabled={props.disabled}
      class={`w-full h-10 px-3 text-sm ${props.class ?? ""}`}
      style={props.style}
      value={opts().some((o) => o.value === current()) ? current() : ""}
      onChange={(e) => {
        const value = e.currentTarget.value;
        setSelected(value);
        props.onChange?.(value);
      }}
    >
      {/* defaultSelected, not selected: form.reset() must restore the initial choice. */}
      {!opts().some((o) => o.value === "") && <option value="" disabled ref={(el) => { el.defaultSelected = !props.value; }}>{props.placeholder ?? "Select…"}</option>}
      <For each={opts()}>{(o) => <option value={o.value} ref={(el) => { el.defaultSelected = o.value === (props.value ?? ""); }}>{o.label}</option>}</For>
    </select>
  );
}
