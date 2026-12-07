import Image from "next/image";
import logo from "@/assets/marca/fiado-logo.svg";
import { cx } from "@/lib/cx";

/** Logo de Fiado tal como viene en el paquete de marca: no se recolorea ni se deforma. */
export function Logo({ className }: { className?: string }) {
  return <Image src={logo} alt="Fiado" priority className={cx("w-auto", className)} />;
}
