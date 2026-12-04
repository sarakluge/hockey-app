import { useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  Dialog,
  Drawer,
  DialogContent,
  DialogTitle,
  DialogActions,
  IconButton,
  Radio,
  Stack,
  Typography,
  ToggleButton,
  ToggleButtonGroup,
} from "@mui/material";
import {
  ArrowBack,
  CheckCircleOutlined,
  CloudOffOutlined,
  GroupsOutlined,
  Restore,
  SettingsOutlined,
  Sync,
} from "@mui/icons-material";
import type { HockeyApp } from "../hooks/useHockeyApp";
import { useShotCounter } from "../hooks/useShotCounter";
import type { Match } from "../lib/types";
import {
  activeShots,
  automaticShotCounter,
  counterShots,
  currentGoalie,
  counterSuggestion,
  mergedShots,
  matchShotTotals,
  oppositeSide,
  participatingCounters,
  type ShotEvent,
} from "../lib/shots";
import MatchShotSummary from "./MatchShotSummary";
import GoalieShotSummary from "./GoalieShotSummary";

type View = "setup" | "resume" | "count" | "settings" | "summary";
type Action = { kind: string; [key: string]: unknown };
const navy = "#062b43";
const primary = {
  bgcolor: navy,
  borderRadius: "12px",
  minHeight: 52,
  fontWeight: 750,
  boxShadow: "none",
  "&:hover": { bgcolor: "#0c405d" },
};
const card = { bgcolor: "#fff", p: 2, borderRadius: "16px", border: "1px solid #e2eaf2" };

