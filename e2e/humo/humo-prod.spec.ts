import { expect, test, type Browser, type Page } from "@playwright/test";
import { CLIP_IDS, VOICE_MANIFEST_PATH, manifestIsComplete } from "../../web/src/lib/voz";
import { bloqueo, dato, guardarDato, paso, reiniciar, saltar, type Bitacora } from "./registro";
import {
  CUENTA_EMPLEADO,
  CUENTA_HUMO,
  SITIO,
  abrirCliente,
  anotarFiado,
  buscarEnLibreta,
  cobrarConCodigo,
  comprobantesDe,
  demoraDelAviso,
  entrar,
  esperarPago,
  pesos,
  teclear,
  telefono,
  type Comprobante,
  type Sesion,
} from "./tienda-prod";

/**
 * Prueba de humo de la tienda desplegada, con dinero de verdad: dos pagos de un
 * centavo que hace una persona con su banco. `npm run humo:prod`.
 *
 * No borra nada y se puede repetir: el cliente «Prueba Humo» se crea una vez y
 * se reutiliza. Nunca manda un cobro al celular de nadie.
 *
 * El paso g (empleado) corre antes del e: la nota que anota el empleado es la
 * que el cliente paga en e, así no queda ninguna nota de prueba abierta.
 * Si c o e fallan, lo que sigue no corre.
 */

const CLIENTE = "Prueba Humo";
const CELULAR = "5500000199";
const CONCEPTO = "Prueba";
const SEIS = ["Chela Robles", "Beto Saldana", "Tona Villarreal", "Memo Arellano", "Paty Ochoa", "Lalo Quiroz"];
const PAGO_LARGO_MS = 8 * 60_000;

let duena: Sesion | null = null;

/** La sesión de la cuenta de la prueba, una por proceso. */
async function sesion(browser: Browser, bitacora: Bitacora): Promise<Page> {
  duena ??= await entrar(browser, CUENTA_HUMO);
  bitacora.vigilar(duena.page, "dueña");
  return duena.page;
}

test.afterAll(async () => {
  await duena?.context.close();
  duena = null;
});

function clienteId(): string {
  const id = dato("clienteId");
  if (!id) throw new Error("Falta el cliente de la prueba: corre antes el paso b.");
  return id;
}

/** Corre el paso, salvo que c o e hayan fallado. */
function despuesDeLosPagos(id: string, titulo: string): void {
  const motivo = bloqueo();
  if (!motivo) return;
  saltar(id, titulo, motivo);
  test.skip(true, motivo);
}

test("a. inicio público, entrar y la libreta de El Girasol", async ({ browser }) => {
  reiniciar(SITIO);
  await paso("a", "Inicio público sin sesión, entrar y libreta", async (bitacora) => {
    const anonimo = await telefono(browser);
    const publica = await anonimo.newPage();
    bitacora.vigilar(publica, "sin sesión");
    await publica.goto("/");
    await expect(publica.getByRole("heading", { level: 1, name: /La libreta de tu tienda/ })).toBeVisible();
    await expect(publica.getByRole("link", { name: "Entrar" }).first()).toBeVisible();
    await bitacora.captura(publica, "inicio-publico");
    await anonimo.close();

    const page = await sesion(browser, bitacora);
    const tienda = duena!.me.store;
    expect(tienda.name).toBe("Tienda El Girasol");
    expect(duena!.me.user.role).toBe("owner");
    bitacora.nota(
      `Entró ${CUENTA_HUMO} como dueña de «${tienda.name}». Abono mínimo del negocio: ${pesos(Number(tienda.minPartialCents))}. ` +
        `Límites de crédito: ${tienda.creditLimitsEnabled === false ? "apagados" : "encendidos"}.`,
    );
    guardarDato("minPartialCents", String(tienda.minPartialCents));
    await expect(page.getByRole("heading", { name: "Todos los clientes" })).toBeVisible();
    for (const nombre of SEIS) {
      await expect(page.getByRole("link", { name: new RegExp(nombre) }).first()).toBeVisible();
    }
    bitacora.nota(`La libreta muestra a los seis clientes sembrados: ${SEIS.join(", ")}.`);
    await bitacora.captura(page, "libreta");
  });
});

