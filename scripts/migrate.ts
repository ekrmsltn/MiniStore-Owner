import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMigrationDatabaseConfig } from "../src/config.js";
import { createPool } from "../src/db.js";
import { applyMigrations, readMigrations } from "../src/migrations.js";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const pool = createPool(loadMigrationDatabaseConfig());

try {
  const migrations = await readMigrations(
    resolve(projectRoot, "database/migrations"),
  );
  await applyMigrations(pool, migrations);
  console.info("Support schema migrations completed.", {
    appliedThrough: migrations.at(-1)?.version,
  });
} finally {
  await pool.end();
}
