import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  counterSuggestion,
  matchShotTotals,
  goalieShotRows,
  reconcileShotSnapshot,
  emptyShots,
  automaticShotCounter,
  currentGoalie,
  initialGoalieResults,
  type ShotSnapshot,
} from "../src/lib/shots";

test("door counters survive handover; goalie changes preserve shot direction, identity, periods and audit", async () => {
  const db = new PGlite();
  const t = "20000000-0000-0000-0000-000000000001",
    a = "10000000-0000-0000-0000-000000000001",
    b = "10000000-0000-0000-0000-000000000002",
    a2 = "10000000-0000-0000-0000-000000000003",
    d2 = "40000000-0000-0000-0000-000000000003";
  let actor = a,
    device = a;
  const login = async (u: string, d = u) => {
    actor = u;
    device = d;
    await db.exec(`reset role;set request.jwt.claim.sub='${u}';set role authenticated;`);
  };
  const command = async (payload: Record<string, unknown>) =>
    db.query("select public.shot_command($1,$2,$3)", [
      t,
      "match",
      JSON.stringify({ device_id: device, period: 1, ...payload }),
    ]);
  const snapshot = async () =>
    (
      await db.query<{ s: ShotSnapshot }>("select public.shot_snapshot($1,$2) s", [
        t,
        "match",
      ])
    ).rows[0].s;
  async function barrier(
    kind: string,
    participants: [string, string][] = [
      [a, a],
      [b, b],
    ],
    period = 1,
  ) {
    const initiator = [actor, device];
    await command({ kind: "seal", action: kind, period });
    const token = (await snapshot()).session.seal_token;
    for (const [u, d] of participants) {
      await login(u, d);
      await command({ kind: "ack", token });
    }
    await login(initiator[0], initiator[1]);
    return (await snapshot()).session.revision;
  }
  try {
    await db.exec(`create role anon;create role authenticated;create schema auth;
  create function auth.uid() returns uuid language sql as $$select current_setting('request.jwt.claim.sub')::uuid$$;
  create table public.matches(team_id uuid,id text,primary key(team_id,id));
  create table public.profiles(team_id uuid,id uuid,approved boolean,role text,family_id uuid,parent_name text,email text);
  create table public.assignments(team_id uuid,match_id text,family_id uuid,role text);
  insert into public.matches values('${t}','match');
  insert into public.profiles values('${t}','${a}',true,'PARENT','${a}','Alice','a'),('${t}','${a2}',true,'PARENT','${a}','Alice2','a2'),('${t}','${b}',true,'PARENT','${b}','Bob','b');
  insert into public.assignments values('${t}','match','${a}','Båsdörr 1'),('${t}','match','${b}','Båsdörr 2');`);
    for (const file of ["020_shots.sql", "021_shot_counters_and_goalies.sql"])
      await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
    await login(a);
    await command({ kind: "init" });
    await command({ kind: "claim", counter_no: 1 });
    await login(b);
    await command({ kind: "init" });
    await command({ kind: "claim", counter_no: 2 });
    await login(a2, d2);
    await command({ kind: "init" });
    assert.deepEqual((await snapshot()).eligible_counters, [1]);
    await assert.rejects(command({ kind: "claim", counter_no: 2 }));
    await assert.rejects(command({ kind: "claim", counter_no: 1 }));
    const shot = {
      kind: "event",
      id: "30000000-0000-0000-0000-000000000001",
      counter_no: 1,
      side: "home",
      goalie_id: null,
    };
    await assert.rejects(command(shot)); // A second parent is read-only until explicit handover.
    await login(a);
    await command(shot);
    await command(shot);
    await login(b);
    await command({ ...shot, id: "30000000-0000-0000-0000-000000000002", counter_no: 2 });
    let view = await snapshot();
    assert.equal(view.events.length, 2);
    assert.equal(counterSuggestion(view.events, [1, 2], 1, "home", "both"), 1);
    assert.equal(view.devices?.filter((d) => d.counter_no).length, 2); // Observer did not add a counter or barrier participant.
    let revision = await barrier("goalie");
    await command({ kind: "goalie", side: "away", label: "#30", revision });
    let keeper = (await snapshot()).goalies!.find((g) => g.active)!;
    await login(a);
    await command({
      ...shot,
      id: "30000000-0000-0000-0000-000000000003",
      goalie_id: keeper.id,
    });
    revision = await barrier("goalie");
    await command({ kind: "goalie", side: "away", label: "#35", revision });
    let newKeeper = (await snapshot()).goalies!.find((g) => g.active)!;
    await assert.rejects(
      command({
        ...shot,
        id: "30000000-0000-0000-0000-000000000004",
        goalie_id: keeper.id,
      }),
    );
    await command({
      ...shot,
      id: "30000000-0000-0000-0000-000000000004",
      goalie_id: newKeeper.id,
    });
    await command({
      ...shot,
      id: "30000000-0000-0000-0000-000000000005",
      goalie_id: newKeeper.id,
      period: 2,
    }); // Same team and keeper across periods; no side switching.
    await login(a2, d2);
    revision = await barrier("claim");
    await command({ kind: "claim", counter_no: 1, revision });
    view = await snapshot();
    assert.equal(view.counters?.find((c) => c.counter_no === 1)?.user_id, a2);
    assert.equal(
      view.events.filter((e) => e.counter_no === 1 && e.period === 1 && !e.undo_id)
        .length,
      3,
    );
    await login(a);
    await assert.rejects(
      command({
        ...shot,
        id: "30000000-0000-0000-0000-000000000006",
        goalie_id: newKeeper.id,
      }),
    );
    await login(a2, d2);
    await command({
      ...shot,
      id: "30000000-0000-0000-0000-000000000006",
      goalie_id: keeper.id,
      undo_id: "30000000-0000-0000-0000-000000000003",
    }); // Handover can undo the same door's earlier shot.
    view = await snapshot();
    assert.equal(
      view.events.find((e) => e.id === "30000000-0000-0000-0000-000000000004")?.goalie_id,
      newKeeper.id,
    );
    const distribution = initialGoalieResults(view, view.events, 1);
    assert.equal(
      distribution.reduce((sum, r) => sum + r.shots, 0),
      2,
    );
    revision = await barrier("confirm", [
      [a2, d2],
      [b, b],
    ]);
    await assert.rejects(
      command({ kind: "confirm", home: 2, away: 0, goalie_results: [], revision }),
    );
    await command({
      kind: "confirm",
      home: 2,
      away: 0,
      goalie_results: distribution,
      revision,
    });
    view = await snapshot();
    assert.equal(view.results[0].home, 2);
    assert.ok(
      view.results[0].goalie_results!.every(
        (r) => r.defending_side === "away" || r.shots === 0,
      ),
    );
    revision = await barrier(
      "goalie",
      [
        [a2, d2],
        [b, b],
      ],
      2,
    );
    await command({ kind: "goalie", period: 2, side: "away", label: "#40", revision });
    view = await snapshot();
    assert.equal(currentGoalie(view, "away", 1)?.id, newKeeper.id);
    assert.equal(currentGoalie(view, "away", 2)?.label, "#40");
    const period2Keeper = currentGoalie(view, "away", 2)!;
    await assert.rejects(
      command({
        ...shot,
        id: "30000000-0000-0000-0000-000000000008",
        goalie_id: period2Keeper.id,
      }),
    );
    await command({
      ...shot,
      id: "30000000-0000-0000-0000-000000000008",
      goalie_id: newKeeper.id,
    });
    await command({
      ...shot,
      id: "30000000-0000-0000-0000-000000000009",
      goalie_id: period2Keeper.id,
      period: 2,
    });
    await db.exec("reset role");
    assert.equal(
      (
        await db.query<{ n: number }>(
          "select count(*)::int n from public.shot_result_history",
        )
      ).rows[0].n,
      1,
    );
    await db.exec(
      "grant all on public.shot_counters,public.shot_goalie_stints,public.shot_result_history to authenticated",
    );
    await login(a2, d2);
    assert.equal(
      (await db.query(`update public.shot_counters set user_id='${a2}' returning *`)).rows
        .length,
      0,
    );
    assert.equal(
      (await db.query("select * from public.shot_result_history")).rows.length,
      0,
    );
  } finally {
    await db.close();
  }
});

