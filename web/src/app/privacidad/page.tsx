import type { Metadata } from "next";
import { PublicPage } from "@/components/PublicPage";
import { BotonVolver } from "@/components/ui/BotonVolver";

export const metadata: Metadata = { title: "Aviso de privacidad · Fiado" };

const SECTIONS: ReadonlyArray<readonly [string, string]> = [
  [
    "Qué datos guardamos",
    "Solo tu nombre y tu número de celular. No guardamos domicilio, identificaciones, datos bancarios ni contraseñas de tu banco.",
  ],
  [
    "Para qué los usamos",
    "Para llevar la cuenta de lo que te fiamos y para enviarte la solicitud de cobro a la aplicación de tu banco cuando decidas pagar o, si lo autorizaste, en tu día de pago. No los usamos para publicidad.",
  ],
  [
    "Con quién se comparten",
    "Tu celular se envía al proveedor de cobros CoDi únicamente al crear una solicitud de pago. No vendemos ni cedemos tus datos a nadie más.",
  ],
  [
    "Quién puede verlos",
    "El dueño del negocio ve tu nombre, tu celular y tu saldo. Los empleados ven tu nombre, tu saldo y solo los últimos cuatro dígitos de tu celular; no ven lo que suman las cuentas de todos los clientes.",
  ],
  [
    "Tu cuenta en tu celular",
    "La tienda puede compartirte un enlace para ver tu cuenta: tu nombre de pila, los últimos cuatro dígitos de tu celular, tu saldo, tus notas abiertas y tus pagos. No muestra a otros clientes ni quién de la tienda anotó cada cosa. El enlace da acceso a quien lo tenga: no lo reenvíes. Si lo compartiste por error, pide en la tienda que te lo cambien por uno nuevo: el anterior deja de servir en ese momento. También caduca solo si pasan 180 días sin usarse.",
  ],
  [
    "Tu día de pago",
    "Tú o la tienda pueden fijar el día en que acostumbras pagar. Solo si lo autorizas, ese día te llega la solicitud de cobro a la aplicación de tu banco: como máximo dos en el día, nunca de noche, y pagas solo si la aceptas. Guardamos la fecha en que lo autorizaste y quién lo registró. Puedes apagarlo cuando quieras desde tu enlace o en la tienda. Fiado no te envía mensajes: los recordatorios los manda la tienda desde su propio teléfono.",
  ],
  [
    "Tus comprobantes",
    "Cada pago confirmado tiene un comprobante con folio. Si compartes el enlace o el código de un comprobante, quien lo abra verá el folio, la fecha, el monto, el nombre del negocio, tu nombre de pila y la forma de pago; no verá tus notas ni tu saldo. El enlace de un comprobante ya compartido no se puede anular.",
  ],
  [
    "Si registras tu tienda",
    "Al dar de alta tu tienda nos das tu correo, el nombre de la tienda, el titular y la CLABE de la cuenta donde quieres recibir los pagos. La CLABE y el titular se envían al proveedor de cobros CoDi para registrar la cuenta y Fiado no los guarda: solo conserva el identificador que devuelve el proveedor, los últimos cuatro dígitos de la CLABE, el estado de la cuenta y las fechas en que se registró y se revisó.",
  ],
  [
    "Tus derechos",
    "Puedes pedir en la tienda que te muestren tus datos, que los corrijan o que los borren. Para borrarlos, tu cuenta debe estar sin deudas abiertas; la tienda lo tramita contigo directamente.",
  ],
  [
    "Tu consentimiento",
    "Te damos de alta solo si estás de acuerdo, y registramos la fecha en que lo aceptaste. Puedes retirarlo cuando quieras en la tienda.",
  ],
];

export default function PrivacyPage() {
  return (
    <PublicPage>
      <article className="animate-rise pb-5">
        <h1 className="pt-3 text-titular">Aviso de privacidad</h1>
        <p className="pt-2 text-tinta-suave">
          Este negocio usa Fiado para llevar su libreta. El responsable de tus datos es el negocio
          que te da de alta.
        </p>
        <dl className="grid gap-3 pt-5">
          {SECTIONS.map(([title, text]) => (
            <div key={title} className="grid gap-2 border-t-(length:--borde-ancho) border-borde pt-3">
              <dt className="text-subtitulo">{title}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        <p className="pt-5">
          <BotonVolver fallback="/entrar/" />
        </p>
      </article>
    </PublicPage>
  );
}
