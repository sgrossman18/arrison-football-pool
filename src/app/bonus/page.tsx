import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getBonusWeek } from "@/lib/bonus";
import { loadBonusView } from "@/lib/bonus-service";
import BonusView from "@/components/BonusView";

export default async function BonusPage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/signin");

  // Admins can preview a specific week with ?week=N (the admin card links here).
  const requested = Number((await searchParams).week);
  const week = await getBonusWeek(
    session.user.isAdmin && Number.isInteger(requested) ? requested : undefined,
  );
  const live = Boolean(week?.bonusEnabled);
  // Players only get here once it's turned on; admins can always open it to
  // preview.
  if (!week || (!live && !session.user.isAdmin)) redirect("/egg");

  const view = await loadBonusView(week, session.user.id);

  return <BonusView {...view} previewNotLive={!live} />;
}
