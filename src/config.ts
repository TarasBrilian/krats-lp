import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(10, "TELEGRAM_BOT_TOKEN wajib diisi (dari @BotFather)"),
  TELEGRAM_USER_ID: z.coerce.number().int().positive("TELEGRAM_USER_ID wajib diisi (cek @userinfobot)"),
  PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "PRIVATE_KEY harus hex 32-byte diawali 0x (generate: npm run wallet:new)"),
  RPC_URL: z.string().url().default("https://rpc.mainnet.chain.robinhood.com"),
  RPC_FALLBACK_URL: z.string().url().default("https://robinhoodchain.blockscout.com/api/eth-rpc"),
  GMGN_API_KEY: z.string().optional().default(""),
  /** path binary gmgn-cli — isi absolut (hasil `which gmgn-cli`) jika bot jalan via pm2/launchd yang PATH-nya beda */
  GMGN_CLI_PATH: z
    .string()
    .optional()
    .default("")
    .transform((v) => v.trim() || "gmgn-cli"),
  GMGN_CF_COOKIE: z.string().optional().default(""),
  GMGN_USER_AGENT: z.string().optional().default(""),
  DRY_RUN: z
    .string()
    .optional()
    .default("0")
    .transform((v) => v === "1" || v.toLowerCase() === "true"),
  DB_PATH: z.string().default("./krats.db"),
  LOG_LEVEL: z.string().default("info"),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
  console.error(`Konfigurasi .env tidak valid:\n${issues}\n\nSalin .env.example ke .env lalu isi nilainya.`);
  process.exit(1);
}

export const config = parsed.data;
export type Config = typeof config;
