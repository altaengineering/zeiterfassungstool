"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth";
import { feiertageAusJahr } from "@/lib/jahreswechsel";
import { feiertageWeggis } from "@/lib/feiertageWeggis";

async function pruefeAdmin() {
  const session = await auth();
  const rolle = (session?.user as { role?: string } | undefined)?.role;
  if (!session?.user || rolle !== "ADMIN") {
    throw new Error("Nicht autorisiert");
  }
  return session;
}

export async function feiertagHinzufuegen(formData: FormData) {
  const session = await pruefeAdmin();

  const datum = String(formData.get("datum") ?? "");
  const label = String(formData.get("label") ?? "").trim();
  const bezahlt = formData.get("bezahlt") === "on";
  if (!datum || !label) return;

  const userId = (session.user as { id: string }).id;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });

  await prisma.holiday.upsert({
    where: { companyId_date: { companyId: user.companyId, date: new Date(datum) } },
    update: { label, bezahlt },
    create: { companyId: user.companyId, date: new Date(datum), label, bezahlt },
  });

  revalidatePath("/admin/feiertage");
}

export async function feiertagLoeschen(formData: FormData) {
  await pruefeAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await prisma.holiday.delete({ where: { id } });
  revalidatePath("/admin/feiertage");
}

async function firmaVon(session: Awaited<ReturnType<typeof pruefeAdmin>>) {
  const userId = (session.user as { id: string }).id;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return user.companyId;
}

async function anlegen(companyId: string, liste: Array<{ date: string; label: string; bezahlt: boolean }>) {
  for (const f of liste) {
    await prisma.holiday.upsert({
      where: { companyId_date: { companyId, date: new Date(f.date) } },
      update: {},
      create: { companyId, date: new Date(f.date), label: f.label, bezahlt: f.bezahlt },
    });
  }
  return liste.length;
}

function leseJahr(wert: FormDataEntryValue | null): number | null {
  const j = Number(wert);
  return Number.isInteger(j) && j >= 2000 && j <= 2100 ? j : null;
}

/**
 * Naechstes Jahr anlegen: das Jahr nach dem letzten Jahr mit Feiertagen, Feiertage daraus kopiert
 * (bewegliche aus Ostern neu berechnet). Gibt es noch gar keine, kommt die Weggiser Liste.
 */
export async function naechstesJahrAnlegen() {
  const session = await pruefeAdmin();
  const companyId = await firmaVon(session);
  const letzter = await prisma.holiday.findFirst({ where: { companyId }, orderBy: { date: "desc" } });
  if (!letzter) {
    await anlegen(companyId, feiertageWeggis(new Date().getUTCFullYear()));
  } else {
    const von = letzter.date.getUTCFullYear();
    await anlegen(companyId, await feiertageAusJahr(companyId, von, von + 1));
  }
  revalidatePath("/admin/feiertage");
  revalidatePath("/admin/jahreswechsel");
}

/** Feiertage von einem Jahr in ein anderes kopieren. Was im Zieljahr schon steht, bleibt. */
export async function feiertageKopieren(formData: FormData) {
  const session = await pruefeAdmin();
  const companyId = await firmaVon(session);
  const von = leseJahr(formData.get("von"));
  const nach = leseJahr(formData.get("nach"));
  if (!von || !nach || von === nach) return;
  await anlegen(companyId, await feiertageAusJahr(companyId, von, nach));
  revalidatePath("/admin/feiertage");
  revalidatePath("/admin/jahreswechsel");
}

/** Feiertage eines Jahres auf die Weggiser Liste ergaenzen (fehlende werden angelegt). */
export async function weggisVorlageAnlegen(formData: FormData) {
  const session = await pruefeAdmin();
  const companyId = await firmaVon(session);
  const jahr = leseJahr(formData.get("jahr"));
  if (!jahr) return;
  const vorhanden = await prisma.holiday.findMany({
    where: { companyId, date: { gte: new Date(Date.UTC(jahr, 0, 1)), lt: new Date(Date.UTC(jahr + 1, 0, 1)) } },
  });
  const daten = new Set(vorhanden.map((h) => h.date.toISOString().slice(0, 10)));
  const namen = new Set(vorhanden.map((h) => h.label.trim().toLowerCase()));
  await anlegen(companyId, feiertageWeggis(jahr).filter((f) => !daten.has(f.date) && !namen.has(f.label.toLowerCase())));
  revalidatePath("/admin/feiertage");
  revalidatePath("/admin/jahreswechsel");
}
