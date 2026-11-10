import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  feiertagHinzufuegen,
  feiertagLoeschen,
  feiertageKopieren,
  naechstesJahrAnlegen,
  weggisVorlageAnlegen,
} from "./actions";

export const dynamic = "force-dynamic";

const WOCHENTAG = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

export default async function FeiertageSeite({ searchParams }: { searchParams: Promise<{ jahr?: string }> }) {
  const session = await auth();
  const rolle = (session?.user as { role?: string } | undefined)?.role;
  if (!session?.user || rolle !== "ADMIN") redirect("/");

  const userId = (session.user as { id: string }).id;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const feiertage = await prisma.holiday.findMany({
    where: { companyId: user.companyId },
    orderBy: { date: "asc" },
  });

  // Nach Jahr gruppieren
  const proJahr = new Map<number, typeof feiertage>();
  for (const f of feiertage) {
    const j = f.date.getUTCFullYear();
    proJahr.set(j, [...(proJahr.get(j) ?? []), f]);
  }
  const jahre = [...proJahr.keys()].sort((a, b) => a - b);
  const aktuell = new Date().getUTCFullYear();
  const letztesJahr = jahre[jahre.length - 1];
  const naechstes = letztesJahr !== undefined ? letztesJahr + 1 : aktuell;
  const { jahr: jahrParam } = await searchParams;
  const gewaehlt = Number(jahrParam);
  const zeigeJahr: number | undefined = jahre.includes(gewaehlt)
    ? gewaehlt
    : jahre.includes(aktuell)
      ? aktuell
      : jahre[jahre.length - 1];
  const liste = zeigeJahr ? (proJahr.get(zeigeJahr) ?? []) : [];

  return (
    <main>
      <h1>Feiertage verwalten</h1>
      <p className="subtitle">
        Gilt für die ganze Firma. Ein bezahlter Feiertag setzt den Tages-Soll auf 0, ein unbezahlter
        Feiertag zählt wie ein normaler Arbeitstag (siehe PROJEKTSTAND.md §3).
      </p>

      <div className="feiertage-jahre">
        {jahre.map((j) => (
          <a key={j} href={`/admin/feiertage?jahr=${j}`} className={"feiertage-jahr" + (j === zeigeJahr ? " aktiv" : "")}>
            <strong>{j}</strong>
            <span>{proJahr.get(j)!.length} Feiertage</span>
          </a>
        ))}
        <form action={naechstesJahrAnlegen} className="feiertage-jahr feiertage-jahr-neu">
          <button
            type="submit"
            title={
              jahre.length
                ? `Kopiert die Feiertage aus ${naechstes - 1}, die von Ostern abhängigen werden neu berechnet`
                : "Legt die Feiertage von Weggis an"
            }
          >
            + {naechstes} anlegen
          </button>
        </form>
      </div>

      <div className="feiertage-werkzeuge">
        <div className="entry-form-card">
          <div className="form-section-title">Feiertage kopieren</div>
          <p className="form-hint">
            Übernimmt alle Feiertage eines Jahres in ein anderes. Karfreitag, Ostermontag, Auffahrt,
            Pfingstmontag und Fronleichnam werden aus dem Osterdatum neu berechnet. Was im Zieljahr
            schon eingetragen ist, bleibt unverändert.
          </p>
          <form action={feiertageKopieren} className="feiertage-kopieren">
            <label>
              von
              <select name="von" defaultValue={zeigeJahr ?? ""} required>
                {jahre.map((j) => (
                  <option key={j} value={j}>
                    {j}
                  </option>
                ))}
              </select>
            </label>
            <label>
              nach
              <input type="number" name="nach" min={2000} max={2100} defaultValue={naechstes} required />
            </label>
            <button type="submit" disabled={jahre.length === 0}>
              Kopieren
            </button>
          </form>
        </div>

        <div className="entry-form-card">
          <div className="form-section-title">Einzelnen Feiertag eintragen</div>
          <form action={feiertagHinzufuegen} className="entry-form">
            <div className="form-row-pair">
              <label>
                Datum
                <input type="date" name="datum" required />
              </label>
              <label>
                Bezeichnung
                <input type="text" name="label" placeholder="z.B. Neujahr" required />
              </label>
            </div>
            <label style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <input type="checkbox" name="bezahlt" defaultChecked style={{ width: "auto" }} />
              Bezahlt
            </label>
            <div className="entry-form-footer">
              <button type="submit">Feiertag speichern</button>
            </div>
          </form>
        </div>
      </div>

      {zeigeJahr ? (
        <>
          <h2>
            Feiertage {zeigeJahr}{" "}
            <span className="form-hint" style={{ fontWeight: 400 }}>
              ({liste.length})
            </span>
          </h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Datum</th>
                  <th className="label-cell">Tag</th>
                  <th className="label-cell">Bezeichnung</th>
                  <th className="label-cell">Bezahlt</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {liste.map((f) => (
                  <tr key={f.id}>
                    <td className="label-cell">{f.date.toISOString().slice(0, 10).split("-").reverse().join(".")}</td>
                    <td className="label-cell">{WOCHENTAG[f.date.getUTCDay()]}</td>
                    <td className="label-cell">{f.label.trim()}</td>
                    <td className="label-cell">{f.bezahlt ? "ja" : "nein"}</td>
                    <td className="label-cell">
                      <form action={feiertagLoeschen}>
                        <input type="hidden" name="id" value={f.id} />
                        <button type="submit" className="link-btn-inline">
                          löschen
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <form action={weggisVorlageAnlegen} style={{ marginTop: 12 }}>
            <input type="hidden" name="jahr" value={zeigeJahr} />
            <button type="submit" className="button-secondary">
              Fehlende Weggiser Feiertage für {zeigeJahr} ergänzen
            </button>
          </form>
        </>
      ) : (
        <p>Noch keine Feiertage erfasst. Mit «+ {naechstes} anlegen» kommen die Feiertage von Weggis.</p>
      )}
    </main>
  );
}
