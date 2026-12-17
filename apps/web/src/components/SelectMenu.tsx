"use client";

import { Listbox, ListboxButton, ListboxOption, ListboxOptions } from "@headlessui/react";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
}

export function SelectMenu({
  value,
  onChange,
  options,
  disabled = false,
  placeholder = "Select...",
  buttonClassName = "",
  mono = false,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  disabled?: boolean;
  placeholder?: string;
  buttonClassName?: string;
  mono?: boolean;
}) {
  const selected = options.find((o) => o.value === value);

  return (
    <Listbox value={value} onChange={onChange} disabled={disabled}>
      <ListboxButton
        className={`flex items-center justify-between gap-2 text-left transition-colors focus:outline-none disabled:opacity-50 ${
          mono ? "font-mono" : ""
        } ${buttonClassName}`}
      >
        <span className="truncate">{selected ? selected.label : placeholder}</span>
        <ChevronDown className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" />
      </ListboxButton>

      <ListboxOptions
        anchor={{ to: "bottom start", gap: "6px", padding: "8px" }}
        modal={false}
        transition
        className={`z-50 min-w-[var(--button-width)] max-w-[calc(100vw-24px)] sm:max-w-[340px] max-h-72 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-[0_16px_40px_rgba(15,23,42,0.12)] focus:outline-none transition duration-150 ease-out data-closed:scale-95 data-closed:opacity-0 ${
          mono ? "font-mono" : ""
        }`}
      >
        {options.map((opt) => (
          <ListboxOption
            key={opt.value}
            value={opt.value}
            className="group flex cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs text-[var(--text)] select-none data-focus:bg-[var(--surface-elevated)] data-selected:font-semibold"
          >
            <span className="truncate">{opt.label}</span>
            <Check className="w-3.5 h-3.5 shrink-0 opacity-0 group-data-selected:opacity-100 text-[var(--text)]" />
          </ListboxOption>
        ))}
      </ListboxOptions>
    </Listbox>
  );
}
