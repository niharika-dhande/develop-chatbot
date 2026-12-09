// Applies db/migrations/*.sql in order, once each (tracked in chatbot_migrations).
import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
await sql`create table if not exists chatbot_migrations (name text primary key, applied_at timestamptz not null default now())`;
const applied = new Set((await sql`select name from chatbot_migrations`).map((r) => r.name));
const files = (await readdir(new URL("../db/migrations/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();

for (const file of files) {
  if (applied.has(file)) continue;
  const text = await readFile(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
  await sql.begin(async (tx) => {
    await tx.unsafe(text);
    await tx`insert into chatbot_migrations (name) values (${file})`;
  });
  console.log(`applied ${file}`);
}
await sql.end();