test("b. cliente «Prueba Humo» y su nota de $0.01", async ({ browser }) => {
  await paso("b", "Cliente «Prueba Humo» y nota de $0.01", async (bitacora) => {
    const page = await sesion(browser, bitacora);
    let id = await buscarEnLibreta(page, CLIENTE);
    if (id) {
      bitacora.nota("El cliente ya existía: se reutiliza.");
    } else {
      await page.getByRole("button", { name: "Agregar cliente", exact: true }).last().click();
      const hoja = page.getByRole("dialog", { name: "Nuevo cliente" });
      await hoja.getByRole("textbox", { name: "Nombre" }).fill(CLIENTE);
      await hoja.getByRole("textbox", { name: "Celular" }).fill(CELULAR);
      await hoja.getByRole("checkbox").check();
      await hoja.getByRole("button", { name: `Guardar a ${CLIENTE}` }).click();
      await expect(page).toHaveURL(/\/cliente\/\?id=/, { timeout: 30_000 });
      id = new URL(page.url()).searchParams.get("id");
      bitacora.nota(`Cliente creado con el celular ficticio ${CELULAR}.`);
    }
    if (!id) throw new Error("No se pudo saber el id del cliente de la prueba.");
    guardarDato("clienteId", id);

    const cuenta = await abrirCliente(page, id);
    if (cuenta.pendingCharges.length > 0) {
      bitacora.nota("Tenía un cobro en curso de una corrida anterior: el paso c lo retoma.");
    } else if (cuenta.customer.availableCents > 0) {
      bitacora.nota(`Ya debía ${pesos(cuenta.customer.availableCents)} de una corrida anterior: no se anotó otra nota.`);
    } else {
      await anotarFiado(page, "0.01", CONCEPTO);
      const despues = await abrirCliente(page, id);
      expect(despues.customer.balanceCents).toBe(1);
      bitacora.nota(`Se anotó $0.01 con concepto «${CONCEPTO}».`);
    }
    await bitacora.captura(page, "cuenta-con-nota");
  });
});

test("c. cobrar con código y esperar el pago", async ({ browser }) => {
  test.setTimeout(PAGO_LARGO_MS);
  await paso("c", "Cobrar con código: pago de la persona y aviso de pey", async (bitacora) => {
    const page = await sesion(browser, bitacora);
    const cuenta = await abrirCliente(page, clienteId());
    const enCurso = cuenta.pendingCharges.find((charge) => charge.channel === "QR");
    let cents: number;
    if (enCurso) {
      cents = enCurso.amountCents;
      await page.goto(`/cobro/?id=${encodeURIComponent(enCurso.id)}`);
    } else {
      cents = cuenta.customer.availableCents;
      expect(cents, "El cliente de la prueba no tiene nada por cobrar").toBeGreaterThan(0);
      await page.getByRole("button", { name: `Cobrar todo: ${pesos(cents)}` }).click();
      await cobrarConCodigo(page);
    }
    const cobroId = new URL(page.url()).searchParams.get("id") ?? "";
    const segundos = await esperarPago(page, bitacora, pesos(cents), "paso c, cobro en el mostrador");
    bitacora.nota(
      `Pagado sin tocar «Verificar el pago»: ${segundos} s desde que el código estuvo en pantalla (incluye lo que tardó la persona en escanear y pagar).`,
    );

    const respuesta = page.waitForResponse(
      (response) => /^\/api\/receipts\/[^/]+$/.test(new URL(response.url()).pathname) && response.ok(),
    );
    await page.getByRole("link", { name: "Ver el comprobante" }).click();
    const { receipt } = (await (await respuesta).json()) as { receipt: Comprobante };
    await expect(page.getByRole("article", { name: `Comprobante ${receipt.folio}` })).toBeVisible();
    guardarDato("comprobanteC", receipt.id);
    bitacora.nota(`Cobro ${cobroId}. Comprobante ${receipt.folio} por ${pesos(receipt.amountCents)}: ${demoraDelAviso(receipt)}.`);
    await bitacora.captura(page, "comprobante");
  });
});

