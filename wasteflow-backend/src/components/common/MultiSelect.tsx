import { useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type MultiSelectOption = { id: string; label: string; hint?: string | null };

type Props = {
  options: MultiSelectOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  /** Shown on the button when nothing is selected, e.g. "No route". */
  placeholder: string;
  /** Shown in the list header when nothing is selected, e.g. "Select one or more routes". */
  prompt?: string;
  emptyText?: string;
};

/** Checkbox dropdown. Selection order is kept, so value[0] is the primary entry. */
export function MultiSelect({ options, value, onChange, placeholder, prompt, emptyText = "Nothing to pick yet." }: Props) {
  const [open, setOpen] = useState(false);
  const byId = new Map(options.map((o) => [o.id, o]));
  const selected = value.filter((id) => byId.has(id));

  const toggle = (id: string, checked: boolean) => {
    onChange(checked ? [...value.filter((v) => v !== id), id] : value.filter((v) => v !== id));
  };

  const label =
    selected.length === 0
      ? placeholder
      : selected.length <= 2
        ? selected.map((id) => byId.get(id)!.label).join(", ")
        : `${byId.get(selected[0])!.label} +${selected.length - 1} more`;

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex h-9 w-full cursor-pointer items-center justify-between gap-2 whitespace-nowrap rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring",
            selected.length === 0 && "text-muted-foreground",
          )}
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-56 p-1">
        <div className="flex items-center justify-between px-2 py-1.5 text-xs text-muted-foreground">
          <span>{selected.length ? `${selected.length} selected` : (prompt ?? "Select one or more")}</span>
          {selected.length ? (
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
              onClick={() => onChange([])}
            >
              <X className="size-3" /> Clear
            </button>
          ) : null}
        </div>
        <div className="max-h-64 overflow-y-auto">
          {options.length === 0 ? (
            <p className="px-2 py-3 text-sm text-muted-foreground">{emptyText}</p>
          ) : (
            options.map((o) => {
              const checked = value.includes(o.id);
              return (
                <label
                  key={o.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground",
                    checked && "font-medium",
                  )}
                >
                  <Checkbox checked={checked} onCheckedChange={(c) => toggle(o.id, c === true)} />
                  <span className="truncate">
                    {o.label}
                    {o.hint ? <span className="text-muted-foreground"> · {o.hint}</span> : null}
                  </span>
                </label>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
