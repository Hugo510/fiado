"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Avatar } from "@/components/ui/Avatar";
import { CLASE_ENLACE, TRAZO } from "@/components/ui/botones";
import { EmptyState, ListSkeleton, LoadError } from "@/components/ui/Feedback";
import { CLASE_FILA } from "@/components/ui/FilaCliente";
import { Money } from "@/components/ui/Money";
import { TarjetaPorCobrar } from "@/components/ui/TarjetaPorCobrar";
import { useMostrador } from "@/features/mostrador/MostradorProvider";
import { useSession } from "@/features/sesion/SessionProvider";
import { cx } from "@/lib/cx";
import {
  AGE_LABEL,
  ageLabel,
  barPercent,
  lastPaidLabel,
  plural,
  weekdayLetter,
  weekdayName,
} from "@/lib/dashboard";
import { formatCents } from "@/lib/money";
import type { Dashboard, Origin } from "@/lib/types";
import { useResource } from "@/lib/useResource";

const ORIGIN_LABEL: Record<Origin, string> = {
  COUNTER: "En el mostrador",
  CUSTOMER: "Desde su celular",
  PAYDAY: "Día de pago",
};
const ORIGINS: readonly Origin[] = ["COUNTER", "CUSTOMER", "PAYDAY"];
const TARJETA = "rounded-radio border-(length:--borde-ancho) border-borde";

/** «Fiado en la calle»: cuánto le deben, quién se atrasa y cómo va la semana. Solo del dueño. */
export function DashboardScreen() {
  return (
    <AppShell ownerOnly wide>
      <Board />
    </AppShell>
  );
}

function Board() {
  const { api } = useSession();
  const { revision } = useMostrador();
  const board = useResource("dashboard", () => api<Dashboard>("/api/dashboard"), revision);
  const data = board.data;

  return (
    <>
      <h1 className="pb-3 text-titular">Fiado en la calle</h1>
      {board.loading && <ListSkeleton rows={5} />}
      {!data && board.error && <LoadError error={board.error} onRetry={() => void board.reload()} />}
      {data && (
        <div className="grid animate-rise gap-5 escritorio:grid-cols-2 escritorio:items-start escritorio:gap-x-8">
          <div className="grid gap-5">
            <Total data={data} />
            <Aging data={data} />
            <TopDebtors data={data} />
          </div>
          <div className="grid gap-5">
            <Week data={data} />
            <ByOrigin data={data} />
            <Closures data={data} />
            <People data={data} />
          </div>
        </div>
      )}
    </>
  );
}

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid gap-2">
      <h2 id={id} className="text-etiqueta text-tinta">
        {title}
      </h2>
      {note && <p className="text-nota text-tinta-suave">{note}</p>}
      {children}
    </section>
  );
}

/** Una barra horizontal: el largo acompaña a la cifra, que siempre va escrita. */
function Barra({ percent, className }: { percent: number; className: string }) {
  return (
    <span aria-hidden className="block h-2 overflow-hidden rounded-total bg-fondo-hundido">
      <span className={cx("block h-full rounded-total", className)} style={{ width: `${percent}%` }} />
    </span>
  );
}

function Total({ data }: { data: Dashboard }) {
  const { disputes } = data;
  return (
    <div className="grid gap-2 pb-1.5">
      <TarjetaPorCobrar
        etiqueta="Te deben"
        resumen={plural(data.owingCustomers, "cliente", "clientes")}
      >
        <Money ajustar size="grande" cents={data.totalCents} />
      </TarjetaPorCobrar>
      {disputes.count > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 rounded-radio-sm bg-amarillo-tenue px-3 py-1 text-etiqueta text-tinta">
          <span className="min-w-32 flex-1 py-1">
            {plural(disputes.count, "nota en duda", "notas en duda")}: {formatCents(disputes.cents)}
          </span>
          <Link href="/" className={cx(CLASE_ENLACE, "text-tinta underline")}>
            Ver en la libreta
          </Link>
        </p>
      )}
    </div>
  );
}

