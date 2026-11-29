import type { Season } from "@prisma/client";
import { BONUS_COPY, getBonusWeek } from "@/lib/bonus";
import { loadBonusView } from "@/lib/bonus-service";
import { serverTime } from "@/lib/api/http";

// `bonus` is null whenever players can't see a question — the app then shows
// the Egg tab, exactly like the website's nav. Admins get no preview here.
export async function buildBonusState(userId: string, season: Season) {
  const week = await getBonusWeek(undefined, season);
  if (!week?.bonusEnabled) return { serverTime: serverTime(), bonus: null };

  const view = await loadBonusView(week, userId);
  return {
    serverTime: serverTime(),
    bonus: {
      ...view,
      heading: view.heading || BONUS_COPY.defaultHeading,
      question: BONUS_COPY.question,
      prize: BONUS_COPY.prize,
    },
  };
}
