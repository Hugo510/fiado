"use client";

import { useId, useState, type FormEvent } from "react";
import { BotonSecundario } from "@/components/ui/botones";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Field, INPUT_CLASS } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toasts";
import { useSession } from "@/features/sesion/SessionProvider";
import { formatCents, parsePesos, sanitizePesosInput } from "@/lib/money";
import { PAYDAY_HOURS, hourLabel } from "@/lib/payday";
import type { StoreSettings } from "@/lib/types";
import { useResource } from "@/lib/useResource";

/** Ajustes del negocio: Mi cuenta encendida o apagada y el abono mínimo. Solo del dueño. */
export function StoreSettingsSection() {
  const { api, refresh } = useSession();
  const toast = useToast();
  const loaded = useResource("settings", () => api<{ settings: StoreSettings }>("/api/settings"));
  const [saved, setSaved] = useState<StoreSettings | null>(null);
  const [minimum, setMinimum] = useState<string | null>(null);
  const [pendingAccount, setPendingAccount] = useState<boolean | null>(null);
  const [hours, setHours] = useState<{ first: number; retry: number } | null>(null);
  const firstId = useId();
  const retryId = useId();
  const [busy, setBusy] = useState<"account" | "minimum" | "hours" | null>(null);
  const [error, setError] = useState<unknown>(null);

  const settings = saved ?? loaded.data?.settings;
  const typed = minimum ?? (settings ? (settings.minPartialCents / 100).toFixed(2) : "");
  const cents = parsePesos(typed);
  const invalid = cents === null || cents < 100 || cents > 100_000;

  const save = async (kind: "account" | "minimum" | "hours", body: Partial<StoreSettings>) => {
    if (busy) return false;
    setBusy(kind);
    setError(null);
    try {
      const updated = await api<{ settings: StoreSettings }>("/api/settings", {
        method: "PUT",
        body,
      });
      setSaved(updated.settings);
      return true;
    } catch (failure) {
      setError(failure);
      return false;
    } finally {
      setBusy(null);
    }
  };
  // El interruptor responde al toque; si guardar falla, vuelve a donde estaba.
  const accountOn = pendingAccount ?? settings?.publicAccountEnabled ?? true;
  const toggleAccount = async (enabled: boolean) => {
    if (busy) return;
    setPendingAccount(enabled);
    const done = await save("account", { publicAccountEnabled: enabled });
    setPendingAccount(null);
    if (done) toast(enabled ? "Mi cuenta encendida" : "Mi cuenta apagada");
  };
  const saveMinimum = async (event: FormEvent) => {
    event.preventDefault();
    if (invalid || cents === null) return;
    if (await save("minimum", { minPartialCents: cents })) {
      setMinimum(null);
      toast(`Abono mínimo: ${formatCents(cents)}`);
      // La sesión guarda el mínimo que usa «Solo una parte».
      void refresh();
    }
  };

  const first = hours?.first ?? settings?.paydayHour ?? 10;
  const retry = hours?.retry ?? settings?.paydayRetryHour ?? 18;
  const hoursInvalid = retry <= first;
  const hoursChanged =
    settings !== undefined && (first !== settings.paydayHour || retry !== settings.paydayRetryHour);
  const saveHours = async (event: FormEvent) => {
    event.preventDefault();
    if (hoursInvalid || !hoursChanged) return;
    if (await save("hours", { paydayHour: first, paydayRetryHour: retry })) {
      setHours(null);
      toast(`Día de pago: cobros a las ${hourLabel(first)} y a las ${hourLabel(retry)}`);
    }
  };

  return (
    <section aria-labelledby="ajustes-negocio" className="grid gap-3">
      <h2 id="ajustes-negocio" className="pt-2 text-etiqueta text-tinta-suave">
        Ajustes del negocio
      </h2>
      {loaded.loading ? (
        <ListSkeleton rows={2} />
      ) : !settings ? (
        <LoadError error={loaded.error} onRetry={() => void loaded.reload()} />
      ) : (
        <>
          <label className="flex min-h-toque cursor-pointer items-center gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3">
            <span className="min-w-0 flex-1">
              <span className="block text-nombre">Mi cuenta para clientes</span>
              <span className="block text-nota text-tinta-suave">
                {accountOn
                  ? "Encendida: cada cliente ve su cuenta con su enlace."
                  : "Apagada: ningún enlace de cliente abre."}
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={accountOn}
              aria-busy={busy === "account" || undefined}
              onChange={(event) => void toggleAccount(event.target.checked)}
              className="size-6 shrink-0"
            />
          </label>

          <form
            onSubmit={saveMinimum}
            noValidate
            className="grid gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3"
          >
            <Field
              label="Abono mínimo, en pesos"
              hint="Lo menos que se puede cobrar en «Solo una parte». Cobrar todo no tiene mínimo."
              error={typed !== "" && invalid ? "Escribe un monto de $1.00 a $1,000.00." : null}
              value={typed}
              onChange={(event) => setMinimum(sanitizePesosInput(event.target.value))}
              inputMode="decimal"
              autoComplete="off"
              maxLength={8}
            />
            <BotonSecundario
              type="submit"
              busy={busy === "minimum"}
              disabled={invalid || cents === settings.minPartialCents}
            >
              {invalid || cents === null
                ? "Guardar el abono mínimo"
                : `Guardar abono mínimo de ${formatCents(cents)}`}
            </BotonSecundario>
          </form>

          <form
            onSubmit={saveHours}
            noValidate
            className="grid gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3"
          >
            <div className="grid gap-1">
              <p className="text-nombre">Cobro automático del día de pago</p>
              <p className="text-nota text-tinta-suave">
                A qué hora sale el cobro al celular de quien lo autorizó, y a qué hora se repite si
                no pagó. Nunca sale de 9 de la noche a 8 de la mañana.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-2">
                <label htmlFor={firstId} className="text-etiqueta text-tinta">
                  Primer cobro
                </label>
                <select
                  id={firstId}
                  value={first}
                  onChange={(event) => setHours({ first: Number(event.target.value), retry })}
                  className={INPUT_CLASS}
                >
                  {PAYDAY_HOURS.map((hour) => (
                    <option key={hour} value={hour}>
                      {hourLabel(hour)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-2">
                <label htmlFor={retryId} className="text-etiqueta text-tinta">
                  Segundo cobro
                </label>
                <select
                  id={retryId}
                  value={retry}
                  aria-invalid={hoursInvalid || undefined}
                  onChange={(event) => setHours({ first, retry: Number(event.target.value) })}
                  className={INPUT_CLASS}
                >
                  {PAYDAY_HOURS.map((hour) => (
                    <option key={hour} value={hour}>
                      {hourLabel(hour)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {hoursInvalid && (
              <p
                role="alert"
                className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta"
              >
                El segundo cobro va después del primero.
              </p>
            )}
            <BotonSecundario
              type="submit"
              busy={busy === "hours"}
              disabled={hoursInvalid || !hoursChanged}
            >
              {hoursInvalid
                ? "Guardar las horas"
                : `Guardar: ${hourLabel(first)} y ${hourLabel(retry)}`}
            </BotonSecundario>
          </form>
          <ErrorNote error={error} />
        </>
      )}
    </section>
  );
}
