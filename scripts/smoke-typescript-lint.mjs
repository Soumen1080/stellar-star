import assert from "node:assert/strict";
import path from "node:path";
import { loadESLint } from "eslint";

const ESLint = await loadESLint({ useFlatConfig: true });
const eslint = new ESLint();
const requireRule = "@typescript-eslint/no-require-imports";

for (const [file, severity] of [
  ["components/analytics/ConsentBanner.tsx", 2],
  ["app/api/account/delete/route.ts", 2],
  ["__tests__/stellar/assets.test.ts", 0],
]) {
  const config = await eslint.calculateConfigForFile(file);
  const { parser } = config.languageOptions;
  const actualSeverity = config.rules[requireRule]?.[0] ?? 0;
  assert.equal(parser.meta.name, "typescript-eslint/parser", file);
  assert.ok(config.plugins["@next/next"], file);
  assert.equal(actualSeverity, severity, file);
  console.log(`${file} uses ${parser.meta.name}@${parser.meta.version}, ${requireRule} severity ${actualSeverity}`);
}

const filePath = "lib/__lint_smoke__.ts";
const [valid] = await eslint.lintText(
  'import { basename } from "node:path";\nexport const fileName: string = basename("x/y");',
  { filePath },
);
assert.deepEqual(valid.messages, [], "An ESM import should pass.");

const [invalid] = await eslint.lintText(
  '// CommonJS import fixture\nexport const basename = require("node:path").basename;',
  { filePath },
);
assert.equal(path.relative(process.cwd(), invalid.filePath).split(path.sep).join("/"), filePath);
assert.deepEqual(
  invalid.messages.map(({ ruleId, severity, line }) => ({ ruleId, severity, line })),
  [{ ruleId: requireRule, severity: 2, line: 2 }],
);
console.log(`${filePath}:2 reports ${requireRule}`);
