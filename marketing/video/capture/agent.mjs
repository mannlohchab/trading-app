// Records the AI agent (the Expo app, phone-sized) and the terminal backtester.
// Needs the capture server, the web app and `expo start --web --port 8481`.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { open } from "./lib.mjs";

const OUT = "public/agent";
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const takes = {};
const MOBILE = "http://localhost:8481";
const PROMPT = "Backtest a 9/21 EMA cross on BTCUSDT, 1h, last 90 days.";

function recorder(page, name) {
  const frames = (takes[name] = []);
  return async (extra = {}) => {
    const file = `${name}-${String(frames.length).padStart(3, "0")}.png`;
    await page.screenshot({ path: `${OUT}/${file}` });
    frames.push({ file, pointer: [0, 0], ...extra });
  };
}

/* ---------- the agent, in the app ---------- */
{
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 400, height: 820 }, deviceScaleFactor: 3, colorScheme: "dark" });
  await page.goto(`${MOBILE}/login`, { timeout: 180000 });
  await page.getByText("I already have an account").click();
  await page.getByLabel("Email").fill("demo@tradinggurukul.test");
  await page.getByLabel("Password").fill("capture-pass-1234");
  await page.getByLabel("Password").press("Enter");
  await page.waitForTimeout(6000);
  await page.goto(`${MOBILE}/ai`);
  await page.waitForTimeout(5000);
  // The browser's focus ring is not part of the app on a phone.
  await page.addStyleTag({ content: "textarea:focus, input:focus { outline: none !important; }" });

  const box = page.locator("textarea").last();
  const type = recorder(page, "typing");
  await type();
  for (let i = 3; i < PROMPT.length + 3; i += 3) {
    await box.fill(PROMPT.slice(0, i));
    await type();
  }

  const run = recorder(page, "running");
  await page.getByRole("button", { name: "Send message" }).click();
  const started = Date.now();
  do {
    await page.waitForTimeout(160);
    await run();
  } while (Date.now() - started < 60000 && (Date.now() - started < 1500 || (await page.getByRole("button", { name: "Stop response" }).count())));
  await page.waitForTimeout(2500);

  // Back to the top of the answer, then scroll down through the cards.
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, -5000);
  await page.waitForTimeout(1200);
  const scroll = recorder(page, "scroll");
  await scroll();
  for (let i = 0; i < 44; i++) {
    await page.mouse.wheel(0, 18);
    await page.waitForTimeout(90);
    await scroll();
  }
  console.log((await page.evaluate(() => document.body.innerText)).slice(0, 900));
  await browser.close();
}

/* ---------- the backtester, in the terminal ---------- */
{
  const s = await open({ scale: 2.4 });
  const page = s.page;
  const hide = page.locator('[title="Hide favorite drawing tools toolbar"]');
  if (await hide.count()) await hide.first().click();
  const tall = () => page.evaluate(() => document.documentElement.style.setProperty("--bottomh", "430px"));
  const shot = recorder(page, "tester");
  await page.getByText("Strategy builder", { exact: true }).last().click();
  await page.waitForTimeout(2000);
  await tall();
  await page.locator("#bottom button", { hasText: "Strategy builder" }).nth(1).click();
  await page.getByText("Load example", { exact: true }).last().click();
  await page.waitForTimeout(3500); // let the toast leave
  await page.mouse.move(1590, 890);
  await shot(); // the rules
  await page.locator("#bottom button", { hasText: "Backtest" }).first().click();
  await page.waitForTimeout(6000);
  await page.mouse.move(1590, 890);
  await shot(); // the results
  await page.getByText("Plot trades on chart").click();
  await page.waitForTimeout(3500);
  await page.mouse.move(1590, 890);
  await shot(); // trades on the chart
  await page.getByText("List of Trades").click();
  await page.waitForTimeout(1500);
  await page.mouse.move(1590, 890);
  await shot();
  await s.browser.close();
}

writeFileSync("src/generated/agent.json", JSON.stringify({ takes }, null, 1));
console.log(Object.entries(takes).map(([k, v]) => `${k}:${v.length}`).join(" "));
