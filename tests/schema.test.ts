import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("database schema snapshot", () => {
  it("initializes only owner_support objects idempotently", async () => {
    const schema = await readFile(
      resolve(process.cwd(), "database/schema.sql"),
      "utf8",
    );

    expect(schema).toContain("CREATE SCHEMA IF NOT EXISTS owner_support");
    expect(schema).toContain(
      "CREATE TABLE IF NOT EXISTS owner_support.telegram_user_profiles",
    );
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS owner_support\./);
    expect(schema).toMatch(/CREATE INDEX IF NOT EXISTS/);
    expect(schema).toContain(
      "ADD COLUMN IF NOT EXISTS telegram_message_id bigint",
    );
    expect(schema).toContain(
      "ADD COLUMN IF NOT EXISTS reply_to_message_id bigint",
    );
    expect(schema).toContain(
      "CREATE TABLE IF NOT EXISTS owner_support.staff_notification_messages",
    );
    expect(schema).toContain("ADD COLUMN IF NOT EXISTS inline_keyboard jsonb");
    expect(schema).toContain("VALUES (3)");
    expect(schema).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(schema).not.toMatch(/^\s*(BEGIN|COMMIT);?\s*$/im);

    expect(schema).not.toMatch(
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+(?!owner_support\.)/i,
    );
    expect(schema).not.toMatch(
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+\w+\s+ON\s+(?!owner_support\.)/i,
    );
  });
});
