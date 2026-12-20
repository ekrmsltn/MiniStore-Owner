import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  assertDatabaseRoleSafe,
  assertSchemaReady,
  createPoolConfig,
  initializeSchema,
} from "../src/db.js";

describe("runtime database checks", () => {
  it("accepts a restricted role and confirms the required schema columns", async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("AS unsafe")) {
        return { rows: [{ unsafe: false }] };
      }
      if (statement.includes("AS ready")) {
        return { rows: [{ ready: true }] };
      }
      return { rows: [] };
    });
    const connect = vi.fn();
    const pool = { query, connect } as unknown as Pool;

    await expect(assertSchemaReady(pool)).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("runtime.rolsuper"),
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("has_sequence_privilege"),
    );
    expect(query).toHaveBeenCalledWith(
      "SELECT dead_lettered_at FROM owner_support.outbox LIMIT 0",
    );
    expect(query).toHaveBeenCalledWith(
      "SELECT dead_lettered_at FROM owner_support.telegram_updates LIMIT 0",
    );
    expect(connect).not.toHaveBeenCalled();
  });

  it("refuses an overprivileged runtime role before serving tickets", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ unsafe: true }] });
    const pool = { query } as unknown as Pool;

    await expect(assertDatabaseRoleSafe(pool)).rejects.toThrow(
      /must be non-privileged/,
    );
    expect(query).toHaveBeenCalledOnce();
  });

  it("allows support-schema ownership while preventing access to other schemas", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ unsafe: false }] });
    const pool = { query } as unknown as Pool;

    await expect(assertDatabaseRoleSafe(pool)).resolves.toBeUndefined();
    const statement = query.mock.calls[0]?.[0] as string;
    expect(statement).not.toContain("relation.relowner = runtime.oid");
    expect(statement).not.toContain(
      "has_database_privilege(runtime.oid, current_database(), 'CREATE')",
    );
    expect(statement).toContain("other_schema.nspname NOT IN");
  });

  it("refuses to start when the runtime role lacks support-table grants", async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("AS unsafe")) {
        return { rows: [{ unsafe: false }] };
      }
      if (statement.includes("AS ready")) {
        return { rows: [{ ready: false }] };
      }
      return { rows: [] };
    });
    const pool = { query } as unknown as Pool;

    await expect(assertSchemaReady(pool)).rejects.toThrow(
      /requires SELECT, INSERT, UPDATE, and DELETE/,
    );
  });

  it("does not allow DATABASE_URL SSL parameters to weaken TLS verification", () => {
    const config = createPoolConfig({
      databaseUrl:
        "postgresql://runtime:secret@localhost:5432/support?sslmode=disable&sslrootcert=%2Ftmp%2Funtrusted.crt&uselibpqcompat=true&application_name=local-test",
      databaseSsl: true,
    });

    expect(config.ssl).toEqual({ rejectUnauthorized: true });
    expect(config.connectionString).not.toMatch(
      /ssl(?:mode|rootcert)|uselibpqcompat/i,
    );
    expect(
      new URL(config.connectionString ?? "").searchParams.get(
        "application_name",
      ),
    ).toBe("local-test");
  });

  it("initializes the schema transactionally before startup continues", async () => {
    const statements: string[] = [];
    const query = vi.fn(async (statement: string) => {
      statements.push(statement);
      if (statement.includes("AS unsafe")) {
        return { rows: [{ unsafe: false }] };
      }
      if (statement.includes("AS ready")) {
        return { rows: [{ ready: true }] };
      }
      return { rows: [] };
    });
    const clientQuery = vi.fn(async (statement: string) => {
      statements.push(statement);
      if (statement.includes("MAX(version)")) {
        return { rows: [{ version: 1 }] };
      }
      return { rows: [] };
    });
    const client = { query: clientQuery, release: vi.fn() };
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(client),
    } as unknown as Pool;

    const schema = "CREATE SCHEMA IF NOT EXISTS owner_support";
    await initializeSchema(pool, schema);

    expect(statements.indexOf("BEGIN")).toBeLessThan(
      statements.indexOf("SELECT pg_advisory_xact_lock($1)"),
    );
    expect(statements.indexOf("SELECT pg_advisory_xact_lock($1)")).toBeLessThan(
      statements.indexOf(schema),
    );
    expect(statements.indexOf(schema)).toBeLessThan(
      statements.findIndex((statement) => statement.includes("MAX(version)")),
    );
    expect(
      statements.findIndex((statement) => statement.includes("MAX(version)")),
    ).toBeLessThan(statements.indexOf("COMMIT"));
    expect(statements.indexOf("COMMIT")).toBeLessThan(
      statements.indexOf("SELECT id FROM owner_support.tickets LIMIT 0"),
    );
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("rejects an unsupported schema version and rolls back", async () => {
    const statements: string[] = [];
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("AS unsafe")) {
        return { rows: [{ unsafe: false }] };
      }
      return { rows: [] };
    });
    const clientQuery = vi.fn(async (statement: string) => {
      statements.push(statement);
      if (statement.includes("MAX(version)")) {
        return { rows: [{ version: 2 }] };
      }
      return { rows: [] };
    });
    const client = { query: clientQuery, release: vi.fn() };
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(client),
    } as unknown as Pool;

    await expect(
      initializeSchema(pool, "CREATE SCHEMA IF NOT EXISTS owner_support"),
    ).rejects.toThrow(/Unsupported PostgreSQL schema version/);

    expect(statements).toContain("ROLLBACK");
    expect(statements).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("rolls back schema SQL failures without starting the bot", async () => {
    const statements: string[] = [];
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("AS unsafe")) {
        return { rows: [{ unsafe: false }] };
      }
      return { rows: [] };
    });
    const schema = "CREATE TABLE owner_support.tickets (id bigint)";
    const clientQuery = vi.fn(async (statement: string) => {
      statements.push(statement);
      if (statement === schema) throw new Error("schema initialization failed");
      return { rows: [] };
    });
    const client = { query: clientQuery, release: vi.fn() };
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(client),
    } as unknown as Pool;

    await expect(initializeSchema(pool, schema)).rejects.toThrow(
      /schema initialization failed/,
    );

    expect(statements).toContain("ROLLBACK");
    expect(statements).not.toContain("COMMIT");
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("lets DATABASE_SSL control TLS when URL parameters request it", () => {
    const config = createPoolConfig({
      databaseUrl:
        "postgresql://runtime:secret@localhost:5432/support?sslmode=require",
      databaseSsl: false,
    });

    expect(config.ssl).toBe(false);
    expect(config.connectionString).not.toMatch(/sslmode/i);
  });
});
