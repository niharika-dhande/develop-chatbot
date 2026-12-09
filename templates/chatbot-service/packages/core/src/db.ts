import postgres from "postgres";
import { requireEnv } from "./config";

// prepare: false works with transaction poolers (Supabase pooler, PgBouncer).
export const sql = postgres(requireEnv("DATABASE_URL"), { max: 5, prepare: false, idle_timeout: 20 });

/** pgvector literal for a query parameter: `${toVector(v)}::vector`. */
export const toVector = (v: number[]) => `[${v.join(",")}]`;
