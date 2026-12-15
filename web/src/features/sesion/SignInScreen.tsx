"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Splash } from "@/components/AppShell";
import { Logo } from "@/components/Logo";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE, CLASE_PRINCIPAL, CLASE_SECUNDARIO, TRAZO } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { cx } from "@/lib/cx";
import { isOnline } from "@/lib/online";
import { DEV_USERS, type SignInResult } from "./auth";
import { looksLikeEmail, offlineError } from "./authErrors";
import { useSession } from "./SessionProvider";

/** Inicio de sesión. En local se elige un usuario ficticio; en AWS, correo y contraseña. */
export function SignInScreen() {
  const { status, authMode, refresh, canRegister } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (status === "signedIn") router.replace("/");
    else if (status === "noStore") router.replace("/registro/");
  }, [status, router]);

  if (status === "loading" || status === "signedIn" || status === "noStore") return <Splash />;

  return (
    <main className="mx-auto flex min-h-pantalla w-full max-w-md flex-col px-5">
      <div className="pt-safe flex flex-1 flex-col justify-center gap-5 py-5">
        <header className="grid animate-rise gap-3">
          <h1>
            <Logo className="h-12" />
          </h1>
          <p className="text-subtitulo">La libreta de tu tienda, con cobro al celular del cliente.</p>
        </header>

        {status === "unavailable" ? (
          <div className="grid gap-2">
            <ErrorNote error={new Error("No pudimos conectar con el servicio. Revisa tu internet.")} />
            <BotonSecundario onClick={() => void refresh()}>Reintentar</BotonSecundario>
          </div>
        ) : authMode === "dev" ? (
          <DevSignIn />
        ) : (
          <PasswordSignIn />
        )}
        {canRegister && status !== "unavailable" && (
          <p className="text-center">
            <Link href="/registro/" className={CLASE_ENLACE}>
              ¿Tienda nueva? Registra tu tienda
            </Link>
          </p>
        )}
      </div>
      <p className="pb-safe text-center text-nota text-tinta-suave">
        <Link
          href="/privacidad/"
          className={CLASE_ENLACE}
        >
          Aviso de privacidad
        </Link>
      </p>
    </main>
  );
}

function DevSignIn() {
  const { signInDev } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const enter = async (token: string) => {
    setBusy(token);
    setError(null);
    try {
      await signInDev(token);
    } catch (failure) {
      setError(failure);
      setBusy(null);
    }
  };

  return (
    <section className="grid animate-rise gap-3" style={{ animationDelay: "80ms" }}>
      <p className="text-nota text-tinta-suave">
        Entorno local. Elige con quién entrar; las dos cuentas son ficticias.
      </p>
      {DEV_USERS.map((user) => (
        <button
          key={user.token}
          type="button"
          disabled={busy !== null}
          onClick={() => void enter(user.token)}
          className={cx(
            user.token === "dev-owner" ? CLASE_PRINCIPAL : CLASE_SECUNDARIO,
            "justify-between text-left",
          )}
        >
          <span className="grid min-w-0 flex-1">
            <span>Entrar como {user.label.toLowerCase()}</span>
            <span className="text-nota">{user.hint}</span>
          </span>
          <ArrowRight className="size-5 shrink-0" strokeWidth={TRAZO} aria-hidden />
        </button>
      ))}
      <ErrorNote error={error} />
    </section>
  );
}

type View = "signIn" | "newPassword" | "forgotEmail" | "forgotCode";

const MIN_PASSWORD = 10;
const PASSWORD_HINT = "Al menos 10 caracteres, con letras minúsculas y números.";

