"use client";

import { useState, type FormEvent } from "react";
import { BotonSecundario } from "@/components/ui/botones";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toasts";
import { useSession } from "@/features/sesion/SessionProvider";
import { formatCents, parsePesos, sanitizePesosInput } from "@/lib/money";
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
  const [busy, setBusy] = useState<"account" | "minimum" | null>(null);
  const [error, setError] = useState<unknown>(null);

  const settings = saved ?? loaded.data?.settings;
  const typed = minimum ?? (settings ? (settings.minPartialCents / 100).toFixed(2) : "");
  const cents = parsePesos(typed);
  const invalid = cents === null || cents < 100 || cents > 100_000;

  const save = async (kind: "account" | "minimum", body: Partial<StoreSettings>) => {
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
          <ErrorNote error={error} />
        </>
      )}
    </section>
  );
}
