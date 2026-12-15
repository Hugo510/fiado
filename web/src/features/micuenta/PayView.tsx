"use client";

import { completeTourStep } from "@/lib/demo";
import { QrCode as QrIcon, Smartphone } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { AvisoEspera } from "@/components/ui/AvisoEspera";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { CONTROL_ESCONDIDO, MarcaCasilla } from "@/components/ui/Casilla";
import { ErrorNote, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { CifraCaptura } from "@/components/ui/CifraCaptura";
import { Money } from "@/components/ui/Money";
import { Palomita } from "@/components/ui/Palomita";
import { TarjetaCodigo } from "@/components/ui/TarjetaCodigo";
import { TecladoMontos } from "@/components/ui/TecladoMontos";
import { QrCode } from "@/features/cobros/QrCode";
import { ApiError, OfflineError, apiFetch } from "@/lib/api";
import { amountKeyFromKeyboard, pressAmountKey, type AmountKey } from "@/lib/amount";
import { formatCents, parsePesos } from "@/lib/money";
import { partialAmountProblem } from "@/lib/partial";
import {
  chargeRequest,
  payableCents,
  pollDelayMs,
  type PayAmount,
  type PayChannel,
} from "@/lib/pay";
import { countdown, serverNow, syncClock } from "@/lib/time";
import type { OwnCharge, OwnReceipt, PublicAccount } from "@/lib/types";
import { useResource } from "@/lib/useResource";

interface Props {
  readonly token: string;
  readonly account: PublicAccount;
  /** El cobro en curso que el cliente ya tenía: se retoma la espera. */
  readonly resumeId: string | null;
  /** Vuelve a leer la cuenta: lo disponible cambia cuando un cobro se suelta. */
  readonly refresh: () => Promise<void>;
  readonly onBack: () => void;
  readonly onReceipt: (receiptId: string) => void;
  /** El enlace dejó de servir a media operación. */
  readonly onInvalidLink: () => void;
}

function newIdempotencyKey(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

/**
 * Pagar desde su celular: elegir cuánto y cómo, esperar el pago y ver que se
 * pagó. El cliente tiene un solo cobro propio a la vez; si ya hay uno, la
 * pantalla lo retoma.
 */
export function PayView({
  token,
  account,
  resumeId,
  refresh,
  onBack,
  onReceipt,
  onInvalidLink,
}: Props) {
  const [chargeId, setChargeId] = useState<string | null>(resumeId);
  // Lo que eligió se conserva para «Intentar de nuevo».
  const [amount, setAmount] = useState<PayAmount>({ all: true });
  const [channel, setChannel] = useState<PayChannel>("PUSH");

  if (chargeId) {
    return (
      <ChargeProgress
        token={token}
        id={chargeId}
        storeName={account.store.name}
        demo={account.store.demo === true}
        onBack={onBack}
        onReceipt={onReceipt}
        onAgain={async () => {
          await refresh();
          setChargeId(null);
        }}
        onInvalidLink={onInvalidLink}
      />
    );
  }
  return (
    <Choose
      token={token}
      account={account}
      amount={amount}
      channel={channel}
      onAmount={setAmount}
      onChannel={setChannel}
      onCharge={(charge) => setChargeId(charge.id)}
      onBack={onBack}
      onInvalidLink={onInvalidLink}
    />
  );
}

// --- Elegir -------------------------------------------------------------------------

const CLASE_OPCION =
  "relative flex min-h-fila cursor-pointer items-center gap-3 rounded-radio border-(length:--borde-ancho) border-borde bg-fondo px-4 py-3 " +
  "has-[:checked]:border-tinta has-[:checked]:bg-amarillo-tenue " +
  "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-tinta";

function Opcion({
  name,
  checked,
  onChange,
  title,
  note,
  icon,
  trailing,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  title: string;
  note?: string;
  icon?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <label className={CLASE_OPCION}>
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onChange}
        className={CONTROL_ESCONDIDO}
      />
      <MarcaCasilla redonda checked={checked} />
      {icon}
      <span className="grid min-w-0 flex-1">
        <span className="text-nombre break-words">{title}</span>
        {note && <span className="text-nota text-tinta-suave">{note}</span>}
      </span>
      {trailing}
    </label>
  );
}

function Choose({
  token,
  account,
  amount,
  channel,
  onAmount,
  onChannel,
  onCharge,
  onBack,
  onInvalidLink,
}: {
  token: string;
  account: PublicAccount;
  amount: PayAmount;
  channel: PayChannel;
  onAmount: (amount: PayAmount) => void;
  onChannel: (channel: PayChannel) => void;
  onCharge: (charge: OwnCharge) => void;
  onBack: () => void;
  onInvalidLink: () => void;
}) {
  const { customer, minPartialCents } = account;
  const available = customer.availableCents;
  // Lo tecleado en «Otra cantidad», con el mismo teclado de montos de la tienda.
  const [text, setText] = useState(
    amount.all || amount.cents === null
      ? ""
      : amount.cents % 100 === 0
        ? String(amount.cents / 100)
        : (amount.cents / 100).toFixed(2),
  );
  const [busy, setBusy] = useState<PayChannel | "cancel" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [inCourse, setInCourse] = useState<OwnCharge | null>(null);
  const [pushFailed, setPushFailed] = useState(false);
  // La clave identifica este intento: cambia cuando cambia lo que se pide.
  const key = useRef(newIdempotencyKey());

  const cents = payableCents(amount, available, minPartialCents);
  const problem = amount.all ? null : partialAmountProblem(amount.cents, available, minPartialCents);
  const amountError =
    problem === "ABOVE_AVAILABLE"
      ? `Es más de lo que puedes pagar ahora: ${formatCents(available)}.`
      : problem === "BELOW_MINIMUM"
        ? `El abono mínimo es de ${formatCents(minPartialCents)}.`
        : null;

  const changed = () => {
    key.current = newIdempotencyKey();
    setError(null);
    setInCourse(null);
    setPushFailed(false);
  };

  const create = async (through: PayChannel) => {
    if (busy || cents === null) return;
    setBusy(through);
    setError(null);
    setInCourse(null);
    setPushFailed(false);
    try {
      const { charge } = await apiFetch<{ charge: OwnCharge }>("/public/charges", {
        method: "POST",
        token,
        body: chargeRequest(amount, available, through),
        idempotencyKey: `${key.current}${through}`.slice(0, 64),
      });
      onCharge(charge);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "LINK_INVALID") return onInvalidLink();
      if (failure instanceof ApiError && failure.code === "CHARGE_PENDING" && failure.data.charge) {
        setInCourse(failure.data.charge as OwnCharge);
      } else {
        if (
          through === "PUSH" &&
          failure instanceof ApiError &&
          failure.code === "PAYMENTS_UNAVAILABLE"
        ) {
          setPushFailed(true);
        }
        setError(failure);
      }
      // Un intento que falló no se repite con la misma clave.
      key.current = newIdempotencyKey();
    } finally {
      setBusy(null);
    }
  };

  const replaceInCourse = async () => {
    if (busy || !inCourse) return;
    setBusy("cancel");
    setError(null);
    try {
      await apiFetch(`/public/charges/${encodeURIComponent(inCourse.id)}/cancel`, {
        method: "POST",
        token,
        body: {},
      });
      setInCourse(null);
      setBusy(null);
      await create(channel);
    } catch (failure) {
      setError(failure);
      setBusy(null);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void create(channel);
  };

  // Los avisos quedan arriba de la barra fija: cuando sale uno, se trae a la vista.
  const notices = useRef<HTMLDivElement>(null);
  const noticed = Boolean(error) || inCourse !== null || pushFailed;
  useEffect(() => {
    if (noticed) notices.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [noticed]);

  const press = (key: AmountKey) => {
    const next = pressAmountKey(text, key);
    setText(next);
    onAmount({ all: false, cents: parsePesos(next) });
    changed();
  };
  // Con teclado físico se escribe igual, desde cualquier opción del formulario.
  const onKeyDown = (event: KeyboardEvent) => {
    if (amount.all || event.metaKey || event.ctrlKey || event.altKey) return;
    const key = amountKeyFromKeyboard(event.key);
    if (!key) return;
    event.preventDefault();
    press(key);
  };

  return (
    <form onSubmit={submit} onKeyDown={onKeyDown} noValidate className="grid animate-rise gap-5 pb-5">
      <h1 className="pt-3 text-titular">Pagar</h1>

      <fieldset className="grid gap-2">
        <legend className="pb-2 text-etiqueta text-tinta-suave">¿Cuánto pagas?</legend>
        <Opcion
          name="cuanto"
          checked={amount.all}
          onChange={() => {
            onAmount({ all: true });
            changed();
          }}
          title="Todo"
          note={
            customer.reservedCents > 0
              ? "Lo que no está ya en otro cobro en curso."
              : "Lo que debes hoy en la tienda."
          }
          trailing={<Money cents={available} />}
        />
        <Opcion
          name="cuanto"
          checked={!amount.all}
          onChange={() => {
            onAmount({ all: false, cents: parsePesos(text) });
            changed();
          }}
          title="Otra cantidad"
          note={`Desde ${formatCents(Math.min(minPartialCents, available))} hasta ${formatCents(available)}.`}
        />
        {!amount.all && (
          <div className="grid gap-3 rounded-radio border-(length:--borde-ancho) border-borde p-3">
            <div className="@container flex justify-center [--tope-cifra:3.5rem]">
              <CifraCaptura buffer={text} label="Cantidad" />
            </div>
            {amountError && (
              <p
                role="alert"
                className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta"
              >
                {amountError}
              </p>
            )}
            <TecladoMontos onKey={press} inCents={text.includes(".")} />
          </div>
        )}
        {cents !== null && (
          <p className="inline-flex min-h-8 flex-wrap items-center gap-1 justify-self-start rounded-total bg-amarillo-tenue px-3 text-etiqueta text-tinta">
            {customer.balanceCents - cents > 0 ? (
              <>
                Te quedarían{" "}
                <Money cents={customer.balanceCents - cents} className="text-etiqueta" />
              </>
            ) : (
              "Quedarías al corriente"
            )}
          </p>
        )}
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="pb-2 text-etiqueta text-tinta-suave">¿Cómo pagas?</legend>
        <Opcion
          name="como"
          checked={channel === "PUSH"}
          onChange={() => {
            onChannel("PUSH");
            changed();
          }}
          icon={<Smartphone aria-hidden strokeWidth={TRAZO} className="size-5 shrink-0" />}
          title="Con una solicitud a tu celular"
          note={`Llega a la app de tu banco, al celular terminado en ${customer.phoneLast4}.`}
        />
        <Opcion
          name="como"
          checked={channel === "QR"}
          onChange={() => {
            onChannel("QR");
            changed();
          }}
          icon={<QrIcon aria-hidden strokeWidth={TRAZO} className="size-5 shrink-0" />}
          title="Con un código QR"
          note="Para escanearlo desde otro celular con la app de un banco."
        />
      </fieldset>

      <div ref={notices} className="grid scroll-mb-24 gap-3">
        {inCourse && (
          <div
            role="alert"
            className="grid gap-3 rounded-radio border-(length:--borde-ancho) border-amarillo bg-amarillo-tenue p-4"
          >
            <p className="text-nombre">
              Ya tienes un pago en curso por {formatCents(inCourse.amountCents)},{" "}
              {inCourse.channel === "PUSH" ? "con solicitud a tu celular" : "con código QR"}.
            </p>
            <BotonSecundario disabled={busy !== null} onClick={() => onCharge(inCourse)}>
              Seguir con ese pago
            </BotonSecundario>
            {cents !== null && (
              <BotonSecundario busy={busy === "cancel"} onClick={() => void replaceInCourse()}>
                Cancelarlo y pagar {formatCents(cents)}
              </BotonSecundario>
            )}
          </div>
        )}
        <ErrorNote error={error && payError(error)} />
        {pushFailed && cents !== null && (
          <BotonSecundario
            busy={busy === "QR"}
            disabled={busy !== null}
            onClick={() => {
              onChannel("QR");
              void create("QR");
            }}
          >
            Pagar {formatCents(cents)} con código QR
          </BotonSecundario>
        )}
      </div>

      {/* El botón de pagar siempre a la vista: una barra pegada abajo, y lo demás se desliza. */}
      <div className="pb-safe sticky bottom-0 z-10 -mx-5 border-t-(length:--borde-ancho) border-borde bg-fondo px-5 pt-2">
        <div className="pb-2">
          <BotonPrincipal
            type="submit"
            busy={busy === channel}
            disabled={cents === null || busy !== null}
          >
            {cents !== null ? `Pagar ${formatCents(cents)}` : "Pagar"}
          </BotonPrincipal>
        </div>
      </div>
      <button type="button" onClick={onBack} className={`${CLASE_ENLACE} justify-self-center`}>
        Volver a mi cuenta
      </button>
    </form>
  );
}

/** El error de crear un cobro, dicho para el cliente y con la espera cuando la hay. */
function payError(error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  const wait = Number(error.data.retryAfterSeconds);
  const minutes = Number.isFinite(wait) && wait > 0 ? Math.ceil(wait / 60) : null;
  if (error.code === "RATE_LIMITED") {
    return new Error(
      `Hiciste muchos intentos seguidos. Podrás intentar otra vez en ${
        minutes === null ? "unos minutos" : minutes === 1 ? "1 minuto" : `${minutes} minutos`
      }.`,
    );
  }
  if (error.code === "PAYMENTS_UNAVAILABLE") {
    return new Error("No pudimos crear tu cobro. No se te cobró nada. Intenta de nuevo.");
  }
  if (error.code === "NOTHING_AVAILABLE" || error.code === "AMOUNT_ABOVE_AVAILABLE") {
    return new Error(
      "Esa cantidad ya no está disponible: puede haber un cobro en curso en la tienda. Vuelve a tu cuenta para ver cuánto puedes pagar.",
    );
  }
  return error;
}

// --- Esperar, pagado, venció ----------------------------------------------------------

/**
 * La hora del servidor, releída cada segundo. Se lee al pintar y no se guarda:
 * así el primer contador ya sale con el reloj recién sincronizado.
 */
function useNow(active: boolean): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return serverNow();
}

function ChargeProgress({
  token,
  id,
  storeName,
  demo,
  onBack,
  onReceipt,
  onAgain,
  onInvalidLink,
}: {
  token: string;
  id: string;
  storeName: string;
  /** La tienda de demostración: se puede simular el pago. */
  demo: boolean;
  onBack: () => void;
  onReceipt: (receiptId: string) => void;
  onAgain: () => Promise<void>;
  onInvalidLink: () => void;
}) {
  const path = `/public/charges/${encodeURIComponent(id)}`;
  const charge = useResource(`mi-cobro:${id}`, () =>
    apiFetch<{ charge: OwnCharge; serverTime?: number }>(path, { token }).then((body) => {
      syncClock(body.serverTime);
      return body.charge;
    }),
  );
  const [checking, setChecking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [checkedWithoutPayment, setCheckedWithoutPayment] = useState(false);
  const [simulating, setSimulating] = useState(false);

  const data = charge.data;
  const pending = data?.status === "PENDING";
  const createdAt = data?.createdAt ?? 0;
  const validUntil = data?.validUntil ?? 0;
  const reload = charge.reload;

  // Mientras espera: cada 3 s los primeros dos minutos y después cada 10 s.
  // Se detiene al vencer y se retoma, de inmediato, al volver a la pestaña.
  useEffect(() => {
    if (!pending) return;
    let timer: number | undefined;
    let stopped = false;
    const schedule = () => {
      const delay = pollDelayMs(createdAt, validUntil, serverNow());
      if (stopped || delay === null) return;
      timer = window.setTimeout(async () => {
        if (document.visibilityState === "visible") await reload();
        schedule();
      }, delay);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void reload();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pending, createdAt, validUntil, reload]);

  const now = useNow(pending);
  const invalid = charge.error instanceof ApiError && charge.error.code === "LINK_INVALID";
  useEffect(() => {
    if (invalid) onInvalidLink();
  }, [invalid, onInvalidLink]);

  if (charge.loading) {
    return (
      <div className="pt-5" aria-busy="true" aria-label="Cargando tu pago">
        <ListSkeleton rows={3} />
      </div>
    );
  }
  if (!data) return <LoadError error={charge.error} onRetry={() => void charge.reload()} />;

  if (data.status === "PAID") {
    return (
      <Paid token={token} charge={data} demo={demo} onBack={onBack} onReceipt={onReceipt} />
    );
  }
  if (data.status !== "PENDING") {
    return <Closed charge={data} onAgain={onAgain} onBack={onBack} />;
  }

  const check = async () => {
    setChecking(true);
    setActionError(null);
    setCheckedWithoutPayment(false);
    try {
      const { charge: fresh } = await apiFetch<{ charge: OwnCharge }>(`${path}/verify`, {
        method: "POST",
        token,
        body: {},
      });
      setCheckedWithoutPayment(fresh.status === "PENDING");
      await charge.reload();
    } catch (failure) {
      setActionError(failure);
    } finally {
      setChecking(false);
    }
  };

  const cancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    setActionError(null);
    try {
      await apiFetch(`${path}/cancel`, { method: "POST", token, body: {} });
      await onAgain();
    } catch (failure) {
      setActionError(failure);
      setCancelling(false);
    }
  };

  // Solo en la tienda de demostración. Exige el mismo enlace que crear el cobro.
  const simulate = async () => {
    if (simulating) return;
    setSimulating(true);
    setActionError(null);
    try {
      await apiFetch(`${path}/simulate`, { method: "POST", token, body: {} });
      completeTourStep("pagar");
      await charge.reload();
    } catch (failure) {
      setActionError(failure);
    } finally {
      setSimulating(false);
    }
  };

  const remaining = data.validUntil - now;
  const offline = charge.error instanceof OfflineError;
  return (
    <div className="grid animate-rise gap-5 pb-5">
      <h1 className="pt-3 text-titular">Pagar</h1>
      <TarjetaCodigo etiqueta={data.kind === "PARTIAL" ? "Cobro por tu abono" : "Cobro por"}>
        <Money size="grande" acento cents={data.amountCents} />
        {data.channel === "QR" && data.qrString ? (
          <>
            <div className="mt-3 w-full max-w-57 rounded-radio border-(length:--borde-ancho) border-borde bg-fondo p-2 apaisado:max-w-40">
              <QrCode value={data.qrString} label="Código QR para pagar con CoDi" />
            </div>
            <p className="pt-3 text-center text-nombre font-black">
              Escanéalo con la app de un banco
            </p>
            <p className="text-center text-nota text-tinta-suave">
              Cobro CoDi de {storeName}. Al pagarse, esta página cambia sola.
            </p>
          </>
        ) : (
          <p className="pt-2 text-center text-nota text-tinta-suave">
            Solicitud enviada al celular terminado en {data.phoneLast4}.
          </p>
        )}
      </TarjetaCodigo>

      <AvisoEspera
        contador={remaining > 0 ? countdown(remaining) : "Venciendo…"}
        etiqueta={remaining > 0 ? "Vence en" : undefined}
      >
        Esperando tu pago
      </AvisoEspera>

      {data.channel === "PUSH" && (
        <ol className="grid gap-3">
          {[
            "Abre la app de tu banco.",
            `Busca el cobro CoDi de ${storeName}.`,
            "Acéptalo. Esta página cambia sola.",
          ].map((step, index) => (
            <li key={step} className="flex items-center gap-3">
              <span
                aria-hidden
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-total border-(length:--borde-ancho) border-tinta text-etiqueta font-black"
              >
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      )}

      <div className="grid gap-3">
        {offline && (
          <p
            role="status"
            className="rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta"
          >
            Sin conexión. En cuanto vuelva, revisamos tu pago.
          </p>
        )}
        {checkedWithoutPayment && (
          <p
            role="status"
            className="animate-fade rounded-radio-sm bg-amarillo-tenue px-3 py-2 text-etiqueta text-tinta"
          >
            El banco todavía no reporta tu pago. Espera unos segundos y vuelve a revisar.
          </p>
        )}
        <ErrorNote error={actionError} />
        <BotonPrincipal busy={checking} disabled={cancelling} onClick={() => void check()}>
          Ya pagué, revisar
        </BotonPrincipal>
        {demo && (
          <div className="grid gap-1">
            <BotonSecundario
              busy={simulating}
              disabled={checking || cancelling}
              onClick={() => void simulate()}
            >
              Simular que el cliente pagó
            </BotonSecundario>
            <p className="text-center text-nota text-tinta-suave">
              Solo en la demostración. No se mueve dinero.
            </p>
          </div>
        )}
        <button
          type="button"
          disabled={cancelling || checking || simulating}
          aria-busy={cancelling || undefined}
          onClick={() => void cancel()}
          className={`${CLASE_ENLACE} justify-self-center`}
        >
          {cancelling ? "Cancelando…" : "Cancelar este cobro"}
        </button>
      </div>
    </div>
  );
}

function Paid({
  token,
  charge,
  demo,
  onBack,
  onReceipt,
}: {
  token: string;
  charge: OwnCharge;
  demo: boolean;
  onBack: () => void;
  onReceipt: (receiptId: string) => void;
}) {
  const receiptId = charge.receiptId;
  // El comprobante dice el folio y cuánto falta; si no carga, lo pagado ya se ve.
  const receipt = useResource(receiptId ? `mi-comprobante:${receiptId}` : null, () =>
    apiFetch<{ receipt: OwnReceipt }>(`/public/receipts/${encodeURIComponent(receiptId ?? "")}`, {
      token,
    }).then((body) => body.receipt),
  );
  const found = receipt.data;
  return (
    <div className="grid animate-rise gap-3 pb-5" role="status">
      <div className="mt-3 grid justify-items-center gap-2 rounded-radio-lg bg-verde-tenue px-5 py-5 text-center">
        <h1 className="flex items-center gap-2 text-titular text-verde">
          <Palomita className="size-8 shrink-0" />
          Pagado
        </h1>
        <Money size="grande" cents={charge.amountCents} />
        <p>
          {/* En la demostración se espera al comprobante para saber si fue simulado:
              un pago simulado nunca dice «confirmado por CoDi». */}
          {found?.demo
            ? "Pago de demostración. No se movió dinero."
            : demo && !found
              ? "Pago registrado"
              : "Confirmado por CoDi"}
          {found && (
            <>
              {" · "}
              <span className="whitespace-nowrap">Folio {found.folio}</span>
            </>
          )}
        </p>
        {found?.balanceAfterCents !== undefined &&
          (found.balanceAfterCents > 0 ? (
            <p className="text-nombre">Te faltan {formatCents(found.balanceAfterCents)}</p>
          ) : (
            <p className="text-nombre">Ya no debes nada</p>
          ))}
      </div>
      {receiptId && (
        <BotonSecundario onClick={() => onReceipt(receiptId)}>Ver comprobante</BotonSecundario>
      )}
      <BotonPrincipal onClick={onBack}>Volver a mi cuenta</BotonPrincipal>
    </div>
  );
}

function Closed({
  charge,
  onAgain,
  onBack,
}: {
  charge: OwnCharge;
  onAgain: () => Promise<void>;
  onBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const expired = charge.status === "EXPIRED";
  return (
    <div className="grid animate-rise gap-3 pb-5">
      <div className="mt-3 grid gap-2 rounded-radio-lg border-(length:--borde-ancho) border-borde px-5 py-5">
        <h1 className="text-titular">{expired ? "El cobro venció" : "El cobro se canceló"}</h1>
        <Money size="grande" acento cents={charge.amountCents} />
        <p>No se te cobró nada. Tu cuenta sigue igual.</p>
        <p className="text-nota text-tinta-suave">
          Si de todos modos aceptas ese cobro en tu banco, el pago se aplica a tu cuenta y tendrás
          tu comprobante.
        </p>
      </div>
      <BotonPrincipal
        busy={busy}
        onClick={() => {
          setBusy(true);
          void onAgain();
        }}
      >
        Intentar de nuevo
      </BotonPrincipal>
      <BotonSecundario onClick={onBack}>Volver a mi cuenta</BotonSecundario>
    </div>
  );
}
