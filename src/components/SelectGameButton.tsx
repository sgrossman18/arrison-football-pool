"use client";

import { useFormStatus } from "react-dom";

export default function SelectGameButton({
  mine,
  selected,
  matchup,
}: {
  mine: boolean;
  selected: boolean;
  matchup: string;
}) {
  const { pending } = useFormStatus();
  const label = mine ? "✓ Selected" : selected ? "+ Me too" : "Select";
  return (
    <button
      type="submit"
      disabled={pending}
      aria-pressed={mine}
      aria-label={`${label.replace(/^[✓+] /, "")}: ${matchup}`}
      className={`min-w-24 rounded-lg border-2 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${
        mine ? "border-accent bg-accent text-white" : "border-accent text-accent"
      }`}
    >
      {pending ? "Saving…" : label}
    </button>
  );
}
