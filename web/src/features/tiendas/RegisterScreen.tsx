"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Splash } from "@/components/AppShell";
import { Logo } from "@/components/Logo";
import { BotonPrincipal, BotonSecundario, CLASE_ENLACE } from "@/components/ui/botones";
import { ErrorNote } from "@/components/ui/Feedback";
import { Field } from "@/components/ui/Field";
import { Filtro } from "@/components/ui/Filtro";
import { PasswordField } from "@/components/ui/PasswordField";
import { newDevToken } from "@/features/sesion/auth";
import { looksLikeEmail, offlineError } from "@/features/sesion/authErrors";
import { useSession } from "@/features/sesion/SessionProvider";
import { ApiError } from "@/lib/api";
import { clabeDigits, clabeProblem, formatClabe } from "@/lib/clabe";
import { cx } from "@/lib/cx";
import { isOnline } from "@/lib/online";

const MIN_PASSWORD = 10;
const PASSWORD_HINT = "Al menos 10 caracteres, con letras minúsculas y números.";

/**
 * Alta de una tienda nueva, en dos pasos: la cuenta de quien la registra
 * (correo verificado y contraseña) y la tienda con la cuenta donde recibirá
 * los pagos. Solo existe con el interruptor `selfServiceStores` encendido.
 */
export function RegisterScreen() {
  const { status, authMode, canRegister, refresh } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (status === "signedIn") router.replace("/");
  }, [status, router]);

  if (status === "loading" || status === "signedIn") return <Splash />;

  let body: ReactNode;
  if (status === "unavailable") {
    body = (
      <div className="grid gap-2">
        <ErrorNote error={new Error("No pudimos conectar con el servicio. Revisa tu internet.")} />
        <BotonSecundario onClick={() => void refresh()}>Reintentar</BotonSecundario>
      </div>
    );
  } else if (!canRegister) {
    body = (
      <div className="grid gap-3">
        <p>
          El registro de tiendas nuevas no está disponible por ahora. Si ya tienes cuenta, entra
          con tu correo.
        </p>
        <Link href="/entrar/" className={cx(CLASE_ENLACE, "justify-self-start")}>
          Ir a Entrar
        </Link>
      </div>
    );
  } else if (status === "noStore") {
    body = <StoreForm />;
  } else if (authMode === "dev") {
    body = <DevAccount />;
  } else {
    body = <AccountForm />;
  }

  return (
    <main className="mx-auto flex min-h-pantalla w-full max-w-md flex-col px-5">
      <div className="pt-safe flex flex-1 flex-col justify-center gap-5 py-5">
        <header className="grid animate-rise gap-3">
          <p>
            <Logo className="h-10" />
          </p>
          <h1 className="text-titular">Registrar mi tienda</h1>
          {canRegister && status !== "unavailable" && (
            <p className="text-etiqueta text-tinta-suave">
              {status === "noStore" ? "Paso 2 de 2: tu tienda" : "Paso 1 de 2: tu cuenta"}
            </p>
          )}
        </header>
        {body}
      </div>
      <p className="pb-safe text-center text-nota text-tinta-suave">
        <Link href="/privacidad/" className={CLASE_ENLACE}>
          Aviso de privacidad
        </Link>
      </p>
    </main>
  );
}

/** En local no hay correo: quien registra es un usuario ficticio nuevo, sin negocio. */
function DevAccount() {
  const { signInDev } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      await signInDev(newDevToken());
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  return (
    <section className="grid animate-rise gap-3" style={{ animationDelay: "80ms" }}>
      <p className="text-nota text-tinta-suave">
        Entorno local. Aquí no se manda ningún correo: se crea una cuenta ficticia, sin tienda, y
        sigues con el alta.
      </p>
      <BotonPrincipal busy={busy} onClick={() => void create()}>
        Crear una cuenta ficticia y seguir
      </BotonPrincipal>
      <ErrorNote error={error} />
      <AlreadyHaveAccount />
    </section>
  );
}

function AlreadyHaveAccount() {
  return (
    <p className="text-center">
      <Link href="/entrar/" className={CLASE_ENLACE}>
        Ya tengo cuenta: entrar
      </Link>
    </p>
  );
}

/** Lo común de los dos formularios: candado contra el doble toque y campo con error. */
function useFormRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ field: string; text: string } | null>(null);
  const sending = useRef(false);
  const form = useRef<HTMLFormElement>(null);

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
  /** Al corregir un campo, su aviso se quita. */
  const touch = (field: string) =>
    setFieldError((current) => (current?.field === field ? null : current));
  return { busy, error, setError, notice, setNotice, invalid, errorOf, run, form, touch };
}

