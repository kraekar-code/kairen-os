"use client";

import { useRouter } from "next/navigation";

/**
 * A filter of a screen whose state lives in its address: choosing an option
 * navigates to the same screen with that query parameter, so every filtered
 * view can be linked to and reloaded.
 */
export function FilterSelect({
  name,
  label,
  value,
  options,
  basePath,
  query,
}: {
  name: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  basePath: string;
  /** The screen's other parameters, kept as they are. */
  query: Record<string, string | undefined>;
}) {
  const router = useRouter();
  return (
    <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground">
      {label}
      <select
        value={value}
        onChange={(event) => {
          const next = new URLSearchParams();
          for (const [key, current] of Object.entries({ ...query, [name]: event.target.value })) if (current) next.set(key, current);
          const search = next.toString();
          router.push(search ? `${basePath}?${search}` : basePath, { scroll: false });
        }}
        className="h-8 min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2 text-xs font-normal text-foreground focus:border-accent focus:outline-none"
      >
        <option value="">All</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
