"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Splash } from "@/components/AppShell";
import { PublicPage } from "@/components/PublicPage";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { CompartirEnlace } from "@/components/ui/CompartirEnlace";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { Money } from "@/components/ui/Money";
import { PastillaEstado } from "@/components/ui/PastillaEstado";
import { TarjetaComprobante } from "@/components/ui/TarjetaComprobante";
import { PaydaySheet, PaydaySummary, type PaydayBody } from "@/features/diadepago/PaydaySheet";
import { ApiError, apiFetch } from "@/lib/api";
import { formatCents } from "@/lib/money";
import { receiptUrl } from "@/lib/links";
import { receiptTitle } from "@/lib/receipts";
import { clockTime, dayOfMonth } from "@/lib/time";
import type { OwnReceipt, PublicAccount } from "@/lib/types";
import { useFragment } from "@/lib/useFragment";
import { useResource } from "@/lib/useResource";
import { PayView } from "./PayView";

/**
 * Mi cuenta: lo que el cliente ve con su enlace, sin sesión. El token llega en
 * el fragmento de la dirección y solo viaja a la API en `Authorization`.
 */
export function MyAccountScreen() {
  const token = useFragment("t");
  if (token === null) return <Splash />;
  return <PublicPage>{token ? <Account token={token} /> : <InvalidLink />}</PublicPage>;
}

