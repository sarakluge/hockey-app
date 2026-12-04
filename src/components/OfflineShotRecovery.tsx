import { useEffect, useState } from "react";
import { Box, Button, Typography } from "@mui/material";
import type { HockeyApp } from "../hooks/useHockeyApp";
import { configuredTeamId, supabase } from "../lib/supabase";
import { readShots, storedShotMatches, type ShotLocal } from "../lib/shots";
import ShotCounter from "./ShotCounter";

// Only the already opened counters can be used offline. Server access is rechecked on sync.
export default function OfflineShotRecovery({ app }: { app: HockeyApp }) {
  const [records, setRecords] = useState<ShotLocal[]>([]);
  const [user, setUser] = useState("");
  const [selected, setSelected] = useState("");
  useEffect(() => {
    let active = true;
    async function restore() {
      const session = await supabase?.auth.getSession();
      const id = session?.data.session?.user.id;
      if (!id || !configuredTeamId) return;
      const matches = await storedShotMatches(configuredTeamId, id);
      const values = await Promise.all(
        matches.map((m) => readShots(`${configuredTeamId}:${m}:${id}`)),
      );
      if (active) {
        setUser(id);
        setRecords(values.filter((v) => v.match && v.team));
      }
    }
    void restore().catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return (
    <Box sx={{ p: 3 }}>
      <Typography variant="h5">Skott på mål · Offline</Typography>
      <Typography sx={{ my: 2, fontSize: 14, color: "text.secondary" }}>
        Tidigare öppnade räknare kan fortsätta användas. Skotten synkroniseras när
        anslutningen är tillbaka.
      </Typography>
      {records.length === 0 && (
        <Typography>
          Ingen tidigare öppnad räknare tillgänglig för den sparade inloggningen.
          Återanslut för att öppna en match.
        </Typography>
      )}
      {records.map((value) => (
        <Box key={value.match!.id} sx={{ my: 2 }}>
          <Button variant="contained" onClick={() => setSelected(value.match!.id)}>
            {value.match!.home_team} – {value.match!.away_team}: Räkna skott
          </Button>
          <ShotCounter
            app={{ ...app, userId: user, team: value.team!, demo: false }}
            match={value.match!}
            open={selected === value.match!.id}
            onClose={() => setSelected("")}
          />
        </Box>
      ))}
    </Box>
  );
}
