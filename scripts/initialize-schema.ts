import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseConfig } from "../src/config.js";
import { createPool, initializeSchema } from "../src/db.js";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const pool = createPool(loadDatabaseConfig());

try {
  const schema = await readFile(
    resolve(projectRoot, "database/schema.sql"),
    "utf8",
  );
  await initializeSchema(pool, schema);
  console.info("Support database schema is ready.");
} finally {
  await pool.end();
}