test("counter selection follows staffing automatically, including shared families and admins", () => {
  const snapshot: ShotSnapshot = {
    session: { mode: "both", home_user: null, away_user: null, revision: 0 },
    events: [],
    results: [],
    eligible_counters: [1, 2],
    counters: [
      { counter_no: 1, user_id: "first", device_id: "first-phone" },
      { counter_no: 2, user_id: null, device_id: null },
    ],
  };
  assert.equal(automaticShotCounter(snapshot, "second-parent", "second-phone", [1]), 1);
  assert.equal(automaticShotCounter(snapshot, "door-two", "phone-two", [2]), 2);
  assert.equal(automaticShotCounter(snapshot, "first", "first-phone", []), 1);
  assert.equal(automaticShotCounter(snapshot, "admin", "admin-phone", []), 2);
  assert.equal(automaticShotCounter(snapshot, "both", "phone", [2, 1]), 2);
});

test("shared family phones take separate free doors and retain them on return", () => {
  const snapshot: ShotSnapshot = {
    session: { mode: "both", home_user: null, away_user: null, revision: 0 },
    events: [],
    results: [],
    eligible_counters: [1, 2],
    counters: [
      { counter_no: 1, user_id: null, device_id: null },
      { counter_no: 2, user_id: null, device_id: null },
    ],
  };
  assert.equal(automaticShotCounter(snapshot, "parent", "phone-a", [1, 2]), 1);
  snapshot.counters![0] = { counter_no: 1, user_id: "parent", device_id: "phone-a" };
  assert.equal(automaticShotCounter(snapshot, "parent", "phone-b", [1, 2]), 2);
  assert.equal(automaticShotCounter(snapshot, "other-parent", "phone-b", [1, 2]), 2);
  snapshot.counters![1] = { counter_no: 2, user_id: "parent", device_id: "phone-b" };
  assert.equal(automaticShotCounter(snapshot, "parent", "phone-a", [1, 2]), 1);
  assert.equal(automaticShotCounter(snapshot, "parent", "phone-b", [1, 2]), 2);
  assert.equal(automaticShotCounter(snapshot, "parent", "phone-b", [1]), 1);
});

