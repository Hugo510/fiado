"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { BotonCuadrado } from "./botones";

interface SheetProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string;
  readonly onClose: () => void;
  /** La hoja ocupa justo el alto de la pantalla y su contenido lo reparte (teclado de montos). */
  readonly fill?: boolean;
  readonly children: ReactNode;
}

/**
 * Hoja para capturar algo sin perder la pantalla de atrás. Ocupa toda la
 * pantalla, sobre blanco: así cada paso muestra una sola acción. Usa <dialog>,
 * que ya resuelve el foco, la tecla Escape y el fondo inerte.
 */
export function Sheet({ open, title, description, onClose, fill = false, children }: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      // Si la hoja pide un dato, el cursor empieza en su primer campo.
      element.querySelector<HTMLElement>("input:not([type=checkbox]), textarea")?.focus();
    }
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-0 h-dvh max-h-none w-full max-w-none overflow-x-clip overflow-y-auto overscroll-contain bg-fondo p-0 text-tinta open:animate-sheet"
    >
      {open && (
        <div
          className={cx(
            "pt-safe pb-safe mx-auto flex w-full max-w-xl flex-col px-5",
            fill && "min-h-dvh",
          )}
        >
          <div className="flex min-h-toque items-center justify-between gap-3">
            <BotonCuadrado label="Cerrar" onClick={onClose}>
              <X className="size-5" strokeWidth={3.2} aria-hidden />
            </BotonCuadrado>
            <h2 id={titleId} className="min-w-0 flex-1 text-center text-subtitulo">
              {title}
            </h2>
            <span aria-hidden className="w-cuadrado shrink-0" />
          </div>
          {description && <p className="pt-3 text-center text-tinta-suave">{description}</p>}
          <div className={cx("pt-5", fill && "flex flex-1 flex-col")}>{children}</div>
        </div>
      )}
    </dialog>
  );
}
