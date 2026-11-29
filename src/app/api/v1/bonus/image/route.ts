import { resolveSeason } from "@/lib/api/season-scope";
import { authedRoute } from "@/lib/api/http";
import { notFound } from "@/lib/api/errors";
import { getBonusWeek } from "@/lib/bonus";

// The bonus-point picture, proxied like the website's /bonus/image so the app
// never sees the storage link. Only served while the question is live.
export const GET = authedRoute(async (_req, { user }) => {
  const week = await getBonusWeek(undefined, await resolveSeason(user));
  if (!week?.bonusEnabled || !week.bonusImageUrl) throw notFound("There's no picture.");

  const upstream = await fetch(week.bonusImageUrl);
  if (!upstream.ok || !upstream.body) throw notFound("There's no picture.");
  return new Response(upstream.body, {
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "image/jpeg",
      "Cache-Control": "private, no-store",
    },
  });
});
