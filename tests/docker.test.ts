import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = process.cwd();

describe("Docker schema packaging", () => {
  it("copies the schema snapshot to the compiled runtime path", async () => {
    const [dockerfile, packageJson, mainSource] = await Promise.all([
      readFile(resolve(projectRoot, "Dockerfile"), "utf8"),
      readFile(resolve(projectRoot, "package.json"), "utf8"),
      readFile(resolve(projectRoot, "src/main.ts"), "utf8"),
    ]);
    const runtimeStage = dockerfile.split("FROM ${NODE_IMAGE} AS runtime")[1];
    const buildScript = (
      JSON.parse(packageJson) as { scripts: { build: string } }
    ).scripts.build;

    expect(buildScript).toContain(
      "cp database/schema.sql dist/database/schema.sql",
    );
    expect(dockerfile).toContain(
      "COPY database/schema.sql ./database/schema.sql",
    );
    expect(runtimeStage).toContain(
      "COPY --from=build --chown=node:node /app/dist/database/schema.sql ./dist/database/schema.sql",
    );
    expect(runtimeStage).toContain('CMD ["node", "dist/src/main.js"]');
    expect(mainSource).toContain('resolve(projectRoot, "database/schema.sql")');
    expect(dockerfile).not.toContain("database/migrations");
  });

  it("initializes the schema before constructing the Telegram bot", async () => {
    const mainSource = await readFile(
      resolve(projectRoot, "src/main.ts"),
      "utf8",
    );
    const loadIndex = mainSource.indexOf("await readFile(");
    const applyIndex = mainSource.indexOf(
      "await initializeSchema(pool, schema)",
    );
    const botIndex = mainSource.indexOf("createSupportBot(config, tickets)");

    expect(loadIndex).toBeGreaterThan(-1);
    expect(applyIndex).toBeGreaterThan(loadIndex);
    expect(botIndex).toBeGreaterThan(applyIndex);
  });
});
