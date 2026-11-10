import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { feiertageWeggis } from "./feiertageWeggis";

describe("Feiertage Weggis", () => {
  it("ergibt fuer 2026 genau die Liste aus der Vorlage", () => {
    const vorlage = JSON.parse(readFileSync("prisma/seed-data/feiertage-2026.json", "utf8"));
    expect(feiertageWeggis(2026)).toEqual(vorlage);
  });

  it("berechnet 2027 richtig (Ostern 28. März)", () => {
    const f = Object.fromEntries(feiertageWeggis(2027).map((x) => [x.label, x.date]));
    expect(f.Karfreitag).toBe("2027-03-26");
    expect(f.Ostermontag).toBe("2027-03-29");
    expect(f.Auffahrt).toBe("2027-05-06");
    expect(f.Pfingstmontag).toBe("2027-05-17");
    expect(f.Fronleichnam).toBe("2027-05-27");
    expect(feiertageWeggis(2027)).toHaveLength(14);
  });

  it("berechnet 2028 richtig (Ostern 16. April)", () => {
    const f = Object.fromEntries(feiertageWeggis(2028).map((x) => [x.label, x.date]));
    expect(f.Karfreitag).toBe("2028-04-14");
    expect(f.Ostermontag).toBe("2028-04-17");
    expect(f.Auffahrt).toBe("2028-05-25");
    expect(f.Pfingstmontag).toBe("2028-06-05");
    expect(f.Fronleichnam).toBe("2028-06-15");
    expect(f.Josefstag).toBe("2028-03-19");
  });
});
