"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { saveBonusGuess, saveNameGuess } from "@/lib/bonus-service";

export async function submitBonusGuess(
  playerId: string,
  guess: string,
): Promise<{ ok: boolean; error?: string }> {
  const session = await auth();
  if (!session?.user) return { ok: false, error: "Not signed in." };

  const result = await saveBonusGuess({ userId: session.user.id, playerId, guess });
  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath("/bonus");
  return { ok: true };
}

export async function submitNameGuess(
  playerId: string,
  name: string,
): Promise<{ ok: boolean; error?: string }> {
  const session = await auth();
  if (!session?.user) return { ok: false, error: "Not signed in." };

  const result = await saveNameGuess({ userId: session.user.id, playerId, name });
  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath("/bonus");
  revalidatePath(`/admin/weeks/${result.weekId}`);
  return { ok: true };
}
