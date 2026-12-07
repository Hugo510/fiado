import type { Metadata } from "next";
import Link from "next/link";
import { PublicPage } from "@/components/PublicPage";

export const metadata: Metadata = { title: "Aviso de privacidad · Fiado" };

const SECTIONS: ReadonlyArray<readonly [string, string]> = [
  [
    "Qué datos guardamos",
    "Solo tu nombre y tu número de celular. No guardamos domicilio, identificaciones, datos bancarios ni contraseñas de tu banco.",
  ],
  [
    "Para qué los usamos",
    "Para llevar la cuenta de lo que te fiamos y para enviarte la solicitud de cobro a la aplicación de tu banco cuando decidas pagar. No los usamos para publicidad.",
  ],
  [
    "Con quién se comparten",
    "Tu celular se envía al proveedor de cobros CoDi únicamente al crear una solicitud de pago. No vendemos ni cedemos tus datos a nadie más.",
  ],
  [
    "Quién puede verlos",
    "El dueño del negocio ve tu nombre, tu celular y tu saldo. Los empleados ven tu nombre, si debes o estás al corriente, y solo los últimos cuatro dígitos de tu celular.",
  ],
  [
    "Tus derechos",
    "Puedes pedir en la tienda que te muestren tus datos, que los corrijan o que los borren. Para borrarlos, tu cuenta debe estar sin deudas abiertas.",
  ],
  [
    "Tu consentimiento",
    "Te damos de alta solo si estás de acuerdo, y registramos la fecha en que lo aceptaste. Puedes retirarlo cuando quieras en la tienda.",
  ],
];

export default function PrivacyPage() {
  return (
    <PublicPage>
      <article className="animate-rise pb-10">
        <h1 className="font-display text-3xl leading-tight font-semibold tracking-tight">
          Aviso de privacidad
        </h1>
        <p className="mt-2 text-muted">
          Este negocio usa Fiado para llevar su libreta. El responsable de tus datos es el negocio
          que te da de alta.
        </p>
        <dl className="mt-6 grid gap-3">
          {SECTIONS.map(([title, text]) => (
            <div key={title} className="rounded-3xl border border-line bg-surface p-4 shadow-card">
              <dt className="font-semibold">{title}</dt>
              <dd className="mt-1 text-[0.95rem] text-muted">{text}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-6 text-center">
          <Link href="/" className="font-semibold text-brand underline">
            Volver a la libreta
          </Link>
        </p>
      </article>
    </PublicPage>
  );
}
