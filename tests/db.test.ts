import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { assertSchemaReady, createPoolConfig } from "../src/db.js";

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
      expect.stringContaining("has_table_privilege"),
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("has_database_privilege"),
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("support_schema.nspowner = runtime.oid"),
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

    await expect(assertSchemaReady(pool)).rejects.toThrow(
      /must be non-privileged/,
    );
    expect(query).toHaveBeenCalledOnce();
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
