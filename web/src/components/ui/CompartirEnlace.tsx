"use client";

import { Copy, Share2 } from "lucide-react";
import { useState } from "react";
import { QrCode } from "@/features/cobros/QrCode";
import { BotonPrincipal, BotonSecundario, TRAZO } from "./botones";
import { BotonWhatsApp } from "./BotonWhatsApp";

interface Props {
  /** Dirección completa que se comparte. */
  readonly url: string;
  /** Qué es, para el lector de pantalla del código: «Código de la cuenta de Lupita». */
  readonly qrLabel: string;
  /** Texto que acompaña al enlace al compartirlo por otra app. */
  readonly message: string;
  /** Lo que dice el botón principal: «Compartir su cuenta». */
  readonly action: string;
  /** El botón de compartir es la acción de la pantalla; si no, va como secundario. */
  readonly principal?: boolean;
  /** Celular del cliente para abrir su chat de WhatsApp. Solo se pasa si lo usa la dueña. */
  readonly whatsappPhone?: string | null;
}

/**
 * Un enlace para compartir: su código para escanearlo ahí mismo y los botones
 * para mandarlo. Quien comparte es la persona, desde su teléfono: la app no
 * envía mensajes. Sin la hoja de compartir del sistema, queda «Copiar enlace».
 */
export function CompartirEnlace({
  url,
  qrLabel,
  message,
  action,
  principal = false,
  whatsappPhone,
}: Props) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const share = async () => {
    try {
      await navigator.share({ text: message, url });
    } catch {
      // La persona cerró la hoja de compartir: no es un error.
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 4000);
    } catch {
      // Sin permiso para el portapapeles: se muestra el enlace para copiarlo a mano.
      setManual(true);
    }
  };
  const Compartir = principal ? BotonPrincipal : BotonSecundario;

  return (
    <div className="grid gap-3">
      <div className="mx-auto w-full max-w-56 rounded-radio border-(length:--borde-ancho) border-tinta p-2">
        <QrCode value={url} label={qrLabel} />
      </div>
      {canShare && (
        <Compartir
          onClick={() => void share()}
          icon={<Share2 className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
        >
          {action}
        </Compartir>
      )}
      <BotonWhatsApp text={`${message} ${url}`} phone={whatsappPhone} />
      <BotonSecundario
        onClick={() => void copy()}
        icon={<Copy className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />}
      >
        {copied ? "Enlace copiado" : "Copiar enlace"}
      </BotonSecundario>
      <p aria-live="polite" className="sr-only">
        {copied ? "Enlace copiado" : ""}
      </p>
      {manual && (
        <label className="grid gap-2">
          <span className="text-etiqueta">Copia este enlace</span>
          <textarea
            readOnly
            rows={3}
            value={url}
            onFocus={(event) => event.target.select()}
            className="w-full rounded-radio border-(length:--borde-ancho) border-borde-fuerte bg-fondo p-3 text-nota break-all"
          />
        </label>
      )}
    </div>
  );
}
