import ExcelJS from "exceljs";
import path from "node:path";
import { berechneSoll, sollProTag, sollProTagFuerDatum, type PensumPeriode } from "@/lib/calc";
import { berechneFormelWerte } from "./formelWerte";

// Original-Vorlage (Arbeitsrapport_2026_kum.xlsx). Enthält bereits alle Formeln pro Monatsblatt
// (Soll/Ist/+/-/Stand, Ist-Zeit aus Stempelzeiten, Ferien-Kette, Jahres-Summen). Wir befüllen nur
// die Eingabezellen und lassen die Formeln unangetastet — siehe PROJEKTSTAND.md §6.
//
// Die Vorlage hat für jeden Monat eine FESTE Anzahl Tageszeilen, passend zu 2026 (kein
// Schaltjahr, Feb = 28 Tage/Zeilen). Da sich die Tageszahl pro Monat zwischen Kalenderjahren nur
// im Februar eines Schaltjahres unterscheidet (29 statt 28 Tage), funktioniert dieselbe Vorlage
// unverändert für JEDES NICHT-Schaltjahr — nur echte Schaltjahre (2028, 2032, …) sind nicht
// unterstützt, weil dafür in der Feb-Tabelle eine zusätzliche Zeile eingefügt werden müsste
// (inkl. Verschiebung aller Formelbezüge) — das ist bewusst (noch) nicht gebaut.
const TEMPLATE_PATH = path.join(process.cwd(), "src/lib/export/template-2026.xlsx");

export function istSchaltjahr(jahr: number): boolean {
  return (jahr % 4 === 0 && jahr % 100 !== 0) || jahr % 400 === 0;
}

const MONATSBLAETTER = [
  "Jan", "Feb", "Mar", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez",
] as const;

const PROJEKT_SPALTEN = ["C", "D", "E", "F", "G", "H", "I", "J", "K"] as const;
const STEMPEL_SPALTEN: Array<[string, string]> = [
  ["Y", "Z"],
  ["AA", "AB"],
  ["AC", "AD"],
  ["AE", "AF"],
];

export interface ExportBooking {
  projectId: string | null;
  label: string;
  hours: number;
}

export interface ExportProjekt {
  id: string;
  name: string;
}

export interface ExportStempelPaar {
  start: number | null; // Minuten seit Mitternacht
  stop: number | null;
}

export interface ExportTag {
  date: string; // YYYY-MM-DD
  bookings: ExportBooking[];
  krank: number;
  reisezeit: number;
  cad: number;
  ausbildung: number;
  buero: number;
  ferien: number;
  spesenFr: number;
  km: number;
  sollOverride: number | null;
  stempelzeiten: [ExportStempelPaar, ExportStempelPaar, ExportStempelPaar, ExportStempelPaar];
}

export interface ExportInput {
  companyName: string;
  userName: string;
  jahr: number;
  anstellungPct: number;
  wochenstunden: number;
  anzahlVorholtage: number;
  stundenuebertragAltesJahr: number;
  ferienuebertragAltesJahr: number;
  arbeitsmonate: number;
  /**
   * Summen!B16 in der Vorlage ("Jahresferientage neu hinzu"), dort als feste Formel
   * `6.5/12*20-0.00333333` fuer alle Personen gleich verdrahtet. Gilt in Wirklichkeit nicht fuer
   * alle gleich (siehe JahresStammdaten.jahresferientage), daher hier als Literal ueberschrieben
   * statt die Formel der Vorlage stehen zu lassen.
   */
  jahresferientage: number;
  kmSpesensatz: number;
  ferienBezogenBisher: number; // Jan!H2-Startwert, i.d.R. 0 für einen frischen Export
  /** App-eigenes Feature (PROJEKTSTAND.md §7): Tage davor bekommen Soll=0, siehe DailyEntry-Seite. */
  erfassungStartDatum?: string | null;
  /**
   * App-eigenes Feature: Pensumwechsel mitten im Jahr (siehe `src/lib/calc/pensum.ts` und
   * `/admin/pensum`). Die Vorlage kennt nur einen konstanten Soll-pro-Tag (Summen!$B$9), daher
   * wird für Tage, an denen der Wechsel bereits gilt, der Soll-Zellwert als Literal überschrieben.
   */
  pensumWechsel?: PensumPeriode[];
  feiertage: Array<{ date: string; label: string; bezahlt: boolean }>;
  /**
   * Feste, persönliche Projektreihenfolge der exportierten Person (siehe /projekte), maximal 9
   * Einträge (Vorlage hat nur die Spalten C-K). Anders als früher NICHT mehr pro Monat neu aus den
   * vorkommenden Labels abgeleitet, das führte dazu, dass dieselbe Spalte in verschiedenen Monaten
   * für unterschiedliche Projekte stand, sobald die Reihenfolge des ersten Auftretens variierte
   * (der ursprünglich gemeldete "immer eine neue Spalte"-Bug).
   */
  projekte: ExportProjekt[];
  tage: ExportTag[];
  /** Monat (1-12), dessen Blatt beim Öffnen sichtbar ist. Ohne Angabe: letzter Monat mit Einträgen. */
  startMonat?: number | null;
}

