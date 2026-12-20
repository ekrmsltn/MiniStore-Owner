import { resolve } from "node:path";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { applyMigrations, readMigrations } from "../src/migrations.js";

describe("schema migrations", () => {
  it("loads migrations in consecutive version order", async () => {
    const migrations = await readMigrations(
      resolve(process.cwd(), "database/migrations"),
    );

    expect(migrations.map(({ version }) => version)).toEqual([1, 2, 3, 4]);
    expect(migrations.map(({ name }) => name)).toEqual([
      "001_initial_schema.sql",
      "002_durable_updates_and_moderation.sql",
      "003_remove_ai.sql",
      "004_expire_queued_content.sql",
    ]);
    expect(migrations[2]?.sql).toContain(
      "DROP TABLE IF EXISTS owner_support.ai_drafts",
    );
    expect(migrations[2]?.sql).toContain(
      "DROP TABLE IF EXISTS owner_support.ai_jobs",
    );
    expect(migrations[3]?.sql).toContain("dead_lettered_at");
    expect(migrations[3]?.sql).toContain("ALTER COLUMN body DROP NOT NULL");
    expect(
      migrations.every(({ checksum }) => /^[a-f\d]{64}$/.test(checksum)),
    ).toBe(true);
  });

  it("applies each migration transactionally and skips verified versions", async () => {
    const migrations = await readMigrations(
      resolve(process.cwd(), "database/migrations"),
    );
    const applied: Array<{ version: number; name: string; checksum: string }> =
      [];
    const statements: string[] = [];
    const query = vi.fn(async (statement: string, values?: unknown[]) => {
      statements.push(statement);
      if (statement.includes("SELECT version, name, checksum")) {
        return { rows: [...applied] };
      }
      if (statement.includes("INSERT INTO owner_support.schema_migrations")) {
        applied.push({
          version: values?.[0] as number,
          name: values?.[1] as string,
          checksum: values?.[2] as string,
        });
      }
      return { rows: [], rowCount: 1 };
    });
    const client = { query, release: vi.fn() };
    const pool = {
      connect: vi.fn().mockResolvedValue(client),
    } as unknown as Pool;

    await applyMigrations(pool, migrations);
    const firstRunStatements = [...statements];
    await applyMigrations(pool, migrations);

    expect(applied).toHaveLength(4);
    expect(firstRunStatements.filter((sql) => sql === "BEGIN")).toHaveLength(4);
    expect(firstRunStatements.filter((sql) => sql === "COMMIT")).toHaveLength(
      4,
    );
    expect(statements.filter((sql) => sql === "BEGIN")).toHaveLength(4);
    expect(client.release).toHaveBeenCalledTimes(2);
  });
});
