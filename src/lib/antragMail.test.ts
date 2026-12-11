import { describe, expect, it, vi, beforeEach } from "vitest";

const gesendet: { to: string[]; subject: string; text: string; replyTo?: string }[] = [];
const daten = {
  admins: [] as { email: string }[],
  antrag: null as unknown,
  user: null as unknown,
};

vi.mock("@/lib/email", () => ({ sende: vi.fn(async (p) => void gesendet.push(p)) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findMany: vi.fn(async () => daten.admins),
      findUnique: vi.fn(async () => daten.user),
    },
    ferienAntrag: { findUnique: vi.fn(async () => daten.antrag) },
  },
}));

import {
  antragEmpfaenger,
  meldeAbwesenheitsEntscheid,
  meldeEinfacheErfassungEntscheid,
  meldeNeuenAbwesenheitsAntrag,
} from "./antragMail";

const marco = { id: "u1", name: "Marco Muster", email: "marco@example.test", companyId: "c1" };

beforeEach(() => {
  gesendet.length = 0;
});

describe("antragEmpfaenger", () => {
  it("nimmt nur Stefan, wenn er Admin ist", async () => {
    daten.admins = [{ email: "S.Herger@alta-engineering.ch" }, { email: "m.kueng@alta-engineering.ch" }];
    expect(await antragEmpfaenger("c1")).toEqual(["s.herger@alta-engineering.ch"]);
  });
  it("faellt auf alle Admins zurueck", async () => {
    daten.admins = [{ email: "chef@example.test" }, { email: "chefin@example.test" }];
    expect(await antragEmpfaenger("c1")).toEqual(["chef@example.test", "chefin@example.test"]);
  });
});

describe("Abwesenheitsantraege", () => {
  it("meldet neuen Ferienantrag an den Chef, Antworten an die Person", async () => {
    daten.admins = [{ email: "s.herger@alta-engineering.ch" }];
    daten.antrag = {
      id: "a1", userId: "u1", user: marco, typ: "ferien", status: "offen", kommentar: "Skiferien",
      von: new Date("2027-02-08"), bis: new Date("2027-02-12"), arbeitstage: 5, entschiedenVon: null,
    };
    await meldeNeuenAbwesenheitsAntrag("a1");
    expect(gesendet).toHaveLength(1);
    expect(gesendet[0]!.to).toEqual(["s.herger@alta-engineering.ch"]);
    expect(gesendet[0]!.replyTo).toBe("marco@example.test");
    expect(gesendet[0]!.subject).toContain("Marco Muster beantragt Ferien (08.02.2027 bis 12.02.2027)");
    expect(gesendet[0]!.text).toContain("5 Arbeitstage");
    expect(gesendet[0]!.text).toContain("Skiferien");
  });

  it("schickt der Person die Bewilligung", async () => {
    daten.antrag = {
      id: "a1", userId: "u1", user: marco, typ: "gleitzeit", status: "genehmigt", kommentar: null,
      von: new Date("2027-03-05"), bis: new Date("2027-03-05"), arbeitstage: 1, entschiedenVon: "s.herger@alta-engineering.ch",
    };
    await meldeAbwesenheitsEntscheid("a1");
    expect(gesendet[0]!.to).toEqual(["marco@example.test"]);
    expect(gesendet[0]!.subject).toBe("Zeiterfassung: Gleitzeit-Bezug 05.03.2027 bewilligt");
    expect(gesendet[0]!.text).toContain("1 Arbeitstag)");
  });

  it("schickt nichts, solange der Antrag offen ist", async () => {
    daten.antrag = { ...(daten.antrag as object), status: "offen" };
    await meldeAbwesenheitsEntscheid("a1");
    expect(gesendet).toHaveLength(0);
  });
});

describe("einfache Erfassung", () => {
  it("unterscheidet Bewilligung, Ablehnung und Beenden", async () => {
    daten.user = marco;
    await meldeEinfacheErfassungEntscheid({ userId: "u1", vorher: "beantragt", nachher: "an", vonName: "Stefan" });
    await meldeEinfacheErfassungEntscheid({ userId: "u1", vorher: "beantragt", nachher: "aus", vonName: "Stefan" });
    await meldeEinfacheErfassungEntscheid({ userId: "u1", vorher: "an", nachher: "aus", vonName: "Stefan" });
    expect(gesendet.map((g) => g.subject)).toEqual([
      "Zeiterfassung: einfache Erfassung bewilligt",
      "Zeiterfassung: einfache Erfassung abgelehnt",
      "Zeiterfassung: einfache Erfassung beendet",
    ]);
  });
});
