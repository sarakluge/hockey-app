// Start Vite on 5178 first. Browser RPC transport runs against an isolated PGlite DB.
import { chromium } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const team = "20000000-0000-0000-0000-000000000001";
const alice = "10000000-0000-0000-0000-000000000001",
  bob = "10000000-0000-0000-0000-000000000002",
  carol = "10000000-0000-0000-0000-000000000003";
const db = new PGlite();
await db.exec(`create role anon;create role authenticated;create schema auth;
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create table public.matches(team_id uuid,id text,primary key(team_id,id));
create table public.profiles(team_id uuid,id uuid,approved boolean,role text,family_id uuid,parent_name text,email text);
create table public.assignments(team_id uuid,match_id text,family_id uuid,role text);
insert into public.matches values('${team}','match');
insert into public.profiles values('${team}','${alice}',true,'PARENT','${alice}','Alice','a'),('${team}','${bob}',true,'PARENT','${bob}','Bob','b'),('${team}','${carol}',true,'PARENT','${alice}','Carol','c');
insert into public.assignments values('${team}','match','${alice}','Båsdörr 1'),('${team}','match','${bob}','Båsdörr 2');`);
for (const migration of [
  "020_shots.sql",
  "021_shot_counters_and_goalies.sql",
  "022_shot_session_identity.sql",
])
  await db.exec(await readFile(`supabase/migrations/${migration}`, "utf8"));
