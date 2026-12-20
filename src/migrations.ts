import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type { Pool } from "pg";

export interface Migration {
  version: number;
  name: string;
  checksum: string;
  sql: string;
}

interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
}

const MIGRATION_LOCK_ID = 741_285_201;

export async function readMigrations(directory: string): Promise<Migration[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const filenames = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort();
  const migrations: Migration[] = [];

  for (const [index, filename] of filenames.entries()) {
    const match = filename.match(/^(\d{3})_([a-z0-9_-]+)\.sql$/);
    if (!match?.[1]) {
      throw new Error(`Invalid migration filename: ${filename}`);
    }
    const version = Number(match[1]);
    if (version !== index + 1) {
      throw new Error(`Migration versions must be consecutive from 001`);
    }
    const sql = await readFile(`${directory}/${filename}`, "utf8");
    migrations.push({
      version,
      name: filename,
      checksum: createHash("sha256").update(sql).digest("hex"),
      sql,
    });
  }

  if (migrations.length === 0) {
    throw new Error("No database migrations were found");
  }
  return migrations;
}

export async function applyMigrations(
  pool: Pool,
  migrations: Migration[],
): Promise<void> {
  for (const [index, migration] of migrations.entries()) {
    if (migration.version !== index + 1) {
      throw new Error("Migration versions must be consecutive from 001");
    }
  }
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);
    await client.query("CREATE SCHEMA IF NOT EXISTS owner_support");
    await client.query(`
      CREATE TABLE IF NOT EXISTS owner_support.schema_migrations (
        version integer PRIMARY KEY,
        name text NOT NULL,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const result = await client.query<AppliedMigration>(
      `SELECT version, name, checksum
       FROM owner_support.schema_migrations
       ORDER BY version`,
    );
    const applied = new Map(
      result.rows.map((migration) => [migration.version, migration]),
    );
    const knownVersions = new Set(
      migrations.map((migration) => migration.version),
    );

    for (const previous of applied.values()) {
      const current = migrations.find(
        (migration) => migration.version === previous.version,
      );
      if (
        !knownVersions.has(previous.version) ||
        current?.name !== previous.name ||
        current.checksum !== previous.checksum
      ) {
        throw new Error(
          `Applied migration ${previous.version} does not match local migration files`,
        );
      }
    }

    for (const migration of migrations) {
      if (applied.has(migration.version)) continue;
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query(
          `INSERT INTO owner_support.schema_migrations
             (version, name, checksum)
           VALUES ($1, $2, $3)`,
          [migration.version, migration.name, migration.checksum],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID])
      .catch(() => undefined);
    client.release();
  }
}
