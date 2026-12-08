import assert from "node:assert/strict";
import { test } from "node:test";
import {
  amountInWords,
  counterList,
  MAX_SPOKEN_CENTS,
  newestCursor,
  paymentPhrase,
  pickSpanishVoice,
  rememberPaid,
  sinceWithOverlap,
  spokenName,
  startOfDayCursor,
  toAnnounce,
} from "../src/lib/bocina.ts";

const AMOUNTS = [
  [1, "un centavo"],
  [2, "dos centavos"],
  [21, "veintiún centavos"],
  [50, "cincuenta centavos"],
  [99, "noventa y nueve centavos"],
  [100, "un peso"],
  [101, "un peso con un centavo"],
  [150, "un peso con cincuenta centavos"],
  [200, "dos pesos"],
  [1_000, "diez pesos"],
  [1_500, "quince pesos"],
  [1_600, "dieciséis pesos"],
  [2_000, "veinte pesos"],
  [2_100, "veintiún pesos"],
  [2_200, "veintidós pesos"],
  [2_300, "veintitrés pesos"],
  [2_600, "veintiséis pesos"],
  [2_900, "veintinueve pesos"],
  [3_000, "treinta pesos"],
  [3_100, "treinta y un pesos"],
  [4_550, "cuarenta y cinco pesos con cincuenta centavos"],
  [9_999, "noventa y nueve pesos con noventa y nueve centavos"],
  [10_000, "cien pesos"],
  [10_100, "ciento un pesos"],
  [10_200, "ciento dos pesos"],
  [12_100, "ciento veintiún pesos"],
  [14_050, "ciento cuarenta pesos con cincuenta centavos"],
  [20_000, "doscientos pesos"],
  [50_000, "quinientos pesos"],
  [70_000, "setecientos pesos"],
  [90_000, "novecientos pesos"],
  [99_900, "novecientos noventa y nueve pesos"],
  [100_000, "mil pesos"],
  [100_100, "mil un pesos"],
  [110_000, "mil cien pesos"],
  [150_050, "mil quinientos pesos con cincuenta centavos"],
  [200_000, "dos mil pesos"],
  [1_284_500, "doce mil ochocientos cuarenta y cinco pesos"],
  [2_100_000, "veintiún mil pesos"],
  [3_100_000, "treinta y un mil pesos"],
  [10_000_000, "cien mil pesos"],
  [10_100_000, "ciento un mil pesos"],
  [
    99_999_999,
    "novecientos noventa y nueve mil novecientos noventa y nueve pesos con noventa y nueve centavos",
  ],
  [100_000_000, "un millón de pesos"],
  [100_000_100, "un millón un pesos"],
  [150_000_000, "un millón quinientos mil pesos"],
  [200_000_000, "dos millones de pesos"],
  [2_100_000_000, "veintiún millones de pesos"],
  [
    MAX_SPOKEN_CENTS,
    "novecientos noventa y nueve millones novecientos noventa y nueve mil novecientos noventa y nueve pesos con noventa y nueve centavos",
  ],
  [0, "cero pesos"],
];

for (const [cents, words] of AMOUNTS) {
  test(`${cents} centavos se dice «${words}»`, () => {
    assert.equal(amountInWords(cents), words);
  });
}

test("un monto fuera de rango no se dice a medias", () => {
  for (const bad of [-1, 10.5, Number.NaN, MAX_SPOKEN_CENTS + 1]) {
    assert.throws(() => amountInWords(bad), RangeError);
  }
});

const lupita = { customerName: "Lupita Ficticia Hernández", amountCents: 10_000 };

test("la frase con nombre usa el nombre de pila y distingue el abono", () => {
  assert.equal(paymentPhrase(lupita, true), "Pago recibido. Lupita pagó cien pesos.");
  assert.equal(
    paymentPhrase({ ...lupita, amountCents: 14_050 }, true),
    "Pago recibido. Lupita pagó ciento cuarenta pesos con cincuenta centavos.",
  );
  assert.equal(paymentPhrase({ ...lupita, partial: true }, true), "Pago recibido. Lupita abonó cien pesos.");
  assert.equal(paymentPhrase({ ...lupita, customerName: "  " }, true), "Pago recibido. Un cliente pagó cien pesos.");
  assert.equal(spokenName("  María   Ejemplo "), "María");
});

test("el valor inicial dice solo el monto y nunca el nombre", () => {
  assert.equal(paymentPhrase(lupita, false), "Pago recibido. Cien pesos.");
  assert.equal(paymentPhrase({ ...lupita, partial: true }, false), "Abono recibido. Cien pesos.");
  assert.equal(paymentPhrase({ ...lupita, amountCents: 100 }, false), "Pago recibido. Un peso.");
  assert.ok(!paymentPhrase(lupita, false).includes("Lupita"));
});

test("un pago simulado se anuncia como de demostración, nunca como recibido", () => {
  const demo = { ...lupita, demo: true };
  assert.equal(paymentPhrase(demo, true), "Pago de demostración. Lupita pagó cien pesos.");
  assert.equal(paymentPhrase(demo, false), "Pago de demostración. Cien pesos.");
  assert.equal(
    paymentPhrase({ ...demo, partial: true }, false),
    "Pago de demostración. Cien pesos.",
  );
  for (const sayName of [true, false]) {
    assert.ok(!paymentPhrase(demo, sayName).includes("recibido"));
  }
});

const NOW = 1_800_000_000;
const event = (cursor, type, age) => ({ cursor, type, createdAt: NOW - age });

