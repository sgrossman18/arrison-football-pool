import { resolveSeason } from "@/lib/api/season-scope";
import { authedRoute, json } from "@/lib/api/http";
import { buildBonusState } from "@/lib/api/bonus-views";

export const GET = authedRoute(async (_req, { user }) =>
  json(await buildBonusState(user.id, await resolveSeason(user))),
);
