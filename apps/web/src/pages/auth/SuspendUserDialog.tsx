import { Trans, useLingui } from "@lingui/react/macro";
import { localDateOfDay } from "@rakazo/core";
import { Field, FieldLabel, Input, OptionSelect } from "@rakazo/ui-web";
import { useId, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";

type Length = "1" | "7" | "30" | "date";

function daysFromNow(days: number): Date {
  const end = new Date();
  end.setDate(end.getDate() + days);
  return end;
}

/** YYYY-MM-DD of the first day a suspension can end on. */
function tomorrow(): string {
  const day = daysFromNow(1);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** Asks how long to suspend someone. A picked day ends the suspension as that day starts. */
export function SuspendUserDialog({
  name,
  busy,
  onCancel,
  onSuspend,
}: {
  name: string;
  busy: boolean;
  onCancel: () => void;
  onSuspend: (until: Date) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const [length, setLength] = useState<Length>("7");
  const [day, setDay] = useState("");
  const earliest = tomorrow();
  const valid = length !== "date" || day >= earliest;
  return (
    <ConfirmDialog
      title={t`Suspend ${name}?`}
      description={t`They're signed out, their runs stop, and they can't sign in until the suspension ends. They keep their shared spaces.`}
      confirmLabel={t`Suspend`}
      busy={busy}
      confirmDisabled={!valid}
      onCancel={onCancel}
      onConfirm={() =>
        onSuspend(length === "date" ? localDateOfDay(day) : daysFromNow(Number(length)))
      }
    >
      <Field>
        <FieldLabel htmlFor={`${id}-length`}>
          <Trans>Suspend for</Trans>
        </FieldLabel>
        <OptionSelect
          id={`${id}-length`}
          value={length}
          options={[
            { value: "1", label: t`1 day` },
            { value: "7", label: t`7 days` },
            { value: "30", label: t`30 days` },
            { value: "date", label: t`Until a date` },
          ]}
          onValueChange={setLength}
        />
      </Field>
      {length === "date" ? (
        <Field>
          <FieldLabel htmlFor={`${id}-day`}>
            <Trans>Access returns on</Trans>
          </FieldLabel>
          <Input
            id={`${id}-day`}
            type="date"
            min={earliest}
            value={day}
            onChange={(event) => setDay(event.target.value)}
          />
        </Field>
      ) : null}
    </ConfirmDialog>
  );
}
