"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Splash } from "@/components/AppShell";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/Button";
import { ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { cx } from "@/lib/cx";
import { DEV_USERS, type SignInResult } from "./auth";
import { useSession } from "./SessionProvider";

/** Inicio de sesión. En local se elige un usuario ficticio; en AWS, correo y contraseña. */
export function SignInScreen() {
  const { status, authMode, refresh } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (status === "signedIn") router.replace("/");
  }, [status, router]);

  if (status === "loading" || status === "signedIn") return <Splash />;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-4">
      <div className="pt-safe flex flex-1 flex-col justify-center gap-6 py-6">
        <header className="grid animate-rise gap-4">
          <h1>
            <Logo className="h-12" />
          </h1>
          <p className="text-subtitulo">La libreta de tu tienda, con cobro al celular del cliente.</p>
        </header>

        {status === "unavailable" ? (
          <div className="grid gap-2">
            <ErrorNote error={new Error("No pudimos conectar con el servicio. Revisa tu internet.")} />
            <Button variant="secondary" onClick={() => void refresh()}>
              Reintentar
            </Button>
          </div>
        ) : authMode === "dev" ? (
          <DevSignIn />
        ) : (
          <PasswordSignIn />
        )}
      </div>
      <p className="pb-safe text-center text-nota text-tinta-suave">
        <Link
          href="/privacidad/"
          className="inline-flex min-h-toque items-center text-etiqueta text-paprika"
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
    <section className="grid animate-rise gap-2" style={{ animationDelay: "80ms" }}>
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
            "flex min-h-toque items-center gap-4 rounded-radio p-4 text-left disabled:opacity-50",
            user.token === "dev-owner"
              ? "bg-paprika text-sobre-paprika"
              : "border border-renglon-fuerte bg-superficie text-tinta",
          )}
        >
          <span className="min-w-0 flex-1">
            <span className="block text-etiqueta">Entrar como {user.label.toLowerCase()}</span>
            <span className="block text-nota">{user.hint}</span>
          </span>
          <ArrowRight className="size-5 shrink-0" aria-hidden />
        </button>
      ))}
      <ErrorNote error={error} />
    </section>
  );
}

function PasswordSignIn() {
  const { signInWithPassword, refresh } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [challenge, setChallenge] = useState<Extract<
    SignInResult,
    { kind: "newPasswordRequired" }
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (challenge) {
        await challenge.complete(newPassword);
        await refresh();
      } else {
        const result = await signInWithPassword(email, password);
        if (result.kind === "newPasswordRequired") setChallenge(result);
      }
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="grid animate-rise gap-4"
      style={{ animationDelay: "80ms" }}
      noValidate
    >
      {challenge ? (
        <>
          <p className="text-etiqueta text-tinta">
            Es tu primera vez. Elige una contraseña que solo tú conozcas.
          </p>
          <Field
            label="Nueva contraseña"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            hint="Al menos 10 caracteres, con letras minúsculas y números."
          />
        </>
      ) : (
        <>
          <Field
            label="Correo"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="username"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
          />
          <Field
            label="Contraseña"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
          />
        </>
      )}
      <ErrorNote error={error} />
      <Button
        type="submit"
        block
        busy={busy}
        disabled={challenge ? newPassword.length < 10 : !email.includes("@") || password === ""}
      >
        {challenge ? "Guardar y entrar" : "Entrar"}
      </Button>
      {!challenge && (
        <p className="text-center text-nota text-tinta-suave">
          ¿No tienes cuenta? El dueño del negocio te invita con tu correo.
        </p>
      )}
    </form>
  );
}