test("0–0 counters are excluded per period, while a genuine zero for one team remains in the mean", () => {
  const shot = (id: string, counter: number, side: string, period = 1) => ({
    id,
    user_id: "test",
    counter_no: counter,
    side,
    period,
    undo_id: null,
  });
  const events = [shot("a", 1, "home"), shot("b", 1, "home"), shot("c", 1, "away")];
  assert.equal(counterSuggestion(events, [1, 2], 1, "home", "both"), 2);
  assert.equal(counterSuggestion(events, [1, 2], 1, "away", "both"), 1);
  events.push(shot("d", 2, "away"));
  assert.equal(counterSuggestion(events, [1, 2], 1, "home", "both"), 1); // Counter 2's home zero is genuine.
  assert.equal(counterSuggestion(events, [1, 2], 1, "away", "both"), 1);
  events.push(shot("p2", 1, "home", 2));
  assert.equal(counterSuggestion(events, [1, 2], 2, "home", "both"), 1); // Counter 2 hasn't counted this period.
  const undone = [...events, { ...shot("undo", 2, "away"), undo_id: "d" }];
  assert.equal(counterSuggestion(undone, [1, 2], 1, "home", "both"), 2);
  assert.equal(counterSuggestion([], [1, 2], 1, "home", "both"), 0);
});

test("returning goalkeeper 1 is one OVR row, with keeper 2 and empty net separate", () => {
  const goalies = [
    { id: "one-a", label: "Målvakt 1", active: false, empty_net: false },
    { id: "two", label: "Målvakt 2", active: false, empty_net: false },
    { id: "one-b", label: "Målvakt 1", active: false, empty_net: false },
    { id: "empty", label: "Tom bur", active: true, empty_net: true },
  ].map((g) => ({ ...g, period: 1, defending_side: "away" }));
  const events = goalies.map((g, i) => ({
    id: `shot-${i}`,
    user_id: "test",
    counter_no: 1,
    period: 1,
    side: "home",
    undo_id: null,
    goalie_id: g.id,
  }));
  const snapshot: ShotSnapshot = {
    session: { mode: "both", home_user: null, away_user: null, revision: 1 },
    events,
    results: [],
    counters: [
      { counter_no: 1, device_id: "a", user_id: "test" },
      { counter_no: 2, device_id: "b", user_id: "other" },
    ],
    goalies,
  };
  const result = initialGoalieResults(snapshot, events, 1).filter(
    (r) => r.defending_side === "away",
  );
  assert.equal(result.length, 3);
  assert.equal(result.find((r) => r.goalie_id === "one-a")?.shots, 2);
  assert.equal(result.find((r) => r.goalie_id === "two")?.shots, 1);
  assert.equal(result.find((r) => r.goalie_id === "empty")?.shots, 1);
});

