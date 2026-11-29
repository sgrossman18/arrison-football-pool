import { resolveSeason } from "@/lib/api/season-scope";
import { authedRoute, json, readJson } from "@/lib/api/http";
import { invalid } from "@/lib/api/errors";
import { buildBonusState } from "@/lib/api/bonus-views";
import { saveBonusGuess } from "@/lib/bonus-service";

export const PUT = authedRoute(async (req, { user }) => {
  const body = await readJson<{ playerId?: unknown; guess?: unknown }>(req);
  if (typeof body.playerId !== "string" || typeof body.guess !== "string") {
    throw invalid("Invalid guess.");
  }
  const season = await resolveSeason(user);
  const result = await saveBonusGuess({
    userId: user.id,
    playerId: body.playerId,
    guess: body.guess,
    season,
  });
  if (!result.ok) throw invalid(result.error);
  return json(await buildBonusState(user.id, season));
});
