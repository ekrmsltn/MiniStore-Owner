import { Pool, type PoolClient } from "pg";
import type { Config } from "./config.js";

export function createPool(config: Config): Pool {
  return new Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl ? { rejectUnauthorized: true } : false,
    application_name: "ministore-owner-support",
    max: 5,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });
}

export async function inTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function assertSchemaReady(pool: Pool): Promise<void> {
  await pool.query("SELECT id FROM owner_support.tickets LIMIT 0");
  await pool.query(
    "SELECT requester_telegram_id FROM owner_support.blocked_requesters LIMIT 0",
  );
  await pool.query("SELECT id FROM owner_support.ticket_events LIMIT 0");
  await pool.query("SELECT id FROM owner_support.ai_jobs LIMIT 0");
  await pool.query("SELECT ticket_id FROM owner_support.ai_drafts LIMIT 0");
  await pool.query("SELECT id FROM owner_support.outbox LIMIT 0");
  await pool.query(
    "SELECT update_id FROM owner_support.telegram_updates LIMIT 0",
  );
  await pool.query(
    "SELECT id FROM owner_support.requester_moderation_events LIMIT 0",
  );
}
