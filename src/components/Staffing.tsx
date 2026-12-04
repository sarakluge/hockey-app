import { useId, useState } from "react";
import { Add, MoreHoriz } from "@mui/icons-material";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
} from "@mui/material";

const badgeSx = {
  display: "flex",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: "6px",
  width: "100%",
  minWidth: 0,
  height: "32px",
  boxSizing: "border-box",
  padding: "6px 8px",
  borderRadius: "6px",
  textAlign: "right",
  font: "inherit",
  lineHeight: "20px",
} as const;
const labelSx = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;
const interactiveSx = {
  "&:hover": { filter: "brightness(0.97)" },
  "&.Mui-focusVisible": {
    outline: "2px solid",
    outlineColor: "primary.main",
    outlineOffset: 2,
  },
  "&.Mui-disabled": { opacity: 0.6 },
};
import SelectField from "./SelectField";
import { roleIcon } from "../lib/roleIcons";
import { eligible, ROLES, type Data, type Match, type Role } from "../lib/types";

interface StaffingProps {
  match: Match;
  data: Data;
  busy?: boolean;
  claimFamilyId?: string | null;
  onRelease?: (matchId: string, role: Role) => Promise<string | null>;
  onClaim?: (matchId: string, role: Role) => Promise<void>;
  onAssign?: (matchId: string, role: Role, familyId: string) => Promise<void>;
}

