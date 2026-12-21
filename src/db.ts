import { Pool, type PoolClient, type PoolConfig } from "pg";
import type { Config } from "./config.js";

const SCHEMA_INITIALIZATION_LOCK_ID = 741_285_201;

function getDatabaseUrlWithoutSslOverrides(connectionString: string): string {
  const url = new URL(connectionString);
  for (const key of [...url.searchParams.keys()]) {
    if (
      key.toLowerCase().startsWith("ssl") ||
      key.toLowerCase() === "uselibpqcompat"
    ) {
      url.searchParams.delete(key);
    }
  }
  return url.toString();
}

export function createPoolConfig(
  config: Pick<Config, "databaseUrl" | "databaseSsl">,
): PoolConfig {
  return {
    connectionString: getDatabaseUrlWithoutSslOverrides(config.databaseUrl),
    ssl: config.databaseSsl ? { rejectUnauthorized: true } : false,
    application_name: "ministore-owner-support",
    max: 5,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  };
}

export function createPool(
  config: Pick<Config, "databaseUrl" | "databaseSsl">,
): Pool {
  return new Pool(createPoolConfig(config));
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

async function assertRequiredSchema(pool: Pool): Promise<void> {
  await pool.query("SELECT id FROM owner_support.tickets LIMIT 0");
  await pool.query(
    "SELECT telegram_id, username FROM owner_support.telegram_user_profiles LIMIT 0",
  );
  await pool.query(
    "SELECT requester_telegram_id FROM owner_support.blocked_requesters LIMIT 0",
  );
  await pool.query("SELECT id FROM owner_support.ticket_events LIMIT 0");
  await pool.query("SELECT id FROM owner_support.outbox LIMIT 0");
  await pool.query(
    "SELECT ticket_id, inline_keyboard FROM owner_support.staff_notification_messages LIMIT 0",
  );
  await pool.query("SELECT dead_lettered_at FROM owner_support.outbox LIMIT 0");
  await pool.query(
    "SELECT update_id FROM owner_support.telegram_updates LIMIT 0",
  );
  await pool.query(
    "SELECT dead_lettered_at FROM owner_support.telegram_updates LIMIT 0",
  );
  await pool.query(
    "SELECT id FROM owner_support.requester_moderation_events LIMIT 0",
  );
}

async function assertRuntimePermissions(pool: Pool): Promise<void> {
  const permissions = await pool.query<{ ready: boolean }>(`
    SELECT (
      NOT EXISTS (
        SELECT 1
        FROM pg_class AS relation
        JOIN pg_namespace AS object_schema
          ON object_schema.oid = relation.relnamespace
        WHERE object_schema.nspname = 'owner_support'
          AND relation.relkind IN ('r', 'p')
          AND NOT (
            has_table_privilege(current_user, relation.oid, 'SELECT')
            AND has_table_privilege(current_user, relation.oid, 'INSERT')
            AND has_table_privilege(current_user, relation.oid, 'UPDATE')
            AND has_table_privilege(current_user, relation.oid, 'DELETE')
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM pg_class AS sequence
        JOIN pg_namespace AS object_schema
          ON object_schema.oid = sequence.relnamespace
        WHERE object_schema.nspname = 'owner_support'
          AND sequence.relkind = 'S'
          AND NOT has_sequence_privilege(
            current_user,
            sequence.oid,
            'USAGE'
          )
      )
    ) AS ready
  `);
  if (!permissions.rows[0]?.ready) {
    throw new Error(
      "Runtime database role requires SELECT, INSERT, UPDATE, and DELETE on support tables and USAGE on their identity sequences",
    );
  }
}

async function assertSchemaContentsReady(pool: Pool): Promise<void> {
  await assertRequiredSchema(pool);
  await assertRuntimePermissions(pool);
}

export async function assertSchemaReady(pool: Pool): Promise<void> {
  await assertSchemaContentsReady(pool);
}

export async function initializeSchema(
  pool: Pool,
  schema: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [
      SCHEMA_INITIALIZATION_LOCK_ID,
    ]);
    await client.query(schema);
    const result = await client.query<{ version: number | string | null }>(
      "SELECT MAX(version) AS version FROM owner_support.schema_migrations",
    );
    if (Number(result.rows[0]?.version) !== 3) {
      throw new Error("Unsupported PostgreSQL schema version");
    }
    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        "PostgreSQL schema initialization and rollback both failed",
      );
    }
    throw error;
  } finally {
    client.release();
  }
  await assertSchemaContentsReady(pool);
}
