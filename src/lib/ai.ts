// ============================================================
// Moteur d'intelligence — analyse d'ordonnances et correspondances
//
// GARDE-FOUS (exigence mission §3) :
//  - l'IA ne lit QUE du texte : elle ne produit jamais de prix,
//    de disponibilité, de posologie ni de diagnostic ;
//  - les prix et stocks proviennent EXCLUSIVEMENT des lignes
//    pharmacy_stock des pharmacies vérifiées (données réelles) ;
//  - une lecture incertaine est marquée confidence=low → le client
//    est invité à clarifier, le pharmacien garde la vérification ;
//  - la réponse du LLM est validée par schéma avant usage : tout
//    champ hors bornes est ignoré, rien n'est inventé.
// ============================================================
import type { Env, DBRow } from "../types";

export interface AnalyzedItem {
  rawText: string;
  normalizedName: string;
  dosage: string;
  qty: number;
  confidence: "high" | "medium" | "low";
  needsClarification: boolean;
}

export interface CatalogCandidate {
  productId: string; name: string; dci: string; dosage: string; form: string;
  category: string; pharmacyId: string; pharmacyName: string;
  priceFcfa: number; qty: number; score: number;
}

// ---- normalisation ---------------------------------------------------------
export function normalizeName(s: string): string {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // accents
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(s: string): string[] {
  return normalizeName(s).split(" ").filter((t) => t.length >= 3);
}

/** Score de correspondance catalogue ∈ [0,1] — déterministe et testable. */
export function scoreMatch(query: string, productName: string, productDci: string, productDosage: string): number {
  const q = normalizeName(query);
  const n = normalizeName(productName);
  const dci = normalizeName(productDci || "");
  if (!q) return 0;
  if (q === n || (dci && q === dci)) return 1;
  if (q.length >= 4 && (n.includes(q) || (dci && dci.includes(q)))) return 0.85;
  const qt = tokens(query);
  const nt = new Set([...tokens(productName), ...tokens(productDci || ""), ...tokens(productDosage || "")]);
  const hit = qt.filter((t) => nt.has(t)).length;
  if (qt.length && hit === qt.length) return 0.75;
  if (hit > 0) return Math.min(0.6, 0.35 + hit * 0.1);
  return 0;
}

/** Valide et borne la sortie du lecteur d'ordonnance (IA ou démo). */
export function sanitizeAnalyzed(raw: any): AnalyzedItem[] {
  if (!Array.isArray(raw)) return [];
  const out: AnalyzedItem[] = [];
  for (const it of raw.slice(0, 20)) {
    const rawText = String(it?.rawText ?? it?.raw_text ?? "").slice(0, 240).trim();
    if (!rawText) continue;
    const qtyRaw = parseInt(String(it?.qty ?? "1"), 10);
    const qty = Number.isFinite(qtyRaw) ? Math.max(1, Math.min(999, qtyRaw)) : 1;
    const confRaw = String(it?.confidence ?? "low").toLowerCase();
    const confidence: AnalyzedItem["confidence"] = confRaw === "high" || confRaw === "medium" ? confRaw : "low";
    out.push({
      rawText,
      normalizedName: normalizeName(it?.normalizedName ?? it?.normalized_name ?? rawText).slice(0, 160),
      dosage: String(it?.dosage ?? "").slice(0, 60),
      qty,
      confidence,
      needsClarification: confidence === "low",
    });
  }
  return out;
}

// ---- lecture d'ordonnance (adaptateur LLM) ---------------------------------
export interface AnalysisResult {
  engine: "zai-vision" | "assisted-mock" | "manual-entry";
  items: AnalyzedItem[];
  note: string;
}

const SYSTEM_PROMPT = `Tu es un lecteur d'ordonnances pour la plateforme Pharma Fad (Mali).
Ta seule mission : transcrire les LIGNES DE MEDICAMENTS visibles sur l'image.
Réponds STRICTEMENT en JSON, sans aucun autre texte :
{"items":[{"rawText":"<ligne telle qu'écrite>","normalizedName":"<nom normalisé>","dosage":"<dosage si lisible>","qty":<entier>,"confidence":"high|medium|low"}]}
Règles impératives :
- Si un mot est illisible, mets confidence "low" — n'invente JAMAIS un nom de médicament.
- N'écris AUCUN prix, AUCUNE disponibilité, AUCUNE posologie, AUCUN diagnostic.
- qty = quantité demandée par l'ordonnance (1 si non précisée).`;

/** Analyse l'image d'une ordonnance. Sans clé LLM configurée, le mode
 *  assisté prend le relais : saisie manuelle encadrée côté application. */
export async function analyzePrescription(env: Env, imageDataUrl: string): Promise<AnalysisResult> {
  // mode démo/test : le JSON d'OCR est fourni par l'appelant (AI_MOCK=1 uniquement)
  if (env.AI_MOCK === "1") {
    const m = /__DEMO_OCR__:(.+)$/.exec(imageDataUrl || "");
    let parsed: any = {};
    try { parsed = JSON.parse(atob(m![1])); } catch { /* OCR de démo illisible : le client passe en saisie assistée */ }
    const items = m ? sanitizeAnalyzed(parsed.items) : [];
    return { engine: "assisted-mock", items, note: "Analyse simulée (mode démo) — pipeline complet exécuté." };
  }
  const key = env.ZAI_API_KEY;
  if (!key) {
    return {
      engine: "manual-entry",
      items: [],
      note: "Moteur de lecture non configuré sur cet environnement : la saisie assistée encadrée reste disponible, la commande est complète sans IA.",
    };
  }
  const base = env.ZAI_API_BASE || "https://api.openai.com/v1";
  const model = env.ZAI_MODEL || "gpt-4o-mini";
  try {
    const res = await fetch(base + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: "Lis les lignes de médicaments de cette ordonnance." },
              { type: "image_url", image_url: { url: imageDataUrl } },
            ],
          },
        ],
        max_tokens: 1200,
        temperature: 0,
      }),
    });
    if (!res.ok) throw new Error("lecteur indisponible (" + res.status + ")");
    const data: any = await res.json();
    const content: string = data?.choices?.[0]?.message?.content ?? "";
    const jsonStr = /\{[\s\S]*\}/.exec(content)?.[0] || "";
    const parsed = JSON.parse(jsonStr);
    const items = sanitizeAnalyzed(parsed.items);
    const low = items.filter((i) => i.needsClarification).length;
    return {
      engine: "zai-vision",
      items,
      note: items.length
        ? low
          ? low + " ligne(s) incertaine(s) : confirmation demandée avant commande."
          : "Lecture terminée : " + items.length + " ligne(s) reconnue(s)."
        : "Aucune ligne reconnue : utilisez la saisie assistée.",
    };
  } catch {
    return {
      engine: "manual-entry",
      items: [],
      note: "Le lecteur d'ordonnance est momentanément indisponible : la saisie assistée encadrée reste disponible.",
    };
  }
}

