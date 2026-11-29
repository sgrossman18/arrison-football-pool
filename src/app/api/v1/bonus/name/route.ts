import { resolveSeason } from "@/lib/api/season-scope";
import { authedRoute, json, readJson } from "@/lib/api/http";
import { invalid } from "@/lib/api/errors";
import { buildBonusState } from "@/lib/api/bonus-views";
import { saveNameGuess } from "@/lib/bonus-service";

// An empty name clears the write-in.
export const PUT = authedRoute(async (req, { user }) => {
  const body = await readJson<{ playerId?: unknown; name?: unknown }>(req);
  if (typeof body.playerId !== "string" || typeof body.name !== "string") {
    throw invalid("Invalid name.");
  }
  const season = await resolveSeason(user);
  const result = await saveNameGuess({
    userId: user.id,
    playerId: body.playerId,
    name: body.name,
    season,
  });
  if (!result.ok) throw invalid(result.error);
  return json(await buildBonusState(user.id, season));
});
