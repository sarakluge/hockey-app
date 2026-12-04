import { chromium } from "@playwright/test";
import { loadEnv } from "vite";
import assert from "node:assert/strict";
const env = loadEnv("development", process.cwd(), "VITE_");
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ||
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:5179/");
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const user = "10000000-0000-0000-0000-000000000001";
  const device = "30000000-0000-0000-0000-000000000001";
  await page.evaluate(
    async ({ url, team, user, device }) => {
      const storageKey = `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          access_token: "offline-fixture-token",
          refresh_token: "offline-fixture-refresh",
          expires_at: Math.floor(Date.now() / 1000) + 86400,
          expires_in: 86400,
          token_type: "bearer",
          user: { id: user, email: "offline@example.invalid", aud: "authenticated" },
        }),
      );
      const database = await new Promise((resolve, reject) => {
        const req = indexedDB.open("seket-shots", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("matches");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const tx = database.transaction("matches", "readwrite");
        tx.objectStore("matches").put(
          {
            device_id: device,
            period: 2,
            pending: [],
            team: { id: team, name: "Lag", home_team: "Hemma" },
            match: { id: "test:1", home_team: "Hemma", away_team: "Borta" },
            snapshot: {
              session: { mode: "both", revision: 1, participants: [user] },
              eligible_counters: [1],
              counters: [
                { counter_no: 1, user_id: user, device_id: device },
                { counter_no: 2, user_id: null, device_id: null },
              ],
              goalies: [],
              devices: [{ device_id: device, ack: null, counter_no: 1 }],
              events: [
                {
                  id: "shot1",
                  counter_no: 1,
                  goalie_id: null,
                  user_id: user,
                  period: 2,
                  side: "home",
                  undo_id: null,
                },
              ],
              results: [],
            },
          },
          `${team}:test:1:${user}`,
        );
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    },
    { url: env.VITE_SUPABASE_URL, team: env.VITE_TEAM_ID, user, device },
  );
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("button", { name: "Hemma – Borta: Räkna skott" }).click();
  await page.getByRole("button", { name: "Fortsätt räkna", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Hemma skott"]')?.textContent === "1",
  );
  assert.equal(await page.getByLabel("Period", { exact: true }).inputValue(), "2");
  await page.getByRole("button", { name: "+ Skott", exact: true }).first().click();
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Hemma skott"]')?.textContent === "2" &&
      document.body.textContent.includes("1 väntar"),
  );
  console.log(
    "PASS: production shell and authenticated saved counter reload offline, retain period/count, and queue another shot.",
  );
} finally {
  await browser.close();
}
