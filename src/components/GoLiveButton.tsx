"use client";

import { useState, useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import { publishWeek } from "@/app/admin/actions";
import ConfirmPrompt from "@/components/ConfirmPrompt";
import { STANDARD_GAME_COUNT } from "@/lib/scoring";

export default function GoLiveButton({
  weekId,
  weekNumber,
  gameCount,
}: {
  weekId: string;
  weekNumber: number;
  gameCount: number;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function publish() {
    setConfirming(false);
    startTransition(async () => {
      try {
        const result = await publishWeek(weekId);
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
          message={`Show Week ${weekNumber} to everyone with ${gameCount} game${gameCount === 1 ? "" : "s"}?${
            gameCount > STANDARD_GAME_COUNT
              ? ` With more than ${STANDARD_GAME_COUNT} games, it can't be dropped in the season standings.`
              : ""
          }`}
          confirmLabel="Yes, go live"
          onConfirm={publish}
          onCancel={() => setConfirming(false)}
        />
      ) : (
        <button
          type="button"
          disabled={isPending || gameCount === 0}
          onClick={() => {
            setError(null);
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
