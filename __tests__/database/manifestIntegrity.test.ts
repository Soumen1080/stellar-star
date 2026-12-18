import { execFileSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(__dirname, "../..");

describe("migration manifest integrity", () => {
  it.each([
    ["missing", "a manifest entry with a missing SQL file"],
    ["unlisted", "a SQL file without an entry"],
    ["duplicate", "two files sharing an immutable ID"],
    ["gap", "a gap in the ordered sequence"],
    ["total", "a declared total that disagrees with the file set"],
    ["checksum", "a full checksum that disagrees with the SQL"],
  ])("rejects %s before querying the database (%s)", (scenario) => verify(scenario));

  it("resumes in manifest order without reapplying either shared-prefix migration", () => verify("resume"));
  it("rejects edits to applied history even if the local manifest is updated to match", () => verify("tamper"));
  it("adopts a verified legacy release without replaying its recorded SQL", () => verify("adopt"));
});

function verify(scenario: string) {
  execFileSync(process.execPath, ["__tests__/database/fixtures/manifestIntegrity.mjs", scenario], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000,
  });
}