function Notice({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="status" className="rounded-radio-sm bg-verde-tenue px-3 py-2 text-etiqueta text-tinta">
      {text}
    </p>
  );
}

/** Paso 1 con Cognito: correo y contraseña, y luego el código que llega al correo. */
function AccountForm() {
  const { signUp, confirmSignUp, resendSignUpCode, signInWithPassword } = useSession();
  const router = useRouter();
  const [view, setView] = useState<"account" | "code">("account");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const { busy, error, setError, notice, setNotice, invalid, errorOf, run, form, touch } =
    useFormRun();

  useEffect(() => {
    if (view === "code") form.current?.querySelector<HTMLInputElement>('[name="code"]')?.focus();
  }, [view, form]);

  /** Lee los campos tal como están: el gestor de contraseñas los llena sin avisar. */
  const typed = (event: FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget);
    const value = (name: string, fallback: string) => {
      const found = data.get(name);
      return typeof found === "string" ? found : fallback;
    };
    return { mail: value("email", email), secret: value("new-password", password) };
  };
  const checked = (mail: string, secret: string): boolean => {
    if (!looksLikeEmail(mail)) {
      invalid("email", "Escribe tu correo completo.");
      return false;
    }
    if (secret.length < MIN_PASSWORD) {
      invalid("new-password", PASSWORD_HINT);
      return false;
    }
    return true;
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (view === "account") {
      const { mail, secret } = typed(event);
      setEmail(mail);
      setPassword(secret);
      if (!checked(mail, secret)) return;
      return void run(async () => {
        await signUp(mail, secret);
        setView("code");
      });
    }
    if (code.trim() === "") return invalid("code", "Escribe el código que llegó a tu correo.");
    void run(async () => {
      await confirmSignUp(email, code);
      try {
        // Con el correo confirmado, entra sin pedir la contraseña otra vez.
        await signInWithPassword(email, password);
      } catch {
        // La cuenta quedó confirmada; si no se pudo entrar, se entra en Entrar.
        router.replace("/entrar/");
      }
    });
  };

  const haveCode = () => {
    const current = form.current;
    const mail = current?.querySelector<HTMLInputElement>('[name="email"]')?.value ?? email;
    const secret =
      current?.querySelector<HTMLInputElement>('[name="new-password"]')?.value ?? password;
    setEmail(mail);
    setPassword(secret);
    setError(null);
    if (checked(mail, secret)) setView("code");
  };

  const resend = () =>
    void run(async () => {
      await resendSignUpCode(email);
      setCode("");
      setNotice("Te mandamos otro código. El anterior ya no sirve.");
    });

  return (
    <form
      ref={form}
      method="post"
      action="/registro/"
      onSubmit={submit}
      aria-busy={busy || undefined}
      className="grid animate-rise gap-3"
      style={{ animationDelay: "80ms" }}
      noValidate
    >
      {view === "account" ? (
        <>
          <p className="text-etiqueta text-tinta">
            Con este correo vas a entrar a tu libreta. Te mandamos un código para confirmarlo.
          </p>
          <Field
            label="Correo"
            name="email"
            type="email"
            value={email}
            onChange={(event) => {
          setEmail(event.target.value);
          touch("email");
        }}
            autoComplete="username"
            inputMode="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            error={errorOf("email")}
          />
          <PasswordField
            label="Contraseña"
            name="new-password"
            value={password}
            onChange={(event) => {
          setPassword(event.target.value);
          touch("new-password");
        }}
            autoComplete="new-password"
            enterKeyHint="go"
            hint={PASSWORD_HINT}
            error={errorOf("new-password")}
          />
        </>
      ) : (
        <>
          <p className="text-etiqueta text-tinta">
            Mandamos un código de 6 dígitos a {email.trim().toLowerCase()}. Revisa también el
            correo no deseado.
          </p>
          <Field
            label="Código del correo"
            name="code"
            value={code}
            onChange={(event) => {
              setCode(event.target.value.replace(/\D/g, "").slice(0, 6));
              touch("code");
            }}
            autoComplete="one-time-code"
            inputMode="numeric"
            enterKeyHint="go"
            error={errorOf("code")}
          />
        </>
      )}

      <ErrorNote error={error} />
      <Notice text={notice} />
      <BotonPrincipal type="submit" busy={busy}>
        {view === "account" ? "Crear mi cuenta" : "Confirmar mi correo"}
      </BotonPrincipal>

      {view === "account" ? (
        <div className="flex flex-wrap justify-center gap-x-5">
          <button type="button" className={CLASE_ENLACE} onClick={haveCode}>
            Ya tengo mi código
          </button>
          <Link href="/entrar/" className={CLASE_ENLACE}>
            Ya tengo cuenta: entrar
          </Link>
        </div>
      ) : (
        <div className="flex flex-wrap justify-center gap-x-5">
          <button type="button" disabled={busy} className={CLASE_ENLACE} onClick={resend}>
            Enviar otro código
          </button>
          <button
            type="button"
            className={CLASE_ENLACE}
            onClick={() => {
              setView("account");
              setError(null);
              setNotice(null);
            }}
          >
            Cambiar el correo
          </button>
        </div>
      )}
    </form>
  );
}

