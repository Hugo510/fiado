import { LoaderCircle } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/cx";

/** Grosor de trazo de los íconos de la marca, en un cuadro de 24. */
export const TRAZO = 2.6;

const BASE =
  "inline-flex select-none items-center justify-center gap-2 text-center relieve " +
  "disabled:cursor-not-allowed";
const APAGADO =
  "disabled:border-(length:--borde-ancho) disabled:border-borde disabled:bg-fondo-hundido " +
  "disabled:text-tinta-suave disabled:[--relieve-color:var(--borde)]";

/** Clases del botón principal, para un enlace que debe verse como botón. */
export const CLASE_PRINCIPAL = cx(
  BASE,
  "min-h-boton w-full rounded-radio bg-paprika px-5 py-2 text-subtitulo text-sobre-paprika relieve-paprika",
);
export const CLASE_SECUNDARIO = cx(
  BASE,
  "min-h-secundario w-full rounded-radio border-(length:--borde-ancho) border-borde bg-fondo px-5 py-2 " +
    "text-cuerpo font-black text-tinta relieve-tecla",
);
/** Acción de texto dentro de una pieza: no compite con el botón principal. */
export const CLASE_ENLACE =
  "inline-flex min-h-toque items-center gap-2 text-etiqueta text-paprika underline-offset-4 hover:underline";

interface BotonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly busy?: boolean;
  readonly icon?: ReactNode;
}

function Contenido({ busy, icon, children }: Pick<BotonProps, "busy" | "icon" | "children">) {
  return (
    <>
      {busy ? (
        <LoaderCircle className="size-5 shrink-0 animate-spin" strokeWidth={TRAZO} aria-hidden />
      ) : (
        icon
      )}
      <span className="break-words">{children}</span>
    </>
  );
}

interface PrincipalProps extends BotonProps {
  /** `verde` confirma que algo quedó guardado. */
  readonly tono?: "paprika" | "verde";
  /** El botón flotante de la Libreta mide 54 px y no ocupa todo el ancho. */
  readonly flotante?: boolean;
}

/** La acción de la pantalla: una sola a la vista. Dice lo que hace, con el monto. */
export function BotonPrincipal({
  tono = "paprika",
  flotante = false,
  busy = false,
  icon,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: PrincipalProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        CLASE_PRINCIPAL,
        APAGADO,
        tono === "verde" && "bg-verde relieve-verde",
        flotante && "min-h-flotante w-auto",
        className,
      )}
      {...rest}
    >
      <Contenido busy={busy} icon={icon}>
        {children}
      </Contenido>
    </button>
  );
}

export function BotonSecundario({
  busy = false,
  icon,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: BotonProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(CLASE_SECUNDARIO, "disabled:bg-fondo-hundido disabled:text-tinta-suave", className)}
      {...rest}
    >
      <Contenido busy={busy} icon={icon}>
        {children}
      </Contenido>
    </button>
  );
}

/** Clases del botón cuadrado (cerrar, volver), también para enlaces. */
export const CLASE_CUADRADO =
  "inline-flex size-cuadrado shrink-0 items-center justify-center rounded-radio-sm " +
  "border-(length:--borde-ancho) border-borde bg-fondo text-tinta relieve relieve-sm toque-extendido " +
  "disabled:bg-fondo-hundido disabled:text-tinta-suave";

interface CuadradoProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Lo que hace el botón, para lectores de pantalla: el ícono va solo. */
  readonly label: string;
}

export function BotonCuadrado({ label, className, children, type = "button", ...rest }: CuadradoProps) {
  return (
    <button type={type} aria-label={label} className={cx(CLASE_CUADRADO, className)} {...rest}>
      {children}
    </button>
  );
}