test("single-counter mode uses the chosen counter and split mode uses one counter per team", () => {
  const events = [
    { id: "a", user_id: "a", counter_no: 1, side: "home", period: 1, undo_id: null },
    { id: "b", user_id: "a", counter_no: 1, side: "away", period: 1, undo_id: null },
    { id: "c", user_id: "b", counter_no: 2, side: "home", period: 1, undo_id: null },
    { id: "d", user_id: "b", counter_no: 2, side: "home", period: 1, undo_id: null },
  ];
  assert.equal(counterSuggestion(events, [1, 2], 1, "home", "single", undefined, 1), 1);
  assert.equal(counterSuggestion(events, [1, 2], 1, "home", "single", undefined, 2), 2);
  assert.equal(counterSuggestion(events, [1, 2], 1, "home", "split"), 1);
  assert.equal(counterSuggestion(events, [1, 2], 1, "away", "split"), 0);
});

test("match totals always follow live counts per period, including when old confirmations exist", () => {
  const local = emptyShots();
  local.snapshot.events = [
    { id: "a", user_id: "a", counter_no: 1, period: 1, side: "home", undo_id: null },
    { id: "b", user_id: "a", counter_no: 1, period: 1, side: "home", undo_id: null },
    ...["c", "d", "e"].map((id) => ({
      id,
      user_id: "b",
      counter_no: 2,
      period: 2,
      side: "home",
      undo_id: null,
    })),
  ];
  assert.deepEqual(matchShotTotals(local), { home: 5, away: 0 });
  local.period = 3;
  assert.deepEqual(matchShotTotals(local), { home: 5, away: 0 });
  local.snapshot.results = [{ period: 1, home: 7, away: 3 }];
  assert.deepEqual(matchShotTotals(local), { home: 5, away: 0 });
  local.pending = [
    { id: "undo", user_id: "a", counter_no: 1, period: 1, side: "home", undo_id: "a" },
  ];
  assert.deepEqual(matchShotTotals(local), { home: 4, away: 0 });
});

test("server reset replaces old local counts and quarantines queued shots instead of replaying them", () => {
  const local = emptyShots();
  local.started = true;
  local.period = 2;
  local.snapshot.session = {
    ...local.snapshot.session,
    instance_id: "old",
    revision: 100,
  };
  local.snapshot.events = [
    { id: "saved", user_id: "a", counter_no: 1, period: 2, side: "home", undo_id: null },
  ];
  local.pending = [
    { id: "queued", user_id: "a", counter_no: 1, period: 2, side: "home", undo_id: null },
  ];
  const incoming = emptyShots().snapshot;
  incoming.session.instance_id = "new";
  incoming.session.revision = 200;
  const reset = reconcileShotSnapshot(local, incoming);
  assert.equal(reset.started, false);
  assert.equal(reset.period, 1);
  assert.equal(reset.snapshot.events.length, 0);
  assert.equal(reset.pending.length, 0);
  assert.deepEqual(
    reset.archived_pending?.map((e) => e.id),
    ["queued"],
  );
  assert.equal(reset.reset_version, 1);
  assert.equal(reconcileShotSnapshot(reset, local.snapshot), reset); // A delayed old-generation response stays ignored.
  assert.equal(reconcileShotSnapshot(reset, incoming).reset_version, 1);
});

