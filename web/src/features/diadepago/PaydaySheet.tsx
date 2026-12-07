"use client";

import { useId, useState } from "react";
import { BotonPrincipal, CLASE_ENLACE } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { INPUT_CLASS } from "@/components/ui/Field";
import { Filtro } from "@/components/ui/Filtro";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { Sheet } from "@/components/ui/Sheet";
import {
  WEEKDAYS,
  dueDateLabel,
  paydayLabel,
  paydayReady,
  paydayRequest,
  type Frequency,
  type PaydayChoice,
} from "@/lib/payday";
import { dayOfMonth } from "@/lib/time";
import type { Payday } from "@/lib/types";

/** Lo que viaja en PUT …/payday. `frequency: null` lo quita. */
export type PaydayBody =
  | { readonly frequency: null }
  | (ReturnType<typeof paydayRequest> & { readonly consentConfirmed?: boolean });

interface Props {
  readonly open: boolean;
  readonly payday: Payday | null;
  /** Quién lo fija: la tienda confirma la autorización; el cliente la da al encenderlo. */
  readonly who: "store" | "customer";
  readonly firstName: string;
  /** A dónde llega el cobro: «55******01» o «terminado en 0101». */
  readonly phoneHint: string;
  readonly onSave: (body: PaydayBody) => Promise<void>;
  readonly onClose: () => void;
}

const FREQUENCIES: ReadonlyArray<readonly [Frequency, string]> = [
  ["WEEKLY", "Cada semana"],
  ["BIWEEKLY", "Cada quincena"],
  ["MONTHLY", "Cada mes"],
];
const MONTH_DAYS = Array.from({ length: 28 }, (_, index) => index + 1);

/** Fijar, cambiar o quitar el día de pago, y encender o apagar el cobro automático. */
export function PaydaySheet({ open, payday, who, firstName, phoneHint, onSave, onClose }: Props) {
  const store = who === "store";
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={store ? `Día de pago de ${firstName}` : "Tu día de pago"}
      description={
        store
          ? "El día en que acostumbra pagar. Ese día aparece en «Hoy cobran»."
          : "El día en que acostumbras pagar en la tienda."
      }
    >
      {open && (
        <Editor
          payday={payday}
          store={store}
          firstName={firstName}
          phoneHint={phoneHint}
          onSave={onSave}
        />
      )}
    </Sheet>
  );
}

