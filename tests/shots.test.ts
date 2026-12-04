import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { activeShots, emptyShots, mergedShots, shotSuggestion } from "../src/lib/shots";

test("offline events survive serialization and retries do not double count; undo stays personal", () => {
  const local = emptyShots();
  local.pending = [
    { id: "one", user_id: "alice", period: 1, side: "home", undo_id: null },
    { id: "two", user_id: "bob", period: 1, side: "home", undo_id: null },
  ];
  const restored = JSON.parse(JSON.stringify(local));
  assert.equal(shotSuggestion(restored.pending, ["alice", "bob"], 1, "home", "both"), 1);
  assert.equal(
    shotSuggestion(restored.pending, ["alice", "bob"], 1, "home", "single"),
    2,
  );
  restored.snapshot.events = [restored.pending[0]]; // Server accepted, response was lost.
  assert.equal(activeShots(mergedShots(restored), 1, "home").length, 2);
  restored.pending.push({
    id: "undo",
    user_id: "alice",
    period: 1,
    side: "home",
    undo_id: "one",
  });
  assert.equal(activeShots(mergedShots(restored), 1, "home", "alice").length, 0);
  assert.equal(activeShots(mergedShots(restored), 1, "home", "bob").length, 1);
  assert.equal(activeShots(mergedShots(restored), 2, "home").length, 0);
});

test("shot RPCs isolate users, serialize changes, reject stale results and deduplicate retries", async () => {
  const db = new PGlite();
  const a = "10000000-0000-0000-0000-000000000001",
    b = "10000000-0000-0000-0000-000000000002",
    outsider = "10000000-0000-0000-0000-000000000003",
    t = "20000000-0000-0000-0000-000000000001";
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
 create function auth.uid() returns uuid language sql as $$ select current_setting('request.jwt.claim.sub')::uuid $$;
 create table public.matches(team_id uuid,id text,primary key(team_id,id));
 create table public.profiles(team_id uuid,id uuid,approved boolean,role text,family_id uuid,parent_name text,email text);
 create table public.assignments(team_id uuid,match_id text,family_id uuid,role text);
 insert into public.matches values('${t}','match');
 insert into public.profiles values('${t}','${a}',true,'PARENT','${a}','Alice','a'),('${t}','${b}',true,'PARENT','${b}','Bob','b');
 insert into public.assignments values('${t}','match','${a}','Båsdörr 1'),('${t}','match','${b}','Båsdörr 2');`);
    await db.exec(await readFile("supabase/migrations/020_shots.sql", "utf8"));
    let currentUser = a;
    const login = async (user: string) => {
      currentUser = user;
      await db.exec(
        `reset role; set request.jwt.claim.sub='${user}'; set role authenticated;`,
      );
    };
    const cmd = async (value: object) =>
      db.query("select public.shot_command($1,$2,$3)", [
        t,
        "match",
        JSON.stringify({ device_id: currentUser, ...value }),
      ]);
    const snapshot = async () =>
      (
        await db.query<{ value: any }>("select public.shot_snapshot($1,$2) as value", [
          t,
          "match",
        ])
      ).rows[0].value;
    await login(a);
    await cmd({ kind: "init" });
    const shot = {
      kind: "event",
      id: "30000000-0000-0000-0000-000000000001",
      period: 1,
      side: "home",
    };
    // Competing callers are queued by the DB, with independent event IDs.
    await cmd(shot);
    await cmd(shot);
    await login(b);
    await cmd({ kind: "init" });
    await cmd({ ...shot, id: "30000000-0000-0000-0000-000000000002" });
    let view = await snapshot();
    assert.equal(view.events.length, 2);
    await assert.rejects(
      cmd({ ...shot, id: "30000000-0000-0000-0000-000000000003", undo_id: shot.id }),
    );
    await assert.rejects(
      cmd({ kind: "confirm", period: 1, home: 2, away: 0, revision: 0 }),
    );
    await cmd({ kind: "seal", period: 1 });
    let sealed = await snapshot();
    await cmd({ kind: "ack", token: sealed.session.seal_token });
    await assert.rejects(
      cmd({
        kind: "confirm",
        period: 1,
        home: 2,
        away: 0,
        revision: (await snapshot()).session.revision,
      }),
    ); // Alice is offline with an unacknowledged queue.
    await login(a);
    await cmd({ ...shot, id: "30000000-0000-0000-0000-000000000006", side: "away" }); // Reconnection drains before ack.
    await cmd({ kind: "ack", token: sealed.session.seal_token });
    await assert.rejects(cmd({ ...shot, id: "30000000-0000-0000-0000-000000000007" })); // Frozen device cannot add shots.
    view = await snapshot();
    await cmd({
      kind: "confirm",
      period: 1,
      home: 2,
      away: 0,
      revision: view.session.revision,
    });
    assert.equal((await snapshot()).results.length, 1);
    await login(a);
    await cmd({ ...shot, id: "30000000-0000-0000-0000-000000000004", undo_id: shot.id });
    view = await snapshot();
    assert.equal(view.results.length, 0);
    await cmd({ kind: "seal", period: 1 });
    sealed = await snapshot();
    await cmd({ kind: "ack", token: sealed.session.seal_token });
    await login(b);
    await cmd({ kind: "ack", token: sealed.session.seal_token });
    await login(a);
    view = await snapshot();
    await cmd({
      kind: "configure",
      mode: "split",
      home_user: a,
      away_user: b,
      revision: view.session.revision,
    });
    await assert.rejects(
      cmd({ ...shot, id: "30000000-0000-0000-0000-000000000005", side: "away" }),
    );
    await assert.rejects(
      db.exec(
        `insert into public.shot_events(id,team_id,match_id,user_id,period,side) values(gen_random_uuid(),'${t}','match','${a}',1,'home')`,
      ),
    );
    await login(outsider);
    await assert.rejects(cmd({ kind: "init" }));
    assert.equal(await snapshot(), null);
  } finally {
    await db.close();
  }
});
