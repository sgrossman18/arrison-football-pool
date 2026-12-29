"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/require-admin";
import { getOrCreateCurrentSeason } from "@/lib/season";
import {
  easternDatetimeLocalToUtc,
  formatEastern,
  easternDateAt1pmToUtc,
  utcToEasternDateOnly,
  addDaysToDateOnly,
  nextEasternSundayDateOnly,
} from "@/lib/timezone";
import { effectiveLockTime } from "@/lib/locking";
import { computeGameLocks } from "@/lib/lock-schedule";
import { isBonusChoice } from "@/lib/bonus";
import { findNumberClashes } from "@/lib/merge-check";
import { fetchSlate, findInSlate } from "@/lib/slate";
import { teamName } from "@/lib/teams";

// Starts the next week as a draft with nothing selected; admins choose from the
// NFL schedule and then go live.
export async function createNextWeek() {
  await requireAdmin();
  const season = await getOrCreateCurrentSeason();
  const draft = await prisma.week.findFirst({ where: { seasonId: season.id, isDraft: true } });
  if (draft) redirect(`/admin/weeks/${draft.id}`);
  const last = await prisma.week.findFirst({
    where: { seasonId: season.id },
    orderBy: { weekNumber: "desc" },
    include: { games: true },
  });

  // Default the new week's deadline to Sunday 1pm ET — the Sunday right
  // after the previous week's deadline if there is one, otherwise the next
  // upcoming Sunday from today. Uses the *effective* lock time (falls back
  // to computing from real per-game kickoffs) rather than the raw
  // `locksAt` column, since a week set up under the old per-game-kickoff
  // flow never has `locksAt` set at all — using the raw column would
  // default the new week to the *same* Sunday as the last one instead of
  // the next one.
  const lastDeadline = last
    ? effectiveLockTime({
        locksAt: last.locksAt,
        gameKickoffs: last.games.map((g) => g.kickoff),
      })
    : null;
  const defaultDeadlineDate = lastDeadline
    ? addDaysToDateOnly(utcToEasternDateOnly(lastDeadline), 7)
    : nextEasternSundayDateOnly();

  const week = await prisma.week.create({
    data: {
      seasonId: season.id,
      weekNumber: (last?.weekNumber ?? 0) + 1,
      locksAt: easternDateAt1pmToUtc(defaultDeadlineDate),
      isDraft: true,
    },
  });
  revalidatePath("/admin");
  redirect(`/admin/weeks/${week.id}`);
}

// Adds or removes the signed-in admin's selection of one game in a draft. The
// week keeps a game for as long as any admin has it selected.
export async function toggleGameSelection(weekId: string, awayTeam: string, homeTeam: string) {
  const session = await requireAdmin();
  const week = await prisma.week.findUnique({ where: { id: weekId }, include: { season: true } });
  if (!week?.isDraft) return;

  // Looked up before the transaction so it isn't held open on ESPN. It's only
  // needed to add a game, so removing a selection still works without it.
  const slate = await fetchSlate(week.season.year, week.weekNumber).catch(() => []);
  const listed = slate.find((s) => s.awayTeam === awayTeam && s.homeTeam === homeTeam);

  await prisma.$transaction(async (tx) => {
    // Writing to the week row first makes taps and Go live take turns.
    const { count } = await tx.week.updateMany({
      where: { id: weekId, isDraft: true },
      data: { isDraft: true },
    });
    if (!count) return;

    let game = await tx.game.findFirst({ where: { weekId, awayTeam, homeTeam } });
    if (!game) {
      if (!listed || listed.started) return;
      game = await tx.game.create({
        data: {
          weekId,
          espnEventId: listed.espnEventId,
          homeTeam,
          awayTeam,
          startTime: listed.timeKnown ? listed.kickoff : null,
          kickoff: week.locksAt ?? listed.kickoff,
        },
      });
    }

    const mine = { gameId: game.id, userId: session.user.id };
    const removed = await tx.gameMark.deleteMany({ where: mine });
    if (!removed.count) {
      await tx.gameMark.create({ data: mine });
    } else if (!(await tx.gameMark.count({ where: { gameId: game.id } }))) {
      await tx.game.delete({ where: { id: game.id } });
    }
  });
  revalidatePath(`/admin/weeks/${weekId}`);
}

