"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, type KeyboardEventHandler, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { useDemoStore } from "@/lib/demo";
import { BotonCuadrado } from "./botones";

interface SheetProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string;
  readonly onClose: () => void;
  /** La hoja ocupa justo el alto de la pantalla y su contenido lo reparte (teclado de montos). */
  readonly fill?: boolean;
  /** Teclas que la hoja atiende esté donde esté el foco (teclado físico sobre el teclado de montos). */
  readonly onKeyDown?: KeyboardEventHandler<HTMLDialogElement>;
  readonly children: ReactNode;
}

/**
 * Hoja para capturar algo sin perder la pantalla de atrás. En teléfono ocupa
 * toda la pantalla, sobre blanco; en tableta y escritorio es una ventana
 * centrada. Cada paso muestra una sola acción. Usa <dialog>,
 * que ya resuelve el foco, la tecla Escape y el fondo inerte.
 */
export function Sheet({ open, title, description, onClose, fill = false, onKeyDown, children }: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const demo = useDemoStore();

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
      onKeyDown={onKeyDown}
      className="m-0 h-dvh max-h-none w-full max-w-none overflow-x-clip overflow-y-auto overscroll-contain bg-fondo p-0 text-tinta backdrop:bg-fondo-hundido open:animate-sheet amplio:m-auto amplio:h-fit amplio:max-h-[calc(100dvh-var(--espacio-5)*2)] amplio:max-w-md amplio:rounded-radio-lg amplio:border-(length:--borde-ancho) amplio:border-tinta"
    >
      {/* La hoja tapa la franja de la demostración: la lleva también adentro. */}
      {open && demo && (
        <p className="sticky top-0 z-10 flex min-h-(--alto-franja) items-center justify-center bg-tinta px-3 pt-[env(safe-area-inset-top)] text-center text-nota leading-tight font-extrabold text-fondo amplio:rounded-t-[calc(var(--radio-lg)-var(--borde-ancho))]">
          Tienda de demostración. Los datos son ficticios.
        </p>
      )}
      {open && (
        <div
          className={cx(
            "pt-safe pb-safe mx-auto flex w-full max-w-xl flex-col px-5",
            "apaisado:max-w-4xl apaisado:px-[max(var(--espacio-5),env(safe-area-inset-left),env(safe-area-inset-right))]",
            fill && "min-h-pantalla amplio:min-h-0",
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
          <div className={cx("pt-5 apaisado:pt-2", fill && "flex flex-1 flex-col")}>{children}</div>
        </div>
      )}
    </dialog>
  );
}
