import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getOrCreateCurrentSeason } from "@/lib/season";
import { getBonusWinners } from "@/lib/bonus";
import { computeSeasonStandings, isDroppableWeek, rankStandings } from "@/lib/scoring";
import { maybeSyncActiveWeeks } from "@/lib/sync-scores";

const MEDALS = ["🥇", "🥈", "🥉"];

export default async function StandingsPage() {
  const session = await auth();
  if (!session?.user) redirect("/signin");

  await maybeSyncActiveWeeks();

  const season = await getOrCreateCurrentSeason();
  const weeks = await prisma.week.findMany({
    where: { seasonId: season.id, isDraft: false },
    orderBy: { weekNumber: "asc" },
    include: { games: true },
  });

  if (weeks.length === 0) {
    return <div className="text-muted">No weeks yet.</div>;
  }

  const picks = await prisma.pick.findMany({
    where: { gameId: { in: weeks.flatMap((w) => w.games.map((g) => g.id)) } },
  });
  const playerIds = [...new Set(picks.map((p) => p.playerId))];
  const players = await prisma.player.findMany({ where: { id: { in: playerIds } } });
  const playerById = new Map(players.map((p) => [p.id, p]));

  const bonusWinners = await getBonusWinners(weeks.map((w) => w.id));

  const standings = rankStandings(
    computeSeasonStandings(
      weeks.map((w) => ({
        weekNumber: w.weekNumber,
        games: w.games,
        bonusPlayerIds: bonusWinners.get(w.id),
        picks: picks
          .filter((p) => w.games.some((g) => g.id === p.gameId))
          .map((p) => ({
            playerId: p.playerId,
            gameId: p.gameId,
            pickedTeam: p.pickedTeam,
            confidence: p.confidence,
          })),
      })),
      playerIds,
    ),
  );

  const dropCount = Math.max(0, ...standings.map((s) => s.droppedWeeks.length));
  const showDrop = dropCount > 0;

  return (
    <div>
      <h1 className="text-3xl font-extrabold tracking-tight mb-5">
        {season.year} Season Standings
      </h1>
      <div className="rounded-2xl border border-border bg-surface shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left bg-surface-2">
                <th className="py-3 pl-4 pr-2 font-semibold w-10">#</th>
                <th className="py-3 pr-3 font-semibold">Player</th>
                {weeks.map((w) => (
                  <th key={w.id} className="py-3 px-2 text-xs font-medium">
                    Wk{w.weekNumber}
                    {!isDroppableWeek(w.games.length) && (
                      <span title="More than 5 games — can't be dropped"> ★</span>
                    )}
                  </th>
                ))}
                <th className="py-3 px-3 text-right font-semibold">Total</th>
                {showDrop && (
                  <th className="py-3 pl-3 pr-4 text-right font-semibold">Best (drop {dropCount})</th>
                )}
              </tr>
            </thead>
            <tbody>
              {standings.map((s, i) => {
                const player = playerById.get(s.playerId);
                const isMe = player?.ownerUserId === session.user.id;
                return (
                  <tr
                    key={s.playerId}
                    className={`border-t border-border ${
                      isMe ? "bg-accent-soft" : i % 2 === 1 ? "bg-surface-2/50" : ""
                    }`}
                  >
                    <td className="py-2.5 pl-4 pr-2 font-semibold text-muted">
                      {s.tied ? `T-${s.rank}` : (MEDALS[s.rank - 1] ?? s.rank)}
                    </td>
                    <td className="py-2.5 pr-3 font-medium whitespace-nowrap">
                      {player?.name ?? "?"}
                      {isMe && <span className="text-accent"> · you</span>}
                    </td>
                    {s.weeklyTotals.map((w) => (
                      <td
                        key={w.weekNumber}
                        title={w.complete ? undefined : "Week in progress — not counted yet"}
                        className={`py-2.5 px-2 ${
                          s.droppedWeeks.includes(w.weekNumber)
                            ? "text-muted line-through"
                            : !w.complete
                              ? "text-muted italic"
                              : ""
                        }`}
                      >
                        {w.complete ? w.points : w.points || "-"}
                      </td>
                    ))}
                    <td className="py-2.5 px-3 text-right font-semibold">{s.seasonTotal}</td>
                    {showDrop && (
                      <td className="py-2.5 pl-3 pr-4 text-right font-bold text-accent-strong">
                        {s.bestTotal}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {weeks.some((w) => w.games.some((g) => g.status !== "FINAL")) && (
        <p className="text-xs text-muted mt-2">
          Points for a week still in progress (shown in gray italics) don&apos;t count toward
          the standings until every game that week is final.
        </p>
      )}
      {weeks.some((w) => !isDroppableWeek(w.games.length)) && (
        <p className="text-xs text-muted mt-2">
          ★ Weeks with more than 5 games count extra and can&apos;t be dropped.
        </p>
      )}
      {showDrop && (
        <p className="text-xs text-muted mt-2">
          Struck-through weeks are each player&apos;s {dropCount} lowest{" "}
          {dropCount === 1 ? "score" : "scores"}, dropped from their &quot;Best&quot; total.
        </p>
      )}
    </div>
  );
}