function Editor({
  payday,
  store,
  firstName,
  phoneHint,
  onSave,
}: Pick<Props, "payday" | "firstName" | "phoneHint" | "onSave"> & { store: boolean }) {
  const monthId = useId();
  const consentId = useId();
  const [frequency, setFrequency] = useState<Frequency>(payday?.frequency ?? "WEEKLY");
  const [weekday, setWeekday] = useState<number | null>(
    payday?.frequency === "WEEKLY" && typeof payday.day === "number" ? payday.day : null,
  );
  const [monthDay, setMonthDay] = useState<number | "LAST">(
    payday?.frequency === "MONTHLY" && payday.day !== null ? payday.day : 1,
  );
  const [autoPush, setAutoPush] = useState(payday?.autoPush ?? false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<unknown>(null);

  const choice: PaydayChoice = {
    frequency,
    day: frequency === "WEEKLY" ? weekday : frequency === "MONTHLY" ? monthDay : null,
  };
  const ready = paydayReady(choice);
  // La tienda solo enciende el cobro automático si confirma que el cliente lo autorizó.
  const needsConsent = store && autoPush && !payday?.autoPush;

  const run = async (kind: "save" | "remove", body: PaydayBody) => {
    if (busy) return;
    setBusy(kind);
    setError(null);
    try {
      await onSave(body);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  };
  const save = () =>
    run("save", {
      ...paydayRequest(choice, autoPush),
      ...(needsConsent ? { consentConfirmed: consent } : {}),
    });

  return (
    <div className="grid gap-5 pb-5">
      <div role="group" aria-label="Cada cuánto" className="flex flex-wrap gap-2">
        {FREQUENCIES.map(([value, label]) => (
          <Filtro key={value} selected={frequency === value} onClick={() => setFrequency(value)}>
            {label}
          </Filtro>
        ))}
      </div>

      {frequency === "WEEKLY" && (
        <div role="group" aria-label="Qué día de la semana" className="flex flex-wrap gap-1">
          {WEEKDAYS.map(([number, letter, name]) => (
            <Filtro
              key={number}
              selected={weekday === number}
              onClick={() => setWeekday(number)}
              aria-label={name}
              className="min-w-10 flex-1 px-0"
            >
              <span aria-hidden>{letter}</span>
            </Filtro>
          ))}
        </div>
      )}
      {frequency === "BIWEEKLY" && (
        <p className="text-tinta-suave">Los días 15 y el último de cada mes.</p>
      )}
      {frequency === "MONTHLY" && (
        <div className="grid gap-2">
          <label htmlFor={monthId} className="text-etiqueta text-tinta">
            Qué día del mes
          </label>
          <select
            id={monthId}
            value={String(monthDay)}
            onChange={(event) =>
              setMonthDay(event.target.value === "LAST" ? "LAST" : Number(event.target.value))
            }
            className={INPUT_CLASS}
          >
            {MONTH_DAYS.map((day) => (
              <option key={day} value={day}>
                Día {day}
              </option>
            ))}
            <option value="LAST">Último día del mes</option>
          </select>
        </div>
      )}

      <div className="grid gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3">
        <label className="flex min-h-toque cursor-pointer items-center gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-nombre">
              {store ? "Mandarle el cobro ese día" : "Recibir el cobro en mi celular ese día"}
            </span>
            <span className="block text-nota text-tinta-suave">
              {store
                ? `Le llega a la app de su banco, al ${phoneHint}, por todo lo que deba. Máximo dos veces ese día.`
                : `Te llega a la app de tu banco, al celular ${phoneHint}, por lo que debas ese día. Tú decides si lo aceptas, y puedes apagarlo cuando quieras.`}
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={autoPush}
            onChange={(event) => setAutoPush(event.target.checked)}
            className="size-6 shrink-0"
          />
        </label>
        {needsConsent && (
          <label
            htmlFor={consentId}
            className="flex min-h-toque cursor-pointer items-center gap-3 rounded-radio-sm bg-amarillo-tenue px-3 py-2"
          >
            <input
              id={consentId}
              type="checkbox"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
              className="size-6 shrink-0"
            />
            <span className="text-etiqueta text-tinta">{firstName} me lo autorizó</span>
          </label>
        )}
        {store && payday?.autoPush && payday.autoPushConsentAt !== null && autoPush && (
          <p className="text-nota text-tinta-suave">
            Autorizado el {dayOfMonth(payday.autoPushConsentAt)}.
          </p>
        )}
      </div>

      <ErrorNote error={error} />
      <BotonPrincipal
        busy={busy === "save"}
        disabled={!ready || busy !== null || (needsConsent && !consent)}
        onClick={() => void save()}
      >
        {!ready
          ? "Elige el día"
          : needsConsent && !consent
            ? "Confirma que lo autorizó"
            : `Guardar: ${paydayLabel(choice)}`}
      </BotonPrincipal>
      {payday && (
        <button
          type="button"
          className={`${CLASE_ENLACE} justify-self-start`}
          disabled={busy !== null}
          onClick={() => void run("remove", { frequency: null })}
        >
          Quitar el día de pago
        </button>
      )}
    </div>
  );
}

/** El día de pago dicho en una línea, con su próxima fecha y su cobro automático. */
export function PaydaySummary({ payday, own = false }: { payday: Payday; own?: boolean }) {
  const label = paydayLabel(payday);
  return (
    <div className="grid justify-items-start gap-1">
      <p className="text-nombre break-words">
        {own ? `Tu día de pago: ${label}` : label.charAt(0).toUpperCase() + label.slice(1)}
      </p>
      {payday.nextDueDate && (
        <p className="text-nota text-tinta-suave">Próximo: {dueDateLabel(payday.nextDueDate)}</p>
      )}
      {payday.autoPush ? (
        <PastillaEstado tono="espera">
          {own ? "Ese día te llega el cobro a tu celular" : "Ese día se le manda el cobro"}
        </PastillaEstado>
      ) : (
        <PastillaEstado tono="neutral">Sin cobro automático</PastillaEstado>
      )}
    </div>
  );
}
