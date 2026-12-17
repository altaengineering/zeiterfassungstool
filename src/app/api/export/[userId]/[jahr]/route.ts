import { NextResponse } from "next/server";
import { STANDARD_KM_SPESENSATZ } from "@/lib/spesen";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth";
import { erzeugeExcelExport, istSchaltjahr, type ExportTag } from "@/lib/export/exportExcel";
import { STANDARD_JAHRESFERIENTAGE } from "@/lib/calc";
import { ordneProjektSpalten } from "@/lib/export/projektSpalten";

// Der Export rechnet alle Formeln der Vorlage selbst aus (siehe src/lib/export/formelWerte.ts), das
// dauert einige Sekunden, das Standard-Zeitlimit von Vercel waere dafuer zu knapp.
export const maxDuration = 60;

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ userId: string; jahr: string }> },
) {
  const { userId, jahr: jahrStr } = await params;
  const jahr = Number(jahrStr);

  // Blatt, das beim Öffnen sichtbar sein soll (die Monatsansicht gibt ihren Monat mit).
  const monatParam = Number(new URL(req.url).searchParams.get("monat"));
  const startMonat = Number.isInteger(monatParam) && monatParam >= 1 && monatParam <= 12 ? monatParam : null;

  const session = await auth();
  const rolle = (session?.user as { role?: string } | undefined)?.role;
  const meineId = (session?.user as { id?: string } | undefined)?.id;
  if (!session?.user || (rolle !== "ADMIN" && meineId !== userId)) {
    return NextResponse.json({ error: "Nicht autorisiert" }, { status: 403 });
  }

  if (!Number.isInteger(jahr) || jahr < 2000 || jahr > 2100) {
    return NextResponse.json({ error: "Ungültiges Jahr." }, { status: 400 });
  }
  if (istSchaltjahr(jahr)) {
    return NextResponse.json(
      {
        error:
          `Export für Schaltjahr ${jahr} noch nicht unterstützt (Februar hat dann 29 statt 28 ` +
          "Tage, die Vorlage müsste dafür angepasst werden). Alle anderen Jahre funktionieren.",
      },
      { status: 400 },
    );
  }

  const user = await prisma.user.findUnique({ where: { id: userId }, include: { company: true } });
  if (!user) {
    return NextResponse.json({ error: "User nicht gefunden" }, { status: 404 });
  }

  const [jahresStammdaten, companySettings, holidaysDb, entriesDb, pensumWechselDb, projekteDb] = await Promise.all([
    prisma.jahresStammdaten.findUnique({ where: { userId_year: { userId, year: jahr } } }),
    prisma.companySettings.findUnique({
      where: { companyId_year: { companyId: user.companyId, year: jahr } },
    }),
    prisma.holiday.findMany({
      where: {
        companyId: user.companyId,
        date: { gte: new Date(Date.UTC(jahr, 0, 1)), lt: new Date(Date.UTC(jahr + 1, 0, 1)) },
      },
    }),
    prisma.dailyEntry.findMany({
      where: {
        userId,
        date: { gte: new Date(Date.UTC(jahr, 0, 1)), lt: new Date(Date.UTC(jahr + 1, 0, 1)) },
      },
      include: { bookings: true },
    }),
    prisma.pensumWechsel.findMany({ where: { userId }, orderBy: { gueltigAb: "asc" } }),
    prisma.project.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  if (!jahresStammdaten) {
    return NextResponse.json({ error: "Jahres-Stammdaten nicht gefunden" }, { status: 404 });
  }

  // Jede Buchung bekommt eine Excel-Spalte, auch auf deaktivierte/geloeschte/umbenannte Projekte und
  // ueber 9 Projekte hinaus (Sammelspalte), sonst fehlen die Stunden im Ist, siehe projektSpalten.ts.
  const projektSpalten = ordneProjektSpalten(
    projekteDb.map((p) => ({ id: p.id, name: p.name, aktiv: p.aktiv })),
    entriesDb.flatMap((e) => e.bookings.map((b) => ({ projectId: b.projectId, label: b.label, hours: b.hours }))),
  );

  const tage: ExportTag[] = entriesDb.map((e) => ({
    date: iso(e.date),
    bookings: e.bookings.map((b) => ({
      projectId: projektSpalten.spaltenIdFuer({ projectId: b.projectId, label: b.label }),
      label: b.label,
      hours: b.hours,
    })),
    krank: e.krank,
    reisezeit: e.reisezeit,
    cad: e.cad,
    ausbildung: e.ausbildung,
    buero: e.buero,
    ferien: e.ferien,
    spesenFr: e.spesenFr,
    km: e.km,
    sollOverride: e.sollOverride,
    stempelzeiten: [
      { start: e.start1, stop: e.stop1 },
      { start: e.start2, stop: e.stop2 },
      { start: e.start3, stop: e.stop3 },
      { start: e.start4, stop: e.stop4 },
    ],
  }));

  const buffer = await erzeugeExcelExport({
    companyName: user.company.name,
    userName: user.name,
    jahr,
    anstellungPct: jahresStammdaten.anstellungPct,
    wochenstunden: jahresStammdaten.wochenstunden,
    anzahlVorholtage: jahresStammdaten.anzahlVorholtage,
    stundenuebertragAltesJahr: jahresStammdaten.stundenuebertragAltesJahr,
    ferienuebertragAltesJahr: jahresStammdaten.ferienuebertragAltesJahr,
    arbeitsmonate: jahresStammdaten.arbeitsmonate,
    jahresferientage:
      jahresStammdaten.jahresferientage ?? companySettings?.jahresferientage ?? STANDARD_JAHRESFERIENTAGE,
    kmSpesensatz: companySettings?.kmSpesensatz ?? STANDARD_KM_SPESENSATZ,
    ferienBezogenBisher: 0,
    erfassungStartDatum: jahresStammdaten.erfassungStartDatum
      ? iso(jahresStammdaten.erfassungStartDatum)
      : null,
    pensumWechsel: pensumWechselDb.map((w) => ({
      gueltigAb: iso(w.gueltigAb),
      anstellungPct: w.anstellungPct,
      wochenstunden: w.wochenstunden,
    })),
    feiertage: holidaysDb.map((h) => ({ date: iso(h.date), label: h.label, bezahlt: h.bezahlt })),
    projekte: projektSpalten.spalten,
    tage,
    startMonat,
  });

  const dateisicherName = `Arbeitsrapport_${jahr}_${user.name.replace(/\s+/g, "_")}.xlsx`;

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${dateisicherName}"`,
    },
  });
}
