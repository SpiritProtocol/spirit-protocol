import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16).default("dev-only-insecure-secret-change-me"),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_AUTH_MODE: z.enum(["strict", "dev"]).default("dev"),
  ADMIN_DEFAULT_USERNAME: z.string().default("admin"),
  ADMIN_DEFAULT_PASSWORD: z.string().default("admin123"),
  HARDWARE_VERIFICATION_MODE: z.enum(["mock", "real"]).default("mock"),
  BLOCKCHAIN_MODE: z.enum(["mock", "real"]).default("mock"),
  PAYMENT_MODE: z.enum(["mock", "real"]).default("mock"),
  STORAGE_MODE: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default("./uploads"),
  CORS_ORIGIN: z.string().default("*"),

  // ---- TON (release v1.2.0, testnet only). Secrets live in Railway, never in the repo. ----
  TON_NETWORK: z.literal("testnet").default("testnet"),
  TON_API_ENDPOINT: z.string().url().default("https://testnet.toncenter.com/api/v2/jsonRPC"),
  TON_API_KEY: z.string().optional(),
  SPIRIT_REGISTRY_ADDRESS: z.string().optional(),
  TON_SERVICE_WALLET_MNEMONIC: z.string().optional(),
  TON_WALLET_VERSION: z.enum(["v4", "v5"]).default("v5"),
  /** Receives Spirit's commission from sale contracts; defaults to the service wallet. */
  SPIRIT_FEE_WALLET_ADDRESS: z.string().optional(),
  /** Public base URL of this API, used for TEP-64 metadata links, e.g. https://api.example.com */
  PUBLIC_API_URL: z.string().url().default("http://localhost:4000"),
  /** Mini App URL: the TON Connect manifest points to it, and ton_proof must be signed for its host. */
  WEB_APP_URL: z.string().url().default("http://localhost:5173"),
  /** Extra hosts accepted in ton_proof, comma-separated (e.g. a preview domain). */
  TON_PROOF_EXTRA_DOMAINS: z.string().default(""),
  /** Background chain worker: mint queue, confirmation and owner sync. Off in tests. */
  CHAIN_WORKER_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  CHAIN_WORKER_INTERVAL_MS: z.coerce.number().int().positive().default(10_000),
  OWNER_SYNC_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  /** A sent mint that is not confirmed within this time becomes FAILED. */
  MINT_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),
});

export const env = envSchema.parse(process.env);
export type Env = typeof env;