class SelectionChanged extends Error {}

// Makes a draft week visible to players with the games in `gameIds`, setting
// game order and early lock times from the current schedule.
export async function publishWeek(weekId: string, gameIds: string[]) {
  await requireAdmin();
  const week = await prisma.week.findUnique({ where: { id: weekId }, include: { season: true, games: true } });
  if (!week) return { ok: false as const, error: "Week not found." };
  if (!week.isDraft) return { ok: true as const };
  const chosen = week.games.filter((g) => gameIds.includes(g.id));
  const changed = { ok: false as const, error: "The selections just changed. Check them and go live again." };
  if (chosen.length !== gameIds.length) return changed;
  if (chosen.length === 0) return { ok: false as const, error: "Select at least one game." };

  const now = new Date();
  if (!week.locksAt || week.locksAt <= now) {
    return { ok: false as const, error: "Set a deadline in the future first." };
  }

  // Times can move after the draft was made. If ESPN is unreachable, use the
  // ones saved with each game.
  const slate = await fetchSlate(week.season.year, week.weekNumber).catch(() => []);
  const games: { id: string; start: Date | null; espnEventId: string | null; sortOrder: number }[] = [];
  for (const game of chosen) {
    const listed = findInSlate(slate, game);
    const name = `${teamName(game.awayTeam)} at ${teamName(game.homeTeam)}`;
    if (listed && !listed.timeKnown) {
      return {
        ok: false as const,
        error: `${name} doesn't have a kickoff time yet. Try again once it's announced, or leave it off.`,
      };
    }
    const start = listed?.kickoff ?? game.startTime;
    if (listed?.started || (start && start <= now)) {
      return { ok: false as const, error: `${name} has already kicked off. Leave it off.` };
    }
    games.push({ id: game.id, start, espnEventId: listed?.espnEventId ?? game.espnEventId, sortOrder: game.sortOrder });
  }

  const locks = computeGameLocks(games, week.locksAt);
  games.sort(
    (a, b) => (a.start?.getTime() ?? Infinity) - (b.start?.getTime() ?? Infinity) || a.sortOrder - b.sortOrder,
  );
  const published = await prisma.$transaction(
    async (tx) => {
      const { count } = await tx.week.updateMany({
        where: { id: weekId, isDraft: true },
        data: { isDraft: false },
      });
      if (!count) return true; // another admin got there first
      // A chosen game unselected a moment ago would be missing now.
      const still = await tx.game.count({ where: { weekId, id: { in: gameIds } } });
      if (still !== gameIds.length) throw new SelectionChanged();
      await tx.game.deleteMany({ where: { weekId, id: { notIn: gameIds } } });
      for (const [i, g] of games.entries()) {
        await tx.game.update({
          where: { id: g.id },
          data: {
            startTime: g.start,
            espnEventId: g.espnEventId,
            locksAt: locks.get(g.id) ?? null,
            sortOrder: i + 1,
          },
        });
      }
      return true;
    },
    { timeout: 20_000 },
  ).catch((e) => {
    if (e instanceof SelectionChanged) return false;
    throw e;
  });
  if (!published) return changed;

  revalidatePath("/", "layout");
  return { ok: true as const };
}

export async function updateIntro(weekId: string, introMarkdown: string) {
  await requireAdmin();
  await prisma.week.update({ where: { id: weekId }, data: { introMarkdown } });
  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/picks");
}

// The pool's whole deadline model: every game a given week locks at the
// same fixed time (1:00 PM ET) on one date the admin sets once — no more
// picking a kickoff per game. `date` is a plain YYYY-MM-DD string, or null
// to clear it (falls back to no deadline until set again).
export async function setWeekDeadline(weekId: string, date: string | null) {
  await requireAdmin();
  await prisma.week.update({
    where: { id: weekId },
    data: { locksAt: date ? easternDateAt1pmToUtc(date) : null },
  });
  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/picks");
}

