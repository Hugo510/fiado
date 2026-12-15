import {
  BadgeCheck,
  CircleHelp,
  LogIn,
  QrCode,
  Store,
  UsersRound,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { Logo } from "@/components/Logo";
import { CLASE_ENLACE, CLASE_PRINCIPAL, CLASE_SECUNDARIO, TRAZO } from "@/components/ui/botones";

interface Punto {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly text: string;
}

const DIFERENCIADORES: readonly Punto[] = [
  {
    icon: UsersRound,
    title: "Dueña y empleado, cada quien lo suyo",
    text: "El empleado anota y cobra en el mostrador. Solo la dueña ve cuánto le deben en total, el corte y los ajustes.",
  },
  {
    icon: BadgeCheck,
    title: "Comprobante que se puede verificar",
    text: "Cada pago confirmado deja un comprobante con folio y código. Quien lo reciba puede revisar que es de verdad.",
  },
  {
    icon: CircleHelp,
    title: "Nota en duda",
    text: "Tu cliente ve su cuenta en su celular. Si no reconoce una nota, la marca en duda y la tienda la aclara antes de cobrarla.",
  },
  {
    icon: Volume2,
    title: "Bocina de pagos",
    text: "El teléfono de la tienda avisa en voz alta cuando entra un pago, sin tener que mirar la pantalla.",
  },
  {
    icon: QrCode,
    title: "Tres formas de cobrar con pey",
    text: "Código QR en el mostrador, solicitud de cobro al celular del cliente o link de pago. El dinero llega por CoDi a la cuenta de la tienda.",
  },
];

const PASOS: ReadonlyArray<readonly [string, string]> = [
  ["Anota el fiado", "Cliente, monto y concepto en unos toques, como en la libreta de papel."],
  ["Comparte la cuenta", "Tu cliente ve en su celular lo que debe, sus notas y sus pagos."],
  ["Cobra con CoDi", "Con código QR, solicitud al celular o link de pago, el día que tu cliente acostumbra pagar."],
  ["El pago se anota solo", "Fiado confirma el pago con pey, baja el saldo y entrega el comprobante."],
];

/**
 * Página de inicio para quien llega sin sesión: qué es Fiado y cómo se entra.
 * No pide datos ni llama a la API. «Registrar mi tienda» solo se ofrece cuando
 * el alta de tiendas está encendida en el despliegue.
 */
export function LandingScreen({ canRegister }: { canRegister: boolean }) {
  return (
    <div className="ancho-contenido pt-safe pb-safe min-h-pantalla px-5">
      <header className="flex min-h-toque items-center justify-between gap-3">
        <Logo className="h-7" />
        <Link href="/entrar/" className={CLASE_ENLACE}>
          Entrar
        </Link>
      </header>

      <main className="grid animate-rise gap-8 pt-4 pb-8">
        <section className="grid gap-3">
          <h1 className="text-titular">
            La libreta de tu tienda, con cobro CoDi y los dos lados de la confianza
          </h1>
          <p className="text-tinta-suave">
            Anota lo que fías, cobra sin efectivo y deja que tu cliente vea su cuenta. La tienda y
            el cliente ven lo mismo.
          </p>
          <div className="mt-2 grid gap-3">
            <Link href="/entrar/" className={CLASE_PRINCIPAL}>
              <LogIn className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
              Entrar
            </Link>
            {canRegister && (
              <Link href="/registro/" className={CLASE_SECUNDARIO}>
                <Store className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
                Registrar mi tienda
              </Link>
            )}
          </div>
        </section>

        <section aria-labelledby="inicio-diferencias" className="grid gap-3">
          <h2 id="inicio-diferencias" className="text-subtitulo">
            Lo que hace distinto a Fiado
          </h2>
          <ul className="grid gap-3">
            {DIFERENCIADORES.map(({ icon: Icono, title, text }) => (
              <li
                key={title}
                className="flex gap-3 rounded-radio border-(length:--borde-ancho) border-borde bg-fondo p-4"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-radio-sm bg-paprika-tenue text-paprika">
                  <Icono className="size-5" strokeWidth={TRAZO} aria-hidden />
                </span>
                <div className="grid min-w-0 gap-1">
                  <h3 className="text-cuerpo font-black">{title}</h3>
                  <p className="text-etiqueta text-tinta-suave">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="inicio-pasos" className="grid gap-3">
          <h2 id="inicio-pasos" className="text-subtitulo">
            Cómo funciona
          </h2>
          <ol className="grid gap-3">
            {PASOS.map(([title, text], index) => (
              <li key={title} className="flex gap-3">
                <span
                  aria-hidden
                  className="grid size-10 shrink-0 place-items-center rounded-total bg-tinta text-subtitulo text-fondo"
                >
                  {index + 1}
                </span>
                <div className="grid min-w-0 gap-1">
                  <h3 className="text-cuerpo font-black">{title}</h3>
                  <p className="text-etiqueta text-tinta-suave">{text}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="grid gap-3">
          <Link href="/entrar/" className={CLASE_SECUNDARIO}>
            Entrar a mi tienda
          </Link>
          <p className="text-nota text-tinta-suave">
            Fiado no envía mensajes por su cuenta: los recordatorios los manda la tienda desde su
            teléfono.{" "}
            <Link href="/privacidad/" className="font-extrabold text-paprika underline underline-offset-4">
              Aviso de privacidad
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}
