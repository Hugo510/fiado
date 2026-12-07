"use client";

import { ArrowRight, KeyRound, Mail, NotebookPen, Store, UserRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Splash } from "@/components/AppShell";
import { Button } from "@/components/ui/Button";
import { ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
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
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5">
      <div className="pt-safe flex flex-1 flex-col justify-center gap-8 py-10">
        <header className="animate-rise">
          <span className="grid size-16 place-items-center rounded-[22px] bg-brand text-on-brand shadow-float">
            <NotebookPen className="size-8" aria-hidden />
          </span>
          <h1 className="mt-5 font-display text-[2.6rem] leading-none font-semibold tracking-tight">
            Fiado
          </h1>
          <p className="mt-2 text-lg text-muted">
            La libreta de tu tienda, con cobro al celular del cliente.
          </p>
        </header>

        {status === "unavailable" ? (
          <div className="grid gap-3">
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
      <p className="pb-safe text-center text-sm text-muted">
        <Link href="/privacidad/" className="font-semibold underline">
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
      <p className="text-sm font-semibold text-muted">
        Entorno local. Elige con quién entrar; son usuarios ficticios.
      </p>
      {DEV_USERS.map((user) => (
        <button
          key={user.token}
          type="button"
          disabled={busy !== null}
          onClick={() => void enter(user.token)}
          className="flex items-center gap-4 rounded-3xl border border-line bg-surface p-4 text-left shadow-card transition-transform duration-150 active:scale-[0.98] disabled:opacity-60"
        >
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-soft text-brand-strong">
            {user.token === "dev-owner" ? (
              <Store className="size-6" aria-hidden />
            ) : (
              <UserRound className="size-6" aria-hidden />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-lg font-semibold">{user.label}</span>
            <span className="block text-sm text-muted">{user.hint}</span>
          </span>
          <ArrowRight className="size-5 text-muted" aria-hidden />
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
          <p className="rounded-2xl bg-brand-soft px-4 py-3 text-sm font-medium text-brand-strong">
            Es tu primera vez. Elige una contraseña que solo tú conozcas.
          </p>
          <Field
            label="Nueva contraseña"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            hint="Al menos 10 caracteres, con letras minúsculas y números."
            prefix={<KeyRound className="size-5" aria-hidden />}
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
            prefix={<Mail className="size-5" aria-hidden />}
          />
          <Field
            label="Contraseña"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            prefix={<KeyRound className="size-5" aria-hidden />}
          />
        </>
      )}
      <ErrorNote error={error} />
      <Button
        type="submit"
        size="lg"
        block
        busy={busy}
        disabled={challenge ? newPassword.length < 10 : !email.includes("@") || password === ""}
      >
        {challenge ? "Guardar y entrar" : "Entrar"}
      </Button>
      {!challenge && (
        <p className="text-center text-sm text-muted">
          ¿No tienes cuenta? El dueño del negocio te invita con tu correo.
        </p>
      )}
    </form>
  );
}
