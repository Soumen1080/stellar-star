import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const expectedNode = readFileSync(new URL("../.nvmrc", import.meta.url), "utf8").trim();
const expectedNpm = manifest.packageManager.split("@")[1];
const actualNode = process.versions.node;
const actualNpm = process.env.npm_config_user_agent?.match(/^npm\/([^ ]+)/)?.[1];

if (actualNode !== expectedNode) {
  console.error(
    `Node.js ${actualNode} is active. Expected ${expectedNode} from .nvmrc (project range: ${manifest.engines.node}).\n` +
    `Switch with nvm use on Unix or nvm use ${expectedNode} with nvm-windows. See Quick Start in README.md.`,
  );
  process.exitCode = 1;
}
if (actualNpm !== expectedNpm) {
  console.error(
    `npm ${actualNpm ?? "version unavailable"} (expected ${expectedNpm} from package.json).\n` +
    `Select the pinned Node.js version, then run npm install --global ${manifest.packageManager} and npm run check:runtime.`,
  );
  process.exitCode = 1;
}
if (!process.exitCode) console.log(`Node.js ${actualNode} and npm ${actualNpm} match CI.`);
