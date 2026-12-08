import type { ReactNode } from "react";
import { paymentMethodLabel, type ReceiptVoice } from "@/lib/receipts";
import { dayAndTime } from "@/lib/time";
import type { ReceiptCard } from "@/lib/types";
import { Folio } from "./Folio";
import { Money } from "./Money";
import { PastillaEstado } from "./PastillaEstado";

/**
 * El comprobante de un pago confirmado por pey. Solo texto: sin logotipos de
 * CoDi, pey ni Banco de México. Lo que dice sale del servidor, nunca de la pantalla.
 * El de un pago simulado (tienda de demostración) lo dice y no menciona a CoDi.
 */
export function TarjetaComprobante({
  receipt,
  voz = "tienda",
}: {
  receipt: ReceiptCard;
  /** Quién lo lee: al cliente se le habla de tú. */
  voz?: ReceiptVoice;
}) {
  const own = voz === "cliente";
  const owes = (receipt.balanceAfterCents ?? 0) > 0;
  const demo = receipt.demo === true;
  return (
    <article
      aria-label={`Comprobante ${receipt.folio}`}
      className="relative mt-4 grid gap-3 rounded-radio-lg border-(length:--borde-ancho) border-tinta bg-fondo px-5 pt-7 pb-5 relieve relieve-lg relieve-tinta-plana"
    >
      <p className="absolute inset-x-0 -top-4 flex justify-center">
        {/* Un pago simulado nunca se presenta como confirmado por CoDi. */}
        {demo ? (
          <PastillaEstado tono="espera">De demostración</PastillaEstado>
        ) : (
          <PastillaEstado tono="corriente">Pago confirmado por CoDi</PastillaEstado>
        )}
      </p>
      <p className="text-center">
        <Money size="grande" acento cents={receipt.amountCents} />
      </p>
      {demo ? (
        <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-center text-etiqueta text-tinta">
          Pago de demostración. No se movió dinero.
        </p>
      ) : (
        <p className="text-center text-tinta-suave">
          El dinero llegó directo a la cuenta de {receipt.storeName}.
        </p>
      )}
      {receipt.late && (
        <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-center text-etiqueta text-tinta">
          Recibido fuera de tiempo: llegó cuando {own ? "tu" : voz === "publico" ? "el" : "su"} cobro
          ya había vencido.
        </p>
      )}
      <dl className="grid divide-y-(length:--borde-ancho) divide-borde">
        <Dato nombre="Folio">
          <Folio className="text-nombre tracking-wide">{receipt.folio}</Folio>
        </Dato>
        <Dato nombre="Fecha">{dayAndTime(receipt.issuedAt)}</Dato>
        <Dato nombre="Cliente">{receipt.customerFirstName}</Dato>
        <Dato nombre="Forma de pago">
          {paymentMethodLabel(receipt.channel, receipt.origin, voz, demo)}
        </Dato>
        {receipt.lines && (
          <div className="grid gap-1 py-2">
            <dt className="text-etiqueta text-tinta-suave">Se aplicó a</dt>
            <dd>
              <ul className="grid gap-1">
                {receipt.lines.map((line, index) => (
                  <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="min-w-0 flex-1 font-extrabold break-words">{line.concept}</span>
                    <Money cents={line.cents} />
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
        {receipt.balanceAfterCents !== undefined && (
          <Dato nombre={own ? (owes ? "Te falta pagar" : "Quedaste") : owes ? "Quedó debiendo" : "Quedó"}>
            {owes ? (
              <Money cents={receipt.balanceAfterCents} />
            ) : (
              <PastillaEstado tono="corriente">Al corriente</PastillaEstado>
            )}
          </Dato>
        )}
        {receipt.trackingKey && <Dato nombre="Clave de rastreo">{receipt.trackingKey}</Dato>}
      </dl>
    </article>
  );
}

function Dato({ nombre, children }: { nombre: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
      <dt className="text-etiqueta text-tinta-suave">{nombre}</dt>
      <dd className="min-w-0 text-right font-extrabold break-words">{children}</dd>
    </div>
  );
}