function Aging({ data }: { data: Dashboard }) {
  const max = Math.max(...data.aging.map((bucket) => bucket.cents));
  return (
    <Section
      id="antiguedad"
      title="Qué tan viejo es lo que te deben"
      note="Por cliente: todo su saldo cuenta en el grupo de su nota más vieja."
    >
      <ul className={cx(TARJETA, "divide-y-(length:--borde-ancho) divide-borde")}>
        {data.aging.map((bucket) => (
          <li key={bucket.bucket} className="grid gap-2 p-3">
            <span className="flex flex-wrap items-center gap-x-3">
              <span className="grid min-w-32 flex-1">
                <span className="text-nombre">{AGE_LABEL[bucket.bucket]}</span>
                <span className="text-nota text-tinta-suave">
                  {plural(bucket.customers, "cliente", "clientes")}
                </span>
              </span>
              <Money cents={bucket.cents} />
            </span>
            <Barra
              percent={barPercent(bucket.cents, max)}
              className={bucket.bucket === "OVER_30" ? "bg-paprika" : "bg-tinta"}
            />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function TopDebtors({ data }: { data: Dashboard }) {
  // La edad viene del servidor; el último pago se dice contra la hora de este dispositivo.
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  return (
    <Section id="quien-debe-mas" title="Quién debe más, y desde hace cuánto">
      {data.topDebtors.length === 0 ? (
        <EmptyState title="Nadie te debe">Cuando anotes un fiado, aparecerá aquí.</EmptyState>
      ) : (
        <ul className="grid gap-2">
          {data.topDebtors.map(({ customer, ageDays, lastPaidAt }) => (
            <li key={customer.id}>
              <Link href={`/cliente/?id=${encodeURIComponent(customer.id)}`} className={CLASE_FILA}>
                <Avatar name={customer.name} />
                <span className="grid min-w-0 flex-1">
                  <span className="line-clamp-2 text-nombre break-words">{customer.name}</span>
                  <span className="text-nota text-tinta-suave">
                    {ageLabel(ageDays)} · {lastPaidLabel(lastPaidAt, now)}
                  </span>
                </span>
                <Money cents={customer.balanceCents} />
                <ChevronRight className="size-5 shrink-0 text-tinta" strokeWidth={TRAZO} aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Week({ data }: { data: Dashboard }) {
  const max = Math.max(...data.week.flatMap((day) => [day.notedCents, day.collectedCents]));
  return (
    <Section id="la-semana" title="La semana" note="Los últimos siete días, con hoy.">
      <div className={cx(TARJETA, "grid gap-3 p-3")}>
        <dl className="flex flex-wrap gap-x-5 gap-y-1">
          <div className="flex items-center gap-2">
            <span aria-hidden className="size-3 rounded-radio-sm bg-paprika" />
            <dt className="text-nota text-tinta-suave">Fiado</dt>
            <dd>
              <Money cents={data.weekNotedCents} />
            </dd>
          </div>
          <div className="flex items-center gap-2">
            <span aria-hidden className="size-3 rounded-radio-sm bg-verde" />
            <dt className="text-nota text-tinta-suave">Cobrado</dt>
            <dd>
              <Money cents={data.weekCollectedCents} />
            </dd>
          </div>
        </dl>
        {/* Las barras son apoyo visual; las cifras de cada día están en la tabla. */}
        <div aria-hidden className="flex h-32 items-end gap-2">
          {data.week.map((day) => (
            <div key={day.date} className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1">
              <div className="flex min-h-0 flex-1 items-end justify-center gap-1">
                <span
                  className="w-1/3 rounded-t-radio-sm bg-paprika"
                  style={{ height: `${barPercent(day.notedCents, max)}%` }}
                />
                <span
                  className="w-1/3 rounded-t-radio-sm bg-verde"
                  style={{ height: `${barPercent(day.collectedCents, max)}%` }}
                />
              </div>
              <span
                className={cx(
                  "text-center text-nota",
                  day.date === data.date ? "font-black text-tinta" : "text-tinta-suave",
                )}
              >
                {weekdayLetter(day.date)}
              </span>
            </div>
          ))}
        </div>
        <table className="sr-only">
          <caption>Fiado y cobrado por día</caption>
          <thead>
            <tr>
              <th scope="col">Día</th>
              <th scope="col">Fiado</th>
              <th scope="col">Cobrado</th>
            </tr>
          </thead>
          <tbody>
            {data.week.map((day) => (
              <tr key={day.date}>
                <th scope="row">{day.date === data.date ? "hoy" : weekdayName(day.date)}</th>
                <td>{formatCents(day.notedCents)}</td>
                <td>{formatCents(day.collectedCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function ByOrigin({ data }: { data: Dashboard }) {
  const max = Math.max(...ORIGINS.map((origin) => data.collectedByOrigin[origin] ?? 0));
  return (
    <Section id="como-cobro" title="Cómo cobraste esta semana">
      <ul className={cx(TARJETA, "divide-y-(length:--borde-ancho) divide-borde")}>
        {ORIGINS.map((origin) => {
          const cents = data.collectedByOrigin[origin] ?? 0;
          return (
            <li key={origin} className="grid gap-2 p-3">
              <span className="flex flex-wrap items-center gap-x-3">
                <span className="min-w-32 flex-1 text-nombre">{ORIGIN_LABEL[origin]}</span>
                <Money cents={cents} />
              </span>
              <Barra percent={barPercent(cents, max)} className="bg-verde" />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Closures({ data }: { data: Dashboard }) {
  return (
    <Section
      id="lo-que-se-cerro"
      title="De lo que se cerró: con CoDi y por fuera"
      note="Con CoDi es todo pago recibido, también los abonos. Por fuera es lo que faltaba de las notas cerradas con «Se pagó por fuera». Lo cancelado y lo perdonado no entran."
    >
      <ul className="grid gap-2">
        {data.closures.map((share) => (
          <li key={share.days} className={cx(TARJETA, "grid gap-2 p-3")}>
            <h3 className="text-nombre">
              {share.days === 7 ? "Últimos 7 días" : `Últimos ${share.days} días`}
            </h3>
            {share.codiPercent === null || share.outsidePercent === null ? (
              <p className="text-tinta-suave">No se cerró nada en este periodo.</p>
            ) : (
              <>
                <span aria-hidden className="flex h-3 overflow-hidden rounded-total bg-fondo-hundido">
                  <span className="h-full bg-verde" style={{ width: `${share.codiPercent}%` }} />
                  <span className="h-full bg-amarillo" style={{ width: `${share.outsidePercent}%` }} />
                </span>
                <dl className="grid gap-1">
                  <div className="flex flex-wrap items-center gap-x-3">
                    <dt className="flex min-w-32 flex-1 items-center gap-2">
                      <span aria-hidden className="size-3 shrink-0 rounded-radio-sm bg-verde" />
                      Con CoDi · {share.codiPercent}%
                    </dt>
                    <dd>
                      <Money cents={share.codiCents} />
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3">
                    <dt className="flex min-w-32 flex-1 items-center gap-2">
                      <span aria-hidden className="size-3 shrink-0 rounded-radio-sm bg-amarillo" />
                      <span>
                        Por fuera · {share.outsidePercent}%
                        {share.outsideCount > 0 && (
                          <span className="text-nota text-tinta-suave">
                            {" "}
                            ({plural(share.outsideCount, "nota", "notas")})
                          </span>
                        )}
                      </span>
                    </dt>
                    <dd>
                      <Money cents={share.outsideCents} />
                    </dd>
                  </div>
                </dl>
              </>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function People({ data }: { data: Dashboard }) {
  return (
    <Section
      id="quien-anoto"
      title="Quién anotó y quién cobró esta semana"
      note="Lo que pagaron los clientes desde su celular o en su día de pago no es cobro de nadie."
    >
      {data.people.length === 0 ? (
        <p className="text-tinta-suave">Sin movimiento de la tienda esta semana.</p>
      ) : (
        <ul className={cx(TARJETA, "divide-y-(length:--borde-ancho) divide-borde")}>
          {data.people.map((person, index) => (
            <li key={`${person.label}-${index}`} className="grid gap-1 p-3">
              <span className="text-nombre break-words">{person.label}</span>
              <span className="flex flex-wrap items-center gap-x-3 text-tinta-suave">
                <span className="min-w-32 flex-1">
                  {plural(person.notedCount, "nota anotada", "notas anotadas")}
                </span>
                <Money cents={person.notedCents} />
              </span>
              <span className="flex flex-wrap items-center gap-x-3 text-tinta-suave">
                <span className="min-w-32 flex-1">
                  {plural(person.chargedCount, "cobro pagado", "cobros pagados")}
                </span>
                <Money cents={person.chargedCents} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
