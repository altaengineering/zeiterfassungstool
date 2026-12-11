"use server";

import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth";
import { generiereZufallsPasswort } from "@/lib/passwort";
import { DIENSTALTER } from "@/lib/dienstalter";
import { meldeEinfacheErfassungEntscheid } from "@/lib/antragMail";

export interface ResetState {
  error?: string;
  neuesPasswort?: string;
}

export async function passwortZuruecksetzen(
  _bisher: ResetState,
  formData: FormData,
): Promise<ResetState> {
  const session = await auth();
  const rolle = (session?.user as { role?: string } | undefined)?.role;
  if (!session?.user || rolle !== "ADMIN") {
    return { error: "Nicht autorisiert." };
  }

  const userId = String(formData.get("userId") ?? "");
  if (!userId) return { error: "Kein Nutzer angegeben." };

  const neuesPasswort = generiereZufallsPasswort();
  const passwordHash = await bcrypt.hash(neuesPasswort, 10);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash } });

  return { neuesPasswort };
}

export interface NeuerNutzerState {
  error?: string;
  neuesPasswort?: string;
  email?: string;
}

async function pruefeAdmin() {
  const session = await auth();
  const rolle = (session?.user as { role?: string } | undefined)?.role;
  if (!session?.user || rolle !== "ADMIN") {
    throw new Error("Nicht autorisiert");
  }
  return session;
}

export async function nutzerHinzufuegen(
  _bisher: NeuerNutzerState,
  formData: FormData,
): Promise<NeuerNutzerState> {
  const session = await pruefeAdmin();
  const adminId = (session.user as { id: string }).id;
  const admin = await prisma.user.findUniqueOrThrow({ where: { id: adminId } });

  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const anstellungPct = Number(formData.get("anstellungPct") ?? 100) / 100;
  const wochenstunden = Number(formData.get("wochenstunden") ?? 42);
  const rolle = formData.get("rolle") === "ADMIN" ? "ADMIN" : "MITARBEITER";

  if (!name || !email) return { error: "Name und E-Mail sind Pflichtfelder." };
  if (!Number.isFinite(anstellungPct) || !Number.isFinite(wochenstunden)) {
    return { error: "Anstellung % und Wochenstunden müssen Zahlen sein." };
  }

  const vorhanden = await prisma.user.findUnique({ where: { email } });
  if (vorhanden) return { error: `E-Mail ${email} ist bereits vergeben.` };

  const neuesPasswort = generiereZufallsPasswort();
  const passwordHash = await bcrypt.hash(neuesPasswort, 10);
  const jahr = new Date().getFullYear();

  await prisma.user.create({
    data: {
      companyId: admin.companyId,
      name,
      email,
      passwordHash,
      role: rolle,
      jahresStammdaten: {
        create: {
          year: jahr,
          anstellungPct,
          wochenstunden,
          anzahlVorholtage: 0,
          stundenuebertragAltesJahr: 0,
          ferienuebertragAltesJahr: 0,
          arbeitsmonate: 12,
        },
      },
    },
  });

  revalidatePath("/admin");
  return { neuesPasswort, email };
}

export interface DienstalterState {
  anzahlAktualisiert?: number;
  unbekannteEmails?: string[];
}

// Einmaliger Datenimport, siehe src/lib/dienstalter.ts fuer Hintergrund und Quelle. Per
// E-Mail-Abgleich statt Name, weil E-Mail der zuverlaessigere, eindeutige Schluessel ist. Nicht
// gefundene E-Mails werden zurueckgemeldet statt stillschweigend uebersprungen, damit Abweichungen
// (z.B. andere Schreibweise) sofort auffallen statt unbemerkt zu bleiben.
export async function dienstalterImportieren(
  _bisher: DienstalterState,
  _formData: FormData,
): Promise<DienstalterState> {
  await pruefeAdmin();

  let anzahlAktualisiert = 0;
  const unbekannteEmails: string[] = [];

  for (const [email, datum] of Object.entries(DIENSTALTER)) {
    const ergebnis = await prisma.user.updateMany({
      where: { email },
      data: { eintrittsdatum: new Date(datum) },
    });
    if (ergebnis.count > 0) {
      anzahlAktualisiert += ergebnis.count;
    } else {
      unbekannteEmails.push(email);
    }
  }

  revalidatePath("/admin");
  revalidatePath("/admin/uebersicht");
  return { anzahlAktualisiert, unbekannteEmails };
}

export async function nutzerLoeschen(formData: FormData) {
  const session = await pruefeAdmin();
  const meineId = (session.user as { id: string }).id;
  const userId = String(formData.get("userId") ?? "");
  if (!userId || userId === meineId) return;

  await prisma.booking.deleteMany({ where: { dailyEntry: { userId } } });
  await prisma.dailyEntry.deleteMany({ where: { userId } });
  await prisma.jahresStammdaten.deleteMany({ where: { userId } });
  await prisma.pensumWechsel.deleteMany({ where: { userId } });
  await prisma.ferienAntrag.deleteMany({ where: { userId } });
  // Ohne diese beiden schlaegt das Loeschen fehl, sobald die Person je ein Projekt angelegt oder
  // eine Kalender-Notiz erfasst hat (Fremdschluessel-Constraint), was praktisch immer der Fall
  // ist. Projekte sind bewusst persoenlich (siehe Kommentar im Schema), Buchungen darauf gehoeren
  // bereits geloeschten eigenen Tageseintraegen, nicht denen anderer Personen.
  await prisma.kalenderNotiz.deleteMany({ where: { userId } });
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  revalidatePath("/admin");
}

// Einfache Erfassung (nur Ist-Zeit) ein- oder ausschalten bzw. einen Antrag ablehnen. Nur Admins:
// das ist die "Erlaubnis vom Chef", Mitarbeitende koennen sie nur beantragen (siehe
// src/app/konto/einfache-erfassung/actions.ts und src/lib/einfacheErfassung.ts).
export async function einfacheErfassungSetzen(formData: FormData) {
  const session = await pruefeAdmin();
  const userId = String(formData.get("userId") ?? "");
  const ziel = String(formData.get("status") ?? "");
  if (!userId || (ziel !== "an" && ziel !== "aus")) return;
  const vorher = (await prisma.user.findUnique({ where: { id: userId }, select: { einfacheErfassung: true } }))
    ?.einfacheErfassung ?? "aus";
  await prisma.user.update({
    where: { id: userId },
    data: {
      einfacheErfassung: ziel,
      einfacheErfassungSeit: new Date(),
      einfacheErfassungVon: ziel === "an" ? (session.user?.name ?? "Admin") : null,
    },
  });
  if (vorher !== ziel) {
    await meldeEinfacheErfassungEntscheid({ userId, vorher, nachher: ziel, vonName: session.user?.name ?? "der Chef" });
  }
  revalidatePath("/admin");
  revalidatePath("/", "layout");
}
