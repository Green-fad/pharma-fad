import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(import.meta.dirname + "/migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: import.meta.dirname + "/wrangler.jsonc" },
        miniflare: {
          // Bindings de test uniquement : migrations D1 + moteur IA en mode
          // démo (OCR fourni) — la clé LLM réelle n'est jamais utilisée en test
          bindings: { TEST_MIGRATIONS: migrations, AI_MOCK: "1", PRESCRIPTION_KEY: "test-prescription-key" },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      testTimeout: 30000,
      setupFiles: ["./test/apply-migrations.ts"],
    },
  } as any;
});