export async function addGame(weekId: string, data: { homeTeam: string; awayTeam: string }) {
  await requireAdmin();
  const week = await prisma.week.findUniqueOrThrow({ where: { id: weekId } });
  const last = await prisma.game.aggregate({ where: { weekId }, _max: { sortOrder: true } });
  await prisma.game.create({
    data: {
      weekId,
      homeTeam: data.homeTeam,
      awayTeam: data.awayTeam,
      sortOrder: (last._max.sortOrder ?? 0) + 1,
      // Games no longer track a real kickoff — every game locks with the
      // week's single deadline, so this just mirrors it for the (now
      // vestigial, but still non-null) column.
      kickoff: week.locksAt ?? new Date(),
    },
  });
  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/picks");
}

export async function updateGame(
  gameId: string,
  weekId: string,
  data: { homeTeam: string; awayTeam: string; locksAt?: string | null },
) {
  await requireAdmin();

  const existing = await prisma.game.findUnique({ where: { id: gameId } });
  const matchupChanged =
    existing && (existing.homeTeam !== data.homeTeam || existing.awayTeam !== data.awayTeam);

  await prisma.game.update({
    where: { id: gameId },
    data: {
      homeTeam: data.homeTeam,
      awayTeam: data.awayTeam,
      // Blank = lock with the week's main deadline; otherwise a datetime-local
      // string in Eastern time for games that must lock earlier.
      ...(data.locksAt !== undefined && {
        locksAt: data.locksAt ? easternDatetimeLocalToUtc(data.locksAt) : null,
      }),
      // A changed matchup invalidates any scores already pulled in for it.
      ...(matchupChanged && { status: "SCHEDULED", homeScore: null, awayScore: null, espnEventId: null }),
    },
  });

  // Existing picks reference the old teams — swapping the matchup makes them
  // meaningless (they'd silently score 0 forever instead of erroring), so
  // clear them and let people re-pick.
  if (matchupChanged) {
    await prisma.pick.deleteMany({ where: { gameId } });
  }

  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/picks");
  revalidatePath("/results");
}

export async function deleteGame(gameId: string, weekId: string) {
  await requireAdmin();
  await prisma.game.delete({ where: { id: gameId } });
  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/picks");
}

export async function grantLockOverride(weekId: string, playerId: string, note?: string) {
  await requireAdmin();
  await prisma.lockOverride.upsert({
    where: { weekId_playerId: { weekId, playerId } },
    create: { weekId, playerId, note },
    update: { note },
  });
  revalidatePath(`/admin/weeks/${weekId}`);
}

export async function revokeLockOverride(weekId: string, playerId: string) {
  await requireAdmin();
  await prisma.lockOverride.delete({ where: { weekId_playerId: { weekId, playerId } } });
  revalidatePath(`/admin/weeks/${weekId}`);
}

export async function setUserAdmin(userId: string, isAdmin: boolean) {
  await requireAdmin();
  await prisma.user.update({ where: { id: userId }, data: { isAdmin } });
  revalidatePath("/admin/users");
}

export async function renamePlayer(playerId: string, name: string) {
  await requireAdmin();
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, error: "Name can't be empty." };
  await prisma.player.update({ where: { id: playerId }, data: { name: trimmed } });
  revalidatePath("/admin/users");
  revalidatePath("/picks");
  revalidatePath("/results");
  revalidatePath("/standings");
  return { ok: true };
}

// Deleting a player cascades their picks and lock overrides everywhere
// (schema-level onDelete: Cascade) — this removes them from every week's
// results and the season standings, not just going forward.
export async function deletePlayer(playerId: string) {
  await requireAdmin();
  await prisma.player.delete({ where: { id: playerId } });
  revalidatePath("/admin/users");
  revalidatePath("/results");
  revalidatePath("/standings");
  return { ok: true };
}

export async function createPlayerForUser(userId: string, name: string) {
  await requireAdmin();
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, error: "Name can't be empty." };
  await prisma.player.create({ data: { ownerUserId: userId, name: trimmed } });
  revalidatePath("/admin/users");
  return { ok: true };
}