test("d. el comprobante se comprueba sin sesión", async ({ browser }) => {
  despuesDeLosPagos("d", "Comprobante válido sin sesión");
  await paso("d", "Comprobante válido sin sesión", async (bitacora) => {
    const page = await sesion(browser, bitacora);
    const id = dato("comprobanteC");
    if (!id) throw new Error("Falta el comprobante del paso c.");
    const respuesta = page.waitForResponse(
      (response) => /^\/api\/receipts\/[^/]+$/.test(new URL(response.url()).pathname) && response.ok(),
    );
    await page.goto(`/comprobante/?id=${encodeURIComponent(id)}`);
    const { receipt } = (await (await respuesta).json()) as { receipt: Comprobante };
    if (!receipt.shareToken) throw new Error("El comprobante no trae su enlace público.");

    const anonimo = await telefono(browser);
    const publica = await anonimo.newPage();
    bitacora.vigilar(publica, "sin sesión");
    await publica.goto(`/comprobante/#r=${receipt.shareToken}`);
    await expect(publica.getByText("Válido. Este pago sí se recibió.")).toBeVisible({ timeout: 30_000 });
    const tarjeta = publica.getByRole("article", { name: `Comprobante ${receipt.folio}` });
    await expect(tarjeta).toContainText(pesos(receipt.amountCents));
    await expect(tarjeta).toContainText("Pago confirmado por CoDi");
    bitacora.nota(`Sin sesión, el comprobante ${receipt.folio} dice «Válido. Este pago sí se recibió.»`);
    await bitacora.captura(publica, "comprobante-publico");
    await anonimo.close();
  });
});

test("g. el empleado anota y no ve lo del dueño", async ({ browser }) => {
  despuesDeLosPagos("g", "Empleado: anota, sin Ajustes del negocio, corte ni celular completo");
  await paso("g", "Empleado: anota, sin Ajustes del negocio, corte ni celular completo", async (bitacora) => {
    const empleado = await entrar(browser, CUENTA_EMPLEADO);
    const page = empleado.page;
    bitacora.vigilar(page, "empleado");
    try {
      expect(empleado.me.user.role).toBe("employee");
      const secciones = page.getByRole("navigation", { name: "Secciones" });
      await expect(secciones.getByRole("link", { name: /Clientes/ })).toBeVisible();
      await expect(secciones.getByRole("link", { name: /Corte/ })).toHaveCount(0);
      await expect(secciones.getByRole("link", { name: /En la calle/ })).toHaveCount(0);
      // El total por cobrar es del dueño: el empleado ve cuántos deben, no cuánto.
      await expect(page.getByRole("region", { name: "Clientes que deben" })).toBeVisible();
      await bitacora.captura(page, "libreta-empleado");

      // Las pantallas del dueño lo regresan a la libreta.
      for (const [ruta, titulo] of [["/corte/", "Corte"], ["/tablero/", "Fiado en la calle"], ["/excepciones/", "Por revisar"]]) {
        await page.goto(ruta);
        await expect(page).toHaveURL(`${SITIO}/`, { timeout: 20_000 });
        await expect(page.getByRole("heading", { name: titulo, exact: true })).toHaveCount(0);
      }
      bitacora.nota("Sin pestañas «Corte» ni «En la calle»; /corte/, /tablero/ y /excepciones/ lo regresan a la libreta.");

      await page.goto("/cuenta/");
      await expect(page.getByRole("heading", { name: "Ajustes", exact: true })).toBeVisible();
      await expect(page.getByText("Empleado", { exact: true })).toBeVisible();
      await expect(page.getByText("Ajustes del negocio")).toHaveCount(0);
      await expect(page.getByLabel("Abono mínimo, en pesos")).toHaveCount(0);
      bitacora.nota(
        "En «Ajustes» solo ve lo de su dispositivo (bocina, cerrar sesión): no aparece «Ajustes del negocio». " +
          "La pestaña «Ajustes» sí existe para el empleado; lo que no ve son los ajustes del negocio.",
      );
      await bitacora.captura(page, "ajustes-empleado");

      const cuenta = await abrirCliente(page, clienteId());
      expect(cuenta.customer.phone, "La API le entregó el celular completo al empleado").toBeUndefined();
      const texto = (await page.locator("body").innerText()).replace(/\D/g, "");
      expect(texto).not.toContain(CELULAR);
      await expect(page.getByText(cuenta.customer.phoneMasked).first()).toBeVisible();
      bitacora.nota(`Del celular solo ve «${cuenta.customer.phoneMasked}».`);

      if (cuenta.customer.availableCents > 0 || cuenta.pendingCharges.length > 0) {
        bitacora.nota("El cliente ya debía: el empleado no anotó otra nota (solo se comprobó que tiene el botón).");
        await expect(page.getByRole("button", { name: /^Anotar fiado/ })).toBeEnabled();
      } else {
        await anotarFiado(page, "0.01", CONCEPTO);
        const despues = await abrirCliente(page, clienteId());
        expect(despues.customer.balanceCents).toBe(1);
        bitacora.nota(`El empleado anotó $0.01 con concepto «${CONCEPTO}» (es la nota que se paga en el paso e).`);
      }
      await bitacora.captura(page, "cuenta-empleado");
    } finally {
      await empleado.context.close();
    }
  });
});

