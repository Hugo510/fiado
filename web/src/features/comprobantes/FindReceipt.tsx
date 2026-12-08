"use client";

import { completeTourStep } from "@/lib/demo";
import { useState, type FormEvent } from "react";
import { BotonSecundario } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { Folio } from "@/components/ui/Folio";
import { TarjetaComprobante } from "@/components/ui/TarjetaComprobante";
import { useSession } from "@/features/sesion/SessionProvider";
import { ApiError } from "@/lib/api";
import { formatFolioInput, isCompleteFolio } from "@/lib/receipts";
import type { Receipt } from "@/lib/types";

type Result =
  | { readonly kind: "found"; readonly receipt: Receipt }
  | { readonly kind: "missing"; readonly folio: string };

/**
 * «Buscar comprobante»: alguien enseña una captura y la tienda teclea su folio.
 * La respuesta sale de la consulta en vivo, nunca de lo que se ve en la captura.
 */
export function FindReceipt() {
  const { api } = useSession();
  const [folio, setFolio] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const complete = isCompleteFolio(folio);

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const found = await api<{ receipt: Receipt }>(
        `/api/receipts?folio=${encodeURIComponent(folio)}`,
      );
      setResult({ kind: "found", receipt: found.receipt });
      completeTourStep("comprobar");
    } catch (failure) {
      const absent =
        failure instanceof ApiError &&
        (failure.code === "RECEIPT_NOT_FOUND" || failure.code === "INVALID_FOLIO");
      if (absent) setResult({ kind: "missing", folio });
      else setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="buscar-comprobante" className="grid gap-3 pt-2">
      <h2 id="buscar-comprobante" className="text-etiqueta text-tinta-suave">
        Buscar comprobante
      </h2>
      <form onSubmit={search} noValidate className="grid gap-3">
        <Field
          label="Folio del comprobante"
          hint={
            <>
              Está en el comprobante y empieza con F. Ejemplo: <Folio>F-7K2Q-93XH</Folio>.
            </>
          }
          value={folio}
          onChange={(event) => {
            setFolio(formatFolioInput(event.target.value));
            setResult(null);
          }}
          placeholder="F-0000-0000"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          maxLength={11}
          enterKeyHint="search"
        />
        <BotonSecundario type="submit" busy={busy} disabled={!complete}>
          {complete ? <>Comprobar <Folio>{folio}</Folio></> : "Comprobar el folio"}
        </BotonSecundario>
      </form>
      <ErrorNote error={error} />
      <div aria-live="polite" className="grid gap-3">
        {result?.kind === "found" && (
          <>
            <p className="text-subtitulo text-verde">Válido. Este pago sí se recibió.</p>
            <TarjetaComprobante receipt={result.receipt} />
          </>
        )}
        {result?.kind === "missing" && (
          <div className="grid gap-1 rounded-radio border-(length:--borde-ancho) border-amarillo bg-amarillo-tenue p-3">
            <p className="text-subtitulo">No encontramos este comprobante</p>
            <p>
              Puede ser falso. Ningún pago de este negocio tiene el folio <Folio>{result.folio}</Folio>. Revisa
              que esté bien escrito.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