// For the "same person ended up with two logins" case (e.g. someone's .edu
// email had trouble so they signed in with a personal Gmail instead,
// creating a second picker). Moves every pick and lock override from
// `sourcePlayerId` onto `targetPlayerId`, then deletes the source player —
// so all of that person's history lives under one entry in results and
// standings. If both players happened to pick the same game (e.g. they
// used both logins in the same week), the target's existing pick is kept
// and the source's conflicting one is dropped rather than silently
// overwriting real data either direction. If combining them would put one
// confidence number on two games in a week, nothing is merged.
export async function mergePlayers(sourcePlayerId: string, targetPlayerId: string) {
  await requireAdmin();
  if (sourcePlayerId === targetPlayerId) {
    return { ok: false, error: "Can't merge a player into itself." };
  }

  const withWeek = { game: { include: { week: { select: { weekNumber: true } } } } };
  const [source, target] = await Promise.all([
    prisma.player.findUnique({
      where: { id: sourcePlayerId },
      include: { picks: { include: withWeek }, lockOverrides: true },
    }),
    prisma.player.findUnique({ where: { id: targetPlayerId } }),
  ]);
  if (!source || !target) return { ok: false, error: "Player not found." };

  const [targetPicks, targetOverrides, targetGuesses, sourceGuesses] = await Promise.all([
    prisma.pick.findMany({ where: { playerId: targetPlayerId }, include: withWeek }),
    prisma.lockOverride.findMany({ where: { playerId: targetPlayerId }, select: { weekId: true } }),
    prisma.bonusGuess.findMany({ where: { playerId: targetPlayerId }, select: { weekId: true } }),
    prisma.bonusGuess.findMany({ where: { playerId: sourcePlayerId } }),
  ]);
  const targetGuessWeekIds = new Set(targetGuesses.map((g) => g.weekId));
  const guessesToMove = sourceGuesses.filter((g) => !targetGuessWeekIds.has(g.weekId));
  const targetGameIds = new Set(targetPicks.map((p) => p.gameId));
  const targetWeekIds = new Set(targetOverrides.map((o) => o.weekId));

  const picksToMove = source.picks.filter((p) => !targetGameIds.has(p.gameId));
  const overridesToMove = source.lockOverrides.filter((o) => !targetWeekIds.has(o.weekId));
  const skippedPicks = source.picks.length - picksToMove.length;

  const clashes = findNumberClashes(picksToMove, targetPicks);
  if (clashes.length > 0) {
    return {
      ok: false,
      error: `Nothing was merged — the combined picks would use a number twice in one week. ${clashes.join("; ")}. Change one pick in each pair to a different number, then merge again. If its game has locked, give that profile a lock override on the week's admin page first, and remove it afterward.`,
    };
  }

  await prisma.$transaction([
    ...picksToMove.map((p) =>
      prisma.pick.update({ where: { id: p.id }, data: { playerId: targetPlayerId } }),
    ),
    ...overridesToMove.map((o) =>
      prisma.lockOverride.update({ where: { id: o.id }, data: { playerId: targetPlayerId } }),
    ),
    ...guessesToMove.map((g) =>
      prisma.bonusGuess.update({ where: { id: g.id }, data: { playerId: targetPlayerId } }),
    ),
    // Cascades away anything left on source (the conflicting duplicates we
    // deliberately didn't move).
    prisma.player.delete({ where: { id: sourcePlayerId } }),
  ]);

  revalidatePath("/admin/users");
  revalidatePath("/results");
  revalidatePath("/standings");
  revalidatePath("/picks");
  return { ok: true, movedPicks: picksToMove.length, skippedPicks };
}

// Only for a login that's been fully merged away (no players left) — lets
// the admin fully remove an abandoned duplicate email rather than leaving
// it sitting around as a dead account. Refuses if it still owns any
// players, so this can't be used to accidentally wipe someone's season.
export async function deleteUserLogin(userId: string) {
  await requireAdmin();
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { players: true } });
  if (!user) return { ok: false, error: "User not found." };
  if (user.players.length > 0) {
    return {
      ok: false,
      error: "This login still has picker profiles — merge or remove those first.",
    };
  }
  await prisma.user.delete({ where: { id: userId } });
  revalidatePath("/admin/users");
  return { ok: true };
}