test("dice cada pago una sola vez, en orden, y no lee los viejos", () => {
  const events = [
    event("2027-01-15T08:00:03Z#C", "CHARGE_PAID", 2),
    event("2027-01-15T08:00:01Z#A", "CHARGE_PAID", 4),
    event("2027-01-15T08:00:02Z#B", "LATE_PAYMENT_APPLIED", 3),
    event("2027-01-15T07:58:00Z#VIEJO", "CHARGE_PAID", 61),
    event("2027-01-15T08:00:02Z#DUDA-1", "DEBT_DISPUTED", 3),
    event("2027-01-15T08:00:02Z#REV-1", "PAYMENT_HELD", 3),
  ];
  const first = toAnnounce(events, NOW, new Set());
  assert.deepEqual(first.map((item) => item.cursor.slice(-1)), ["A", "B", "C"]);

  // Lo ya atendido en este dispositivo no se repite, aunque el servidor lo vuelva a mandar.
  const memory = rememberPaid([], events);
  assert.equal(memory.length, 4, "los cuatro pagos, también el viejo que solo se mostró");
  assert.deepEqual(toAnnounce(events, NOW, new Set(memory)), []);
  const later = [...events, event("2027-01-15T08:00:09Z#D", "CHARGE_PAID", 0)];
  assert.deepEqual(toAnnounce(later, NOW, new Set(memory)).map((item) => item.cursor.slice(-1)), ["D"]);
});

test("un pago del mismo segundo que llega después también se dice", () => {
  // Dos pagos en el mismo segundo: el que se guarda al último puede ordenar primero.
  const seen = event("2027-01-15T08:00:05Z#SIMTXB", "CHARGE_PAID", 1);
  const late = event("2027-01-15T08:00:05Z#SIMTXA", "CHARGE_PAID", 1);
  const memory = rememberPaid([], [seen]);
  assert.deepEqual(toAnnounce([late, seen], NOW, new Set(memory)), [late]);
  assert.deepEqual(rememberPaid(memory, [late, seen]), [seen.cursor, late.cursor]);
});

test("la memoria del dispositivo tiene tope y no guarda lo que no es pago", () => {
  const many = Array.from({ length: 5 }, (_, n) => event(`2027-01-15T08:00:0${n}Z#P${n}`, "CHARGE_PAID", 0));
  assert.deepEqual(rememberPaid(["viejo"], many, 3), many.slice(-3).map((item) => item.cursor));
  assert.deepEqual(rememberPaid(["a"], [event("x", "DEBT_DISPUTED", 0), event("y", "PAYMENT_HELD", 0)]), ["a"]);
});

test("el límite de 60 segundos se mide contra la hora del servidor", () => {
  const none = new Set();
  assert.equal(toAnnounce([event("a", "CHARGE_PAID", 60)], NOW, none).length, 1);
  assert.equal(toAnnounce([event("a", "CHARGE_PAID", 61)], NOW, none).length, 0);
});

test("el cursor nunca retrocede y la consulta se traslapa unos segundos", () => {
  assert.equal(
    newestCursor("2027-01-15T09:00:00Z#Z", [event("2027-01-15T08:00:00Z#A", "CHARGE_PAID", 0)]),
    "2027-01-15T09:00:00Z#Z",
  );
  assert.equal(newestCursor(null, []), null);
  assert.equal(sinceWithOverlap("2027-01-15T08:00:05Z#SIMTXB"), "2027-01-15T07:59:55Z");
  assert.equal(sinceWithOverlap("2027-01-01T00:00:03Z"), "2026-12-31T23:59:53Z");
  assert.equal(sinceWithOverlap("no-es-fecha"), "no-es-fecha");
});

test("elige la voz en español de México y sin español no elige ninguna", () => {
  const voices = [
    { lang: "en-US", localService: true, name: "inglés" },
    { lang: "es-ES", localService: true, name: "España" },
    { lang: "es_MX", localService: false, name: "México en red" },
    { lang: "es-MX", localService: true, name: "México" },
    { lang: "es-US", localService: true, name: "Estados Unidos" },
  ];
  assert.equal(pickSpanishVoice(voices).name, "México");
  assert.equal(pickSpanishVoice(voices.slice(0, 3)).name, "México en red");
  assert.equal(pickSpanishVoice([voices[0], voices[1], voices[4]]).name, "Estados Unidos");
  assert.equal(pickSpanishVoice([voices[0], voices[1]]).name, "España");
  assert.equal(pickSpanishVoice([voices[0], { lang: "eo" }, { lang: "est" }]), null);
  assert.equal(pickSpanishVoice([]), null);
});

test("el modo mostrador pide los avisos desde que empezó el día", () => {
  const cursor = startOfDayCursor(new Date(2027, 0, 15, 17, 45, 12));
  assert.match(cursor, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(new Date(cursor).getTime(), new Date(2027, 0, 15).getTime());
});

test("el modo mostrador enseña el último pago y los cinco anteriores, sin notas en duda", () => {
  const history = [1, 2, 3, 4, 5, 6, 7].map((n) => event(`2027-01-15T08:00:0${n}Z#H${n}`, "CHARGE_PAID", 100));
  const live = [
    history[6],
    event("2027-01-15T08:00:08Z#REV-1", "PAYMENT_HELD", 1),
    event("2027-01-15T08:00:09Z#DUDA-1", "DEBT_DISPUTED", 1),
  ];
  const list = counterList(history, live);
  assert.equal(list.length, 6);
  assert.deepEqual(
    list.map((item) => item.cursor.split("#")[1]),
    ["REV-1", "H7", "H6", "H5", "H4", "H3"],
  );
  assert.deepEqual(counterList([], []), []);
});
