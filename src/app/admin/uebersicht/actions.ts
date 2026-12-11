"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { ferienAntragEntscheiden } from "@/lib/ferienAntrag";
import { meldeAbwesenheitsEntscheid } from "@/lib/antragMail";

async function pruefeAdmin(): Promise<string> {
  const session = await auth();
  const rolle = (session?.user as { role?: string } | undefined)?.role;
  if (!session?.user || rolle !== "ADMIN") {
    throw new Error("Nicht autorisiert");
  }
  return session.user.email ?? "";
}

export async function ferienAntragGenehmigen(formData: FormData) {
  const adminEmail = await pruefeAdmin();
  const antragId = String(formData.get("antragId") ?? "");
  if (!antragId) return;

  const res = await ferienAntragEntscheiden(antragId, "genehmigt", adminEmail);
  if (!res.error) await meldeAbwesenheitsEntscheid(antragId);

  revalidatePath("/admin/uebersicht");
  revalidatePath("/abwesenheiten");
  revalidatePath("/kalender");
}

export async function ferienAntragAblehnen(formData: FormData) {
  const adminEmail = await pruefeAdmin();
  const antragId = String(formData.get("antragId") ?? "");
  if (!antragId) return;

  const res = await ferienAntragEntscheiden(antragId, "abgelehnt", adminEmail);
  if (!res.error) await meldeAbwesenheitsEntscheid(antragId);

  revalidatePath("/admin/uebersicht");
  revalidatePath("/abwesenheiten");
}
