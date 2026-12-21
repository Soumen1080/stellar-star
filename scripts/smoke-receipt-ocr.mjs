import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { prepareOcrAssets, verifyPreparedOcrAssets } from "./prepare-ocr-assets.mjs";

const root = process.cwd();
const contentPolicy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'";

async function recognizeReceipt(destination) {
  const engine = await readFile(path.join(root, "node_modules/tesseract.js/dist/tesseract.min.js"));
  const { chromium } = await import("@playwright/test");
  const served = new Set();
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      response.setHeader("Content-Security-Policy", contentPolicy);
      if (pathname === "/") {
        response.setHeader("Content-Type", "text/html");
        response.end('<!doctype html><html><body><script src="/engine.js"></script></body></html>');
        return;
      }
      if (pathname === "/engine.js") {
        response.setHeader("Content-Type", "application/javascript");
        response.end(engine);
        return;
      }
      if (!/^\/ocr\/(?:core\/)?[\w-]+(?:\.[\w-]+)+$/.test(pathname)) {
        response.writeHead(404).end();
        return;
      }
      const file = await readFile(path.join(destination, pathname.slice("/ocr/".length)));
      const contentType = pathname.endsWith(".js") ? "application/javascript"
        : pathname.endsWith(".wasm") ? "application/wasm"
          : "application/octet-stream";
      response.setHeader("Content-Type", contentType);
      served.add(pathname);
      response.end(file);
    } catch {
      response.writeHead(404).end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  let browser;
  let timer;
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ serviceWorkers: "block" });
    const external = [];
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin);
    const recognition = page.evaluate(async () => {
      // Keep the synthetic receipt in memory.
      const canvas = document.createElement("canvas");
      canvas.width = 900;
      canvas.height = 500;
      const context = canvas.getContext("2d");
      context.fillStyle = "white";
      context.fillRect(0, 0, 900, 500);
      context.fillStyle = "black";
      context.font = "36px monospace";
      ["CAFE EXAMPLE", "2026-10-20", "Coffee 3.50", "Cake 4.00", "TOTAL USD 7.50"]
        .forEach((line, i) => context.fillText(line, 40, 70 + i * 75));

      let worker;
      const work = new Promise((resolve, reject) => {
        window.Tesseract.createWorker("eng", 1, {
          workerPath: `${location.origin}/ocr/worker.min.js`,
          corePath: `${location.origin}/ocr/core`,
          langPath: `${location.origin}/ocr`,
          cacheMethod: "none",
          workerBlobURL: false,
          errorHandler: (error) => reject(new Error(String(error))),
        }).then(async (created) => {
          worker = created;
          resolve((await worker.recognize(canvas)).data.text);
        }).catch(reject);
      });
      try {
        return await work;
      } finally {
        await worker?.terminate();
      }
    });
    const result = await Promise.race([
      recognition,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Receipt OCR timed out. Check the prepared worker, core, and language assets.")), 45_000);
      }),
    ]);
    assert.match(result, /CAFE EXAMPLE/);
    assert.match(result, /2026-10-20/);
    assert.match(result, /TOTAL USD 7\.50/);
    assert.deepEqual(external, []);
    assert.ok(served.has("/ocr/worker.min.js"), "Expected a same-origin worker.");
    assert.ok(served.has("/ocr/eng.traineddata.gz"), "Expected same-origin English language data.");
    assert.ok(
      [...served].some((file) => /^\/ocr\/core\/tesseract-core(?:-simd|-relaxedsimd)?-lstm\.wasm\.js$/.test(file)),
      "Expected a same-origin LSTM runtime.",
    );
    console.log("PASS: Chromium recognized the synthetic merchant, date, and total using same-origin assets.");
  } finally {
    clearTimeout(timer);
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

try {
  await verifyPreparedOcrAssets();
  const fixture = await mkdtemp(path.join(tmpdir(), "stellar-receipt-ocr-"));
  try {
    await prepareOcrAssets(fixture);
    await unlink(path.join(fixture, "eng.traineddata.gz"));
    await assert.rejects(
      verifyPreparedOcrAssets(fixture),
      /Missing or empty OCR asset: .*eng\.traineddata\.gz\. Run npm run ocr:assets\./,
    );
    console.log("PASS: preflight identified missing eng.traineddata.gz before Chromium started.");
    await prepareOcrAssets(fixture);
    await recognizeReceipt(fixture);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
