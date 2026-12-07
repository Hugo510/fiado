import { cx } from "@/lib/cx";
import { avatarInitials, avatarTone } from "@/lib/avatar";

const TONOS = {
  durazno: "bg-avatar-durazno",
  maiz: "bg-avatar-maiz",
  menta: "bg-avatar-menta",
  cielo: "bg-avatar-cielo",
  lila: "bg-avatar-lila",
} as const;

/** Iniciales del cliente sobre uno de los cinco colores, siempre el mismo para su nombre. */
export function Avatar({ name, small = false }: { name: string; small?: boolean }) {
  return (
    <span
      aria-hidden
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-radio-sm font-black text-tinta",
        small ? "size-9 text-nota" : "size-avatar text-etiqueta",
        TONOS[avatarTone(name)],
      )}
    >
      {avatarInitials(name)}
    </span>
  );
}
