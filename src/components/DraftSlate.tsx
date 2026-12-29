import { addGame, addSlateGames, deleteGame } from "@/app/admin/actions";
import GoLiveButton from "@/components/GoLiveButton";
import TeamSelect from "@/components/TeamSelect";
import { computeGameLocks } from "@/lib/lock-schedule";
import { getOrCreateCurrentSeason } from "@/lib/season";
import { fetchSlate, findInSlate, type SlateGame } from "@/lib/slate";
import { teamName } from "@/lib/teams";
import { formatEastern } from "@/lib/timezone";

const INPUT = "rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm";

type Week = {
  id: string;
  weekNumber: number;
  locksAt: Date | null;
  games: {
    id: string;
    homeTeam: string;
    awayTeam: string;
    espnEventId: string | null;
    startTime: Date | null;
  }[];
};

// The admin's view of a week that isn't live yet: the games chosen so far, in
// kickoff order with the current betting line, the rest of the NFL slate to add
// back from, and the Go live button.
export default async function DraftSlate({ week }: { week: Week }) {
  const season = await getOrCreateCurrentSeason();
  let slate: SlateGame[] = [];
  let slateFailed = false;
  try {
    slate = await fetchSlate(season.year, week.weekNumber);
  } catch {
    slateFailed = true;
  }

  const chosen = week.games
    .map((game) => {
      const listed = findInSlate(slate, game);
      const start = listed?.timeKnown ? listed.kickoff : game.startTime;
      return { game, listed, start };
    })
    .sort((a, b) => (a.start?.getTime() ?? Infinity) - (b.start?.getTime() ?? Infinity));
  const locks = computeGameLocks(
    chosen.map((c) => ({ id: c.game.id, start: c.start })),
    week.locksAt,
  );
  const chosenIds = new Set(chosen.map((c) => c.listed?.espnEventId));
  const others = slate.filter((s) => !chosenIds.has(s.espnEventId) && !s.started);

  return (
    <section className="flex flex-col gap-3">
      <div className="rounded-xl border-2 border-gold px-4 py-3">
        <p className="font-semibold">Draft — players can&apos;t see this week yet.</p>
        <p className="text-sm text-muted">
          Remove the games you don&apos;t want, then go live. Thursday, Friday and Saturday lock
          times are set for you.
        </p>
      </div>

      {slateFailed && (
        <p className="text-sm text-red-600">
          Couldn&apos;t reach ESPN, so the schedule and betting lines aren&apos;t showing. Reload to
          try again, or add games by hand below.
        </p>
      )}

      <h2 className="text-lg font-bold">
        {chosen.length} game{chosen.length === 1 ? "" : "s"} selected
      </h2>
      <ul className="flex flex-col gap-2">
        {chosen.map(({ game, listed, start }) => {
          const lock = locks.get(game.id);
          return (
            <GameRow
              key={game.id}
              game={game}
              when={start ? formatEastern(start) : "Kickoff time not announced"}
              lock={lock ? `Picks lock ${formatEastern(lock)}` : null}
              spread={listed?.spread ?? null}
              overUnder={listed?.overUnder ?? null}
              action={deleteGame.bind(null, game.id, week.id)}
              label="Remove"
            />
          );
        })}
      </ul>

      <GoLiveButton
        weekId={week.id}
        weekNumber={week.weekNumber}
        gameCount={chosen.length}
      />

      {others.length > 0 && (
        <details open={chosen.length === 0}>
          <summary className="cursor-pointer text-sm font-semibold text-accent">
            Not selected ({others.length})
          </summary>
          <div className="flex flex-col gap-2 mt-2">
            {others.length > 1 && (
              <form action={addSlateGames.bind(null, week.id, undefined)}>
                <button type="submit" className="text-sm font-medium text-accent hover:underline">
                  Add all of these
                </button>
              </form>
            )}
            <ul className="flex flex-col gap-2">
              {others.map((s) => (
                <GameRow
                  key={s.espnEventId}
                  game={s}
                  when={s.timeKnown ? formatEastern(s.kickoff) : "Kickoff time not announced"}
                  lock={null}
                  spread={s.spread}
                  overUnder={s.overUnder}
                  action={addSlateGames.bind(null, week.id, s.espnEventId)}
                  label="Add"
                />
              ))}
            </ul>
          </div>
        </details>
      )}

      {(slateFailed || slate.length === 0) && (
        <form
          action={async (formData: FormData) => {
            "use server";
            await addGame(week.id, {
              homeTeam: String(formData.get("homeTeam")),
              awayTeam: String(formData.get("awayTeam")),
            });
          }}
          className="rounded-2xl border-2 border-dashed border-border p-4 flex items-center gap-3 flex-wrap"
        >
          <TeamSelect name="awayTeam" placeholder="Away team" className={INPUT} />
          <span className="text-muted">@</span>
          <TeamSelect name="homeTeam" placeholder="Home team" className={INPUT} />
          <button type="submit" className="text-sm font-semibold text-accent">
            + Add game
          </button>
        </form>
      )}
    </section>
  );
}

function GameRow({
  game,
  when,
  lock,
  spread,
  overUnder,
  action,
  label,
}: {
  game: { homeTeam: string; awayTeam: string };
  when: string;
  lock: string | null;
  spread: string | null;
  overUnder: number | null;
  action: () => Promise<void>;
  label: "Add" | "Remove";
}) {
  const matchup = `${teamName(game.awayTeam)} at ${teamName(game.homeTeam)}`;
  return (
    <li className="rounded-2xl border border-border bg-surface shadow-sm px-4 py-3 flex items-center gap-3">
      <div className="flex-1 min-w-0">
        <p className="font-semibold">{matchup}</p>
        <p className="text-xs text-muted">
          {when}
          {lock && <span className="text-gold font-medium"> · {lock}</span>}
        </p>
        <p className="text-sm">
          {spread ? <span className="font-medium">{spread}</span> : <span className="text-muted">No line yet</span>}
          {overUnder != null && <span className="text-muted"> · O/U {overUnder}</span>}
        </p>
      </div>
      <form action={action}>
        <button
          type="submit"
          aria-label={`${label} ${matchup}`}
          className={`rounded-lg border-2 px-3 py-1.5 text-xs font-semibold ${
            label === "Add" ? "border-accent text-accent" : "border-border hover:border-red-400 hover:text-red-600"
          }`}
        >
          {label}
        </button>
      </form>
    </li>
  );
}