export async function syncScoresNow() {
  await requireAdmin();
  const { syncAllActiveWeeks } = await import("@/lib/sync-scores");
  const result = await syncAllActiveWeeks();
  revalidatePath("/results");
  revalidatePath("/standings");
  return result;
}

export async function sendPickReminders(weekId: string) {
  await requireAdmin();
  const { sendRemindersForWeek } = await import("@/lib/reminders");
  const { sent, error } = await sendRemindersForWeek(weekId);
  return { sent, error };
}

// Removes the week plus, via schema cascades, its games, every player's
// picks for them, and any lock exceptions — and drops it from results and
// standings. Deleting the latest week frees its number, so "Create Week N"
// will reuse it.
export async function deleteWeek(weekId: string) {
  await requireAdmin();
  await prisma.week.delete({ where: { id: weekId } });
  revalidatePath("/admin");
  revalidatePath("/picks");
  revalidatePath("/results");
  revalidatePath("/standings");
  redirect("/admin");
}

export async function sendResultsEmail(weekId: string) {
  await requireAdmin();
  const { sendResultsEmailForWeek } = await import("@/lib/results-email");
  const { sent, error } = await sendResultsEmailForWeek(weekId);
  revalidatePath(`/admin/weeks/${weekId}`);
  return { sent, error };
}

// Rewrites sortOrder as 1..n following the given id order (also heals any
// duplicate/zero values left over from older data).
async function saveGameOrder(orderedGameIds: string[]) {
  await prisma.$transaction(
    orderedGameIds.map((id, i) =>
      prisma.game.update({ where: { id }, data: { sortOrder: i + 1 } }),
    ),
  );
}