function Account({ token }: { token: string }) {
  const [revision, setRevision] = useState(0);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [settingPayday, setSettingPayday] = useState(false);
  const [paydayNotice, setPaydayNotice] = useState("");
  const [invalid, setInvalid] = useState(false);
  const account = useResource(
    `mi-cuenta:${token}`,
    () => apiFetch<PublicAccount>("/public/account", { token }),
    revision,
  );

  // Al volver a la pestaña (por ejemplo, desde la app del banco) se vuelve a consultar.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") setRevision((current) => current + 1);
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);

  if (invalid) return <InvalidLink />;
  if (account.loading) {
    return (
      <div className="pt-5" aria-busy="true" aria-label="Cargando tu cuenta">
        <ListSkeleton rows={4} />
      </div>
    );
  }
  if (!account.data) {
    if (account.error instanceof ApiError && account.error.code === "LINK_INVALID") {
      return <InvalidLink />;
    }
    return <LoadError error={account.error} onRetry={() => void account.reload()} />;
  }
  if (receiptId) {
    return <OwnReceiptView token={token} id={receiptId} onBack={() => setReceiptId(null)} />;
  }
  if (paying) {
    return (
      <PayView
        token={token}
        account={account.data}
        resumeId={account.data.ownChargeId}
        refresh={account.reload}
        onBack={() => {
          setPaying(false);
          setRevision((current) => current + 1);
        }}
        onReceipt={(id) => {
          setPaying(false);
          setRevision((current) => current + 1);
          setReceiptId(id);
        }}
        onInvalidLink={() => setInvalid(true)}
      />
    );
  }

  const { store, customer, debts, pendingCharges, receipts, ownChargeId } = account.data;
  const ownCharge = pendingCharges.find((charge) => charge.id === ownChargeId);
  const savePayday = async (body: PaydayBody) => {
    try {
      const saved = await apiFetch<{ payday: PublicAccount["customer"]["payday"] }>(
        "/public/payday",
        { method: "PUT", body, token },
      );
      setSettingPayday(false);
      setPaydayNotice(saved.payday ? "Tu día de pago quedó guardado." : "Quitaste tu día de pago.");
      await account.reload();
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "LINK_INVALID") {
        setInvalid(true);
        return;
      }
      throw failure;
    }
  };
  return (
    <div className="grid animate-rise gap-5 pb-5">
      <header className="grid gap-1 pt-3">
        <p className="text-etiqueta break-words text-tinta-suave">{store.name}</p>
        <h1 className="text-titular break-words">Hola, {customer.firstName}</h1>
      </header>

      <section
        aria-label="Tu saldo"
        className="grid gap-1 rounded-radio-lg border-(length:--borde-ancho) border-tinta p-5 relieve relieve-lg relieve-tinta-plana"
      >
        {customer.balanceCents > 0 ? (
          <>
            <p className="text-etiqueta text-tinta-suave">Debes en la tienda</p>
            <p>
              <Money size="grande" acento cents={customer.balanceCents} />
            </p>
            {customer.reservedCents > 0 && (
              <p className="text-nota text-tinta-suave">
                {formatCents(customer.reservedCents)} ya están en un cobro en curso.
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-subtitulo">No debes nada</p>
            <p>
              <PastillaEstado tono="corriente">Al corriente</PastillaEstado>
            </p>
          </>
        )}
        <p className="text-nota text-tinta-suave">Celular terminado en {customer.phoneLast4}</p>
      </section>

      {ownCharge ? (
        <BotonPrincipal onClick={() => setPaying(true)}>
          Seguir con tu pago de {formatCents(ownCharge.amountCents)}
        </BotonPrincipal>
      ) : customer.availableCents > 0 ? (
        <BotonPrincipal onClick={() => setPaying(true)}>Pagar desde mi celular</BotonPrincipal>
      ) : (
        customer.balanceCents > 0 && (
          <p className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta">
            {pendingCharges.some((charge) => charge.origin === "PAYDAY")
              ? "Hoy es tu día de pago: el cobro ya llegó a tu celular. Acéptalo en la app de tu banco."
              : "La tienda ya tiene un cobro en curso por todo lo que debes. Págalo ahí, o espera a que venza para pagar desde aquí."}
          </p>
        )
      )}

      <section aria-labelledby="tu-dia-de-pago" className="grid gap-2">
        <h2 id="tu-dia-de-pago" className="text-etiqueta text-tinta-suave">
          Día de pago
        </h2>
        {customer.payday ? (
          <PaydaySummary own payday={customer.payday} />
        ) : (
          <p className="text-tinta-suave">
            Elige el día en que acostumbras pagar. La tienda lo verá ese día.
          </p>
        )}
        <p role="status" className="text-nota text-tinta-suave empty:hidden">
          {paydayNotice}
        </p>
        <BotonSecundario onClick={() => setSettingPayday(true)}>
          {customer.payday ? "Cambiar mi día de pago" : "Elegir mi día de pago"}
        </BotonSecundario>
      </section>

      {pendingCharges.length > 0 && (
        <section aria-labelledby="cobros-en-curso">
          <h2 id="cobros-en-curso" className="pb-2 text-etiqueta text-tinta-suave">
            Cobros en curso
          </h2>
          <ul className="grid gap-2">
            {pendingCharges.map((charge) => (
              <li
                key={charge.id}
                className="grid justify-items-start gap-2 rounded-radio border-(length:--borde-ancho) border-borde p-3"
              >
                <span className="flex w-full flex-wrap items-center gap-x-3">
                  <span className="min-w-32 flex-1 text-nombre">
                    {charge.origin === "PAYDAY"
                      ? "Cobro de tu día de pago"
                      : charge.kind === "PARTIAL"
                        ? "Abono"
                        : "Pago de tu cuenta"}
                  </span>
                  <Money cents={charge.amountCents} />
                </span>
                <PastillaEstado tono="espera">
                  Esperando tu pago hasta las {clockTime(charge.validUntil)}
                </PastillaEstado>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="tus-notas">
        <h2 id="tus-notas" className="pb-2 text-etiqueta text-tinta-suave">
          Tus notas
        </h2>
        {debts.length === 0 ? (
          <EmptyState title="No tienes notas por pagar">
            Cuando te fíen algo en la tienda, aparecerá aquí.
          </EmptyState>
        ) : (
          <ul className="divide-y-(length:--borde-ancho) divide-borde rounded-radio border-(length:--borde-ancho) border-borde">
            {debts.map((debt) => (
              <li key={debt.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
                <span className="grid min-w-32 flex-1">
                  <span className="text-nombre break-words">{debt.concept}</span>
                  <span className="text-nota text-tinta-suave">{dayOfMonth(debt.createdAt)}</span>
                </span>
                <span className="grid justify-items-end">
                  <Money cents={debt.amountCents} />
                  {debt.remainingCents < debt.amountCents && (
                    <span className="text-nota font-extrabold text-paprika">
                      Faltan {formatCents(debt.remainingCents)}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="tus-pagos">
        <h2 id="tus-pagos" className="pb-2 text-etiqueta text-tinta-suave">
          Tus pagos
        </h2>
        {receipts.length === 0 ? (
          <EmptyState title="Aún no hay pagos">
            Cada pago que hagas con CoDi tendrá aquí su comprobante.
          </EmptyState>
        ) : (
          <ul className="grid gap-2">
            {receipts.map((receipt) => (
              <li key={receipt.id}>
                <button
                  type="button"
                  onClick={() => setReceiptId(receipt.id)}
                  className={CLASE_FILA}
                >
                  <span className="grid min-w-0 flex-1 pl-1">
                    <span className="font-extrabold break-words">{receiptTitle(receipt)}</span>
                    <span className="text-nota text-tinta-suave">
                      {dayOfMonth(receipt.issuedAt)} · {receipt.folio}
                      {receipt.late ? " · fuera de tiempo" : ""}
                    </span>
                  </span>
                  <Money cents={receipt.amountCents} />
                  <ChevronRight aria-hidden strokeWidth={TRAZO} className="size-5 shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <PaydaySheet
        open={settingPayday}
        payday={customer.payday}
        who="customer"
        firstName={customer.firstName}
        phoneHint={`terminado en ${customer.phoneLast4}`}
        onSave={savePayday}
        onClose={() => setSettingPayday(false)}
      />

      <footer className="grid gap-1 text-nota text-tinta-suave">
        <p>Solo quien tiene tu enlace ve esta página. Si lo compartiste por error, pide en la tienda que lo anulen.</p>
        <p>
          <Link href="/privacidad/" className={CLASE_ENLACE}>
            Aviso de privacidad
          </Link>
        </p>
      </footer>
    </div>
  );
}

function OwnReceiptView({ token, id, onBack }: { token: string; id: string; onBack: () => void }) {
  const found = useResource(`mi-comprobante:${id}`, () =>
    apiFetch<{ receipt: OwnReceipt }>(`/public/receipts/${encodeURIComponent(id)}`, { token }),
  );

  return (
    <div className="grid animate-rise gap-4 pb-5">
      <h1 className="pt-3 text-titular">Comprobante</h1>
      {found.loading ? (
        <ListSkeleton rows={3} />
      ) : !found.data ? (
        <LoadError error={found.error} onRetry={() => void found.reload()} />
      ) : (
        <>
          <TarjetaComprobante receipt={found.data.receipt} />
          <p className="text-nota text-tinta-suave">
            Cualquiera puede comprobarlo en vivo con este código. Una captura de pantalla no es un
            comprobante.
          </p>
          <CompartirEnlace
            url={receiptUrl(window.location.origin, found.data.receipt.shareToken)}
            qrLabel={`Código para comprobar el comprobante ${found.data.receipt.folio}`}
            message={`Comprobante ${found.data.receipt.folio} de ${found.data.receipt.storeName}. Compruébalo aquí:`}
            action="Compartir comprobante"
          />
        </>
      )}
      <BotonSecundario onClick={onBack}>Volver a mi cuenta</BotonSecundario>
    </div>
  );
}

function InvalidLink() {
  return (
    <div className="grid animate-rise gap-2 py-5">
      <h1 className="text-titular">Este enlace no sirve</h1>
      <p>Pide un enlace nuevo en la tienda.</p>
    </div>
  );
}