export default function Staffing({
  match,
  data,
  busy,
  onAssign,
  claimFamilyId,
  onClaim,
  onRelease,
}: StaffingProps) {
  const [releaseRole, setReleaseRole] = useState<Role | null>(null);
  const dialogId = useId();
  const [releaseError, setReleaseError] = useState("");
  const canRelease = (role: Role) => {
    const assignment = data.assignments.find(
      (a) => a.match_id === match.id && a.role === role,
    );
    return (
      !!claimFamilyId &&
      assignment?.family_id === claimFamilyId &&
      data.families.some((f) => f.id === assignment.family_id) &&
      ROLES.some(
        (r) => !data.assignments.some((a) => a.match_id === match.id && a.role === r),
      ) &&
      !data.replacementSearches.some(
        (s) => s.match_id === match.id && s.role === role && s.status === "searching",
      ) &&
      !!onRelease &&
      match.status === "scheduled" &&
      !!match.starts_at &&
      Date.parse(match.starts_at) >
        (match.id.startsWith("demo:") ? Date.parse("2026-11-05T12:00:00Z") : Date.now())
    );
  };
  return (
    <>
      <Box sx={{ display: "grid", gap: "6px", ...(onAssign ? { my: 2.5 } : {}) }}>
        {onAssign && data.unavailability.some((item) => item.match_id === match.id) && (
          <Alert severity="warning">
            Inte tillgängliga:{" "}
            {data.families
              .filter((family) =>
                data.unavailability.some(
                  (item) => item.match_id === match.id && item.family_id === family.id,
                ),
              )
              .map((family) => family.name)
              .join(", ")}
            . Befintliga pass behöver ändras manuellt.
          </Alert>
        )}
        {ROLES.map((role) => {
          const assignment = data.assignments.find(
            (item) => item.match_id === match.id && item.role === role,
          );
          const family = data.families.find((item) => item.id === assignment?.family_id);
          const Icon = roleIcon(role);

          return (
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: "24px minmax(90px, 1fr) minmax(0, 1.3fr)",
                alignItems: "center",
                gap: "8px",
                fontSize: "0.875rem",
                minHeight: "34px",
                "& > svg": { color: "#28537e" },
                "@media (max-width: 400px)": {
                  fontSize: "0.8125rem",
                  gridTemplateColumns: "20px minmax(90px, 1fr) minmax(0, 1.2fr)",
                  gap: "6px",
                },
                ...(onAssign
                  ? {
                      gridTemplateColumns: "24px minmax(90px, 0.6fr) minmax(0, 1.4fr)",
                      "@media (max-width: 400px)": {
                        gridTemplateColumns: "20px 1fr",
                        fontSize: "0.8125rem",
                        gap: "6px",
                        "& > .MuiFormControl-root": { gridColumn: 2 },
                      },
                    }
                  : {}),
              }}
              key={role}
            >
              <Icon sx={{ fontSize: 21 }} aria-hidden="true" />
              <Box component="span" sx={{ fontWeight: "600" }}>
                {role}
              </Box>
              {onAssign ? (
                <SelectField
                  label={role}
                  value={family?.id || ""}
                  disabled={
                    busy ||
                    !!assignment?.locked ||
                    match.status === "finished" ||
                    (!!match.starts_at && Date.parse(match.starts_at) <= Date.now())
                  }
                  onChange={(event) => void onAssign(match.id, role, event.target.value)}
                >
                  <option value="">Ej tillsatt</option>
                  {data.families
                    .filter((item) => eligible(item, role))
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {data.unavailability.some(
                          (entry) =>
                            entry.match_id === match.id && entry.family_id === item.id,
                        )
                          ? " – inte tillgänglig"
                          : ""}
                      </option>
                    ))}
                </SelectField>
              ) : canRelease(role) ? (
                <ButtonBase
                  sx={{
                    ...badgeSx,
                    ...interactiveSx,
                    bgcolor: "#e3efff",
                    color: "text.primary",
                  }}
                  disabled={busy}
                  title={family?.name}
                  aria-label={`${family?.name}, ${role}, hantera pass`}
                  aria-haspopup="dialog"
                  onClick={() => {
                    setReleaseError("");
                    setReleaseRole(role);
                  }}
                >
                  <Box component="span" sx={labelSx}>
                    {family?.name}
                  </Box>
                  <MoreHoriz
                    sx={{ fontSize: 16, flexShrink: 0, color: "text.secondary" }}
                  />
                </ButtonBase>
              ) : !family &&
                onClaim &&
                claimFamilyId &&
                match.status === "scheduled" &&
                !!match.starts_at &&
                Date.parse(match.starts_at) >
                  (match.id.startsWith("demo:")
                    ? Date.parse("2026-11-05T12:00:00Z")
                    : Date.now()) &&
                !match.missing_from_source &&
                data.families.some((f) => f.id === claimFamilyId && eligible(f, role)) &&
                !data.unavailability.some(
                  (u) => u.match_id === match.id && u.family_id === claimFamilyId,
                ) ? (
                <ButtonBase
                  sx={{
                    ...badgeSx,
                    ...interactiveSx,
                    bgcolor: "#fff8e8",
                    color: "#885400",
                  }}
                  disabled={busy}
                  aria-label={`Ta passet ${role}`}
                  onClick={() => void onClaim(match.id, role)}
                >
                  <Add sx={{ fontSize: 16, flexShrink: 0 }} />
                  <Box component="span" sx={labelSx}>
                    Ta passet
                  </Box>
                </ButtonBase>
              ) : (
                <Box
                  component="span"
                  sx={{
                    ...badgeSx,
                    bgcolor:
                      family?.id === claimFamilyId
                        ? "#e3efff"
                        : family
                          ? "#f3f6fa"
                          : "#fff8e8",
                    color: family ? "text.primary" : "#885400",
                  }}
                  title={family?.name}
                >
                  <Box component="span" sx={labelSx}>
                    {family?.name || "Ej tillsatt"}
                  </Box>
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
      <Dialog
        open={releaseRole !== null}
        onClose={() => {
          if (!busy) setReleaseRole(null);
        }}
        aria-labelledby={`${dialogId}-title`}
        aria-describedby={`${dialogId}-description`}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle id={`${dialogId}-title`}>Ångra bokningen?</DialogTitle>
        <DialogContent>
          <DialogContentText id={`${dialogId}-description`}>
            Vill du lämna passet {releaseRole}? Det blir då ledigt för en annan familj att
            ta.
          </DialogContentText>
          {releaseError && (
            <Alert severity="error" role="alert" sx={{ mt: 2 }}>
              {releaseError}
            </Alert>
          )}
          {releaseRole && !canRelease(releaseRole) && (
            <Alert severity="info" sx={{ mt: 2 }}>
              Passet kan inte längre ångras här. Använd Hitta ersättare.
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={() => setReleaseRole(null)}>
            Behåll passet
          </Button>
          <Button
            disabled={busy || !releaseRole || !canRelease(releaseRole)}
            onClick={async () => {
              if (!releaseRole || !canRelease(releaseRole)) return;
              setReleaseError("");
              const error = await onRelease?.(match.id, releaseRole);
              if (error) setReleaseError(error);
              else setReleaseRole(null);
            }}
          >
            Ångra bokningen
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
