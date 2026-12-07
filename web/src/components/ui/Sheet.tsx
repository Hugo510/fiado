"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

interface SheetProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/**
 * Hoja inferior para capturar algo sin salir de la pantalla. Usa <dialog>, que
 * ya resuelve el foco, la tecla Escape y el fondo inerte.
 */
export function Sheet({ open, title, description, onClose, children }: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) onClose(); // toque en el fondo
      }}
      className="m-0 mt-auto max-h-[92dvh] w-full max-w-xl bg-transparent p-0 text-ink backdrop:bg-black/45 backdrop:backdrop-blur-[2px] open:animate-sheet sm:mx-auto"
    >
      {open && (
        <div className="pb-safe rounded-t-[28px] border border-b-0 border-line bg-surface px-5 pt-3 shadow-float">
          <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-line" aria-hidden />
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 id={titleId} className="font-display text-2xl font-semibold tracking-tight">
                {title}
              </h2>
              {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-surface-2"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <div className="max-h-[70dvh] overflow-y-auto overscroll-contain pb-2">{children}</div>
        </div>
      )}
    </dialog>
  );
}
