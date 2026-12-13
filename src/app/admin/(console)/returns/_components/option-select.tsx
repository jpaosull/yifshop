"use client";
// A shadcn Select that posts its value under `name` like a native <select> (the returns screens).
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type Option = { value: string; label: string };

export function OptionSelect({
  id,
  name,
  defaultValue,
  options,
  label,
  className,
}: {
  id?: string;
  name: string;
  defaultValue: string;
  options: Option[];
  /** Accessible name when no visible label points at the trigger. */
  label?: string;
  className?: string;
}) {
  return (
    <Select name={name} defaultValue={defaultValue} items={options}>
      <SelectTrigger id={id} aria-label={label} className={className ?? "w-full"}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
