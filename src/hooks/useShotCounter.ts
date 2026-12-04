import { useEffect, useRef, useState } from "react";
import type { HockeyApp } from "./useHockeyApp";
import type { Match } from "../lib/types";
import { supabase } from "../lib/supabase";
import {
  changeShots,
  emptyShots,
  readShots,
  reconcileShotSnapshot,
  type ShotLocal,
  type ShotSnapshot,
} from "../lib/shots";

export function useShotCounter(app: HockeyApp, match: Match) {
  const key = `${app.team?.id ?? ""}:${match.id}:${app.userId ?? "demo"}`;
  const [local, setLocal] = useState<ShotLocal>(emptyShots);
  const ref = useRef(local);
  const [ready, setReady] = useState(false),
    [syncing, setSyncing] = useState(false),
    [online, setOnline] = useState(navigator.onLine),
    [error, setError] = useState("");
  const busy = useRef(false),
    serial = useRef(Promise.resolve());
  function update(fn: (value: ShotLocal) => ShotLocal) {
    const next = serial.current.then(async () => {
      const value = await changeShots(key, fn);
      ref.current = value;
      setLocal(value);
      return value;
    });
    serial.current = next.then(
      () => {},
      (e) => setError(`Kunde inte spara på mobilen: ${String(e)}`),
    );
    return next;
  }
  async function rpc(command: Record<string, unknown>) {
    if (!supabase || app.demo)
      throw new Error("Skotträknaren kräver inloggning och Supabase.");
    const { error } = await supabase.rpc("shot_command", {
      t: app.team?.id,
      m: match.id,
      command: { ...command, device_id: ref.current.device_id },
    });
    if (error) throw new Error(error.message);
  }
  async function fetchSnapshot() {
    const { data, error } = await supabase!.rpc("shot_snapshot", {
      t: app.team?.id,
      m: match.id,
    });
    if (error) throw new Error(error.message);
    if (!data?.counters)
      throw new Error(
        "Skotträknaren behöver databasmigrering 021_shot_counters_and_goalies.sql.",
      );
    await update((v) => reconcileShotSnapshot(v, data as ShotSnapshot));
  }
  async function acknowledge() {
    const { snapshot, pending, device_id } = ref.current;
    const device = snapshot.devices?.find((d) => d.device_id === device_id);
    if (
      snapshot.session.seal_token &&
      device?.counter_no &&
      device.ack !== snapshot.session.seal_token &&
      !pending.length
    ) {
      await rpc({ kind: "ack", token: snapshot.session.seal_token });
      await fetchSnapshot();
    }
  }
  async function sync() {
    if (busy.current || !navigator.onLine || !supabase || app.demo) return;
    busy.current = true;
    setSyncing(true);
    try {
      await update((v) => ({ ...v, match, team: app.team ?? undefined }));
      await rpc({ kind: "init" });
      await fetchSnapshot();
      while (ref.current.pending.length) {
        const event = ref.current.pending[0];
        const existing = ref.current.snapshot.events.find((e) => e.id === event.id);
        // An accepted old-format event may have been enriched by a migration.
        if (
          !existing ||
          existing.user_id !== event.user_id ||
          existing.side !== event.side ||
          existing.period !== event.period ||
          existing.undo_id !== event.undo_id ||
          (event.counter_no !== undefined && existing.counter_no !== event.counter_no) ||
          (event.goalie_id !== undefined && existing.goalie_id !== event.goalie_id)
        )
          await rpc({ kind: "event", ...event });
        await update((v) => ({
          ...v,
          pending: v.pending.filter((e) => e.id !== event.id),
          snapshot: {
            ...v.snapshot,
            events: existing ? v.snapshot.events : [...v.snapshot.events, event],
            results: v.snapshot.results.filter((r) => r.period !== event.period),
          },
        }));
      }
      await fetchSnapshot();
      await acknowledge();
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busy.current = false;
      setSyncing(false);
    }
  }
  async function execute(payload: Record<string, unknown>) {
    while (busy.current) await new Promise((resolve) => setTimeout(resolve, 30));
    if (!navigator.onLine)
      throw new Error(
        "Återanslut för att ändra matchens inställningar. Skott kan fortsätta sparas på mobilen.",
      );
    busy.current = true;
    setSyncing(true);
    try {
      await serial.current;
      await rpc({ ...payload, revision: ref.current.snapshot.session.revision });
      await fetchSnapshot();
      await acknowledge();
      return ref.current;
    } finally {
      busy.current = false;
      setSyncing(false);
    }
  }
  useEffect(() => {
    let active = true;
    readShots(key)
      .then((v) => {
        if (active) {
          ref.current = v;
          setLocal(v);
          setReady(true);
        }
      })
      .catch((e) => setError(String(e)));
    return () => {
      active = false;
    };
  }, [key]);
  useEffect(() => {
    if (!ready) return;
    void sync();
    const timer = setInterval(() => void sync(), 3000);
    const connection = () => {
      setOnline(navigator.onLine);
      void sync();
    };
    const visible = () => {
      if (document.visibilityState === "visible") void sync();
    };
    window.addEventListener("online", connection);
    window.addEventListener("offline", connection);
    document.addEventListener("visibilitychange", visible);
    const channel = supabase
      ?.channel(`shot-counter-v2:${key}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shot_sessions",
          filter: `team_id=eq.${app.team?.id}`,
        },
        () => void sync(),
      )
      .subscribe();
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", connection);
      window.removeEventListener("offline", connection);
      document.removeEventListener("visibilitychange", visible);
      if (channel) void supabase?.removeChannel(channel);
    };
  }, [ready, key]);
  return { local, ref, ready, syncing, online, error, setError, update, sync, execute };
}