test("e. Mi cuenta: el cliente paga «Otra cantidad» con código", async ({ browser }) => {
  despuesDeLosPagos("e", "Mi cuenta: enlace del cliente y pago de $0.01 con código");
  test.setTimeout(PAGO_LARGO_MS);
  await paso("e", "Mi cuenta: enlace del cliente y pago de $0.01 con código", async (bitacora) => {
    const page = await sesion(browser, bitacora);
    const id = clienteId();
    let cuenta = await abrirCliente(page, id);
    if (cuenta.customer.balanceCents === 0) {
      await anotarFiado(page, "0.01", CONCEPTO);
      cuenta = await abrirCliente(page, id);
      bitacora.nota("El cliente no debía nada: la dueña anotó $0.01 para tener qué pagar.");
    }
    const antes = cuenta.customer.balanceCents;
    expect(antes).toBeGreaterThan(0);

    // El enlace sale de «Compartir su cuenta», como lo mandaría la tienda.
    const respuesta = page.waitForResponse(
      (response) => /^\/api\/customers\/[^/]+\/link$/.test(new URL(response.url()).pathname) && response.ok(),
    );
    await page.getByRole("button", { name: "Compartir su cuenta" }).click();
    const hoja = page.getByRole("dialog", { name: /La cuenta de .* en su celular/ });
    const { link } = (await (await respuesta).json()) as {
      link: { token: string; enabled: boolean; publicAccountEnabled: boolean };
    };
    if (!link.publicAccountEnabled) throw new Error("«Mi cuenta para clientes» está apagada en los ajustes del negocio.");
    if (!link.enabled) throw new Error("La cuenta en el celular de este cliente está apagada.");
    await expect(hoja.getByRole("img", { name: /Código de la cuenta de/ })).toBeVisible();
    await hoja.getByRole("button", { name: "Cerrar" }).click();
    bitacora.nota("La tienda generó el enlace de Mi cuenta del cliente.");

    const celular = await telefono(browser);
    const cliente = await celular.newPage();
    bitacora.vigilar(cliente, "cliente");
    try {
      await cliente.goto(`/mi-cuenta/#t=${link.token}`);
      await expect(cliente.getByRole("heading", { name: "Hola, Prueba" })).toBeVisible({ timeout: 30_000 });
      await expect(cliente.getByRole("region", { name: "Tu saldo" })).toContainText(pesos(antes));
      await bitacora.captura(cliente, "mi-cuenta-antes");

      const seguir = cliente.getByRole("button", { name: /^Seguir con tu pago de/ });
      if ((await seguir.count()) > 0) {
        await seguir.click();
        bitacora.nota("Había un pago propio en curso de una corrida anterior: se retoma.");
      } else {
        await cliente.getByRole("button", { name: "Pagar desde mi celular" }).click();
        await expect(cliente.getByRole("heading", { name: "Pagar" })).toBeVisible();
        await cliente.getByRole("radio", { name: /Otra cantidad/ }).check();
        await teclear(cliente, "0.01");
        const aviso = cliente.locator("main").getByRole("alert");
        if ((await aviso.count()) > 0) throw new Error(`No se puede pagar $0.01: ${await aviso.first().innerText()}`);
        // Con código: la solicitud al celular viene marcada por omisión y aquí no se usa.
        await cliente.getByRole("radio", { name: /Con un código QR/ }).check();
        await expect(cliente.getByRole("radio", { name: /Con un código QR/ })).toBeChecked();
        await expect(cliente.getByRole("radio", { name: /solicitud a tu celular/ })).not.toBeChecked();
        await bitacora.captura(cliente, "otra-cantidad");
        await cliente.getByRole("button", { name: "Pagar $0.01", exact: true }).click();
      }
      const segundos = await esperarPago(cliente, bitacora, "$0.01", "paso e, el cliente desde Mi cuenta");
      bitacora.nota(
        `Pagado sin tocar «Ya pagué, revisar»: ${segundos} s desde que el código estuvo en pantalla (incluye lo que tardó la persona).`,
      );
      await expect(cliente.getByText(/Confirmado por CoDi/)).toBeVisible();

      await cliente.getByRole("button", { name: "Volver a mi cuenta" }).click();
      const esperado = antes - 1;
      await expect(cliente.getByRole("region", { name: "Tu saldo" })).toContainText(pesos(esperado), { timeout: 20_000 });
      await bitacora.captura(cliente, "mi-cuenta-despues");

      const despues = await abrirCliente(page, id);
      expect(despues.customer.balanceCents).toBe(esperado);
      if (esperado === 0) await expect(page.getByText("Al corriente").first()).toBeVisible();
      await bitacora.captura(page, "cuenta-en-la-tienda-despues");
      bitacora.nota(`El saldo bajó de ${pesos(antes)} a ${pesos(esperado)} en Mi cuenta y en la cuenta que ve la tienda.`);

      const [ultimo] = await comprobantesDe(page, id);
      if (ultimo) bitacora.nota(`Comprobante ${ultimo.folio}: ${demoraDelAviso(ultimo)}.`);
    } finally {
      await celular.close();
    }
  });
});

