import { notFound } from "next/navigation";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { stelleStammdatenSicher } from "@/lib/jahreswechsel";
import { auth } from "@/lib/auth";
import {
  berechneFerienBezogen,
  berechneFerienBezogenGesamt,
  berechneFerienGuthaben,
  berechneFerienuebertragNaechstesJahr,
  berechneTagesReihe,
  STANDARD_JAHRESFERIENTAGE,
  pensumFuerDatum,
  sollProTag,
  sollProTagFuerDatum,
  type DailyEntryInput,
  type Feiertag,
  type PensumPeriode,
  type StempelPaar,
} from "@/lib/calc";
import { EntryForm, type BestehenderEintrag } from "./EntryForm";
import { istEinfacheErfassungAktiv } from "@/lib/einfacheErfassung";
import { TagesZeile } from "./TagesZeile";
import { STANDARD_KM_SPESENSATZ } from "@/lib/spesen";

const MONATSNAMEN = [
  "Jan", "Feb", "Mar", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez",
] as const;

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function alleTageImJahr(jahr: number): string[] {
  const tage: string[] = [];
  const cursor = new Date(Date.UTC(jahr, 0, 1));
  while (cursor.getUTCFullYear() === jahr) {
    tage.push(iso(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return tage;
}

function formatStunden(h: number): string {
  return h.toFixed(2).replace(/\.00$/, "");
}

function formatMinuten(min: number | null | undefined): string {
  if (min === null || min === undefined) return "";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// Live-Daten aus der DB — nie statisch vorrendern (sonst zeigt die Seite einen eingefrorenen
// Stand vom Build-Zeitpunkt bzw. den letzten Seeding-Stand, siehe PROJEKTSTAND.md).
export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ userId: string; jahr: string; monat: string }>;
  searchParams: Promise<{ tag?: string; kopie?: string }>;
};

export default async function MonatsAnsicht({ params, searchParams }: Props) {
  const { userId, jahr: jahrStr, monat: monatStr } = await params;
  const { tag: tagParam, kopie: kopieParam } = await searchParams;
  const jahr = Number(jahrStr);
  const monat = Number(monatStr); // 1-12

  const user = await prisma.user.findUnique({ where: { id: userId }, include: { company: true } });
  if (!user) notFound();

  const session = await auth();
  const binAdmin = (session?.user as { role?: string } | undefined)?.role === "ADMIN";

  const monatsStart = new Date(Date.UTC(jahr, monat - 1, 1));
  const monatsEnde = new Date(Date.UTC(jahr, monat, 0));
  const [vorhandeneStammdaten, companySettings, holidaysDb, entriesDb, monatsAbschluss, pensumWechselDb, projekteDb, antraegeDb, notizenDb] =
    await Promise.all([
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
      prisma.monthClose.findUnique({
        where: { companyId_year_month: { companyId: user.companyId, year: jahr, month: monat } },
      }),
      prisma.pensumWechsel.findMany({ where: { userId }, orderBy: { gueltigAb: "asc" } }),
      prisma.project.findMany({
        where: { userId, aktiv: true },
        orderBy: { createdAt: "asc" },
      }),
      // Genehmigte Abwesenheiten und Kalender-Notizen des Monats: ein Gleitzeit-Bezug legt nur eine leere
      // Tageszeile an, ohne diese Abfrage wuerde der Tag in der Tabelle leer aussehen.
      prisma.ferienAntrag.findMany({
        where: { userId, status: "genehmigt", von: { lte: monatsEnde }, bis: { gte: monatsStart } },
      }),
      prisma.kalenderNotiz.findMany({
        where: { userId, date: { gte: monatsStart, lte: monatsEnde } },
        orderBy: { createdAt: "asc" },
      }),
    ]);

  const abwesenheitByDate = new Map<string, "ferien" | "gleitzeit">();
  for (const a of antraegeDb) {
    const von = iso(a.von);
    const bis = iso(a.bis);
    for (let t = new Date(a.von); iso(t) <= bis; t = new Date(t.getTime() + 86400000)) {
      const d = iso(t);
      if (d >= von) abwesenheitByDate.set(d, a.typ === "gleitzeit" ? "gleitzeit" : "ferien");
    }
  }
  const notizenByDate = new Map<string, string[]>();
  const meineId = (session?.user as { id?: string } | undefined)?.id;
  for (const n of notizenDb) {
    // Private Notizen sieht nur die Person selbst, auch ein Admin nicht.
    if (!n.oeffentlich && n.userId !== meineId) continue;
    const d = iso(n.date);
    notizenByDate.set(d, [...(notizenByDate.get(d) ?? []), n.text]);
  }

  // Mitarbeitende dürfen einen abgeschlossenen Monat nicht mehr bearbeiten, Admins schon
  // (siehe PROJEKTSTAND.md, Feature "Monatsabschluss" — die Server Action prüft das zusätzlich).
  const istGesperrt = !!monatsAbschluss && !binAdmin;

  // Neues Jahr ohne Jahresdaten: aus dem Vorjahr übernehmen statt leere Seite (siehe lib/jahreswechsel.ts).
  // Vorhandene, aber vorläufige Jahresdaten (Folgejahr im Dezember angelegt) werden dabei nachgeführt.
  const jahresStammdaten = vorhandeneStammdaten?.uebertragVorlaeufig || !vorhandeneStammdaten
    ? await stelleStammdatenSicher(userId, jahr)
    : vorhandeneStammdaten;

  if (!jahresStammdaten) {
    return (
      <main>
        <h1>{user.name}</h1>
        <p>Keine Jahres-Stammdaten für {jahr} hinterlegt.</p>
      </main>
    );
  }

  const feiertage: Feiertag[] = holidaysDb.map((h) => ({
    date: iso(h.date),
    label: h.label,
    bezahlt: h.bezahlt,
  }));

  const entriesByDate = new Map(entriesDb.map((e) => [iso(e.date), e]));

  // Pensumwechsel mitten im Jahr (App-eigenes Feature, siehe /admin/pensum): ab `gueltigAb` gilt
  // ein neuer Anstellungsgrad/Wochenstunden-Wert für den Tages-Soll. Basis = die Jahres-
  // Stammdaten (gelten bis zum ersten Wechsel bzw. wenn es keinen gibt).
  const pensumBasis = { anstellungPct: jahresStammdaten.anstellungPct, wochenstunden: jahresStammdaten.wochenstunden };
  const pensumWechsel: PensumPeriode[] = pensumWechselDb.map((w) => ({
    gueltigAb: iso(w.gueltigAb),
    anstellungPct: w.anstellungPct,
    wochenstunden: w.wochenstunden,
  }));
  const sollProTagWertFuerDatum = (date: string) => sollProTagFuerDatum(date, pensumBasis, pensumWechsel);

  // Für die Kopfzeile: das am 1. des angezeigten Monats gültige Pensum.
  const ersterTagMonat = `${jahr}-${String(monat).padStart(2, "0")}-01`;
  const pensumFuerMonat = pensumFuerDatum(ersterTagMonat, pensumBasis, pensumWechsel);
  const sollProTagWert = sollProTag(pensumFuerMonat.wochenstunden, pensumFuerMonat.anstellungPct);

  // Tage vor dem individuellen Startdatum zählen nicht (PROJEKTSTAND.md §7 "leere Startphase") — der
  // Override hat Vorrang vor einem evtl. vorhandenen DB-Wert, damit der Saldo bis zum Startdatum
  // exakt beim eingetragenen Anfangswert stehen bleibt.
  const startDatumIso = jahresStammdaten.erfassungStartDatum
    ? iso(jahresStammdaten.erfassungStartDatum)
    : null;

  const alleTage = alleTageImJahr(jahr);
  const entryInputs: DailyEntryInput[] = alleTage.map((date) => {
    const e = entriesByDate.get(date);
    const vorStart = startDatumIso !== null && date < startDatumIso;
    if (!e) {
      const leer: StempelPaar = { start: null, stop: null };
      return {
        date,
        projektStunden: 0,
        krank: 0,
        reisezeit: 0,
        cad: 0,
        ausbildung: 0,
        buero: 0,
        ferien: 0,
        sollOverride: vorStart ? 0 : null,
        stempelzeiten: [leer, leer, leer, leer],
      };
    }
    return {
      date,
      projektStunden: e.bookings.reduce((sum, b) => sum + b.hours, 0),
      krank: e.krank,
      reisezeit: e.reisezeit,
      cad: e.cad,
      ausbildung: e.ausbildung,
      buero: e.buero,
      ferien: e.ferien,
      sollOverride: vorStart ? 0 : e.sollOverride,
      stempelzeiten: [
        { start: e.start1, stop: e.stop1 },
        { start: e.start2, stop: e.stop2 },
        { start: e.start3, stop: e.stop3 },
        { start: e.start4, stop: e.stop4 },
      ],
    };
  });

  const ergebnisse = berechneTagesReihe(
    entryInputs,
    sollProTagWertFuerDatum,
    feiertage,
    jahresStammdaten.stundenuebertragAltesJahr,
  );

  const monatStartIdx = ergebnisse.findIndex((e) => e.date.startsWith(`${jahr}-${String(monat).padStart(2, "0")}`));
  const monatErgebnisse = ergebnisse.filter((e) =>
    e.date.startsWith(`${jahr}-${String(monat).padStart(2, "0")}`),
  );
  const standVorMonat = monatStartIdx > 0 ? ergebnisse[monatStartIdx - 1]!.stand : jahresStammdaten.stundenuebertragAltesJahr;

  // Ferien-Übersicht: immer über das ganze Jahr (siehe PROJEKTSTAND.md §2, Ferien-bezogen-Kette).
  const ferienStundenProMonat = Array.from({ length: 12 }, (_, m) =>
    entriesDb
      .filter((e) => e.date.getUTCMonth() === m)
      .reduce((sum, e) => sum + e.ferien, 0),
  );
  // Reihenfolge: persönlicher Wert (Einrichtung) > Firmen-Standard (CompanySettings) > fest
  // einprogrammierter Fallback. Vorher fiel das bei fehlenden CompanySettings still auf 0 zurück
  // (kein Ferienaufbau mehr), das war ein eigener, bisher unbemerkter Bug.
  const jahresferientage =
    jahresStammdaten.jahresferientage ?? companySettings?.jahresferientage ?? STANDARD_JAHRESFERIENTAGE;
  const ferienGuthaben = berechneFerienGuthaben(
    jahresStammdaten.ferienuebertragAltesJahr,
    jahresStammdaten.arbeitsmonate,
    jahresferientage,
  );
  // Pro Monat der jeweils gültige Soll-pro-Tag-Wert (bei einem Pensumwechsel mitten im Jahr
  // unterscheiden sich die Monate vor/nach dem Wechsel, siehe pensum.ts).
  const sollProTagProMonat = Array.from({ length: 12 }, (_, m) =>
    sollProTagWertFuerDatum(`${jahr}-${String(m + 1).padStart(2, "0")}-01`),
  );
  const ferienBezogen = berechneFerienBezogenGesamt(
    berechneFerienBezogen(ferienStundenProMonat, sollProTagProMonat),
    jahresStammdaten.ferienBezogenKorrektur,
  );
  const ferienUebertrag = berechneFerienuebertragNaechstesJahr(ferienGuthaben, ferienBezogen);
  // Fuer die Anzeige: wie viel davon bis Ende des angezeigten Monats bezogen ist (ohne Korrektur).
  // "Ferien bezogen" zaehlt sonst das ganze Jahr inklusive bereits eingetragener spaeterer Ferien und
  // ist darum in jedem Monat gleich, was beim Durchblaettern wie "aendert sich nicht" aussah.
  const ferienBisMonat = berechneFerienBezogen(ferienStundenProMonat.slice(0, monat), sollProTagProMonat.slice(0, monat));

  const entriesByDateFull = entriesByDate; // bookings/labels for display

  return (
    <main>
      <h1>{user.name}</h1>
      <p className="subtitle">
        {user.company.name} — {MONATSNAMEN[monat - 1]} {jahr} — Anstellung{" "}
        {(pensumFuerMonat.anstellungPct * 100).toFixed(0)}%, {pensumFuerMonat.wochenstunden}{" "}
        h/Woche (Soll/Tag {formatStunden(sollProTagWert)} h)
      </p>

      {istEinfacheErfassungAktiv(user.einfacheErfassung) && (
        <p className="einfach-banner">
          <span className="einfach-tag">Einfache Erfassung</span> Vom Chef freigegeben: pro Tag nur die
          Ist-Zeit eintragen, ohne Stempelzeiten und ohne Projekte.{" "}
          <a href="/konto/einfache-erfassung">Details</a>
        </p>
      )}

      {/* Nur zeigen, wenn wirklich noch KEIN einziger Tageseintrag existiert — hat jemand
          bereits echte Daten (z.B. aus dem alten Excel übernommen), ist der Saldo längst
          korrekt und der Hinweis wäre irreführend (siehe PROJEKTSTAND.md, Einrichtung-Reset-Fix). */}
      {!startDatumIso && entriesDb.length === 0 && (
        <p className="form-message error" style={{ maxWidth: 520 }}>
          Noch nicht eingerichtet: Ohne Startdatum zählt das Tool ab dem 1. Januar, auch für Tage
          ohne Eintrag. Bitte einmalig unter{" "}
          <Link href="/konto/einrichtung">„Einrichtung“</Link> das Startdatum und den aktuellen
          Stunden-/Ferienstand eintragen.
        </p>
      )}

      <div className="month-nav">
        <a href={`/api/export/${userId}/${jahr}?monat=${monat}`} className="export-link">
          📥 Excel-Export {jahr}
        </a>
        {(() => {
          const vorMonat = monat === 1 ? { jahr: jahr - 1, monat: 12 } : { jahr, monat: monat - 1 };
          const naechMonat = monat === 12 ? { jahr: jahr + 1, monat: 1 } : { jahr, monat: monat + 1 };
          return (
            <>
              <Link href={`/mitarbeiter/${userId}/${vorMonat.jahr}/${vorMonat.monat}`}>
                ← {MONATSNAMEN[vorMonat.monat - 1]} {vorMonat.jahr}
              </Link>
              <span className="current">
                {MONATSNAMEN[monat - 1]} {jahr}
              </span>
              <Link href={`/mitarbeiter/${userId}/${naechMonat.jahr}/${naechMonat.monat}`}>
                {MONATSNAMEN[naechMonat.monat - 1]} {naechMonat.jahr} →
              </Link>
            </>
          );
        })()}
      </div>

      <div className="card-row">
        <div className="card card-accent card-accent-blau">
          <div className="label">Stand Vormonat</div>
          <div className="value">{formatStunden(standVorMonat)} h</div>
        </div>
        <div className="card card-accent card-accent-blau">
          <div className="label">Stand Ende Monat</div>
          <div className="value">
            {formatStunden(monatErgebnisse[monatErgebnisse.length - 1]?.stand ?? standVorMonat)} h
          </div>
        </div>
        <div className="card card-accent card-accent-blau">
          <div className="label">Ferien Guthaben {jahr}</div>
          <div className="value">{formatStunden(ferienGuthaben)} Tage</div>
        </div>
        <div className="card card-accent card-accent-blau">
          <div className="label" title={"Alle im Jahr " + jahr + " eingetragenen Ferientage, auch spätere. Darum in jedem Monat gleich."}>Ferien bezogen {jahr} (ganzes Jahr)</div>
          <div className="value">{formatStunden(ferienBezogen)} Tage</div>
          <div className="card-sub">davon bis Ende {MONATSNAMEN[monat - 1]}: {formatStunden(ferienBisMonat)} Tage</div>
        </div>
        <div className="card card-accent card-accent-blau">
          <div className="label" title="Guthaben minus alle bezogenen Ferien dieses Jahres. Geht ins nächste Jahr über.">Ferien noch offen (Übertrag {jahr + 1})</div>
          <div className="value">{formatStunden(ferienUebertrag)} Tage</div>
        </div>
      </div>

      <h2>Tagesübersicht</h2>
      <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Datum</th>
            <th className="label-cell">Projekte / Kategorien</th>
            <th>Soll</th>
            <th>Ist</th>
            <th>+/-</th>
            <th>Stand</th>
            <th>Stempelzeit</th>
            <th>Kontrolle</th>
          </tr>
        </thead>
        <tbody>
          {monatErgebnisse.map((tag) => {
            const dbEntry = entriesByDateFull.get(tag.date);
            const feiertag = feiertage.find((f) => f.date === tag.date);
            const wochentag = new Date(`${tag.date}T00:00:00Z`).getUTCDay();
            const istWochenende = wochentag === 0 || wochentag === 6;
            const abwesenheit = abwesenheitByDate.get(tag.date);
            const hatFerien = (!!dbEntry && dbEntry.ferien > 0) || (abwesenheit === "ferien" && tag.soll > 0);
            const hatGleitzeitFrei = abwesenheit === "gleitzeit" && tag.soll > 0 && !(dbEntry && dbEntry.ferien > 0);
            const notizen = notizenByDate.get(tag.date) ?? [];
            const ferienHalb = !!dbEntry && dbEntry.ferien > 0 && tag.soll > 0 && dbEntry.ferien < tag.soll * 0.75;
            const rowClass = [feiertag ? "holiday" : istWochenende ? "weekend" : "", hatFerien || hatGleitzeitFrei ? "ferien-tag" : ""]
              .filter(Boolean)
              .join(" ");
            const kategorien = [
              dbEntry && dbEntry.krank ? `krank ${formatStunden(dbEntry.krank)}h` : null,
              dbEntry && dbEntry.reisezeit ? `Reisezeit ${formatStunden(dbEntry.reisezeit)}h` : null,
              dbEntry && dbEntry.cad ? `CAD ${formatStunden(dbEntry.cad)}h` : null,
              dbEntry && dbEntry.ausbildung ? `Ausbildung ${formatStunden(dbEntry.ausbildung)}h` : null,
              dbEntry && dbEntry.buero ? `Büro ${formatStunden(dbEntry.buero)}h` : null,
              dbEntry && dbEntry.ferien ? `Ferien ${formatStunden(dbEntry.ferien)}h` : null,
            ].filter(Boolean);

            return (
              <TagesZeile key={tag.date} userId={userId} jahr={jahr} monat={monat} datum={tag.date} className={rowClass}>
                <td>
                  {tag.date.slice(8, 10)}.{tag.date.slice(5, 7)}.
                  {feiertag ? ` (${feiertag.label.trim()})` : istWochenende ? " (WE)" : ""}
                  {hatFerien && (
                    <span className="ferien-badge">🏖 Ferien{ferienHalb ? " halbtags" : ""}</span>
                  )}
                  {hatGleitzeitFrei && <span className="ferien-badge">⏱ Gleitzeit frei</span>}
                </td>
                <td className="label-cell">
                  {dbEntry?.bookings.length || kategorien.length || notizen.length ? (
                    <span className="buchungen-zelle">
                      {dbEntry?.bookings.map((b, i) => (
                        <span key={i} className="tag tag-klein">
                          {b.label} {formatStunden(b.hours)}h
                          {b.kommentar ? <span className="tag-kommentar"> · {b.kommentar}</span> : null}
                        </span>
                      ))}
                      {kategorien.length > 0 && (
                        <span className="buchungen-kategorien">{kategorien.join(", ")}</span>
                      )}
                      {notizen.length > 0 && <span className="buchungen-kategorien">{notizen.join(" · ")}</span>}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td className={dbEntry?.sollOverride != null ? "override" : ""}>
                  {formatStunden(tag.soll)}
                </td>
                <td>{formatStunden(tag.ist)}</td>
                <td className={tag.plusMinus > 0 ? "pos" : tag.plusMinus < 0 ? "neg" : ""}>
                  {tag.plusMinus > 0 ? "+" : ""}
                  {formatStunden(tag.plusMinus)}
                </td>
                <td>{formatStunden(tag.stand)}</td>
                <td>
                  {formatMinuten(dbEntry?.start1)}–{formatMinuten(dbEntry?.stop1)}
                  {dbEntry?.start2 != null ? `, ${formatMinuten(dbEntry.start2)}–${formatMinuten(dbEntry.stop2)}` : ""}
                </td>
                <td>{Math.abs(tag.aufteilungIstzeit) > 0.01 ? formatStunden(tag.aufteilungIstzeit) : "✓"}</td>
              </TagesZeile>
            );
          })}
        </tbody>
      </table>
      </div>

      {istGesperrt ? (
        <>
          <h2 id="tageseintrag-formular">Tageseintrag erfassen / bearbeiten</h2>
          <p className="form-message error" style={{ maxWidth: 520 }}>
            🔒 {MONATSNAMEN[monat - 1]} {jahr} ist abgeschlossen (Monatsabschluss) und kann nicht
            mehr bearbeitet werden. Bei Korrekturbedarf bitte an einen Admin wenden.
          </p>
        </>
      ) : (
        (() => {
          // Ausgewählter Tag fürs Formular: aus der URL (?tag=...), sonst der 1. des Monats.
          // Muss innerhalb des angezeigten Monats liegen, sonst würde ein Soll-Wert aus einem
          // anderen Monat verwendet — Auswahl per EntryForm navigiert bei Bedarf ohnehin auf den
          // passenden Monat.
          const gueltig = tagParam && monatErgebnisse.some((e) => e.date === tagParam);
          const ausgewaehltesDatum = gueltig ? tagParam! : `${jahr}-${String(monat).padStart(2, "0")}-01`;
          const sollFuerAusgewaehltenTag =
            monatErgebnisse.find((e) => e.date === ausgewaehltesDatum)?.soll ?? 0;
          const bestehenderDbEintrag = entriesByDateFull.get(ausgewaehltesDatum);
          // "Vortag kopieren": nur bei noch leerem Tag anbieten (nichts wird überschrieben). Vorlage ist der
          // letzte Tag mit echter Arbeit (Buchungen oder Stempelzeiten, nicht krank/Ferien) in den 7 Tagen
          // davor — so findet man am Montag den Freitag. Kopiert wird nur ins Formular, gespeichert wird
          // erst, wenn die Person selbst auf "Tag speichern" klickt.
          let vorlageDatum: string | null = null;
          let vorlageEintrag: typeof bestehenderDbEintrag = undefined;
          if (!bestehenderDbEintrag) {
            for (let i = 1; i <= 7; i++) {
              const t = new Date(`${ausgewaehltesDatum}T00:00:00Z`);
              t.setUTCDate(t.getUTCDate() - i);
              const iso = t.toISOString().slice(0, 10);
              const e = entriesByDateFull.get(iso);
              if (e && e.krank === 0 && e.ferien === 0 && (e.bookings.length > 0 || e.start1 !== null)) {
                vorlageDatum = iso;
                vorlageEintrag = e;
                break;
              }
            }
          }
          const istKopie = kopieParam === "1" && !!vorlageEintrag;
          const quelle = bestehenderDbEintrag ?? (istKopie ? vorlageEintrag : undefined);
          const bestehenderEintrag: BestehenderEintrag | null = quelle
            ? {
                krank: istKopie ? 0 : quelle.krank,
                reisezeit: quelle.reisezeit,
                ferien: istKopie ? 0 : quelle.ferien,
                cad: quelle.cad,
                ausbildung: quelle.ausbildung,
                buero: quelle.buero,
                spesenFr: quelle.spesenFr,
                km: quelle.km,
                sollOverride: istKopie ? null : quelle.sollOverride,
                start1: quelle.start1,
                stop1: quelle.stop1,
                start2: quelle.start2,
                stop2: quelle.stop2,
                start3: quelle.start3,
                stop3: quelle.stop3,
                start4: quelle.start4,
                stop4: quelle.stop4,
                bookings: quelle.bookings.map((b) => ({
                  projectId: b.projectId,
                  label: b.label,
                  hours: b.hours,
                  kommentar: b.kommentar,
                })),
              }
            : null;

          return (
            <>
              <h2 id="tageseintrag-formular">
                {bestehenderDbEintrag ? "Tageseintrag bearbeiten" : "Tageseintrag erfassen"} —{" "}
                {ausgewaehltesDatum.slice(8, 10)}.{ausgewaehltesDatum.slice(5, 7)}.{jahr}
              </h2>
              <EntryForm
                key={`${ausgewaehltesDatum}-${istKopie ? "kopie" : ""}`}
                userId={userId}
                jahr={jahr}
                monat={monat}
                datum={ausgewaehltesDatum}
                sollFuerTag={sollFuerAusgewaehltenTag}
                kmSatz={companySettings?.kmSpesensatz ?? STANDARD_KM_SPESENSATZ}
                bestehenderEintrag={bestehenderEintrag}
                kopierbarVon={vorlageDatum}
                istKopie={istKopie}
                projekte={projekteDb.map((p) => ({ id: p.id, name: p.name }))}
                einfach={istEinfacheErfassungAktiv(user.einfacheErfassung)}
              />
            </>
          );
        })()
      )}
    </main>
  );
}