export default function ShotCounter({
  app,
  match,
  open,
  onClose,
}: {
  app: HockeyApp;
  match: Match;
  open: boolean;
  onClose: () => void;
}) {
  const { local, ref, ready, syncing, online, error, setError, update, sync, execute } =
    useShotCounter(app, match);
  const [view, setView] = useState<View>("setup"),
    [period, setPeriod] = useState(1);
  const [mode, setMode] = useState("both");
  const [goalieSide, setGoalieSide] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null),
    [working, setWorking] = useState(false);
  const initialized = useRef(false),
    executing = useRef(false);
  const observedReset = useRef<number | undefined>(undefined);
  const snapshot = local.snapshot,
    session = snapshot.session;
  const events = mergedShots(local),
    counters = participatingCounters(snapshot, events, period);
  const owned = snapshot.counters?.find(
    (c) => c.device_id === local.device_id && c.user_id === app.userId,
  );
  const eligible = snapshot.eligible_counters ?? [];
  const assigned = (app.data?.assignments ?? [])
    .filter(
      (a) =>
        a.match_id === match.id &&
        a.family_id === app.ownFamily &&
        (a.role === "Båsdörr 1" || a.role === "Båsdörr 2"),
    )
    .map((a) => (a.role === "Båsdörr 1" ? 1 : 2));
  const selected = automaticShotCounter(snapshot, app.userId, local.device_id, assigned);
  const selectedSlot = snapshot.counters?.find((c) => c.counter_no === selected);
  const mine = owned?.counter_no === selected;
  const queue = useRef<Action[]>([]),
    onCompleted = useRef<(() => void) | null>(null);
  const total = matchShotTotals(local);
  const activeDevices = (snapshot.devices ?? []).filter((d) => d.counter_no);
  const allReady =
    !!session.seal_token && activeDevices.every((d) => d.ack === session.seal_token);
  const teamName = (side: string) =>
    side === "home" ? match.home_team : match.away_team;
  const goalie = (side: string) => currentGoalie(snapshot, side, period);
  const suggestion = (side: string) =>
    counterSuggestion(
      events,
      counters,
      period,
      side,
      session.mode,
      undefined,
      session.single_counter,
    );
  const currentCount = (side: string) =>
    session.mode === "both"
      ? counterShots(events, period, side, selected).length
      : suggestion(side);
  const canCount = (side: string) =>
    ready &&
    mine &&
    !session.seal_token &&
    !action &&
    (session.mode === "both" ||
      (session.mode === "single"
        ? selected === (session.single_counter ?? 1)
        : selected === (side === "home" ? 1 : 2)));
  useEffect(() => {
    if (!ready || initialized.current) return;
    initialized.current = true;
    setPeriod(local.period ?? 1);
    setView(
      local.started || local.snapshot.events.length || local.pending.length
        ? "resume"
        : "setup",
    );
  }, [ready]);
  useEffect(() => {
    if (!ready) return;
    const version = local.reset_version ?? 0;
    if (observedReset.current === undefined) {
      observedReset.current = version;
      return;
    }
    if (version === observedReset.current) return;
    observedReset.current = version;
    stopQueue();
    setAction(null);
    setPeriod(1);
    setGoalieSide(null);
    setView("setup");
  }, [ready, local.reset_version]);
  function advance() {
    const next = queue.current.shift();
    if (next) queueMicrotask(() => void act(next));
    else {
      const done = onCompleted.current;
      onCompleted.current = null;
      done?.();
    }
  }
  function stopQueue() {
    queue.current = [];
    onCompleted.current = null;
  }
  function start() {
    const changes: Action[] = [];
    for (const side of ["home", "away"]) {
      if (online && !goalie(side))
        changes.push({ kind: "goalie", side, label: "Målvakt 1", empty_net: false });
    }
    if (!mine && !selectedSlot?.device_id)
      changes.push({ kind: "claim", counter_no: selected });
    onCompleted.current = () => setView("count");
    queue.current = changes;
    advance();
  }
  async function finish(payload: Action) {
    const value = await execute({ ...payload, period: payload.period ?? period });
    if (payload.kind === "claim") {
      await update((v) => ({ ...v, started: true }));
      setView("count");
    } else if (payload.kind === "configure") setView("count");
    else if (payload.kind === "goalie") {
      if (!onCompleted.current) setView("count");
    }
    return value;
  }
  async function act(payload: Action) {
    try {
      setError("");
      setWorking(true);
      await sync();
      if (ref.current.pending.length)
        throw new Error("Synkronisera skotten på den här mobilen först.");
      // A family staffing both doors takes the first free counter after syncing.
      // Explicit handovers keep their selected counter.
      const automaticClaim =
        payload.kind === "claim" && !!onCompleted.current && assigned.length > 1;
      if (automaticClaim)
        payload = {
          ...payload,
          counter_no: automaticShotCounter(
            ref.current.snapshot,
            app.userId,
            ref.current.device_id,
            assigned,
          ),
        };
      const slot = ref.current.snapshot.counters?.find(
        (c) => c.counter_no === payload.counter_no,
      );
      if (
        payload.kind === "claim" &&
        onCompleted.current &&
        slot?.device_id &&
        slot.device_id !== ref.current.device_id
      )
        throw new Error(
          "Räknaren startades på en annan mobil. Du kan följa siffrorna eller ta över räknaren.",
        );
      if (
        payload.kind === "claim" &&
        !slot?.device_id &&
        !ref.current.snapshot.session.seal_token &&
        !ref.current.snapshot.counters?.some((c) => c.device_id === ref.current.device_id)
      ) {
        try {
          await finish(payload);
        } catch (error) {
          if (!automaticClaim) throw error;
          // Another phone may have claimed the same free door concurrently.
          await sync();
          const latest = ref.current.snapshot;
          const next = automaticShotCounter(
            latest,
            app.userId,
            ref.current.device_id,
            assigned,
          );
          const nextSlot = latest.counters?.find((c) => c.counter_no === next);
          const previousSlot = latest.counters?.find(
            (c) => c.counter_no === payload.counter_no,
          );
          if (
            next === payload.counter_no ||
            !previousSlot?.device_id ||
            nextSlot?.device_id ||
            latest.session.seal_token
          )
            throw error;
          await finish({ ...payload, counter_no: next });
        }
        advance();
      } else {
        if (ref.current.snapshot.session.seal_token)
          throw new Error(
            "En annan ändring förbereds. Vänta eller avbryt synkroniseringen.",
          );
        setAction({ ...payload, period });
        await execute({ kind: "seal", period, action: payload.kind });
      }
    } catch (e) {
      stopQueue();
      setAction(null);
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }
  useEffect(() => {
    if (!action || !allReady || syncing || working || executing.current) return;
    executing.current = true;
    let success = false;
    void finish(action)
      .then(() => {
        success = true;
      })
      .catch((e) => {
        stopQueue();
        setError(e.message);
      })
      .finally(() => {
        setAction(null);
        executing.current = false;
        if (success) advance();
      });
  }, [action, allReady, syncing, working]);
  async function tap(side: string, undo = false) {
    try {
      await update((v) => {
        const slot = v.snapshot.counters?.find((c) => c.counter_no === selected);
        if (
          v.snapshot.session.seal_token ||
          !slot ||
          slot.device_id !== v.device_id ||
          slot.user_id !== app.userId
        )
          return v;
        const target = counterShots(mergedShots(v), period, side, selected).at(-1);
        if (undo && !target) return v;
        const defending = oppositeSide(side);
        const current = currentGoalie(v.snapshot, defending, period);
        const event: ShotEvent = {
          id: crypto.randomUUID(),
          user_id: app.userId!,
          counter_no: selected,
          period,
          side,
          undo_id: undo ? target!.id : null,
          goalie_id: undo ? (target!.goalie_id ?? null) : (current?.id ?? null),
        };
        return { ...v, pending: [...v.pending, event] };
      });
      void sync();
    } catch {
      /* Local storage error is displayed by the hook. */
    }
  }
  const back = () =>
    ["settings", "summary"].includes(view) ? setView("count") : onClose();
  const rows = (
    <Box sx={{ display: "contents" }}>
      {[1, 2].map((c) => (
        <Box
          key={c}
          sx={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 0.5,
            minWidth: 0,
          }}
        >
          <Typography sx={{ fontSize: 12 }}>
            Båsdörr {c}
            {owned?.counter_no === c ? " (du)" : ""}
          </Typography>
          <Box
            sx={{
              bgcolor: "#e1f2ff",
              borderRadius: 2,
              px: 1.5,
              fontWeight: 750,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {counterShots(events, period, "home", c).length} –{" "}
            {counterShots(events, period, "away", c).length}
          </Box>
        </Box>
      ))}
    </Box>
  );
  function goalieChoices(
    side: string,
    value: string,
    choose: (value: string) => void,
    live = false,
  ) {
    const options = [
      { value: "Målvakt 1", text: "Målvakt 1" },
      { value: "Målvakt 2", text: "Målvakt 2" },
    ];
    return (
      <Box role="group" aria-label={`${side === "home" ? "Hemma" : "Borta"} målvakt`}>
        <Typography sx={{ fontSize: 14, fontWeight: 750, mb: 1 }}>
          {teamName(side)}
        </Typography>
        <Stack direction="row" spacing={0.75}>
          {options.map((option) => (
            <Button
              key={option.value}
              aria-pressed={value === option.value}
              variant={value === option.value ? "contained" : "outlined"}
              disabled={
                !!action || working || (live && (!online || !!local.pending.length))
              }
              onClick={() => choose(option.value)}
              sx={{
                flex: 1,
                minWidth: 0,
                minHeight: 48,
                fontSize: 12,
                px: 0.75,
                borderRadius: "10px",
                ...(value === option.value ? { bgcolor: navy } : {}),
              }}
            >
              {option.text}
            </Button>
          ))}
        </Stack>
        {value && !options.some((o) => o.value === value) && (
          <Typography sx={{ fontSize: 12, color: "text.secondary", mt: 1 }}>
            Tidigare angiven målvakt: {value}
          </Typography>
        )}
      </Box>
    );
  }
  return (
    <Dialog
      fullScreen
      open={open}
      onClose={onClose}
      aria-labelledby="shots-title"
      slotProps={{ paper: { sx: { bgcolor: "#f7f9fc", color: "#102b46" } } }}
    >
      <Box sx={{ pt: "env(safe-area-inset-top)", bgcolor: navy }}>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "48px 1fr 48px",
            alignItems: "center",
            p: 0.5,
            bgcolor: "#fff",
            borderBottom: "1px solid #e7edf3",
          }}
        >
          <IconButton
            aria-label={
              ["settings", "summary"].includes(view)
                ? "Till räknaren"
                : "Stäng skotträknaren"
            }
            onClick={back}
          >
            <ArrowBack />
          </IconButton>
          <Typography
            id="shots-title"
            component="h1"
            sx={{ textAlign: "center", fontSize: 20, fontWeight: 800 }}
          >
            Skott på mål
          </Typography>
          {view === "count" && (
            <IconButton
              aria-label="Inställningar för skotträknaren"
              onClick={() => {
                setMode(session.mode);

                setView("settings");
              }}
            >
              <SettingsOutlined />
            </IconButton>
          )}
        </Box>
      </Box>
      <DialogContent sx={{ p: 0, display: "flex", flexDirection: "column" }}>
        <Stack
          spacing={view === "count" ? 0.5 : 2.5}
          sx={{
            width: "100%",
            maxWidth: 540,
            mx: "auto",
            p: view === "count" ? 1 : 2,
            flex: 1,
            pb: view === "count" ? 0.5 : 3,
          }}
        >
          {error && (
            <Typography role="alert" sx={{ fontSize: 14, color: "error.main" }}>
              {error}
            </Typography>
          )}
          {(action || session.seal_token) && (
            <Box role="status" sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <Sync fontSize="small" />
              <Typography sx={{ fontSize: 13, color: "text.secondary", flex: 1 }}>
                Synkroniserar räknarna ·{" "}
                {activeDevices.filter((d) => d.ack === session.seal_token).length}/
                {activeDevices.length} klara
              </Typography>
              <Button
                size="small"
                onClick={() => {
                  stopQueue();
                  setAction(null);
                  void execute({ kind: "cancel_seal" }).catch((e) => setError(e.message));
                }}
              >
                Avbryt
              </Button>
            </Box>
          )}

          {(view === "setup" || view === "resume") && (
            <>
              {view === "resume" ? (
                <Box sx={{ ...card, display: "flex", gap: 1.5, bgcolor: "#e8f4ff" }}>
                  <Restore sx={{ fontSize: 30 }} />
                  <Box>
                    <Typography sx={{ fontSize: 20, fontWeight: 750 }}>
                      Vi fortsätter där ni var
                    </Typography>
                    <Typography sx={{ fontSize: 14, mt: 0.5 }}>
                      Skotten är sparade på respektive båsdörr.
                    </Typography>
                  </Box>
                </Box>
              ) : (
                <Box>
                  <Typography component="h2" sx={{ fontSize: 23, fontWeight: 800 }}>
                    Förbered skotträkningen
                  </Typography>
                  <Typography sx={{ mt: 0.75, fontSize: 14, color: "#52677b" }}>
                    Du räknar skotten som laget skjuter. Varje båsdörr har en gemensam
                    räknare.
                  </Typography>
                </Box>
              )}
              <Typography sx={{ fontWeight: 650, fontSize: 14 }}>
                {match.home_team} – {match.away_team}
              </Typography>
              <Typography sx={{ fontSize: 14, fontWeight: 650 }}>
                Din uppgift: Båsdörr {selected}
              </Typography>
              {selectedSlot?.device_id && !mine && (
                <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                  Räknaren används på en annan mobil. Du kan följa siffrorna eller ta
                  över.
                </Typography>
              )}
              <MatchShotSummary local={local} />
              <Button
                variant="contained"
                sx={primary}
                disabled={!ready || working || !!action || !snapshot.counters}
                onClick={start}
              >
                {mine || selectedSlot?.device_id ? "Fortsätt räkna" : "Starta räknaren"}
              </Button>
              {selectedSlot?.device_id && !mine && eligible.includes(selected) && (
                <Button
                  disabled={!online || working || !!action}
                  onClick={() => void act({ kind: "claim", counter_no: selected })}
                >
                  Ta över Båsdörr {selected}
                </Button>
              )}
            </>
          )}
          {view === "count" && (
            <>
              <Box
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 2,
                }}
              >
                <Box
                  sx={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    width: "100%",
                    gap: 1,
                  }}
                >
                  <Typography sx={{ fontWeight: 750, fontSize: 12 }}>
                    Skott som laget skjuter
                  </Typography>
                  <Typography sx={{ fontSize: 12, color: "#52677b" }}>
                    Båsdörr {selected}
                    {mine ? " · din räknare" : " · visningsläge"}
                  </Typography>
                </Box>
              </Box>
              <ToggleButtonGroup
                exclusive
                fullWidth
                value={period}
                aria-label="Period"
                disabled={!!action || !!session.seal_token}
                onChange={(_, value: number | null) => {
                  if (value === null) return;
                  setPeriod(value);
                  void update((v) => ({ ...v, period: value })).catch(() => {});
                }}
                sx={{
                  "& .MuiToggleButton-root": {
                    minHeight: 44,
                    px: 0.5,
                    py: 0.5,
                    fontSize: 13,
                    textTransform: "none",
                    color: "#52677b",
                    borderColor: "#e2eaf2",
                    "&.Mui-selected": {
                      bgcolor: "#e1f3ff",
                      color: navy,
                      fontWeight: 750,
                    },
                  },
                }}
              >
                {[1, 2, 3, 4].map((p) => (
                  <ToggleButton
                    key={p}
                    value={p}
                    aria-label={p === 4 ? "Förlängning" : `Period ${p}`}
                  >
                    {p === 4 ? "Förlängning" : `Period ${p}`}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
              {!mine && (
                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                  }}
                >
                  <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                    Räknaren används på en annan mobil.
                  </Typography>
                  {eligible.includes(selected) && (
                    <Button
                      disabled={!online || !!action || working}
                      onClick={() => void act({ kind: "claim", counter_no: selected })}
                    >
                      Ta över räknaren
                    </Button>
                  )}
                </Box>
              )}
              <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.25 }}>
                {["home", "away"].map((side) => {
                  const ownCount = counterShots(events, period, side, selected).length;
                  return (
                    <Stack
                      key={side}
                      spacing={0.5}
                      sx={{
                        bgcolor: side === "home" ? "#e5f3ff" : "#edf0f6",
                        borderRadius: "18px",
                        p: 0.75,
                        minWidth: 0,
                      }}
                    >
                      <Typography
                        sx={{ textAlign: "center", fontSize: 11, color: "#52677b" }}
                      >
                        {side === "home" ? "Hemmalag" : "Bortalag"}
                      </Typography>
                      <Typography
                        sx={{
                          height: 36,
                          flexShrink: 0,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          textAlign: "center",
                          fontSize: 14,
                          lineHeight: 1.25,
                          fontWeight: 750,
                          overflowWrap: "anywhere",
                        }}
                      >
                        <Box
                          component="span"
                          title={teamName(side)}
                          sx={{
                            display: "-webkit-box",
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: "vertical",
                            overflow: "hidden",
                          }}
                        >
                          {teamName(side)}
                        </Box>
                      </Typography>
                      <Typography
                        aria-label={`${side === "home" ? "Hemma" : "Borta"} skott`}
                        sx={{
                          fontSize: "clamp(50px,15vw,64px)",
                          textAlign: "center",
                          lineHeight: 1.2,
                          fontWeight: 800,
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        {currentCount(side)}
                      </Typography>
                      <Button
                        variant="contained"
                        sx={{
                          ...primary,
                          minHeight: 76,
                          fontSize: 20,
                          touchAction: "manipulation",
                        }}
                        disabled={!canCount(side)}
                        onClick={() => void tap(side)}
                      >
                        + Skott
                      </Button>
                      <Button
                        variant="text"
                        sx={{
                          borderRadius: "12px",
                          minHeight: 44,
                          color: "#52677b",
                          touchAction: "manipulation",
                        }}
                        disabled={!mine || !ownCount || !!session.seal_token || !!action}
                        onClick={() => void tap(side, true)}
                      >
                        − Ångra
                      </Button>
                      <Button
                        variant="outlined"
                        aria-label={`Byt ${side === "home" ? "hemma" : "borta"}målvakt`}
                        disabled={
                          !ready ||
                          !online ||
                          working ||
                          !!action ||
                          !!session.seal_token ||
                          !!local.pending.length
                        }
                        onClick={() => setGoalieSide(side)}
                        sx={{
                          minWidth: 0,
                          minHeight: 44,
                          borderRadius: "10px",
                          borderColor: "#c5d5e4",
                          color: "#52677b",
                          fontSize: 11,
                          lineHeight: 1.3,
                          textTransform: "none",
                          flexDirection: "column",
                          px: 0.75,
                        }}
                      >
                        <span>Byt målvakt</span>
                        <span>
                          {goalie(side)?.empty_net
                            ? "Välj målvakt"
                            : (goalie(side)?.label ?? "Välj målvakt")}{" "}
                        </span>
                      </Button>
                      {session.mode === "split" && (
                        <Typography sx={{ fontSize: 11, textAlign: "center" }}>
                          Räknas av Båsdörr {side === "home" ? 1 : 2}
                        </Typography>
                      )}
                    </Stack>
                  );
                })}
              </Box>
              <Box sx={{ ...card, p: 1 }}>
                <Typography
                  component="h2"
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 1,
                    fontSize: 16,
                    fontWeight: 750,
                  }}
                >
                  <GroupsOutlined fontSize="small" />
                  {period === 4 ? "Förlängning" : `Period ${period}`} · skott
                </Typography>
                <Box
                  sx={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr 1fr",
                    gap: 0.5,
                    mt: 0.75,
                  }}
                >
                  {rows}
                  <Box
                    sx={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 0.5,
                    }}
                  >
                    <Typography sx={{ fontWeight: 750, fontSize: 14 }}>
                      {session.mode === "both" && counters.length > 1 ? "Snitt" : "Skott"}
                    </Typography>
                    <Typography sx={{ fontWeight: 800 }}>
                      {suggestion("home").toLocaleString("sv-SE")} –{" "}
                      {suggestion("away").toLocaleString("sv-SE")}
                    </Typography>
                  </Box>
                </Box>
              </Box>
              <Box
                sx={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  px: 0.5,
                  gap: 1,
                }}
              >
                <Typography sx={{ fontSize: 13, color: "#52677b" }}>
                  Hela matchen · hemma – borta
                </Typography>
                <Typography
                  aria-label="Totala skott"
                  sx={{
                    fontWeight: 750,
                    fontVariantNumeric: "tabular-nums",
                    whiteSpace: "nowrap",
                  }}
                >
                  {total.home.toLocaleString("sv-SE")} –{" "}
                  {total.away.toLocaleString("sv-SE")}
                </Typography>
              </Box>
              <Button fullWidth sx={{ minHeight: 44 }} onClick={() => setView("summary")}>
                Visa skottstatistik
              </Button>
            </>
          )}
          {view === "settings" && (
            <>
              <Typography component="h2" sx={{ fontSize: 22, fontWeight: 800 }}>
                Gemensamt räkneläge
              </Typography>
              <Box role="radiogroup" aria-label="Räkneläge">
                {[
                  {
                    value: "both",
                    title: "Båda räknar båda lagen",
                    description: "Två oberoende räknare. Snittet avrundas till heltal.",
                  },
                  {
                    value: "split",
                    title: "Ett lag per båsdörr",
                    description: "Båsdörr 1 räknar hemma. Båsdörr 2 räknar borta.",
                  },
                  {
                    value: "single",
                    title: "En person räknar allt",
                    description: "En vald båsdörr räknar båda lagens skott.",
                  },
                ].map((option) => (
                  <Box
                    component="label"
                    key={option.value}
                    sx={{
                      display: "flex",
                      gap: 1,
                      p: 1.5,
                      borderRadius: 3,
                      bgcolor: mode === option.value ? "#e1f3ff" : "transparent",
                      my: 0.5,
                      cursor: "pointer",
                    }}
                  >
                    <Radio
                      checked={mode === option.value}
                      disabled={!!action}
                      onChange={() => setMode(option.value)}
                      name="shot-mode"
                    />
                    <Box>
                      <Typography sx={{ fontWeight: 750, fontSize: 15 }}>
                        {option.title}
                      </Typography>
                      <Typography sx={{ fontSize: 13, color: "#52677b" }}>
                        {option.description}
                      </Typography>
                    </Box>
                  </Box>
                ))}
              </Box>
              <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                Tidigare skott behålls vid byte av räkneläge.
              </Typography>
              <Button
                variant="contained"
                sx={primary}
                disabled={!online || working || !!action || !!local.pending.length}
                onClick={() =>
                  void act({ kind: "configure", mode, single_counter: selected })
                }
              >
                Använd räkneläge
              </Button>
            </>
          )}
          {view === "summary" && (
            <>
              <Typography component="h2" sx={{ fontSize: 22, fontWeight: 800 }}>
                Skottstatistik
              </Typography>
              <Typography sx={{ fontSize: 14, color: "text.secondary" }}>
                Skotten uppdateras automatiskt och visas på målvakten som fick skottet.
              </Typography>
              <GoalieShotSummary local={local} match={match} />
              <MatchShotSummary local={local} />
            </>
          )}
        </Stack>
      </DialogContent>
      <Box
        sx={{
          px: 2,
          pt: 0,
          pb: "calc(4px + env(safe-area-inset-bottom))",
          bgcolor: "#f7f9fc",
        }}
      >
        <Box
          role="status"
          sx={{
            maxWidth: 508,
            mx: "auto",
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            gap: 1,
            p: 0.5,
            borderRadius: 3,
            bgcolor: "transparent",
            color: error
              ? "#9e3427"
              : !online || local.pending.length
                ? "#795212"
                : "#146238",
            fontSize: 12,
          }}
        >
          {!online ? (
            <CloudOffOutlined fontSize="small" />
          ) : local.pending.length ? (
            <Sync fontSize="small" />
          ) : (
            <CheckCircleOutlined fontSize="small" />
          )}
          <strong>
            {!ready
              ? "Hämtar…"
              : !online
                ? "Offline"
                : local.pending.length
                  ? "Synkroniserar"
                  : error
                    ? "Kunde inte synkronisera"
                    : "Sparat"}
          </strong>
          <span>
            {error
              ? "Kontrollera anslutningen"
              : local.pending.length
                ? `${local.pending.length} väntar · sparade på mobilen`
                : !online
                  ? "Skotten sparas på mobilen"
                  : ""}
          </span>
        </Box>
      </Box>
      <Drawer
        sx={{ zIndex: (theme) => theme.zIndex.modal + 1 }}
        anchor="bottom"
        open={open && view === "count" && goalieSide !== null}
        onClose={() => setGoalieSide(null)}
        aria-labelledby="goalie-dialog-title"
        slotProps={{
          paper: {
            role: "dialog",
            "aria-modal": true,
            "aria-labelledby": "goalie-dialog-title",
            sx: {
              borderRadius: "16px 16px 0 0",
              bgcolor: "#f7f9fc",
              color: "#102b46",
              width: "100%",
              maxWidth: 540,
              mx: "auto",
              pb: "env(safe-area-inset-bottom)",
            },
          },
        }}
      >
        <DialogTitle
          id="goalie-dialog-title"
          sx={{ fontSize: 18, fontWeight: 800, pb: 1 }}
        >
          Byt {goalieSide === "home" ? "hemma" : "borta"}målvakt
        </DialogTitle>
        <DialogContent>
          {goalieSide &&
            goalieChoices(
              goalieSide,
              goalie(goalieSide)?.label ?? "",
              (value) => {
                const side = goalieSide;
                setGoalieSide(null);
                if (value !== goalie(side)?.label)
                  void act({ kind: "goalie", side, label: value, empty_net: false });
              },
              true,
            )}
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 1 }}>
          <Button sx={{ minHeight: 44 }} onClick={() => setGoalieSide(null)}>
            Avbryt
          </Button>
        </DialogActions>
      </Drawer>
    </Dialog>
  );
}
