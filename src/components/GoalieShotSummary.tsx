import {
  Box,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { goalieShotRows, type ShotLocal } from "../lib/shots";
import type { Match } from "../lib/types";

export default function GoalieShotSummary({
  local,
  match,
}: {
  local: ShotLocal;
  match: Match;
}) {
  const overtime =
    local.period === 4 ||
    [...local.snapshot.events, ...local.pending].some((e) => e.period === 4);
  const periods = overtime ? [1, 2, 3, 4] : [1, 2, 3];
  const number = (value: number) => value.toLocaleString("sv-SE");
  return (
    <Stack spacing={2}>
      {["home", "away"].map((side) => {
        const team = side === "home" ? match.home_team : match.away_team;
        const rows = goalieShotRows(local, side);
        return (
          <Box
            key={side}
            sx={{
              bgcolor: "#fff",
              border: "1px solid #e2eaf2",
              borderRadius: "16px",
              p: 1.5,
            }}
          >
            <Typography component="h3" sx={{ fontSize: 16, fontWeight: 750, mb: 1 }}>
              Skott mot {team}s målvakter
            </Typography>
            <Table
              size="small"
              aria-label={`Skott mot ${team}s målvakter`}
              sx={{
                "& th, & td": { px: 0.5, py: 1, fontSize: 12 },
                "& td": { fontVariantNumeric: "tabular-nums" },
              }}
            >
              <TableHead>
                <TableRow>
                  <TableCell>Målvakt</TableCell>
                  {periods.map((p) => (
                    <TableCell key={p} align="right">
                      {p === 4 ? "FL" : `P${p}`}
                    </TableCell>
                  ))}
                  <TableCell align="right">Totalt</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.label}>
                    <TableCell component="th" scope="row">
                      {row.label}
                    </TableCell>
                    {periods.map((p) => (
                      <TableCell key={p} align="right">
                        {number(row.periods[p - 1])}
                      </TableCell>
                    ))}
                    <TableCell align="right" sx={{ fontWeight: 800 }}>
                      {number(row.total)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow
                  sx={{
                    "& th, & td": { fontWeight: 800, color: "#102b46", borderBottom: 0 },
                  }}
                >
                  <TableCell component="th" scope="row">
                    Totalt
                  </TableCell>
                  {periods.map((p) => (
                    <TableCell key={p} align="right">
                      {number(rows.reduce((sum, row) => sum + row.periods[p - 1], 0))}
                    </TableCell>
                  ))}
                  <TableCell align="right">
                    {number(rows.reduce((sum, row) => sum + row.total, 0))}
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </Box>
        );
      })}
    </Stack>
  );
}
