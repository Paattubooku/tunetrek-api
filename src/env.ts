import { z } from "zod";

const schema = z.object({
  VERCEL_ENV: z.string().optional(),
  VERCEL_REGION: z.string().optional(),
  CORS_ORIGINS: z.string().optional(),
  DEFAULT_CITY: z.string().default("Chennai"),
  DEFAULT_STATE_CODE: z.string().default("TN"),
  DEFAULT_PIN: z.string().default("600001"),
  EGRESS_IP_OVERRIDE: z.string().optional(),
  CACHE_DRIVER: z.enum(["upstash", "runtime", "memory"]).default("upstash"),
  UPSTASH_REDIS_REST_URL: z.string().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
  SUPABASE_URL: z.string().optional(),
  SUPABASE_ANON_KEY: z.string().optional(),
  /** Comma list of Supabase user ids allowed to use /v1/me/stream. Unset = any signed-in user. */
  STREAM_ALLOWED_USER_IDS: z.string().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(120),
});

export type Env = z.infer<typeof schema>;

let parsed: Env | undefined;
/** Parsed lazily so tests can set process.env first. Fails fast when a required value is missing. */
export function env(): Env {
  if (parsed) return parsed;
  const e = schema.parse(process.env);
  if (e.VERCEL_ENV && !e.CORS_ORIGINS) throw new Error("CORS_ORIGINS is required when deployed");
  parsed = e;
  return e;
}
export const _resetEnvForTests = () => {
  parsed = undefined;
};
