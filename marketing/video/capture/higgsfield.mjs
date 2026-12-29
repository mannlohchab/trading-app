// Export real, phone-sized app screens for a Higgsfield website project.
// Run with EXPO_PUBLIC_DEMO_MODE=true expo start --web --port 8481.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const output = process.env.CAPTURE_OUTPUT ?? "out/higgsfield";
mkdirSync(output, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 450, height: 800 },
  deviceScaleFactor: 2.4,
  colorScheme: "dark",
});

for (const [name, route] of [
  ["01-home", "markets"],
  ["02-market", "market"],
  ["02b-bitcoin", "instrument/BTCUSDT?exchange=BINANCE"],
  ["03-insights", "ai"],
  ["04-calendar", "calendar"],
  ["05-profile", "profile"],
]) {
  await page.goto(`http://localhost:8481/${route}`, { timeout: 120000 });
  await page.waitForTimeout(7000);
  await page.screenshot({ path: `${output}/${name}.png` });
  console.log(name, page.url(), (await page.locator("body").innerText()).slice(0, 150).replaceAll("\n", " "));
}

await browser.close();
