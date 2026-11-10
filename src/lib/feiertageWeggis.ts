import { prisma } from "@/lib/db";
import { addTage, ostersonntag } from "@/lib/calc";

// Feiertage von Weggis (Kanton Luzern), gleiche Liste und gleiche "bezahlt"-Einstellung wie 2026
// (prisma/seed-data/feiertage-2026.json). Bewegliche Feiertage werden aus Ostern berechnet.
// "bezahlt: false" bei Ostermontag und Pfingstmontag ist bewusst so aus der Vorlage uebernommen.

export interface Feiertag {
  date: string;
  label: string;
  bezahlt: boolean;
}

const FEST: Array<[string, string, boolean]> = [
  ["01-01", "Neujahr", true],
  ["03-19", "Josefstag", true],
  ["08-01", "Nationalfeiertag", true],
  ["08-15", "Maria Himmelfahrt", true],
  ["09-02", "Justustag", true],
  ["11-01", "Allerheiligen", true],
  ["12-08", "Maria Empfängnis", true],
  ["12-25", "Weihnachtstag", true],
  ["12-26", "Stephanstag", true],
];

// Abstand zum Ostersonntag in Tagen
const BEWEGLICH: Array<[number, string, boolean]> = [
  [-2, "Karfreitag", true],
  [1, "Ostermontag", false],
  [39, "Auffahrt", true],
  [50, "Pfingstmontag", false],
  [60, "Fronleichnam", true],
];

export function feiertageWeggis(jahr: number): Feiertag[] {
  const ostern = ostersonntag(jahr);
  return [
    ...FEST.map(([md, label, bezahlt]) => ({ date: `${jahr}-${md}`, label, bezahlt })),
    ...BEWEGLICH.map(([tage, label, bezahlt]) => ({ date: addTage(ostern, tage), label, bezahlt })),
  ].sort((a, b) => a.date.localeCompare(b.date));
}

/** Jahre, deren Feiertage automatisch angelegt werden, falls fuer das Jahr noch keine existieren. */
export const VORBEREITETE_JAHRE = [2027, 2028];

let erledigt = false;

/**
 * Legt die Weggiser Feiertage fuer VORBEREITETE_JAHRE an, aber nur in Jahren ohne jeden Feiertag.
 * Hat ein Admin ein Jahr schon von Hand befuellt, bleibt es unveraendert. Laeuft einmal pro
 * Server-Instanz (aus dem Layout aufgerufen), Fehler werden nur protokolliert.
 */
export async function stelleFeiertageSicher(companyId: string): Promise<void> {
  if (erledigt) return;
  try {
    for (const jahr of VORBEREITETE_JAHRE) {
      const vorhanden = await prisma.holiday.count({
        where: { companyId, date: { gte: new Date(Date.UTC(jahr, 0, 1)), lt: new Date(Date.UTC(jahr + 1, 0, 1)) } },
      });
      if (vorhanden > 0) continue;
      for (const f of feiertageWeggis(jahr)) {
        await prisma.holiday.upsert({
          where: { companyId_date: { companyId, date: new Date(f.date) } },
          update: {},
          create: { companyId, date: new Date(f.date), label: f.label, bezahlt: f.bezahlt },
        });
      }
    }
    erledigt = true;
  } catch (e) {
    console.error("Feiertage konnten nicht angelegt werden:", e);
  }
}
