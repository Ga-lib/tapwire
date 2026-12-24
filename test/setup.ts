import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

const test = env as unknown as { DB: D1Database; TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(test.DB, test.TEST_MIGRATIONS);
