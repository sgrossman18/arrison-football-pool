import { addGame, toggleGameSelection } from "@/app/admin/actions";
import AutoRefresh from "@/components/AutoRefresh";
import GoLiveButton from "@/components/GoLiveButton";
import SelectGameButton from "@/components/SelectGameButton";
import TeamSelect from "@/components/TeamSelect";
import { prisma } from "@/lib/db";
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

// The admins' view of a week that isn't live yet: every game on the NFL slate
// in kickoff order with the current betting line. A selected game is
// highlighted with the names of the admins who chose it; the draft's saved
// games are exactly the selected ones.
export default async function DraftSlate({ week, userId }: { week: Week; userId: string }) {
  const season = await getOrCreateCurrentSeason();
  let slate: SlateGame[] = [];
  let slateFailed = false;
  try {
    slate = await fetchSlate(season.year, week.weekNumber);
  } catch {
    slateFailed = true;
  }

  const marks = await prisma.gameMark.findMany({
    where: { gameId: { in: week.games.map((g) => g.id) } },
    orderBy: { createdAt: "asc" },
    include: { user: { include: { players: { orderBy: { createdAt: "asc" }, take: 1 } } } },
  });
  const nameOf = (user: (typeof marks)[number]["user"]) =>
    user.players[0]?.name ?? user.email.split("@")[0];

  const selected = week.games.map((game) => {
    const listed = findInSlate(slate, game);
    const gameMarks = marks.filter((m) => m.gameId === game.id);
    return {
      id: game.id as string | null,
      homeTeam: game.homeTeam,
      awayTeam: game.awayTeam,
      listed,
      start: listed?.timeKnown ? listed.kickoff : game.startTime,
      mine: gameMarks.some((m) => m.userId === userId),
      names: gameMarks.map((m) => (m.userId === userId ? "You" : nameOf(m.user))).join(", "),
    };
  });
  const taken = new Set(selected.map((s) => s.listed?.espnEventId));
  const rest = slate
    .filter((s) => !taken.has(s.espnEventId))
    .map((s) => ({
      id: null as string | null,
      homeTeam: s.homeTeam,
      awayTeam: s.awayTeam,
      listed: s as SlateGame | undefined,
      start: s.timeKnown ? s.kickoff : null,
      mine: false,
      names: "",
    }));

  // Unannounced times sort by ESPN's placeholder date, or last without one.
  const order = (r: { start: Date | null; listed?: SlateGame }) =>
    (r.start ?? r.listed?.kickoff)?.getTime() ?? Infinity;
  const rows = [...selected, ...rest].sort((a, b) => order(a) - order(b));
  const chosen = rows.filter((r) => r.id !== null);
  const locks = computeGameLocks(
    chosen.map((r) => ({ id: r.id!, start: r.start })),
    week.locksAt,
  );
  const matchup = (r: { homeTeam: string; awayTeam: string }) =>
    `${teamName(r.awayTeam)} at ${teamName(r.homeTeam)}`;

  return (
    <section className="flex flex-col gap-3">
      <AutoRefresh seconds={20} />
      <div className="rounded-xl border-2 border-gold px-4 py-3">
        <p className="font-semibold">Draft — players can&apos;t see this week yet.</p>
        <p className="text-sm text-muted">
          Select the games you like. Other admins see your selections, and you see theirs. When
          you&apos;re agreed, go live. Thursday, Friday and Saturday lock times are set for you.
        </p>
      </div>

      {slateFailed && (
        <p className="text-sm text-red-600">
          Couldn&apos;t reach ESPN, so only selected games are showing, without betting lines. Reload
          to try again, or add games by hand below.
        </p>
      )}

      <h2 className="text-lg font-bold">
        {chosen.length} game{chosen.length === 1 ? "" : "s"} selected
      </h2>
      <ul className="flex flex-col gap-2">
        {rows.map((r) => {
          const lock = r.id ? locks.get(r.id) : null;
          const isSelected = r.id !== null;
          const started = Boolean(r.listed?.started);
          return (
            <li
              key={`${r.awayTeam}@${r.homeTeam}`}
              className={`rounded-2xl border-2 px-4 py-3 flex items-center gap-3 shadow-sm ${
                isSelected ? "border-accent bg-accent-soft" : "border-border bg-surface"
              }`}
            >
              <div className="flex-1 min-w-0">
                <p className="font-semibold">{matchup(r)}</p>
                <p className="text-xs text-muted">
                  {r.start ? formatEastern(r.start) : "Kickoff time not announced"}
                  {lock && <span className="text-gold font-medium"> · Picks lock {formatEastern(lock)}</span>}
                </p>
                <p className="text-sm">
                  {r.listed?.spread ? (
                    <span className="font-medium">{r.listed.spread}</span>
                  ) : (
                    <span className="text-muted">{started ? "Kicked off" : "No line yet"}</span>
                  )}
                  {r.listed?.overUnder != null && (
                    <span className="text-muted"> · O/U {r.listed.overUnder}</span>
                  )}
                </p>
                {r.names && <p className="text-xs font-semibold text-accent-strong">{r.names}</p>}
              </div>
              {(isSelected || !started) && (
                <form action={toggleGameSelection.bind(null, week.id, r.awayTeam, r.homeTeam)}>
                  <SelectGameButton mine={r.mine} selected={isSelected} matchup={matchup(r)} />
                </form>
              )}
            </li>
          );
        })}
      </ul>

      <GoLiveButton
        weekId={week.id}
        weekNumber={week.weekNumber}
        games={chosen.map((r) => ({ id: r.id!, matchup: matchup(r), names: r.names }))}
      />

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