export async function moveGame(gameId: string, weekId: string, direction: "up" | "down") {
  await requireAdmin();
  const games = await prisma.game.findMany({
    where: { weekId },
    orderBy: [{ sortOrder: "asc" }, { kickoff: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const ids = games.map((g) => g.id);
  const i = ids.indexOf(gameId);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i === -1 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  await saveGameOrder(ids);
  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/picks");
  revalidatePath("/results");
}

// Looks up each game's real start time in ESPN's schedule, stores it, and
// orders the week chronologically. Games that start at the same time keep
// their current relative order (so any manual tweaks within a time slot
// survive), and games ESPN can't match go last.
export async function sortWeekByGameTime(weekId: string) {
  await requireAdmin();
  const week = await prisma.week.findUnique({
    where: { id: weekId },
    include: { season: true, games: { orderBy: [{ sortOrder: "asc" }, { kickoff: "asc" }, { id: "asc" }] } },
  });
  if (!week) return { ok: false, error: "Week not found." };

  const matched = await matchEspnStartTimes(week);
  if ("error" in matched) return { ok: false, error: matched.error };
  const { startById } = matched;

  const ordered = week.games
    .map((g, index) => ({ id: g.id, index, start: startById.get(g.id) ?? null }))
    .sort((a, b) => {
      if (a.start && b.start) return a.start.getTime() - b.start.getTime() || a.index - b.index;
      if (a.start) return -1;
      if (b.start) return 1;
      return a.index - b.index;
    });

  await prisma.$transaction([
    ...week.games.map((g) =>
      prisma.game.update({ where: { id: g.id }, data: { startTime: startById.get(g.id) ?? null } }),
    ),
    ...ordered.map((g, i) =>
      prisma.game.update({ where: { id: g.id }, data: { sortOrder: i + 1 } }),
    ),
  ]);

  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/picks");
  revalidatePath("/results");
  return { ok: true, matched: startById.size, total: week.games.length };
}

// Looks each of the week's games up on ESPN's schedule and returns its real
// start time (games ESPN can't match are simply absent from the map).
async function matchEspnStartTimes(week: {
  weekNumber: number;
  season: { year: number };
  games: { id: string; homeTeam: string; awayTeam: string }[];
}): Promise<{ startById: Map<string, Date> } | { error: string }> {
  let espnGames;
  try {
    const { fetchWeekScoreboard } = await import("@/lib/espn");
    espnGames = await fetchWeekScoreboard(week.season.year, week.weekNumber);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't reach ESPN's schedule." };
  }

  const startById = new Map<string, Date>();
  for (const game of week.games) {
    const match = espnGames.find(
      (e) =>
        (e.homeTeam === game.homeTeam && e.awayTeam === game.awayTeam) ||
        (e.homeTeam === game.awayTeam && e.awayTeam === game.homeTeam),
    );
    if (match) startById.set(game.id, new Date(match.kickoff));
  }
  return { startById };
}

// Sets each game's own lock time from ESPN's real start times: Thursday,
// Friday and Saturday games lock together per day at that day's first
// kickoff; Sunday and Monday games lock with the week's main deadline.
export async function setLocksFromSchedule(weekId: string) {
  await requireAdmin();
  const week = await prisma.week.findUnique({
    where: { id: weekId },
    include: { season: true, games: true },
  });
  if (!week) return { ok: false as const, error: "Week not found." };

  const matched = await matchEspnStartTimes(week);
  if ("error" in matched) return { ok: false as const, error: matched.error };
  const { startById } = matched;

  const locks = computeGameLocks(
    week.games.map((g) => ({ id: g.id, start: startById.get(g.id) ?? null })),
    week.locksAt,
  );
  await prisma.$transaction(
    week.games
      .filter((g) => startById.has(g.id))
      .map((g) =>
        prisma.game.update({
          where: { id: g.id },
          data: { startTime: startById.get(g.id), locksAt: locks.get(g.id) ?? null },
        }),
      ),
  );

  const counts = new Map<number, number>();
  for (const lock of locks.values()) {
    if (lock) counts.set(lock.getTime(), (counts.get(lock.getTime()) ?? 0) + 1);
  }
  const early = [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, n]) => `${n} game${n === 1 ? "" : "s"} lock ${formatEastern(new Date(t))}`);

  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/picks");
  revalidatePath("/results");
  return { ok: true as const, matched: startById.size, total: week.games.length, early };
}

// ---- Bonus point (weekly one-off question; see lib/bonus.ts) ----

// answer: "BOY" | "GIRL" | "" (unset)
export async function setBonusConfig(
  weekId: string,
  data: { enabled: boolean; answer: string; heading: string; blurb: string; imageUrl: string; hints: string },
) {
  await requireAdmin();
  const answer = isBonusChoice(data.answer) ? data.answer : null;
  const imageUrl = data.imageUrl.trim();
  if (imageUrl && !/^https:\/\//i.test(imageUrl)) {
    return { ok: false, error: "The picture link must start with https://" };
  }
  const week = await prisma.week.findUnique({ where: { id: weekId } });
  if (!week) return { ok: false, error: "Week not found." };

  await prisma.week.update({
    where: { id: weekId },
    data: {
      bonusEnabled: data.enabled,
      bonusAnswer: answer,
      bonusHeading: data.heading.trim() || null,
      bonusBlurb: data.blurb.trim() || null,
      bonusImageUrl: imageUrl || null,
      bonusHints: data.hints.trim() || null,
      // Changing or clearing the answer always re-hides the reveal, so nobody
      // earns points off a half-edited answer.
      bonusRevealed: answer && week.bonusAnswer === answer ? week.bonusRevealed : false,
    },
  });
  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/bonus");
  revalidatePath("/results");
  revalidatePath("/standings");
  return { ok: true };
}

export async function setBonusRevealed(weekId: string, revealed: boolean) {
  await requireAdmin();
  const week = await prisma.week.findUnique({ where: { id: weekId } });
  if (!week) return { ok: false, error: "Week not found." };
  if (revealed && !week.bonusAnswer) return { ok: false, error: "Set the answer first." };
  if (revealed && !week.bonusEnabled) return { ok: false, error: "Turn the bonus point on first." };

  await prisma.week.update({ where: { id: weekId }, data: { bonusRevealed: revealed } });
  revalidatePath(`/admin/weeks/${weekId}`);
  revalidatePath("/bonus");
  revalidatePath("/results");
  revalidatePath("/standings");
  return { ok: true };
}