type Entity = "PERSON" | "BUSINESS";
const ENTITIES: ReadonlyArray<readonly [Entity, string]> = [
  ["PERSON", "De una persona"],
  ["BUSINESS", "De una empresa"],
];

/** Dónde poner el cursor cuando el servidor rechaza un dato. */
const FIELD_OF_CODE: Record<string, string> = {
  INVALID_STORE_NAME: "storeName",
  INVALID_HOLDER: "holder",
  INVALID_CLABE: "clabe",
};

/** Paso 2: la tienda y la cuenta donde recibirá los pagos. */
function StoreForm() {
  const { api, refresh, signOut } = useSession();
  const [storeName, setStoreName] = useState("");
  const [holder, setHolder] = useState("");
  const [entity, setEntity] = useState<Entity>("PERSON");
  const [clabe, setClabe] = useState("");
  const { busy, error, setError, invalid, errorOf, run, form, touch } = useFormRun();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (storeName.trim() === "") return invalid("storeName", "Escribe el nombre de tu tienda.");
    if (holder.trim() === "") {
      return invalid("holder", "Escribe el nombre del titular, como aparece en el banco.");
    }
    const problem = clabeProblem(clabe);
    if (problem) return invalid("clabe", problem);
    void run(async () => {
      try {
        await api("/api/stores", {
          method: "POST",
          body: {
            storeName: storeName.trim(),
            holder: holder.trim(),
            entity,
            clabe: clabeDigits(clabe),
          },
        });
      } catch (failure) {
        const field = failure instanceof ApiError ? FIELD_OF_CODE[failure.code] : undefined;
        if (field && failure instanceof ApiError) {
          setError(null);
          return invalid(field, failure.message);
        }
        throw failure;
      }
      // Ya tiene tienda: la sesión se vuelve a leer y la pantalla manda a la libreta.
      await refresh();
    });
  };

  return (
    <form
      ref={form}
      onSubmit={submit}
      aria-busy={busy || undefined}
      className="grid animate-rise gap-3"
      style={{ animationDelay: "80ms" }}
      noValidate
    >
      <Field
        label="Nombre de tu tienda"
        name="storeName"
        value={storeName}
        onChange={(event) => {
          setStoreName(event.target.value);
          touch("storeName");
        }}
        autoComplete="organization"
        maxLength={60}
        enterKeyHint="next"
        hint="Así la verán tus clientes en su cuenta y en sus comprobantes."
        error={errorOf("storeName")}
      />
      <Field
        label="Titular de la cuenta"
        name="holder"
        value={holder}
        onChange={(event) => {
          setHolder(event.target.value);
          touch("holder");
        }}
        autoComplete="name"
        maxLength={120}
        enterKeyHint="next"
        hint="El nombre como aparece en el banco."
        error={errorOf("holder")}
      />
      <div role="group" aria-labelledby="tipo-de-cuenta" className="grid gap-2">
        <p id="tipo-de-cuenta" className="text-etiqueta text-tinta">
          La cuenta es
        </p>
        <div className="flex flex-wrap gap-2">
          {ENTITIES.map(([value, label]) => (
            <Filtro key={value} selected={entity === value} onClick={() => setEntity(value)}>
              {label}
            </Filtro>
          ))}
        </div>
      </div>
      <Field
        label="CLABE donde recibirás los pagos"
        name="clabe"
        value={clabe}
        onChange={(event) => {
          setClabe(formatClabe(event.target.value));
          touch("clabe");
        }}
        autoComplete="off"
        inputMode="numeric"
        enterKeyHint="send"
        hint="18 dígitos. Está en la aplicación de tu banco o en tu estado de cuenta. Fiado no la guarda: solo sus últimos 4 dígitos."
        error={errorOf("clabe")}
      />
      <p className="text-nota text-tinta-suave">
        Banxico activa la cuenta para cobrar con CoDi en hasta 5 días hábiles. Mientras tanto ya
        puedes anotar fiado.
      </p>

      <ErrorNote error={error} />
      <BotonPrincipal type="submit" busy={busy}>
        Registrar mi tienda
      </BotonPrincipal>
      <button
        type="button"
        className={cx(CLASE_ENLACE, "justify-self-center")}
        onClick={() => void signOut()}
      >
        Salir y usar otra cuenta
      </button>
    </form>
  );
}
