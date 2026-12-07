"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Logo } from "@/components/Logo";
import { BUTTON_BASE, BUTTON_VARIANTS } from "./Button";

interface SheetProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/**
 * Hoja para capturar algo sin perder la pantalla de atrás. Ocupa toda la
 * pantalla, sobre papel: así cada paso muestra una sola acción. Usa <dialog>,
 * que ya resuelve el foco, la tecla Escape y el fondo inerte.
 */
export function Sheet({ open, title, description, onClose, children }: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      // Si la hoja pide un dato, el cursor empieza en su primer campo.
      element.querySelector<HTMLElement>("input:not([type=checkbox])")?.focus();
    }
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto overscroll-contain bg-papel p-0 text-tinta open:animate-sheet"
    >
      {open && (
        <div className="pt-safe pb-safe mx-auto w-full max-w-xl px-4">
          <div className="flex min-h-toque items-center justify-between gap-4">
            <Logo className="h-7" />
            <button type="button" onClick={onClose} className={`${BUTTON_BASE} ${BUTTON_VARIANTS.ghost} -mr-4`}>
              Cerrar
            </button>
          </div>
          <div className="grid gap-2 py-4">
            <h2 id={titleId} className="text-titular">
              {title}
            </h2>
            {description && <p className="text-tinta-suave">{description}</p>}
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
