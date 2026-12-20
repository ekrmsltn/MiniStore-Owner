import { Pool, type PoolClient, type PoolConfig } from "pg";
import type { Config } from "./config.js";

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

export async function assertRuntimeRoleSafe(pool: Pool): Promise<void> {
  const role = await pool.query<{ unsafe: boolean }>(`
    SELECT (
      runtime.rolsuper
      OR runtime.rolcreaterole
      OR runtime.rolcreatedb
      OR runtime.rolbypassrls
      OR has_database_privilege(runtime.oid, current_database(), 'CREATE')
      OR EXISTS (
        SELECT 1
        FROM pg_namespace AS support_schema
        WHERE support_schema.nspname = 'owner_support'
          AND (
            support_schema.nspowner = runtime.oid
            OR has_schema_privilege(runtime.oid, support_schema.oid, 'CREATE')
            OR pg_has_role(runtime.oid, support_schema.nspowner, 'MEMBER')
          )
      )
      OR EXISTS (
        SELECT 1
        FROM pg_class AS relation
        JOIN pg_namespace AS object_schema
          ON object_schema.oid = relation.relnamespace
        WHERE object_schema.nspname = 'owner_support'
          AND relation.relowner = runtime.oid
      )
      OR EXISTS (
        SELECT 1
        FROM pg_proc AS routine
        JOIN pg_namespace AS object_schema
          ON object_schema.oid = routine.pronamespace
        WHERE object_schema.nspname = 'owner_support'
          AND routine.proowner = runtime.oid
      )
      OR EXISTS (
        SELECT 1
        FROM pg_type AS data_type
        JOIN pg_namespace AS object_schema
          ON object_schema.oid = data_type.typnamespace
        WHERE object_schema.nspname = 'owner_support'
          AND data_type.typowner = runtime.oid
      )
      OR EXISTS (
        SELECT 1
        FROM pg_namespace AS other_schema
        WHERE other_schema.nspname NOT IN
          ('owner_support', 'pg_catalog', 'information_schema')
          AND has_schema_privilege(runtime.rolname, other_schema.oid, 'CREATE')
      )
      OR EXISTS (
        SELECT 1
        FROM pg_class AS relation
        JOIN pg_namespace AS object_schema
          ON object_schema.oid = relation.relnamespace
        WHERE object_schema.nspname NOT IN
          ('owner_support', 'pg_catalog', 'information_schema')
          AND (
            (relation.relkind IN ('r', 'p', 'v', 'm', 'f') AND (
              has_table_privilege(runtime.rolname, relation.oid, 'SELECT')
              OR has_table_privilege(runtime.rolname, relation.oid, 'INSERT')
              OR has_table_privilege(runtime.rolname, relation.oid, 'UPDATE')
              OR has_table_privilege(runtime.rolname, relation.oid, 'DELETE')
              OR has_table_privilege(runtime.rolname, relation.oid, 'TRUNCATE')
              OR has_table_privilege(runtime.rolname, relation.oid, 'REFERENCES')
              OR has_table_privilege(runtime.rolname, relation.oid, 'TRIGGER')
            ))
            OR (relation.relkind = 'S' AND (
              has_sequence_privilege(runtime.rolname, relation.oid, 'USAGE')
              OR has_sequence_privilege(runtime.rolname, relation.oid, 'SELECT')
              OR has_sequence_privilege(runtime.rolname, relation.oid, 'UPDATE')
            ))
          )
      )
    ) AS unsafe
    FROM pg_roles AS runtime
    WHERE runtime.rolname = current_user
  `);
  if (role.rows[0]?.unsafe) {
    throw new Error(
      "Runtime database role must be non-privileged, must not own or create database objects, and must not access unrelated application schemas",
    );
  }
}

async function assertRequiredSchema(pool: Pool): Promise<void> {
  await pool.query("SELECT id FROM owner_support.tickets LIMIT 0");
  await pool.query(
    "SELECT requester_telegram_id FROM owner_support.blocked_requesters LIMIT 0",
  );
  await pool.query("SELECT id FROM owner_support.ticket_events LIMIT 0");
  await pool.query("SELECT id FROM owner_support.outbox LIMIT 0");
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

export async function assertSchemaReady(pool: Pool): Promise<void> {
  await assertRuntimeRoleSafe(pool);
  await assertRequiredSchema(pool);
  await assertRuntimePermissions(pool);
}
