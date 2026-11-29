import type { Week } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getBonusWeek, getBonusWinners, isBonusChoice, parseHints } from "@/lib/bonus";

// The Bonus Point page's data and saves, shared by the web page/server actions
// and the mobile API so both apply the same privacy and "is it open" rules.
// Callers handle auth (who `userId` is) and cache revalidation.

type Result = { ok: true } | { ok: false; error: string };

const MAX_NAME_LENGTH = 60;

// Everything one login may see about a week's question. Other people's guesses
// are never included before the reveal — only how many are in.
export async function loadBonusView(week: Week, userId: string) {
  const [myPlayers, guesses] = await Promise.all([
    prisma.player.findMany({
      where: { ownerUserId: userId },
      orderBy: { createdAt: "asc" },
    }),
    prisma.bonusGuess.findMany({
      where: { weekId: week.id },
      include: { player: true },
    }),
  ]);
  const guessByPlayer = new Map(guesses.map((g) => [g.playerId, g]));

  const revealedAnswer =
    week.bonusRevealed && isBonusChoice(week.bonusAnswer) ? week.bonusAnswer : null;
  const winnerIds = new Set((await getBonusWinners([week.id])).get(week.id) ?? []);
  const winnerNames = guesses
    .filter((g) => winnerIds.has(g.playerId))
    .map((g) => g.player.name)
    .sort((a, b) => a.localeCompare(b));

  // Name guesses stay private until the answer is revealed; only then are they
  // sent to the page at all.
  const nameGuesses = revealedAnswer
    ? guesses
        .filter((g) => g.nameGuess)
        .map((g) => ({ playerName: g.player.name, name: g.nameGuess as string }))
        .sort((a, b) => a.playerName.localeCompare(b.playerName))
    : [];

  return {
    weekNumber: week.weekNumber,
    players: myPlayers.map((p) => {
      const g = guessByPlayer.get(p.id);
      return {
        id: p.id,
        name: p.name,
        guess: isBonusChoice(g?.guess) ? g.guess : null,
        nameGuess: g?.nameGuess ?? "",
      };
    }),
    revealedAnswer,
    guessCount: guesses.length,
    winnerNames,
    nameGuesses,
    heading: week.bonusHeading,
    blurb: week.bonusBlurb,
    hasImage: Boolean(week.bonusImageUrl),
    hints: parseHints(week.bonusHints),
  };
}

// The open question a save applies to, after checking the player is the
// caller's and guessing hasn't closed.
async function openWeekFor(
  userId: string,
  playerId: string,
  season?: { id: string },
): Promise<{ ok: true; weekId: string } | { ok: false; error: string }> {
  const player = await prisma.player.findUnique({ where: { id: playerId } });
  if (!player || player.ownerUserId !== userId) {
    return { ok: false, error: "That isn't one of your players." };
  }

  const week = await getBonusWeek(undefined, season);
  if (!week?.bonusEnabled) return { ok: false, error: "The bonus point isn't open yet." };
  if (week.bonusRevealed) return { ok: false, error: "The answer has already been revealed." };
  return { ok: true, weekId: week.id };
}

// Save (or change) a player's guess for the current week's bonus point. Any
// player the signed-in login owns can be guessed for, so a parent can guess
// for their kids. Guesses close the moment the answer is revealed.
export async function saveBonusGuess({
  userId,
  playerId,
  guess,
  season,
}: {
  userId: string;
  playerId: string;
  guess: string;
  season?: { id: string };
}): Promise<(Result & { weekId?: string })> {
  if (!isBonusChoice(guess)) return { ok: false, error: "Pick boy or girl." };

  const open = await openWeekFor(userId, playerId, season);
  if (!open.ok) return open;

  await prisma.bonusGuess.upsert({
    where: { weekId_playerId: { weekId: open.weekId, playerId } },
    create: { weekId: open.weekId, playerId, guess },
    update: { guess },
  });
  return { ok: true, weekId: open.weekId };
}

// Save a player's just-for-fun guess at the baby's name. It rides on their
// boy/girl guess (so they pick that first) and earns no points. An empty name
// clears it.
export async function saveNameGuess({
  userId,
  playerId,
  name,
  season,
}: {
  userId: string;
  playerId: string;
  name: string;
  season?: { id: string };
}): Promise<(Result & { weekId?: string })> {
  const text = name.trim().replace(/\s+/g, " ");
  if (text.length > MAX_NAME_LENGTH) {
    return { ok: false, error: `That's a long name — ${MAX_NAME_LENGTH} characters max.` };
  }

  const open = await openWeekFor(userId, playerId, season);
  if (!open.ok) return open;

  const updated = await prisma.bonusGuess.updateMany({
    where: { weekId: open.weekId, playerId },
    data: { nameGuess: text || null },
  });
  if (updated.count === 0) return { ok: false, error: "Pick boy or girl first." };
  return { ok: true, weekId: open.weekId };
}
