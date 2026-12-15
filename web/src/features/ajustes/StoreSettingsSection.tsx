"use client";

import { useState, type FormEvent } from "react";
import { BotonSecundario } from "@/components/ui/botones";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { Interruptor } from "@/components/ui/Interruptor";
import { Selector } from "@/components/ui/Selector";
import { useToast } from "@/components/ui/Toasts";
import { useSession } from "@/features/sesion/SessionProvider";
import { formatCents, parsePesos, sanitizePesosInput } from "@/lib/money";
import { PAYDAY_HOURS, hourLabel } from "@/lib/payday";
import type { StoreSettings } from "@/lib/types";
import { useResource } from "@/lib/useResource";

const HOUR_OPTIONS = PAYDAY_HOURS.map((hour) => [hour, hourLabel(hour)] as const);

/** Ajustes del negocio: Mi cuenta encendida o apagada y el abono mínimo. Solo del dueño. */
export function StoreSettingsSection() {
  const { api, refresh } = useSession();
  const toast = useToast();
  const loaded = useResource("settings", () => api<{ settings: StoreSettings }>("/api/settings"));
  const [saved, setSaved] = useState<StoreSettings | null>(null);
  const [minimum, setMinimum] = useState<string | null>(null);
  const [pendingAccount, setPendingAccount] = useState<boolean | null>(null);
  const [pendingLink, setPendingLink] = useState<boolean | null>(null);
  const [pendingLimits, setPendingLimits] = useState<boolean | null>(null);
  const [hours, setHours] = useState<{ first: number; retry: number } | null>(null);
  const [busy, setBusy] = useState<"account" | "link" | "limits" | "minimum" | "hours" | null>(null);
  const [error, setError] = useState<unknown>(null);

  const settings = saved ?? loaded.data?.settings;
  const typed = minimum ?? (settings ? (settings.minPartialCents / 100).toFixed(2) : "");
  const cents = parsePesos(typed);
  const invalid = cents === null || cents < 100 || cents > 100_000;

  const save = async (kind: "account" | "link" | "limits" | "minimum" | "hours", body: Partial<StoreSettings>) => {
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
  const linkOn = pendingLink ?? settings?.paymentLinkEnabled ?? false;
  const toggleLink = async (enabled: boolean) => {
    if (busy) return;
    setPendingLink(enabled);
    const done = await save("link", { paymentLinkEnabled: enabled });
    setPendingLink(null);
    if (done) {
      toast(enabled ? "Link de pago encendido" : "Link de pago apagado");
      // La sesión guarda si la hoja de cobro ofrece el link.
      void refresh();
    }
  };
  const limitsOn = pendingLimits ?? settings?.creditLimitsEnabled ?? true;
  const toggleLimits = async (enabled: boolean) => {
    if (busy) return;
    setPendingLimits(enabled);
    const done = await save("limits", { creditLimitsEnabled: enabled });
    setPendingLimits(null);
    if (done) {
      toast(enabled ? "Límites de crédito encendidos" : "Límites de crédito apagados");
      // La sesión guarda si la libreta muestra y aplica los límites.
      void refresh();
    }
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
          <Interruptor
            className="rounded-radio border-(length:--borde-ancho) border-borde p-3"
            title="Mi cuenta para clientes"
            note={
              accountOn
                ? "Cada cliente ve su cuenta con su enlace."
                : "Ningún enlace de cliente abre."
            }
            checked={accountOn}
            busy={busy === "account"}
            onChange={(enabled) => void toggleAccount(enabled)}
          />
          <Interruptor
            className="rounded-radio border-(length:--borde-ancho) border-borde p-3"
            title="Link de pago al cobrar"
            note={
              linkOn
                ? "Al cobrar se ofrece «Crear un link de pago». La página de pey puede aceptar tarjeta."
                : "Al cobrar solo se ofrecen el código y la solicitud al celular."
            }
            checked={linkOn}
            busy={busy === "link"}
            onChange={(enabled) => void toggleLink(enabled)}
          />
          <Interruptor
            className="rounded-radio border-(length:--borde-ancho) border-borde p-3"
            title="Límite de crédito por cliente"
            note={
              limitsOn
                ? "A quien le fijes un límite, nadie le puede fiar de más. Se fija en la cuenta de cada cliente."
                : "Ningún límite se aplica ni se muestra. Los que fijaste se conservan."
            }
            checked={limitsOn}
            busy={busy === "limits"}
            onChange={(enabled) => void toggleLimits(enabled)}
          />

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
              <Selector
                label="Primer cobro"
                title="Hora del primer cobro"
                value={first}
                options={HOUR_OPTIONS}
                onChange={(hour) => setHours({ first: hour, retry })}
              />
              <Selector
                label="Segundo cobro"
                title="Hora del segundo cobro"
                value={retry}
                options={HOUR_OPTIONS}
                invalid={hoursInvalid}
                onChange={(hour) => setHours({ first, retry: hour })}
              />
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
