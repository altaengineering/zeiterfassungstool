"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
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

// Versehentlich abgelehnt: Antrag wieder auf "offen" setzen (erscheint dann wieder oben bei den offenen
// Antraegen) oder direkt doch genehmigen. Nur fuer abgelehnte Antraege, ein genehmigter wird ueber
// "Stornieren" (Abwesenheiten) zurueckgenommen, weil dort schon Tage gebucht sind.
async function abgelehntWiederOeffnen(antragId: string): Promise<boolean> {
  const res = await prisma.ferienAntrag.updateMany({
    where: { id: antragId, status: "abgelehnt" },
    data: { status: "offen", entschiedenAm: null, entschiedenVon: null },
  });
  return res.count === 1;
}

export async function ferienAntragWiederOeffnen(formData: FormData) {
  await pruefeAdmin();
  const antragId = String(formData.get("antragId") ?? "");
  if (!antragId) return;
  await abgelehntWiederOeffnen(antragId);
  revalidatePath("/admin/uebersicht");
  revalidatePath("/abwesenheiten");
}

export async function ferienAntragDochGenehmigen(formData: FormData) {
  const adminEmail = await pruefeAdmin();
  const antragId = String(formData.get("antragId") ?? "");
  if (!antragId) return;
  if (!(await abgelehntWiederOeffnen(antragId))) return;
  const res = await ferienAntragEntscheiden(antragId, "genehmigt", adminEmail);
  if (!res.error) await meldeAbwesenheitsEntscheid(antragId);
  revalidatePath("/admin/uebersicht");
  revalidatePath("/abwesenheiten");
  revalidatePath("/kalender");
}
