import { prisma } from "@/lib/db";
import { sende } from "@/lib/email";

// Automatische Mails rund um Antraege: neue Antraege gehen an den Chef, Entscheide an die Person.
//
// Empfaenger der Antraege: Stefan Herger, sofern er als Admin in der Firma eingetragen ist.
// Gibt es ihn nicht (andere Firma, Testdaten), gehen die Mails an alle Admins der Firma.
// Wer selbst Admin ist und einen Antrag stellt, bekommt die eigene Meldung nicht.
export const ANTRAG_EMPFAENGER_STANDARD = ["s.herger@alta-engineering.ch"];

const APP_URL = "https://zeiterfassungstool-psi.vercel.app";

export async function antragEmpfaenger(companyId: string, ausserUserId?: string): Promise<string[]> {
  const admins = await prisma.user.findMany({
    where: { companyId, role: "ADMIN", ...(ausserUserId ? { id: { not: ausserUserId } } : {}) },
    select: { email: true },
  });
  const alle = admins.map((a) => a.email.toLowerCase());
  const chef = alle.filter((e) => ANTRAG_EMPFAENGER_STANDARD.includes(e));
  return chef.length > 0 ? chef : alle;
}

function datum(d: Date): string {
  const iso = d.toISOString().slice(0, 10);
  const [j, m, t] = iso.split("-");
  return `${t}.${m}.${j}`;
}

function zeitraum(von: Date, bis: Date): string {
  return von.getTime() === bis.getTime() ? datum(von) : `${datum(von)} bis ${datum(bis)}`;
}

function typText(typ: string): string {
  return typ === "gleitzeit" ? "Gleitzeit-Bezug" : "Ferien";
}

function tageText(n: number): string {
  return `${n} Arbeitstag${n === 1 ? "" : "e"}`;
}

/** Neuer Abwesenheitsantrag (Ferien oder Gleitzeit): Meldung an den Chef. */
export async function meldeNeuenAbwesenheitsAntrag(antragId: string): Promise<void> {
  try {
    const a = await prisma.ferienAntrag.findUnique({ where: { id: antragId }, include: { user: true } });
    if (!a) return;
    const an = await antragEmpfaenger(a.user.companyId, a.userId);
    await sende({
      to: an,
      replyTo: a.user.email,
      subject: `Zeiterfassung: ${a.user.name} beantragt ${typText(a.typ)} (${zeitraum(a.von, a.bis)})`,
      text:
        `${a.user.name} hat einen Antrag gestellt.\n\n` +
        `Art: ${typText(a.typ)}\n` +
        `Zeitraum: ${zeitraum(a.von, a.bis)} (${tageText(a.arbeitstage)})\n` +
        (a.kommentar ? `Kommentar: ${a.kommentar}\n` : "") +
        `\nGenehmigen oder ablehnen in der Zeiterfassung unter Chef-Übersicht:\n${APP_URL}/admin/uebersicht\n\n` +
        `Diese Mail kommt automatisch. „Antworten“ geht direkt an ${a.user.name}.`,
    });
  } catch (e) {
    console.error("Meldung zum neuen Antrag fehlgeschlagen:", e);
  }
}

/** Entscheid zu einem Abwesenheitsantrag: Mail an die Person, die ihn gestellt hat. */
export async function meldeAbwesenheitsEntscheid(antragId: string): Promise<void> {
  try {
    const a = await prisma.ferienAntrag.findUnique({ where: { id: antragId }, include: { user: true } });
    if (!a || (a.status !== "genehmigt" && a.status !== "abgelehnt")) return;
    const ok = a.status === "genehmigt";
    await sende({
      to: [a.user.email],
      subject: `Zeiterfassung: ${typText(a.typ)} ${zeitraum(a.von, a.bis)} ${ok ? "bewilligt" : "abgelehnt"}`,
      text:
        `Hallo ${a.user.name}\n\n` +
        `Dein Antrag für ${typText(a.typ)} vom ${zeitraum(a.von, a.bis)} (${tageText(a.arbeitstage)}) wurde ` +
        `${ok ? "bewilligt" : "abgelehnt"}` +
        `${a.entschiedenVon ? ` (von ${a.entschiedenVon})` : ""}.\n\n` +
        (ok
          ? a.typ === "gleitzeit"
            ? `Die Tage sind im Kalender eingetragen und werden der Gleitzeit belastet.\n\n`
            : `Die Ferientage sind in deiner Zeiterfassung bereits eingetragen.\n\n`
          : `Bei Fragen melde dich bitte direkt beim Chef.\n\n`) +
        `Übersicht deiner Anträge: ${APP_URL}/abwesenheiten\n\n` +
        `Diese Mail kommt automatisch.`,
    });
  } catch (e) {
    console.error("Meldung zum Antragsentscheid fehlgeschlagen:", e);
  }
}

/** Entscheid zur einfachen Erfassung (nur Ist-Zeit): Mail an die betroffene Person. */
export async function meldeEinfacheErfassungEntscheid(params: {
  userId: string;
  vorher: string;
  nachher: "an" | "aus";
  vonName: string;
}): Promise<void> {
  try {
    const u = await prisma.user.findUnique({ where: { id: params.userId } });
    if (!u) return;
    let betreff: string;
    let satz: string;
    if (params.nachher === "an") {
      betreff = "Zeiterfassung: einfache Erfassung bewilligt";
      satz =
        `die einfache Erfassung wurde von ${params.vonName} bewilligt. Ab sofort trägst du pro Tag nur noch ` +
        `die Ist-Zeit ein, ohne Kommen/Gehen und ohne Projekte.`;
    } else if (params.vorher === "beantragt") {
      betreff = "Zeiterfassung: einfache Erfassung abgelehnt";
      satz = `dein Antrag auf einfache Erfassung wurde von ${params.vonName} abgelehnt. Du erfasst weiter wie bisher.`;
    } else if (params.vorher === "an") {
      betreff = "Zeiterfassung: einfache Erfassung beendet";
      satz = `${params.vonName} hat die einfache Erfassung für dich beendet. Ab sofort gilt wieder die normale Erfassung.`;
    } else {
      return;
    }
    await sende({
      to: [u.email],
      subject: betreff,
      text: `Hallo ${u.name}\n\n${satz}\n\n${APP_URL}\n\nDiese Mail kommt automatisch.`,
    });
  } catch (e) {
    console.error("Meldung zur einfachen Erfassung fehlgeschlagen:", e);
  }
}
