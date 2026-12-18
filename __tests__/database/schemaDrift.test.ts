import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "../..");
const setupPath = path.join(root, "supabase-setup.sql");

describe("fresh and upgraded databases", () => {
  it("regenerates the checked-in installer twice with identical bytes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-setup-"));
    try {
      const output = path.join(dir, "setup.sql");
      const generate = () => execFileSync(process.execPath, ["scripts/generate-setup.mjs", output], { cwd: root });
      generate();
      const first = fs.readFileSync(output);
      const modified = fs.statSync(output).mtimeMs;
      generate();
      expect(fs.readFileSync(output).equals(first)).toBe(true);
      expect(fs.statSync(output).mtimeMs).toBe(modified);
      expect(first.equals(fs.readFileSync(setupPath))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("converges on the same schema, access rules, retention cleanup and reconciliation claims", () => {
    execFileSync(process.execPath, ["__tests__/database/fixtures/schemaDrift.mjs"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 5 * 1024 * 1024,
      timeout: 55_000,
    });
  }, 60_000);
});
