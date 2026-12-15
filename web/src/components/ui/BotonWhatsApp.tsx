import { MessageCircle } from "lucide-react";
import { whatsappUrl } from "@/lib/whatsapp";
import { CLASE_SECUNDARIO, TRAZO } from "./botones";

interface Props {
  /** El mensaje completo, con su enlace si lleva uno. */
  readonly text: string;
  /** Celular del cliente, solo cuando quien lo usa es la dueña. */
  readonly phone?: string | null;
  readonly children?: string;
}

/**
 * «Mandar por WhatsApp»: un enlace a wa.me con el texto ya escrito. Lo manda
 * la persona desde su teléfono; Fiado no envía mensajes por su cuenta.
 */
export function BotonWhatsApp({ text, phone, children = "Mandar por WhatsApp" }: Props) {
  return (
    <a
      href={whatsappUrl(text, phone)}
      target="_blank"
      rel="noopener noreferrer"
      className={CLASE_SECUNDARIO}
    >
      <MessageCircle className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
      <span className="break-words">{children}</span>
    </a>
  );
}
