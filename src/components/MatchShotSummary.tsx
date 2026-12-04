import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { matchShotPeriods, matchShotTotals, type ShotLocal } from "../lib/shots";

export default function MatchShotSummary({ local }: { local: ShotLocal }) {
  const periods = matchShotPeriods(local);
  const total = matchShotTotals(local);
  const overtime =
    local.period === 4 ||
    local.snapshot.events.some((e) => e.period === 4) ||
    local.pending.some((e) => e.period === 4);
  const number = (value: number) => value.toLocaleString("sv-SE");
  return (
    <Box
      sx={{ bgcolor: "#fff", border: "1px solid #e2eaf2", borderRadius: "16px", p: 2 }}
    >
      <Typography component="h2" sx={{ fontSize: 17, fontWeight: 800, mb: 1 }}>
        Skott hela matchen
      </Typography>
      <Table
        size="small"
        aria-label="Skott per period och totalt"
        sx={{
          "& th, & td": { px: 1, py: 1, fontSize: 13 },
          "& td:not(:first-of-type)": { fontVariantNumeric: "tabular-nums" },
        }}
      >
        <TableHead>
          <TableRow>
            <TableCell>Period</TableCell>
            <TableCell align="right">Hemma</TableCell>
            <TableCell align="right">Borta</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {periods
            .filter((row) => row.period !== 4 || overtime)
            .map((row) => (
              <TableRow key={row.period}>
                <TableCell component="th" scope="row">
                  {row.period === 4 ? "Förlängning" : `Period ${row.period}`}
                </TableCell>
                <TableCell align="right">{number(row.home)}</TableCell>
                <TableCell align="right">{number(row.away)}</TableCell>
              </TableRow>
            ))}
        </TableBody>
        <TableFooter>
          <TableRow
            aria-label="Totala skott"
            sx={{
              bgcolor: "#e8f4ff",
              "& th, & td": {
                color: "#102b46",
                fontSize: 17,
                fontWeight: 800,
                borderBottom: 0,
              },
            }}
          >
            <TableCell component="th" scope="row">
              Totalt
            </TableCell>
            <TableCell align="right">{number(total.home)}</TableCell>
            <TableCell align="right">{number(total.away)}</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </Box>
  );
}
