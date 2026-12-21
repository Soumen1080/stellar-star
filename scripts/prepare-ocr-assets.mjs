import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const outputDirectory = path.join(root, "public", "ocr");
const corePackage = "node_modules/tesseract.js-core";

const coreAssets = ["", "-simd", "-relaxedsimd"].flatMap((variant) =>
  ["", "-lstm"].flatMap((engine) =>
    [".wasm", ".wasm.js"].map((extension) => {
      const file = `tesseract-core${variant}${engine}${extension}`;
      return [`${corePackage}/${file}`, `core/${file}`];
    }),
  ),
);
const assets = [
  ["node_modules/tesseract.js/dist/worker.min.js", "worker.min.js"],
  ["node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "eng.traineddata.gz"],
  ...coreAssets,
  ["node_modules/tesseract.js/LICENSE.md", "LICENSE-tesseract.txt"],
  [`${corePackage}/LICENSE`, "LICENSE-core.txt"],
  ["node_modules/tesseract.js/dist/worker.min.js.LICENSE.txt", "worker.min.js.LICENSE.txt"],
  ["docs/RECEIPT_OCR_NOTICES.txt", "NOTICE.txt"],
];

async function verifyFiles(directory, files, recovery) {
  for (const file of files) {
    const absolute = path.join(directory, file);
    const info = await stat(absolute).catch((error) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      throw error;
    });
    if (!info?.isFile() || info.size === 0) {
      throw new Error(`Missing or empty OCR asset: ${path.relative(root, absolute)}. Run ${recovery}.`);
    }
  }
}

export async function verifyPreparedOcrAssets(destination = outputDirectory) {
  await verifyFiles(destination, assets.map(([, file]) => file), "npm run ocr:assets");
}

export async function prepareOcrAssets(destination = outputDirectory) {
  await verifyFiles(
    root,
    assets.map(([file]) => file),
    "npm ci --ignore-scripts --include=optional, then npm run ocr:assets",
  );
  await mkdir(path.join(destination, "core"), { recursive: true });
  for (const [source, file] of assets) {
    await copyFile(path.join(root, source), path.join(destination, file));
  }
  await verifyPreparedOcrAssets(destination);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv.includes("--check")) {
      await verifyPreparedOcrAssets();
      console.log("Verified same-origin OCR assets in public/ocr.");
    } else {
      await prepareOcrAssets();
      console.log("Prepared same-origin OCR assets in public/ocr.");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
