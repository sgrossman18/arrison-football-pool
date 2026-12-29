import { fetchWeekScoreboard } from "@/lib/espn";
import { NFL_TEAMS } from "@/lib/teams";

// ESPN numbers the playoffs separately, so only the regular season is offered.
export const REGULAR_SEASON_WEEKS = 18;

// One game an admin can include in a week, as ESPN's schedule has it now.
export type SlateGame = {
  espnEventId: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: Date;
  // False while the NFL hasn't announced a time (late-season weeks); `kickoff`
  // is then only a placeholder date.
  timeKnown: boolean;
  started: boolean;
  spread: string | null;
  overUnder: number | null;
};

// Every game in an NFL week, in order of kickoff. Throws if ESPN can't be
// reached.
export async function fetchSlate(year: number, weekNumber: number, now = new Date()): Promise<SlateGame[]> {
  if (weekNumber > REGULAR_SEASON_WEEKS) return [];
  const games = await fetchWeekScoreboard(year, weekNumber);
  return games
    .filter((g) => NFL_TEAMS[g.homeTeam] && NFL_TEAMS[g.awayTeam])
    .map((g) => {
      const kickoff = new Date(g.kickoff);
      return {
        espnEventId: g.espnEventId,
        homeTeam: g.homeTeam,
        awayTeam: g.awayTeam,
        kickoff,
        timeKnown: g.timeKnown,
        started: g.status !== "SCHEDULED" || (g.timeKnown && kickoff <= now),
        spread: g.spread,
        overUnder: g.overUnder,
      };
    })
    .sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime() || a.awayTeam.localeCompare(b.awayTeam));
}

// The slate entry for one of our games, matched by ESPN id or by the teams.
export function findInSlate(
  slate: SlateGame[],
  game: { espnEventId: string | null; homeTeam: string; awayTeam: string },
): SlateGame | undefined {
  return (
    slate.find((s) => s.espnEventId === game.espnEventId) ??
    slate.find(
      (s) =>
        (s.homeTeam === game.homeTeam && s.awayTeam === game.awayTeam) ||
        (s.homeTeam === game.awayTeam && s.awayTeam === game.homeTeam),
    )
  );
}