test("f. límite de crédito: no deja pasar y se quita", async ({ browser }) => {
  despuesDeLosPagos("f", "Límite de crédito de $1.00: «Pasa el límite» y se quita");
  await paso("f", "Límite de crédito de $1.00: «Pasa el límite» y se quita", async (bitacora) => {
    const page = await sesion(browser, bitacora);
    const id = clienteId();
    const cuenta = await abrirCliente(page, id);
    const seccion = page.getByRole("region", { name: "Límite de crédito" });
    if ((await seccion.count()) === 0) {
      throw new Error("La cuenta no muestra «Límite de crédito»: los límites están apagados en los ajustes del negocio.");
    }
    const limite = page.getByRole("dialog", { name: "Límite de crédito de Prueba" });
    let fijado = cuenta.customer.creditLimitCents != null;
    try {
      if (cuenta.customer.creditLimitCents !== 100) {
        await page.getByRole("button", { name: fijado ? "Cambiar su límite" : "Fijar su límite" }).click();
        await limite.getByLabel("Límite, en pesos").fill("1");
        await limite.getByRole("button", { name: "Guardar límite de $1.00" }).click();
        await expect(limite).toBeHidden({ timeout: 20_000 });
        fijado = true;
      }
      const disponible = pesos(Math.max(0, 100 - cuenta.customer.balanceCents));
      await expect(seccion).toContainText("Se le fía hasta $1.00");
      bitacora.nota("Límite fijado en $1.00.");

      await page.getByRole("button", { name: /^Anotar fiado/ }).click();
      const hoja = page.getByRole("dialog", { name: "Anotar fiado" });
      await teclear(hoja, "2");
      await expect(hoja.getByRole("status")).toHaveText(`Pasa el límite. Le quedan ${disponible}`);
      await expect(hoja.getByRole("button", { name: /^Anotar \$2\.00/ })).toBeDisabled();
      await bitacora.captura(page, "pasa-el-limite");
      bitacora.nota(`Al intentar anotar $2.00 dice «Pasa el límite. Le quedan ${disponible}» y el botón queda apagado: no se anotó nada.`);
      await hoja.getByRole("button", { name: "Cerrar" }).click();
      await expect(hoja).toBeHidden();
    } finally {
      // Pase lo que pase, el cliente de la prueba no se queda con límite.
      if (fijado) {
        const ahora = await abrirCliente(page, id);
        if (ahora.customer.creditLimitCents != null) {
          await page.getByRole("button", { name: "Cambiar su límite" }).click();
          await limite.getByRole("button", { name: "Quitar el límite" }).click();
          await expect(limite).toBeHidden({ timeout: 20_000 });
        }
      }
    }
    await expect(seccion).toContainText("Sin límite");
    expect((await abrirCliente(page, id)).customer.creditLimitCents ?? null).toBeNull();
    bitacora.nota("Límite quitado: el cliente quedó sin límite.");
    await bitacora.captura(page, "sin-limite");
  });
});

