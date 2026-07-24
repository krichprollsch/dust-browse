#!/usr/bin/env npx tsx

/**
 * Browser comparison benchmark: Chrome vs Lightpanda
 *
 * Run with: npx tsx benchmarks/compare.ts
 *
 * Prerequisites:
 * - Chrome installed
 * - Lightpanda installed and available in PATH
 */

import { type ChildProcess, execSync, spawn } from "node:child_process";
import puppeteer, { type Browser } from "puppeteer-core";

const LIGHTPANDA_PORT = 9222;
const ITERATIONS = 100;
const TEST_URL = "https://example.org";

interface BenchmarkResult {
  browser: string;
  metric: string;
  avg: number;
  min: number;
  max: number;
}

async function measure<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  const result = await fn();
  return [result, performance.now() - start];
}

function getChromePath(): string {
  const paths = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ];
  for (const p of paths) {
    try {
      execSync(`test -f "${p}"`, { stdio: "ignore" });
      return p;
    } catch {}
  }
  throw new Error("Chrome not found");
}

/**
 * Spawn Lightpanda and wait until it actually accepts a CDP connection.
 *
 * The returned duration is therefore comparable to puppeteer.launch() for
 * Chrome: both measure "time until the browser is usable", not "time until
 * spawn() returned".
 */
async function startLightpanda(): Promise<[ChildProcess, Browser]> {
  const proc = spawn(
    "lightpanda",
    ["serve", "--host", "127.0.0.1", "--port", String(LIGHTPANDA_PORT)],
    { stdio: "ignore" },
  );

  const deadline = Date.now() + 10_000;
  for (;;) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(
        `Lightpanda exited during startup (code=${String(proc.exitCode)}). Is port ${LIGHTPANDA_PORT} already in use?`,
      );
    }
    try {
      const browser = await puppeteer.connect({
        browserWSEndpoint: `ws://127.0.0.1:${LIGHTPANDA_PORT}`,
      });
      return [proc, browser];
    } catch (e) {
      if (Date.now() > deadline) {
        throw new Error(`Lightpanda never became ready: ${String(e)}`);
      }
      await new Promise((r) => setTimeout(r, 1));
    }
  }
}

/** Kill Lightpanda and wait for the port to be released. */
async function stopLightpanda(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise<void>((r) => proc.once("exit", () => r()));
  proc.kill();
  await exited;
}

async function benchmarkChrome(): Promise<BenchmarkResult[]> {
  const results: BenchmarkResult[] = [];
  const startupTimes: number[] = [];
  const navigationTimes: number[] = [];

  for (let i = 0; i < ITERATIONS; i++) {
    const [browser, startupTime] = await measure(() =>
      puppeteer.launch({
        executablePath: getChromePath(),
        headless: true,
        args: ["--no-sandbox", "--disable-gpu"],
      }),
    );
    startupTimes.push(startupTime);

    const page = await browser.newPage();
    const [, navTime] = await measure(() =>
      page.goto(TEST_URL, { waitUntil: "domcontentloaded" }),
    );
    navigationTimes.push(navTime);

    await browser.close();
  }

  results.push({
    browser: "Chrome",
    metric: "Startup",
    avg: avg(startupTimes),
    min: Math.min(...startupTimes),
    max: Math.max(...startupTimes),
  });
  results.push({
    browser: "Chrome",
    metric: "Navigation",
    avg: avg(navigationTimes),
    min: Math.min(...navigationTimes),
    max: Math.max(...navigationTimes),
  });

  return results;
}

async function benchmarkLightpanda(): Promise<BenchmarkResult[]> {
  const results: BenchmarkResult[] = [];
  const startupTimes: number[] = [];
  const navigationTimes: number[] = [];

  for (let i = 0; i < ITERATIONS; i++) {
    const [[proc, browser], startupTime] = await measure(() =>
      startLightpanda(),
    );
    startupTimes.push(startupTime);

    const page = await browser.newPage();
    const [, navTime] = await measure(() =>
      page.goto(TEST_URL, { waitUntil: "domcontentloaded" }),
    );
    navigationTimes.push(navTime);

    await browser.disconnect();
    await stopLightpanda(proc);
  }

  results.push({
    browser: "Lightpanda",
    metric: "Startup",
    avg: avg(startupTimes),
    min: Math.min(...startupTimes),
    max: Math.max(...startupTimes),
  });
  results.push({
    browser: "Lightpanda",
    metric: "Navigation",
    avg: avg(navigationTimes),
    min: Math.min(...navigationTimes),
    max: Math.max(...navigationTimes),
  });

  return results;
}

function avg(nums: number[]): number {
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function formatTable(results: BenchmarkResult[]): void {
  console.log("\n=== Browser Comparison Results ===\n");
  console.log(
    "| Browser    | Metric     | Avg (ms)  | Min (ms)  | Max (ms)  |",
  );
  console.log(
    "|------------|------------|-----------|-----------|-----------|",
  );
  for (const r of results) {
    console.log(
      `| ${r.browser.padEnd(10)} | ${r.metric.padEnd(10)} | ${r.avg.toFixed(1).padStart(9)} | ${r.min.toFixed(1).padStart(9)} | ${r.max.toFixed(1).padStart(9)} |`,
    );
  }

  // Calculate speedup
  const chromeStartup = results.find(
    (r) => r.browser === "Chrome" && r.metric === "Startup",
  );
  const lpStartup = results.find(
    (r) => r.browser === "Lightpanda" && r.metric === "Startup",
  );
  if (chromeStartup && lpStartup) {
    const speedup = chromeStartup.avg / lpStartup.avg;
    console.log(`\nStartup speedup: ${speedup.toFixed(1)}x`);
  }
}

async function main() {
  console.log(`Running ${ITERATIONS} iterations per browser...\n`);

  console.log("Benchmarking Chrome...");
  const chromeResults = await benchmarkChrome();

  console.log("Benchmarking Lightpanda...");
  const lpResults = await benchmarkLightpanda();

  formatTable([...chromeResults, ...lpResults]);
}

main().catch(console.error);