// ---- correspondances catalogue réelles -------------------------------------
export interface MatchLine {
  itemId?: string;
  rawText: string; normalizedName: string; dosage: string; qty: number;
  confidence: "high" | "medium" | "low"; needsClarification: boolean;
  candidates: CatalogCandidate[]; // triés par score décroissant, prix RÉELS du stock
}

export interface PharmacyCart {
  pharmacyId: string; pharmacyName: string; district: string;
  coverage: number; lines: { productId: string; name: string; priceFcfa: number; qty: number }[];
  itemsTotalFcfa: number; missing: string[];
}

/** Recherche les correspondances d'une liste de lignes dans les stocks RÉELS
 *  des pharmacies vérifiées, et prépare un panier par pharmacie. */
export async function matchCatalog(env: Env, lines: MatchLine[], city = "Bamako") {
  const stocked = (
    await env.DB.prepare(
      `SELECT p.id AS productId, p.name, p.dci, p.dosage, p.form, p.category,
              s.pharmacy_id AS pharmacyId, ph.name AS pharmacyName, ph.district,
              s.qty, s.price_fcfa AS priceFcfa
       FROM pharmacy_stock s
       JOIN products p ON p.id = s.product_id
       JOIN pharmacies ph ON ph.id = s.pharmacy_id
       WHERE ph.status = 'verified' AND s.qty > 0 AND ph.city = ?1`
    )
      .bind(city)
      .all<DBRow>()
  ).results;

  const out: MatchLine[] = lines.map((line) => {
    const candidates: CatalogCandidate[] = stocked
      .map((r) => ({
        productId: r.productId, name: r.name, dci: r.dci || "", dosage: r.dosage || "", form: r.form || "",
        category: r.category, pharmacyId: r.pharmacyId, pharmacyName: r.pharmacyName,
        priceFcfa: r.priceFcfa, qty: r.qty,
        score: scoreMatch(line.normalizedName || line.rawText, r.name, r.dci, r.dosage),
      }))
      .filter((c) => c.score >= 0.5)
      .sort((a, b) => b.score - a.score || a.priceFcfa - b.priceFcfa)
      .slice(0, 6);
    return { ...line, candidates };
  });

  // panier recommandé par pharmacie : couverture = lignes matchées au meilleur score
  const byPharmacy = new Map<string, PharmacyCart>();
  for (const line of out) {
    const best = line.candidates[0];
    if (!best) continue;
    let cart = byPharmacy.get(best.pharmacyId);
    if (!cart) {
      const src: any = stocked.find((r: any) => r.pharmacyId === best.pharmacyId);
      cart = {
        pharmacyId: best.pharmacyId, pharmacyName: best.pharmacyName, district: src?.district || "",
        coverage: 0, lines: [], itemsTotalFcfa: 0, missing: [],
      };
      byPharmacy.set(best.pharmacyId, cart);
    }
    cart.lines.push({ productId: best.productId, name: best.name, priceFcfa: best.priceFcfa, qty: line.qty });
    cart.itemsTotalFcfa += best.priceFcfa * line.qty;
    cart.coverage++;
  }
  const carts = [...byPharmacy.values()].sort((a, b) => b.coverage - a.coverage || a.itemsTotalFcfa - b.itemsTotalFcfa);
  for (const line of out) if (!line.candidates.length) line.needsClarification = true;
  if (carts[0]) {
    // lignes non couvertes par le panier recommandé : sans candidat du tout,
    // ou uniquement disponibles dans d'autres pharmacies
    const inCart = new Set(carts[0].lines.map((l) => l.productId));
    const missing = out
      .filter((l) => !l.candidates.length || !inCart.has(l.candidates[0].productId))
      .map((l) => l.rawText);
    carts[0].missing = [...new Set(missing)];
  }
  return { lines: out, carts };
}