test("h. corte, en la calle, por revisar, mostrador y la Voz de Fiado", async ({ browser, request }) => {
  despuesDeLosPagos("h", "Corte, En la calle, Por revisar, mostrador y Voz de Fiado");
  await paso("h", "Corte, En la calle, Por revisar, mostrador y Voz de Fiado", async (bitacora) => {
    const page = await sesion(browser, bitacora);
    const fallas: string[] = [];
    const alResponder = (response: { url(): string; status(): number }) => {
      const { pathname } = new URL(response.url());
      if (/^\/(api|public)\//.test(pathname) && response.status() >= 400) {
        fallas.push(`${response.status()} ${pathname}`);
      }
    };
    page.on("response", alResponder);
    const antes = bitacora.consola().length;
    try {
      const pantallas: Array<[ruta: string, titulo: string, nombre: string]> = [
        ["/corte/", "Corte", "corte"],
        ["/tablero/", "Fiado en la calle", "en-la-calle"],
        ["/excepciones/", "Por revisar", "por-revisar"],
        ["/mostrador/", "Modo mostrador", "mostrador"],
      ];
      for (const [ruta, titulo, nombre] of pantallas) {
        await page.goto(ruta);
        await expect(page.getByRole("heading", { level: 1, name: titulo, exact: true })).toBeAttached({ timeout: 30_000 });
        await page.waitForLoadState("networkidle");
        await expect(page.getByRole("button", { name: "Reintentar" })).toHaveCount(0);
        await expect(page.getByText("Cargando…")).toHaveCount(0);
        await bitacora.captura(page, nombre);
      }
      await expect(page.getByRole("heading", { name: "Último pago" })).toBeVisible();

      // La bocina ofrece la «Voz de Fiado» solo si sus audios están completos.
      await page.goto("/cuenta/");
      await expect(page.getByRole("heading", { name: "Bocina de cobros" })).toBeVisible();
      const voz = page.getByRole("button", { name: /Con qué voz/ });
      await expect(voz).toBeVisible({ timeout: 45_000 });
      await expect(voz).toContainText("Voz de Fiado");
      await voz.click();
      const opciones = page.getByRole("radiogroup", { name: "Con qué voz" });
      await expect(opciones.getByRole("radio", { name: "Voz de Fiado" })).toBeChecked();
      await bitacora.captura(page, "voz-de-fiado");
      await opciones.getByRole("radio", { name: "Voz de Fiado" }).click();
      await page.waitForLoadState("networkidle");
    } finally {
      page.off("response", alResponder);
    }
    expect(fallas, "Respuestas con error de la API").toEqual([]);
    expect(bitacora.consola().slice(antes), "Errores de consola en estas pantallas").toEqual([]);
    bitacora.nota("Corte, En la calle, Por revisar y modo mostrador cargaron sin errores de consola ni respuestas con error de la API.");
    bitacora.nota("En Ajustes, «Con qué voz» ofrece y tiene elegida la «Voz de Fiado».");

    // El manifiesto de voz: todos los clips del catálogo, y cada audio se sirve como audio.
    const respuesta = await request.get(`${SITIO}${VOICE_MANIFEST_PATH}`);
    expect(respuesta.ok(), "El manifiesto de voz no se sirve").toBe(true);
    const manifiesto: unknown = await respuesta.json();
    expect(manifestIsComplete(manifiesto), "El manifiesto de voz está incompleto").toBe(true);
    const clips = (manifiesto as { clips: Record<string, { file: string }> }).clips;
    const base = `${SITIO}${VOICE_MANIFEST_PATH.slice(0, VOICE_MANIFEST_PATH.lastIndexOf("/") + 1)}`;
    const malos: string[] = [];
    for (let desde = 0; desde < CLIP_IDS.length; desde += 16) {
      await Promise.all(
        CLIP_IDS.slice(desde, desde + 16).map(async (clip) => {
          const audio = await request.head(`${base}${clips[clip].file}`);
          const tipo = audio.headers()["content-type"] ?? "";
          if (!audio.ok() || !tipo.startsWith("audio/")) malos.push(`${clip} (${audio.status()} ${tipo})`);
        }),
      );
    }
    expect(malos, "Audios que no se sirven").toEqual([]);
    bitacora.nota(`Manifiesto de voz completo: ${CLIP_IDS.length} de ${CLIP_IDS.length} clips, y cada audio responde como audio.`);
  });
});