async function rpc(name, body, user = alice) {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
    await tx.exec("set local role authenticated");
    if (name === "shot_command") {
      await tx.query("select public.shot_command($1,$2,$3)", [
        body.t,
        body.m,
        JSON.stringify(body.command),
      ]);
      return null;
    }
    if (name === "shot_snapshot")
      return (
        await tx.query("select public.shot_snapshot($1,$2) value", [body.t, body.m])
      ).rows[0].value;
    if (name === "shot_roster")
      return (await tx.query("select * from public.shot_roster($1,$2)", [body.t, body.m]))
        .rows;
    throw new Error("Unexpected RPC: " + name);
  });
}
const snapshot = () => rpc("shot_snapshot", { t: team, m: "match" });
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ||
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  serviceWorkers: "block",
});
await context.routeWebSocket(/.*/, (socket) => socket.close());
async function mount(page, user, initialGoalies = false) {
  await page.route("**/rest/v1/rpc/**", async (route) => {
    try {
      const value = await rpc(
        new URL(route.request().url()).pathname.split("/").at(-1),
        route.request().postDataJSON(),
        user,
      );
      await route.fulfill({ json: value });
    } catch (error) {
      await route.fulfill({
        status: 400,
        json: { message: error.message, code: "TEST_RPC" },
      });
    }
  });
  await page.goto("http://127.0.0.1:5178/");
  await page.evaluate(
    async ({ user, team }) => {
      await import("/src/lib/shots.ts");
      const React = await import("/node_modules/.vite/deps/react.js");
      const ReactDOM = await import("/node_modules/.vite/deps/react-dom_client.js");
      const { ThemeProvider } = await import("/node_modules/.vite/deps/@mui_material.js");
      const { theme } = await import("/src/theme/theme.ts");
      const { default: ShotCounter } = await import("/src/components/ShotCounter.tsx");
      document.getElementById("root").style.display = "none";
      const host = document.createElement("div");
      document.body.append(host);
      const h = React.createElement ?? React.default.createElement;
      (ReactDOM.createRoot ?? ReactDOM.default.createRoot)(host).render(
        h(
          ThemeProvider,
          { theme },
          h(ShotCounter, {
            app: { team: { id: team }, userId: user, demo: false },
            match: {
              id: "match",
              home_team: "Team Söderort",
              away_team: "Hässelby Kälvesta HC/AIK",
            },
            open: true,
            onClose: () => {},
          }),
        ),
      );
    },
    { user, team },
  );
  assert.equal(await page.getByLabel("Din båsdörr", { exact: true }).count(), 0);
  if (initialGoalies) {
    assert.equal(
      await page.getByRole("group", { name: "Hemma målvakt", exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByRole("group", { name: "Borta målvakt", exact: true }).count(),
      0,
    );
    await page.screenshot({ path: "/tmp/seket-shots-setup.png", animations: "disabled" });
  }
  await page
    .getByRole("table", { name: "Skott per period och totalt", exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("rowheader", { name: "Period 1", exact: true }).count(),
    1,
  );
  assert.equal(
    await page.getByRole("rowheader", { name: "Period 2", exact: true }).count(),
    1,
  );
  assert.equal(
    await page.getByRole("rowheader", { name: "Period 3", exact: true }).count(),
    1,
  );
  assert.equal(
    await page.getByRole("rowheader", { name: "Totalt", exact: true }).count(),
    1,
  );
  await page.getByRole("button", { name: /^(Starta räknaren|Fortsätt räkna)$/ }).click();
  await page.getByRole("button", { name: "+ Skott", exact: true }).first().waitFor();
}
const homeButton = (page) =>
  page.getByRole("button", { name: "+ Skott", exact: true }).first();
const score = (page) => page.getByLabel("Hemma skott", { exact: true });
async function waitFor(check) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for server state");
}
async function switchGoalie(page, label) {
  await page.getByRole("button", { name: "Byt bortamålvakt", exact: true }).click();
  await page
    .getByRole("group", { name: "Borta målvakt", exact: true })
    .getByRole("button", { name: label, exact: true })
    .click();
  await homeButton(page).waitFor();
  await waitFor(
    async () =>
      !!(await snapshot()).goalies.find(
        (g) => g.active && g.label === (label === "Tom målbur" ? "Tom bur" : label),
      ),
  );
}

try {
  const a = await context.newPage(),
    b = await context.newPage(),
    c = await context.newPage();
  await mount(a, alice, true);
  const initial = (await snapshot()).goalies;
  assert.ok(initial.some((g) => g.defending_side === "home" && g.label === "Målvakt 1"));
  assert.ok(initial.some((g) => g.defending_side === "away" && g.label === "Målvakt 1"));
  await mount(b, bob);
  await mount(c, carol);
  assert.equal(await homeButton(c).isDisabled(), true);
  assert.equal((await snapshot()).counters.filter((c) => c.device_id).length, 2);
  await homeButton(a).click();
  await waitFor(async () => (await snapshot()).events.length === 1);
  await a.getByText("Skott", { exact: true }).waitFor();
  await homeButton(b).click();
  await waitFor(async () => (await snapshot()).events.length === 2);
  await context.setOffline(true);
  await homeButton(a).click({ clickCount: 3, delay: 80 });
  await a.waitForFunction(() => document.body.textContent.includes("3 väntar"));
  const queued = await a.evaluate(
    async ({ team, alice }) => {
      const { readShots } = await import("/src/lib/shots.ts");
      return (await readShots(`${team}:match:${alice}`)).pending.length;
    },
    { team, alice },
  );
  assert.equal(queued, 3);
  await context.setOffline(false);
  await waitFor(async () => (await snapshot()).events.length === 5);
  await a.waitForFunction(() => !document.body.textContent.includes("väntar"));
  await switchGoalie(a, "Målvakt 2");
  await homeButton(a).click();
  await waitFor(async () => (await snapshot()).events.length === 6);
  const firstKeeperShot = (await snapshot()).events.at(-1);
  await switchGoalie(a, "Målvakt 1");
  await homeButton(a).click();
  await waitFor(async () => (await snapshot()).events.length === 7);
  assert.notEqual((await snapshot()).events.at(-1).goalie_id, firstKeeperShot.goalie_id);
  assert.equal(
    (await snapshot()).events.find((e) => e.id === firstKeeperShot.id).goalie_id,
    firstKeeperShot.goalie_id,
  );
  const totalBefore = await a.getByLabel("Totala skott", { exact: true }).textContent();
  await a.getByRole("button", { name: "Period 2", exact: true }).click();
  assert.equal(
    await a.getByLabel("Totala skott", { exact: true }).textContent(),
    totalBefore,
  );
  assert.equal(await score(a).textContent(), "0");
  assert.equal(await a.getByText("Skott som laget skjuter", { exact: true }).count(), 1);
  await a.getByRole("button", { name: "Period 1", exact: true }).click();
  await c.getByRole("button", { name: "Ta över räknaren", exact: true }).click();
  await waitFor(
    async () =>
      (await snapshot()).counters.find((s) => s.counter_no === 1).user_id === carol,
  );
  await a.waitForFunction(
    () =>
      Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent === "+ Skott",
      )?.disabled,
  );
  await waitFor(async () => (await score(c).textContent()) === "6");
  await c.screenshot({ path: "/tmp/seket-shots-count.png", animations: "disabled" });
  await c.getByRole("button", { name: "− Ångra", exact: true }).first().click();
  await waitFor(async () => (await snapshot()).events.length === 8);
  await c.getByRole("button", { name: "Inställningar för skotträknaren" }).click();
  await c.getByRole("radio").nth(2).check();
  await c.getByRole("button", { name: "Använd räkneläge", exact: true }).click();
  await homeButton(c).waitFor();
  await waitFor(async () => (await snapshot()).session.mode === "single");
  await c.getByRole("button", { name: "Visa skottstatistik", exact: true }).click();
  const goalieTable = c.getByRole("table", {
    name: "Skott mot Hässelby Kälvesta HC/AIKs målvakter",
    exact: true,
  });
  await goalieTable.waitFor();
  assert.equal(await goalieTable.locator("tfoot td").last().textContent(), "5");
  assert.equal(
    await c.getByRole("button", { name: /fastställ|korrigera period/i }).count(),
    0,
  );
  assert.equal((await snapshot()).results.length, 0);
  await c.screenshot({ path: "/tmp/seket-shots-results.png", animations: "disabled" });
  await mount(c, carol);
  await waitFor(async () => (await score(c).textContent()) === "5");
  // Server-only reset while the page is open: old IndexedDB revisions must not win.
  const beforeReset = (await snapshot()).session.instance_id;
  await db.exec(
    "truncate public.shot_events,public.shot_results,public.shot_result_history,public.shot_goalie_stints,public.shot_counters,public.shot_devices,public.shot_sessions restart identity",
  );
  await c.getByRole("button", { name: "Starta räknaren", exact: true }).waitFor();
  assert.notEqual((await snapshot()).session.instance_id, beforeReset);
  assert.equal((await snapshot()).events.length, 0);
  await c.getByRole("button", { name: "Starta räknaren", exact: true }).click();
  await waitFor(async () => (await score(c).textContent()) === "0");
  assert.equal(
    await c
      .getByRole("button", { name: "Period 1", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await context.setOffline(true);
  await homeButton(c).click({ clickCount: 2, delay: 80 });
  await c.waitForFunction(() => document.body.textContent.includes("2 väntar"));
  await db.exec(
    "truncate public.shot_events,public.shot_results,public.shot_result_history,public.shot_goalie_stints,public.shot_counters,public.shot_devices,public.shot_sessions restart identity",
  );
  await context.setOffline(false);
  await c.getByRole("button", { name: "Starta räknaren", exact: true }).waitFor();
  assert.equal((await snapshot()).events.length, 0);
  const recovered = await c.evaluate(
    async ({ team, carol }) => {
      const { readShots } = await import("/src/lib/shots.ts");
      const value = await readShots(`${team}:match:${carol}`);
      return { pending: value.pending.length, archived: value.archived_pending?.length };
    },
    { team, carol },
  );
  assert.deepEqual(recovered, { pending: 0, archived: 2 });
  const add = (page) =>
    page.evaluate(async () => {
      const { changeShots } = await import("/src/lib/shots.ts");
      await Promise.all(
        Array.from({ length: 15 }, () =>
          changeShots("stress", (v) => ({
            ...v,
            pending: [
              ...v.pending,
              {
                id: crypto.randomUUID(),
                user_id: "test",
                period: 1,
                side: "home",
                undo_id: null,
              },
            ],
          })),
        ),
      );
    });
  await Promise.all([add(a), add(b)]);
  assert.equal(
    await a.evaluate(async () => {
      const { readShots } = await import("/src/lib/shots.ts");
      return (await readShots("stress")).pending.length;
    }),
    30,
  );
  console.log(
    "PASS: actual SQL RPCs, two door counters plus same-family observer, offline/reconnect, keeper changes, shared handover/undo, mode change, OVR, reload and 30 atomic tab writes.",
  );
} finally {
  await browser.close();
  await db.close();
}