function PasswordSignIn() {
  const { signInWithPassword, requestPasswordReset, confirmPasswordReset, refresh } = useSession();
  const [view, setView] = useState<View>("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<Extract<
    SignInResult,
    { kind: "newPasswordRequired" }
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ field: string; text: string } | null>(null);
  // El estado tarda un render en llegar: este candado detiene el doble toque de inmediato.
  const sending = useRef(false);
  const form = useRef<HTMLFormElement>(null);

  // Al cambiar de paso, el cursor empieza en su primer campo vacío.
  useEffect(() => {
    if (view === "signIn") return;
    const fields = form.current?.querySelectorAll<HTMLInputElement>("input:not([readonly])");
    const target = Array.from(fields ?? []).find((field) => field.value === "") ?? fields?.[0];
    target?.focus();
  }, [view]);

  const go = (next: View) => {
    setView(next);
    setError(null);
    setNotice(null);
    setFieldError(null);
    setNewPassword("");
    setCode("");
  };

  /** Marca el campo que falta y pone ahí el cursor. */
  const invalid = (field: string, text: string) => {
    setFieldError({ field, text });
    form.current?.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
  };
  const errorOf = (field: string) => (fieldError?.field === field ? fieldError.text : null);

  const run = async (action: () => Promise<void>) => {
    if (sending.current) return;
    setFieldError(null);
    setNotice(null);
    if (!isOnline()) {
      setError(offlineError());
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Se lee lo que hay en los campos: el navegador o el gestor de contraseñas
    // pueden haberlos llenado sin avisar a React.
    const data = new FormData(event.currentTarget);
    const typed = (name: string, fallback: string) => {
      const value = data.get(name);
      return typeof value === "string" ? value : fallback;
    };
    const mail = view === "signIn" || view === "forgotEmail" ? typed("email", email) : email;
    const secret = typed("password", password);
    const fresh = typed("new-password", newPassword);
    const digits = typed("code", code);
    setEmail(mail);
    setPassword(secret);
    setNewPassword(fresh);
    setCode(digits);

    if (view === "signIn") {
      if (!looksLikeEmail(mail)) return invalid("email", "Escribe tu correo completo.");
      if (secret === "") return invalid("password", "Escribe tu contraseña.");
      return void run(async () => {
        const result = await signInWithPassword(mail, secret);
        if (result.kind === "newPasswordRequired") {
          setChallenge(result);
          go("newPassword");
        }
      });
    }
    if (view === "forgotEmail") {
      if (!looksLikeEmail(mail)) return invalid("email", "Escribe tu correo completo.");
      return void run(async () => {
        await requestPasswordReset(mail);
        go("forgotCode");
      });
    }
    if (view === "newPassword") {
      if (fresh.length < MIN_PASSWORD) return invalid("new-password", PASSWORD_HINT);
      return void run(async () => {
        await challenge?.complete(fresh);
        await refresh();
      });
    }
    if (digits.trim() === "") return invalid("code", "Escribe el código que llegó a tu correo.");
    if (fresh.length < MIN_PASSWORD) return invalid("new-password", PASSWORD_HINT);
    void run(async () => {
      await confirmPasswordReset(mail, digits, fresh);
      try {
        // Con la contraseña ya guardada, entra sin pedirla otra vez.
        const result = await signInWithPassword(mail, fresh);
        if (result.kind === "signedIn") return;
      } catch {
        // La contraseña quedó guardada; si no se pudo entrar, se pide de nuevo.
      }
      go("signIn");
      setPassword("");
      setNotice("Contraseña guardada. Entra con ella.");
    });
  };

  const resend = () =>
    void run(async () => {
      await requestPasswordReset(email);
      setCode("");
      setNotice("Te mandamos otro código. El anterior ya no sirve.");
    });

  const emailField = (
    <Field
      label="Correo"
      name="email"
      type="email"
      value={email}
      onChange={(event) => setEmail(event.target.value)}
      onKeyDown={(event) => {
        // «Siguiente» en el teclado del teléfono pasa a la contraseña en vez de enviar a medias.
        if (event.key !== "Enter" || view !== "signIn" || password !== "") return;
        event.preventDefault();
        form.current?.querySelector<HTMLInputElement>('[name="password"]')?.focus();
      }}
      autoComplete="username"
      inputMode="email"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      enterKeyHint={view === "signIn" ? "next" : "send"}
      error={errorOf("email")}
    />
  );
  const backToSignIn = (
    <button type="button" className={cx(CLASE_ENLACE, "justify-self-center")} onClick={() => go("signIn")}>
      Volver a entrar
    </button>
  );

  return (
    <form
      ref={form}
      method="post"
      action="/entrar/"
      onSubmit={submit}
      aria-busy={busy || undefined}
      className="grid animate-rise gap-3"
      style={{ animationDelay: "80ms" }}
      noValidate
    >
      {view === "signIn" && (
        <>
          {emailField}
          <PasswordField
            label="Contraseña"
            name="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            enterKeyHint="go"
            error={errorOf("password")}
          />
        </>
      )}
      {view === "newPassword" && (
        <>
          <p className="text-etiqueta text-tinta">
            Es tu primera vez. Elige una contraseña que solo tú conozcas.
          </p>
          <AccountEmail email={email} />
          <PasswordField
            label="Nueva contraseña"
            name="new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            enterKeyHint="go"
            hint={PASSWORD_HINT}
            error={errorOf("new-password")}
          />
        </>
      )}
      {view === "forgotEmail" && (
        <>
          <p className="text-etiqueta text-tinta">
            Escribe tu correo y te mandamos un código para elegir una contraseña nueva.
          </p>
          {emailField}
        </>
      )}
      {view === "forgotCode" && (
        <>
          <p className="text-etiqueta text-tinta">
            Si {email.trim().toLowerCase()} tiene cuenta, ya le llegó un código de 6 dígitos. Revisa
            también el correo no deseado.
          </p>
          <AccountEmail email={email} />
          <Field
            label="Código del correo"
            name="code"
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            autoComplete="one-time-code"
            inputMode="numeric"
            enterKeyHint="next"
            error={errorOf("code")}
          />
          <PasswordField
            label="Nueva contraseña"
            name="new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            enterKeyHint="go"
            hint={PASSWORD_HINT}
            error={errorOf("new-password")}
          />
        </>
      )}

      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="rounded-radio-sm bg-verde-tenue px-3 py-2 text-etiqueta text-tinta">
          {notice}
        </p>
      )}
      <BotonPrincipal type="submit" busy={busy}>
        {view === "signIn"
          ? busy
            ? "Entrando"
            : "Entrar"
          : view === "newPassword"
            ? "Guardar y entrar"
            : view === "forgotEmail"
              ? "Enviar código"
              : "Guardar contraseña y entrar"}
      </BotonPrincipal>

      {view === "signIn" && (
        <>
          <button
            type="button"
            className={cx(CLASE_ENLACE, "justify-self-center")}
            onClick={() => go("forgotEmail")}
          >
            ¿Olvidaste tu contraseña?
          </button>
          <p className="text-center text-nota text-tinta-suave">
            ¿No tienes cuenta? El dueño del negocio te invita con tu correo.
          </p>
        </>
      )}
      {view === "forgotEmail" && backToSignIn}
      {view === "forgotCode" && (
        <>
          <p className="text-nota text-tinta-suave">
            ¿Es tu primera vez y nunca has entrado? No llega código: entra con la contraseña
            temporal de tu invitación.
          </p>
          <div className="flex flex-wrap justify-center gap-x-5">
            <button type="button" disabled={busy} className={CLASE_ENLACE} onClick={resend}>
              Enviar otro código
            </button>
            {backToSignIn}
          </div>
        </>
      )}
    </form>
  );
}

/**
 * El correo de la cuenta, fuera de la vista: el gestor de contraseñas lo
 * necesita en el mismo formulario para guardar la contraseña nueva con su usuario.
 */
function AccountEmail({ email }: { email: string }) {
  return (
    <input
      type="email"
      name="email"
      value={email.trim().toLowerCase()}
      readOnly
      autoComplete="username"
      tabIndex={-1}
      aria-hidden
      className="sr-only"
    />
  );
}
