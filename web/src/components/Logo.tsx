import Image from "next/image";
import logoClaro from "@/assets/marca/fiado-logo.svg";
import logoOscuro from "@/assets/marca/fiado-logo-oscuro.svg";
import { cx } from "@/lib/cx";

/**
 * Logo de Fiado tal como viene en el paquete de marca: no se recolorea. Sobre
 * papel claro va el de tinta; sobre papel oscuro, su versión para fondos oscuros.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <>
      <Image src={logoClaro} alt="Fiado" priority className={cx("logo-claro w-auto", className)} />
      <Image src={logoOscuro} alt="Fiado" priority className={cx("logo-oscuro w-auto", className)} />
    </>
  );
}