function daysInMonth(jahr: number, monatIndex0: number): number {
  return new Date(Date.UTC(jahr, monatIndex0 + 1, 0)).getUTCDate();
}

// Original-Soll-Formel der Vorlage (Spalte R), siehe Kommentar bei der Verwendung.
function sollFormel(row: number): string {
  return (
    `IF(OR(WEEKDAY(A${row},2)=6,WEEKDAY(A${row},2)=7),0,` +
    `IFERROR(IF(VLOOKUP(A${row},Feiertage!$B:$D,3,0)="ja",0,Summen!$B$9),Summen!$B$9))`
  );
}

function setzeOderLeere(cell: ExcelJS.Cell, wert: number | null | undefined) {
  cell.value = wert ? wert : null;
}

export async function erzeugeExcelExport(input: ExportInput): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(TEMPLATE_PATH);

  // ExcelJS schreibt nur den Formel-Text zurueck, nicht das neu berechnete Ergebnis, und laesst
  // den alten gecachten Zellwert aus der Vorlage stehen. Ohne dieses Flag zeigt Excel beim Oeffnen
  // fuer Monate, die vorher leer waren (z.B. September), fuer Ist/+-/Stand/Ist-aus-Stempelzeiten
  // weiterhin die alten, leeren Werte (0), obwohl C:Q und Y:AF frisch befuellt wurden. Mit
  // fullCalcOnLoad rechnet Excel beim Oeffnen alle Formeln zwingend neu.
  workbook.calcProperties.fullCalcOnLoad = true;

  // Die Original-Datei enthält bedingte Formatierungen mit einer Excel-Erweiterung (x14 extLst),
  // die exceljs beim Zurückschreiben nicht unterstützt (crasht in CfRuleXform). Rein optisch,
  // daher hier entfernt statt die ganze Export-Logik davon abhängig zu machen.
  for (const ws of workbook.worksheets) {
    (ws as unknown as { conditionalFormattings: unknown[] }).conditionalFormattings = [];
  }

  // Geteilte Formeln (shared formulas) in normale Einzelformeln umwandeln. Darunter liegende
  // Zellen werden unten teils ueberschrieben (Spalte R), eine ueberschriebene "Master"-Zelle wuerde
  // sonst ihre Kind-Zellen ohne Formelquelle zuruecklassen und die Datei beschaedigen.
  for (const ws of workbook.worksheets) {
    ws.eachRow({ includeEmpty: false }, (row) =>
      row.eachCell({ includeEmpty: false }, (cell) => {
        if (cell.type !== ExcelJS.ValueType.Formula) return;
        const v = cell.value as { sharedFormula?: string; shareType?: string; result?: unknown };
        if (v.sharedFormula === undefined && v.shareType === undefined) return;
        cell.value = { formula: cell.formula, result: v.result } as ExcelJS.CellValue;
      }),
    );
  }

  const summen = workbook.getWorksheet("Summen");
  if (!summen) throw new Error("Vorlage: Blatt 'Summen' fehlt");

  summen.getCell("B1").value = input.companyName;
  summen.getCell("B3").value = input.userName;
  summen.getCell("B5").value = input.anstellungPct;
  summen.getCell("B6").value = input.wochenstunden;
  summen.getCell("B10").value = input.anzahlVorholtage;
  summen.getCell("B14").value = input.stundenuebertragAltesJahr;
  summen.getCell("B15").value = input.ferienuebertragAltesJahr;
  summen.getCell("B16").value = input.jahresferientage;
  summen.getCell("B17").value = input.arbeitsmonate;
  summen.getCell("B27").value = new Date(Date.UTC(input.jahr, 0, 1));
  summen.getCell("B44").value = input.kmSpesensatz;

  // Feiertage-Blatt: bestehende Liste (Zeilen 4-21) leeren, dann neu befüllen. Zeile 22/23
  // ("Wochenende"-Konstante) bewusst nicht anfassen.
  const feiertageSheet = workbook.getWorksheet("Feiertage");
  if (!feiertageSheet) throw new Error("Vorlage: Blatt 'Feiertage' fehlt");
  for (let r = 4; r <= 21; r++) {
    feiertageSheet.getCell(`B${r}`).value = null;
    feiertageSheet.getCell(`C${r}`).value = null;
    feiertageSheet.getCell(`D${r}`).value = null;
  }
  input.feiertage.forEach((f, i) => {
    const r = 4 + i;
    if (r > 21) return; // Sicherheitslimit, siehe Kommentar oben
    feiertageSheet.getCell(`B${r}`).value = new Date(f.date);
    feiertageSheet.getCell(`C${r}`).value = f.label;
    feiertageSheet.getCell(`D${r}`).value = f.bezahlt ? "ja" : "nein";
  });

  const tageByDate = new Map(input.tage.map((t) => [t.date, t]));
  const pensumWechsel = input.pensumWechsel ?? [];
  const pensumBasis = { anstellungPct: input.anstellungPct, wochenstunden: input.wochenstunden };
  const basisSollProTag = sollProTag(input.wochenstunden, input.anstellungPct);

  // Jan!H2 (Ferien "Bezogen"-Kette Startwert), siehe PROJEKTSTAND.md §2.
  const janSheet = workbook.getWorksheet("Jan");
  if (janSheet) janSheet.getCell("H2").value = input.ferienBezogenBisher;

  const projekte = input.projekte.slice(0, PROJEKT_SPALTEN.length);

  MONATSBLAETTER.forEach((sheetName, monatIndex0) => {
    const ws = workbook.getWorksheet(sheetName);
    if (!ws) return;

    // Die Monatssumme der Ist-Zeit (AJ, Format 0.00, z.B. "243.50") und die Kontrollspalte AL sind in
    // der Vorlage zu schmal und zeigten in der Summenzeile "#####".
    for (const spalte of ["AJ", "AL"]) {
      const col = ws.getColumn(spalte);
      col.width = Math.max(col.width ?? 0, 8.5);
    }

    const tageImMonat = daysInMonth(input.jahr, monatIndex0);
    const monatStr = String(monatIndex0 + 1).padStart(2, "0");

    // Projekt-Spaltenköpfe (Zeile 3, C-K): feste, firmenweite Reihenfolge (input.projekte), nicht
    // mehr pro Monat neu ermittelt (siehe Kommentar bei ExportInput.projekte).
    PROJEKT_SPALTEN.forEach((col, i) => {
      ws.getCell(`${col}3`).value = projekte[i]?.name ?? null;
    });

    for (let tag = 1; tag <= tageImMonat; tag++) {
      const row = 3 + tag;
      const dateStr = `${input.jahr}-${monatStr}-${String(tag).padStart(2, "0")}`;
      const eintrag = tageByDate.get(dateStr);

      // Projekt-Stunden gemäss fester Spaltenreihenfolge. Zuordnung primär über projectId, mit
      // Fallback auf den Namensvergleich für Altbuchungen, die noch nicht migriert wurden (siehe
      // /projekte, "Alte Einträge übernehmen").
      PROJEKT_SPALTEN.forEach((col, i) => {
        const projekt = projekte[i];
        // ALLE passenden Buchungen des Tages summieren (nicht nur die erste): zwei Buchungen auf
        // dasselbe Projekt am selben Tag zaehlen in der App beide zum Ist.
        const passende = projekt
          ? (eintrag?.bookings ?? []).filter(
              (b) => b.projectId === projekt.id || (!b.projectId && b.label === projekt.name),
            )
          : [];
        const stunden = passende.length > 0 ? passende.reduce((summe, b) => summe + b.hours, 0) : undefined;
        setzeOderLeere(ws.getCell(`${col}${row}`), stunden);
      });

      // Kategorie-, Spesen- und Km-Spalten bleiben ohne Eintrag leer statt 0 (uebersichtlicher). SUM und
      // die Formeln in Ist/Summen behandeln leere Zellen wie 0.
      setzeOderLeere(ws.getCell(`L${row}`), eintrag?.krank);
      setzeOderLeere(ws.getCell(`M${row}`), eintrag?.reisezeit);
      setzeOderLeere(ws.getCell(`N${row}`), eintrag?.cad);
      setzeOderLeere(ws.getCell(`O${row}`), eintrag?.ausbildung);
      setzeOderLeere(ws.getCell(`P${row}`), eintrag?.buero);
      setzeOderLeere(ws.getCell(`Q${row}`), eintrag?.ferien);
      setzeOderLeere(ws.getCell(`V${row}`), eintrag?.spesenFr);
      setzeOderLeere(ws.getCell(`W${row}`), eintrag?.km);

      // Soll-Formel in jeder Tageszeile wiederherstellen. Die Vorlage stammt aus Michaels persönlichem
      // Rapport und enthält in Jan-Jun an vielen Arbeitstagen fest eingetipptes Soll = 0 (Reste seiner
      // Startphase) statt der Formel. Ohne diesen Reset bekamen alle Mitarbeitenden dieselben Null-
      // Soll-Tage, Soll, Plus/Minus und Gleitzeit-Stand waren dadurch falsch.
      ws.getCell(`R${row}`).value = { formula: sollFormel(row) } as ExcelJS.CellValue;

      // Soll-Override: nur bei explizitem Override den Formel-Wert überschreiben (Literalwert,
      // analog zum Original-Excel bei manuellen Anpassungen — siehe PROJEKTSTAND.md §3/§7.2). Tage vor
      // dem individuellen Startdatum (§7 "leere Startphase") werden immer auf 0 gezwungen, auch
      // ohne eigenen DailyEntry-Datensatz.
      const vorStart = input.erfassungStartDatum != null && dateStr < input.erfassungStartDatum;
      if (vorStart) {
        ws.getCell(`R${row}`).value = 0;
      } else if (eintrag?.sollOverride != null) {
        ws.getCell(`R${row}`).value = eintrag.sollOverride;
      } else if (pensumWechsel.length > 0) {
        // Pensumwechsel mitten im Jahr: die Formel in R rechnet immer mit dem konstanten
        // Summen!$B$9 (Jahres-Basiswert) — weicht der für diesen Tag gültige Soll davon ab, muss
        // der Zellwert als Literal überschrieben werden (analog zum sollOverride-Fall oben).
        const resolvedSollProTag = sollProTagFuerDatum(dateStr, pensumBasis, pensumWechsel);
        if (resolvedSollProTag !== basisSollProTag) {
          ws.getCell(`R${row}`).value = berechneSoll(dateStr, resolvedSollProTag, input.feiertage, null);
        }
      }

      STEMPEL_SPALTEN.forEach(([startCol, stopCol], i) => {
        const paar = eintrag?.stempelzeiten[i];
        ws.getCell(`${startCol}${row}`).value =
          paar?.start != null ? paar.start / 1440 : null;
        ws.getCell(`${stopCol}${row}`).value = paar?.stop != null ? paar.stop / 1440 : null;
      });
    }
  });

  // Die Vorlage wurde auf dem Blatt "Aug" gespeichert, darum öffnete jeder Export dort. Wer im August
  // noch nichts erfasst hatte, sah ein leeres Blatt und hielt den ganzen Export für leer. Jetzt ist
  // der gewünschte Monat aktiv, und jedes Blatt beginnt oben links (die Vorlage war teils verschoben).
  const letzterMonat = Math.max(0, ...input.tage.map((t) => Number(t.date.slice(5, 7))));
  const startBlatt = MONATSBLAETTER[(input.startMonat || letzterMonat || 1) - 1];
  const aktiv = workbook.worksheets.findIndex((ws) => ws.name === startBlatt);
  workbook.views = workbook.views.map((v) => ({ ...v, firstSheet: 0, activeTab: Math.max(0, aktiv) }));
  for (const ws of workbook.worksheets) {
    ws.views = [{ state: "normal", activeCell: "A1", zoomScale: 85, zoomScaleNormal: 85 }];
  }

  // Alle Formeln selbst ausrechnen und die Ergebnisse als mitgespeicherte Werte ablegen, siehe
  // Kommentar in formelWerte.ts. Sonst zeigen Geschuetzte Ansicht und Vorschauen weiter die alten
  // Vorlagenwerte (Name "Michael Kueng", Gleitzeit-Stand, Spesen, Ist-Zeit-Spalten).
  const formelErgebnis = berechneFormelWerte(workbook);
  if (formelErgebnis.fehler.length > 0) {
    console.warn("Excel-Export: Formel-Auswertung mit Fehlern:", formelErgebnis.fehler.slice(0, 5));
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
