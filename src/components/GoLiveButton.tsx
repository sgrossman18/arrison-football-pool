"use client";

import { useState, useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import { publishWeek } from "@/app/admin/actions";
import ConfirmPrompt from "@/components/ConfirmPrompt";
import { STANDARD_GAME_COUNT } from "@/lib/scoring";

// Publishes the selected games. The confirmation lists them so whoever goes
// live can leave off one the admins didn't agree on.
export default function GoLiveButton({
  weekId,
  weekNumber,
  games,
}: {
  weekId: string;
  weekNumber: number;
  games: { id: string; matchup: string; names: string }[];
}) {
  const [confirming, setConfirming] = useState(false);
  const [leftOff, setLeftOff] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const chosen = games.filter((g) => !leftOff.includes(g.id));

  function publish() {
    setConfirming(false);
    startTransition(async () => {
      try {
        const result = await publishWeek(
          weekId,
          chosen.map((g) => g.id),
        );
        if (!result.ok) setError(result.error);
      } catch (e) {
        unstable_rethrow(e);
        setError("Couldn't go live — reload the page and try again.");
      }
    });
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {confirming ? (
        <ConfirmPrompt
          message={`Show Week ${weekNumber} to everyone with ${chosen.length} game${chosen.length === 1 ? "" : "s"}?${
            chosen.length > STANDARD_GAME_COUNT
              ? ` With more than ${STANDARD_GAME_COUNT} games, it can't be dropped in the season standings.`
              : ""
          }`}
          confirmLabel="Yes, go live"
          confirmDisabled={chosen.length === 0}
          onConfirm={publish}
          onCancel={() => setConfirming(false)}
        >
          <ul className="flex flex-col gap-1.5">
            {games.map((g) => (
              <li key={g.id}>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={!leftOff.includes(g.id)}
                    onChange={(e) =>
                      setLeftOff((ids) =>
                        e.target.checked ? ids.filter((id) => id !== g.id) : [...ids, g.id],
                      )
                    }
                  />
                  <span>
                    {g.matchup}
                    {g.names && <span className="text-muted"> — {g.names}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </ConfirmPrompt>
      ) : (
        <button
          type="button"
          disabled={isPending || games.length === 0}
          onClick={() => {
            setError(null);
            setLeftOff([]);
            setConfirming(true);
          }}
          className="rounded-lg bg-accent text-white px-5 py-2.5 font-semibold hover:bg-accent-strong shadow-sm disabled:opacity-50"
        >
          {isPending ? "Going live…" : "Go live"}
        </button>
      )}
      {error && <p className="text-sm text-red-600 font-medium">{error}</p>}
    </div>
  );
}
