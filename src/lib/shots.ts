import type { Match, Team } from "./types";
export type ShotEvent = {
  counter_no?: number | null;
  goalie_id?: string | null;
  id: string;
  user_id: string;
  period: number;
  side: string;
  undo_id: string | null;
};
export type ShotGoalie = {
  id: string;
  period: number;
  defending_side: string;
  label: string;
  active: boolean;
  empty_net: boolean;
};
export type GoalieResult = {
  goalie_id: string | null;
  defending_side: string;
  shots: number;
};
export type ShotResult = {
  period: number;
  home: number;
  away: number;
  goalie_results?: GoalieResult[];
};
export type ShotCounterSlot = {
  counter_no: number;
  user_id: string | null;
  device_id: string | null;
};
export type ShotSession = {
  instance_id?: string;
  single_counter?: number;
  seal_device?: string | null;
  seal_action?: string | null;
  seal_token?: string | null;
  seal_period?: number | null;
  participants?: string[];
  mode: string;
  home_user: string | null;
  away_user: string | null;
  revision: number;
};
export type ShotSnapshot = {
  counters?: ShotCounterSlot[];
  eligible_counters?: number[];
  goalies?: ShotGoalie[];
  devices?: { device_id: string; ack: string | null; counter_no?: number | null }[];
  session: ShotSession;
  events: ShotEvent[];
  results: ShotResult[];
};
export type ShotLocal = {
  reset_version?: number;
  retired_instances?: string[];
  archived_pending?: ShotEvent[];
  started?: boolean;
  match?: Match;
  team?: Team;
  period?: number;
  device_id?: string;
  snapshot: ShotSnapshot;
  pending: ShotEvent[];
};
export const emptyShots = (): ShotLocal => ({
  snapshot: {
    session: { mode: "both", home_user: null, away_user: null, revision: 0 },
    events: [],
    results: [],
  },
  pending: [],
});
export function mergedShots(local: ShotLocal) {
  return [
    ...new Map(
      [...local.snapshot.events, ...local.pending].map((e) => [e.id, e]),
    ).values(),
  ];
}
export function activeShots(
  events: ShotEvent[],
  period: number,
  side: string,
  user?: string,
) {
  const undone = new Set(events.flatMap((e) => (e.undo_id ? [e.undo_id] : [])));
  return events.filter(
    (e) =>
      !e.undo_id &&
      !undone.has(e.id) &&
      e.period === period &&
      e.side === side &&
      (!user || e.user_id === user),
  );
}
let database: Promise<IDBDatabase> | undefined;
function db() {
  return (database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("seket-shots", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("matches");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}
export async function readShots(key: string): Promise<ShotLocal> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction("matches").objectStore("matches").get(key);
    request.onsuccess = () => resolve(request.result ?? emptyShots());
    request.onerror = () => reject(request.error);
  });
}
export async function writeShots(key: string, value: ShotLocal) {
  const database = await db();
  return new Promise<void>((resolve, reject) => {
    const tx = database.transaction("matches", "readwrite");
    tx.objectStore("matches").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function changeShots(key: string, fn: (value: ShotLocal) => ShotLocal) {
  const database = await db();
  return new Promise<ShotLocal>((resolve, reject) => {
    const tx = database.transaction("matches", "readwrite");
    const store = tx.objectStore("matches");
    const request = store.get(key);
    let value: ShotLocal;
    request.onsuccess = () => {
      try {
        const previous: ShotLocal = request.result ?? emptyShots();
        value = fn({ ...previous, device_id: previous.device_id ?? crypto.randomUUID() });
        store.put(value, key);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
export async function storedShotMatches(team: string, user: string): Promise<string[]> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction("matches").objectStore("matches").getAllKeys();
    request.onsuccess = () =>
      resolve(
        request.result
          .filter(
            (key): key is string =>
              typeof key === "string" &&
              key.startsWith(`${team}:`) &&
              key.endsWith(`:${user}`),
          )
          .map((key) => key.slice(team.length + 1, -user.length - 1)),
      );
    request.onerror = () => reject(request.error);
  });
}

export function shotSuggestion(
  events: ShotEvent[],
  users: string[],
  period: number,
  side: string,
  mode: string,
) {
  const total = activeShots(events, period, side).length;
  return mode === "both" ? (users.length ? total / users.length : 0) : total;
}

export const oppositeSide = (side: string) => (side === "home" ? "away" : "home");
export function counterShots(
  events: ShotEvent[],
  period: number,
  side: string,
  counter: number,
) {
  return activeShots(events, period, side).filter((e) => e.counter_no === counter);
}
export function participatingCounters(
  snapshot: ShotSnapshot,
  events: ShotEvent[],
  period?: number,
) {
  return [
    ...new Set([
      ...(snapshot.counters ?? []).filter((c) => c.device_id).map((c) => c.counter_no),
      ...events.flatMap((e) => (e.counter_no ? [e.counter_no] : [])),
    ]),
  ].filter((counter) => period === undefined || counterHasShots(events, period, counter));
}
function counterAverage(
  events: ShotEvent[],
  counters: number[],
  period: number,
  side: string,
  mode: string,
  goalieId?: string | null,
  singleCounter = 1,
) {
  const shots = activeShots(events, period, side).filter(
    (e) =>
      (goalieId === undefined || (e.goalie_id ?? null) === goalieId) &&
      (!e.counter_no ||
        mode === "both" ||
        e.counter_no === (mode === "single" ? singleCounter : side === "home" ? 1 : 2)),
  ).length;
  const counted = counters.filter((counter) => counterHasShots(events, period, counter));
  return mode === "both" ? shots / Math.max(counted.length, 1) : shots;
}
export function counterSuggestion(...args: Parameters<typeof counterAverage>) {
  return Math.round(counterAverage(...args));
}

export function initialGoalieResults(
  snapshot: ShotSnapshot,
  events: ShotEvent[],
  period: number,
): GoalieResult[] {
  const existing = snapshot.results.find((r) => r.period === period);
  if (existing?.goalie_results?.length) return existing.goalie_results;
  const counters = participatingCounters(snapshot, events, period);
  return ["home", "away"].flatMap((defending) => {
    const shooting = oppositeSide(defending);
    const goalies = (snapshot.goalies ?? []).filter(
      (g) =>
        g.defending_side === defending &&
        g.period <= period &&
        (g.id === currentGoalie(snapshot, defending, period)?.id ||
          activeShots(events, period, shooting).some((e) => e.goalie_id === g.id)),
    );
    const groups = new Map<string, { id: string | null; ids: (string | null)[] }>();
    for (const goalie of goalies) {
      const key = goalie.empty_net ? "Tom bur" : goalie.label;
      const group = groups.get(key);
      if (group) group.ids.push(goalie.id);
      else groups.set(key, { id: goalie.id, ids: [goalie.id] });
    }
    if (activeShots(events, period, shooting).some((e) => !e.goalie_id) || !groups.size)
      groups.set("unassigned", { id: null, ids: [null] });
    const values = [...groups.values()].map((group) => ({
      goalie_id: group.id,
      defending_side: defending,
      raw: group.ids.reduce(
        (sum, id) =>
          sum +
          counterAverage(
            events,
            counters,
            period,
            shooting,
            snapshot.session.mode,
            id,
            snapshot.session.single_counter,
          ),
        0,
      ),
    }));
    const target = Math.round(
      counterAverage(
        events,
        counters,
        period,
        shooting,
        snapshot.session.mode,
        undefined,
        snapshot.session.single_counter,
      ),
    );
    const counts = values.map((v) => ({ ...v, shots: Math.floor(v.raw) }));
    let remainder = target - counts.reduce((sum, v) => sum + v.shots, 0);
    for (const row of [...counts].sort((a, b) => b.raw - b.shots - (a.raw - a.shots))) {
      if (remainder-- > 0) row.shots++;
    }
    return counts.map(({ goalie_id, defending_side, shots }) => ({
      goalie_id,
      defending_side,
      shots,
    }));
  });
}

export function currentGoalie(snapshot: ShotSnapshot, side: string, period: number) {
  return [...(snapshot.goalies ?? [])]
    .filter((g) => g.active && g.defending_side === side && g.period <= period)
    .sort((a, b) => b.period - a.period)[0];
}

export function automaticShotCounter(
  snapshot: ShotSnapshot,
  user: string | null,
  device: string | undefined,
  assigned: number[],
) {
  const assignments = [...new Set(assigned)].sort();
  if (assignments.length === 1) return assignments[0];
  const owned = snapshot.counters?.find(
    (c) => c.user_id === user && c.device_id === device,
  );
  if (owned && (!assignments.length || assignments.includes(owned.counter_no)))
    return owned.counter_no;
  if (assignments.length) {
    return (
      assignments.find(
        (counter) =>
          !snapshot.counters?.find((slot) => slot.counter_no === counter)?.device_id,
      ) ?? assignments[0]
    );
  }
  const eligible = snapshot.eligible_counters ?? [];
  if (eligible.length === 1) return eligible[0];
  return (
    snapshot.counters?.find((c) => !c.device_id && eligible.includes(c.counter_no))
      ?.counter_no ?? 1
  );
}

export function counterHasShots(events: ShotEvent[], period: number, counter: number) {
  return ["home", "away"].some(
    (side) => counterShots(events, period, side, counter).length > 0,
  );
}

export function matchShotPeriods(local: ShotLocal) {
  const events = mergedShots(local);
  return [1, 2, 3, 4].map((period) => {
    const counters = participatingCounters(local.snapshot, events, period);
    return {
      period,
      home: counterSuggestion(
        events,
        counters,
        period,
        "home",
        local.snapshot.session.mode,
        undefined,
        local.snapshot.session.single_counter,
      ),
      away: counterSuggestion(
        events,
        counters,
        period,
        "away",
        local.snapshot.session.mode,
        undefined,
        local.snapshot.session.single_counter,
      ),
    };
  });
}
export function matchShotTotals(local: ShotLocal) {
  return matchShotPeriods(local).reduce(
    (total, row) => ({ home: total.home + row.home, away: total.away + row.away }),
    { home: 0, away: 0 },
  );
}

export function reconcileShotSnapshot(
  local: ShotLocal,
  incoming: ShotSnapshot,
): ShotLocal {
  const previous = local.snapshot.session;
  const next = incoming.session;
  if (next.instance_id && local.retired_instances?.includes(next.instance_id))
    return local;
  // A delayed response from before migration 022 cannot replace a known instance.
  if (previous.instance_id && !next.instance_id) return local;
  const changedInstance =
    !!previous.instance_id &&
    !!next.instance_id &&
    previous.instance_id !== next.instance_id;
  // Compatibility for users who already truncated tables before applying 022.
  const emptyServer =
    incoming.events.length === 0 &&
    incoming.results.length === 0 &&
    !incoming.goalies?.length &&
    !incoming.counters?.some((c) => c.device_id);
  const legacyReset =
    !previous.instance_id &&
    next.revision < previous.revision &&
    (emptyServer || !!next.instance_id);
  if (changedInstance || legacyReset) {
    return {
      ...local,
      snapshot: incoming,
      pending: [],
      archived_pending: [...(local.archived_pending ?? []), ...local.pending],
      retired_instances: [
        ...(local.retired_instances ?? []),
        ...(previous.instance_id ? [previous.instance_id] : []),
      ],
      reset_version: (local.reset_version ?? 0) + 1,
      started: false,
      period: 1,
    };
  }
  return next.revision >= previous.revision ? { ...local, snapshot: incoming } : local;
}

export function goalieShotRows(local: ShotLocal, defending: string) {
  const events = mergedShots(local),
    shooting = oppositeSide(defending);
  const groups = new Map<string, (string | null)[]>([
    ["Målvakt 1", []],
    ["Målvakt 2", []],
  ]);
  for (const goalie of local.snapshot.goalies ?? []) {
    if (goalie.defending_side !== defending || goalie.empty_net) continue;
    const label = goalie.label;
    const ids = groups.get(label) ?? [];
    ids.push(goalie.id);
    groups.set(label, ids);
  }
  if (events.some((e) => e.side === shooting && !e.goalie_id))
    groups.set("Ej fördelat", [null]);
  // Allocate rounded period totals across goalies so the rows always add up.
  const allocations = [1, 2, 3, 4].map((period) =>
    initialGoalieResults({ ...local.snapshot, results: [] }, events, period),
  );
  return [...groups].map(([label, ids]) => {
    const periods = allocations.map((rows) =>
      rows
        .filter((row) => row.defending_side === defending && ids.includes(row.goalie_id))
        .reduce((sum, row) => sum + row.shots, 0),
    );
    return { label, periods, total: periods.reduce((sum, n) => sum + n, 0) };
  });
}
