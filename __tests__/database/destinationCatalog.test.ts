import { execFileSync } from "node:child_process";
import path from "node:path";

// PGlite loads WASM through dynamic imports outside Jest's CommonJS VM.
test("catalog integrity, public discovery, capacity and archived booking history", () => {
  execFileSync(process.execPath, ["__tests__/database/fixtures/destinationCatalog.mjs"], {
    cwd: path.resolve(__dirname, "../.."),
    encoding: "utf8",
    timeout: 25_000,
  });
}, 30_000);