test("same-session stale snapshots stay ignored, while a pre-022 truncated server is recognized", () => {
  const local = emptyShots();
  local.snapshot.session.revision = 50;
  local.snapshot.session.instance_id = "same";
  const stale = emptyShots().snapshot;
  stale.session.instance_id = "same";
  stale.session.revision = 3;
  assert.equal(reconcileShotSnapshot(local, stale), local);
  delete local.snapshot.session.instance_id;
  local.started = true;
  local.period = 2;
  const fresh = emptyShots().snapshot;
  fresh.counters = [
    { counter_no: 1, user_id: null, device_id: null },
    { counter_no: 2, user_id: null, device_id: null },
  ];
  assert.equal(reconcileShotSnapshot(local, fresh).started, false);
  assert.equal(reconcileShotSnapshot(local, fresh).period, 1);
  const migration = {
    ...local.snapshot,
    session: { ...local.snapshot.session, instance_id: "first-known" },
  };
  assert.equal(reconcileShotSnapshot(local, migration).reset_version, undefined); // A schema upgrade alone is not a reset.
});

test("live goalie summary combines returns across periods, includes pending shots and ignores old final results", () => {
  const local = emptyShots();
  local.snapshot.goalies = [
    {
      id: "g1-a",
      label: "Målvakt 1",
      defending_side: "away",
      period: 1,
      active: false,
      empty_net: false,
    },
    {
      id: "g2",
      label: "Målvakt 2",
      defending_side: "away",
      period: 1,
      active: false,
      empty_net: false,
    },
    {
      id: "g1-b",
      label: "Målvakt 1",
      defending_side: "away",
      period: 2,
      active: true,
      empty_net: false,
    },
    {
      id: "empty",
      label: "Tom bur",
      defending_side: "home",
      period: 2,
      active: true,
      empty_net: true,
    },
  ];
  local.snapshot.events = [
    {
      id: "a",
      user_id: "a",
      counter_no: 1,
      period: 1,
      side: "home",
      undo_id: null,
      goalie_id: "g1-a",
    },
    {
      id: "b",
      user_id: "a",
      counter_no: 1,
      period: 1,
      side: "home",
      undo_id: null,
      goalie_id: "g2",
    },
    {
      id: "c",
      user_id: "a",
      counter_no: 1,
      period: 2,
      side: "home",
      undo_id: null,
      goalie_id: "g1-b",
    },
    {
      id: "d",
      user_id: "a",
      counter_no: 1,
      period: 2,
      side: "away",
      undo_id: null,
      goalie_id: "empty",
    },
  ];
  local.snapshot.results = [{ period: 1, home: 99, away: 99 }];
  local.pending = [
    {
      id: "pending",
      user_id: "a",
      counter_no: 1,
      period: 2,
      side: "home",
      undo_id: null,
      goalie_id: "g1-b",
    },
  ];
  const away = goalieShotRows(local, "away");
  assert.deepEqual(away.find((r) => r.label === "Målvakt 1")?.periods, [1, 2, 0, 0]);
  assert.equal(away.find((r) => r.label === "Målvakt 1")?.total, 3);
  assert.equal(away.find((r) => r.label === "Målvakt 2")?.total, 1);
  assert.equal(
    goalieShotRows(local, "home").some((r) => r.label === "Tom målbur"),
    false,
  );
  assert.deepEqual(matchShotTotals(local), { home: 4, away: 1 });
});

test("rounded means and goalie rows agree per period, including half shots and returns", () => {
  const local = emptyShots();
  local.snapshot.goalies = [
    {
      id: "g1",
      label: "Målvakt 1",
      defending_side: "away",
      period: 1,
      active: false,
      empty_net: false,
    },
    {
      id: "g2",
      label: "Målvakt 2",
      defending_side: "away",
      period: 1,
      active: true,
      empty_net: false,
    },
  ];
  local.snapshot.events = [
    ...["a", "b"].map((id) => ({
      id,
      user_id: "a",
      counter_no: 1,
      period: 1,
      side: "home",
      undo_id: null,
      goalie_id: "g1",
    })),
    {
      id: "c",
      user_id: "b",
      counter_no: 2,
      period: 1,
      side: "home",
      undo_id: null,
      goalie_id: "g2",
    },
  ];
  assert.equal(counterSuggestion(local.snapshot.events, [1, 2], 1, "home", "both"), 2);
  const rows = goalieShotRows(local, "away");
  assert.ok(rows.every((row) => row.periods.every(Number.isInteger)));
  assert.equal(
    rows.reduce((sum, row) => sum + row.periods[0], 0),
    2,
  );
  assert.equal(matchShotTotals(local).home, 2);
});
