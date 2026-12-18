// Tests unitaires du moteur IA — normalisation, scoring, garde-fous
import { describe, expect, it } from "vitest";
import { normalizeName, scoreMatch, sanitizeAnalyzed } from "../src/lib/ai";

describe("normalisation", () => {
  it("minuscule sans accent ni ponctuation", () => {
    expect(normalizeName("Paracétamol 500 mg, comprimé")).toBe("paracetamol 500 mg comprime");
  });
  it("vide sûr", () => {
    expect(normalizeName("")).toBe("");
  });
});

describe("scoreMatch — correspondance catalogue déterministe", () => {
  it("égalité exacte → 1", () => {
    expect(scoreMatch("Paracetamol 500 mg", "Paracétamol 500 mg", "paracétamol", "500 mg")).toBe(1);
  });
  it("égalité par DCI → 1", () => {
    expect(scoreMatch("paracetamol", "Doliprane 1000", "paracetamol", "1000 mg")).toBe(1);
  });
  it("sous-chaîne → 0.85", () => {
    expect(scoreMatch("amox", "Amoxicilline 500 mg gélule", "amoxicilline", "500 mg")).toBe(0.85);
  });
  it("tous les tokens → 0.75", () => {
    expect(scoreMatch("sirop paracetamol enfant", "Paracétamol sirop enfant 120ml", "paracétamol", "120 ml")).toBe(0.75);
  });
  it("aucun rapport → 0", () => {
    expect(scoreMatch("ibuprofene", "Loperamide 2 mg", "lopéramide", "2 mg")).toBe(0);
  });
});

describe("sanitizeAnalyzed — garde-fous anti-invention", () => {
  it("borne la quantité (999 max, 1 min)", () => {
    const out = sanitizeAnalyzed([{ rawText: "Paracetamol", qty: 5000 }, { rawText: "Ibuprofene", qty: -3 }]);
    expect(out[0].qty).toBe(999);
    expect(out[1].qty).toBe(1);
  });
  it("confiance inconnue → low (ne jamais affirmer)", () => {
    const out = sanitizeAnalyzed([{ rawText: "X", confidence: "certifié" }]);
    expect(out[0].confidence).toBe("low");
    expect(out[0].needsClarification).toBe(true);
  });
  it("ignorer les entrées sans texte, limiter à 20 lignes", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ rawText: "Med " + i }));
    const out = sanitizeAnalyzed(many);
    expect(out.length).toBe(20);
    expect(sanitizeAnalyzed([{ noText: true }]).length).toBe(0);
  });
  it("accepte les variantes snake_case du lecteur", () => {
    const out = sanitizeAnalyzed([{ raw_text: "Amox 500", normalized_name: "amox 500", dosage: "500 mg", qty: 2, confidence: "high" }]);
    expect(out[0].normalizedName).toBe("amox 500");
    expect(out[0].confidence).toBe("high");
    expect(out[0].needsClarification).toBe(false);
  });
});
