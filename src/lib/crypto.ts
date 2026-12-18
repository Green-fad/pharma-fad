// ============================================================
// Crypto — hachage PBKDF2 des mots de passe, AES-GCM pour les
// ordonnances (chiffrement au repos), empreintes SHA-256.
// Tout via WebCrypto (API Workers natives), zéro dépendance.
// ============================================================
const enc = new TextEncoder();

export function sha256Hex(data: string): Promise<string> {
  return crypto.subtle
    .digest("SHA-256", enc.encode(data))
    .then((b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""));
}

export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---- mots de passe : PBKDF2-SHA256, 100 000 itérations ----------------------
const PBKDF2_ITERS = 100_000;

function b64(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}
function unb64(s: string): Uint8Array {
  return new Uint8Array(atob(s).split("").map((c) => c.charCodeAt(0)));
}

async function pbkdf2(password: string, salt: Uint8Array, iters = PBKDF2_ITERS): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iters }, key, 256);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(password, salt);
  return `pbkdf2-sha256$${PBKDF2_ITERS}$${btoa(String.fromCharCode(...salt))}$${b64(bits)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, itersStr, saltB64, hashB64] = (stored || "").split("$");
  if (scheme !== "pbkdf2-sha256") return false;
  const bits = await pbkdf2(password, unb64(saltB64), parseInt(itersStr, 10));
  return b64(bits) === hashB64;
}

// ---- ordonnances : AES-256-GCM (clé dérivée du secret PRESCRIPTION_KEY) -----
async function aesKey(secret: string): Promise<CryptoKey> {
  const root = await crypto.subtle.importKey("raw", enc.encode(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode("pharma-fad-prescriptions-v1"), iterations: 50_000 },
    root,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** Chiffre du texte (ordonnance, justificatif) — sortie base64 (iv || ciphertext). */
export async function encryptText(plain: string, secret: string): Promise<string> {
  if (!secret) throw new Error("secret de chiffrement manquant");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(secret);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plain));
  return btoa(String.fromCharCode(...iv)) + ":" + b64(ct);
}

export async function decryptText(payload: string, secret: string): Promise<string> {
  const [ivB64, ctB64] = (payload || "").split(":");
  const key = await aesKey(secret);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(ivB64) },
    key,
    new Uint8Array(atob(ctB64).split("").map((c) => c.charCodeAt(0)))
  );
  return new TextDecoder().decode(pt);
}

export function uuid(): string {
  return crypto.randomUUID();
}
