/** Dinero en centavos enteros. La conversión a pesos ocurre solo al mostrar o capturar. */

const PESOS = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  minimumFractionDigits: 2,
});

export function formatCents(cents: number): string {
  return PESOS.format(cents / 100);
}

/** Parte entera y centavos por separado, para dar jerarquía al mostrarlos. */
export function splitCents(cents: number): { whole: string; fraction: string } {
  const [whole, fraction = "00"] = PESOS.format(cents / 100).split(".");
  return { whole, fraction };
}

/**
 * Convierte lo que escribe la persona ("45", "45.5", "1,250.50") a centavos.
 * Un punto sin centavos todavía ("15.") vale el entero: son 15 pesos.
 * Trabaja con texto para no arrastrar el error de los decimales binarios.
 * Devuelve `null` si no es un monto válido mayor a cero.
 */
export function parsePesos(input: string): number | null {
  const clean = input.replace(/[$\s,]/g, "");
  const match = /^(\d{1,7})(?:\.(\d{0,2}))?$/.exec(clean);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

/** Deja en el campo solo dígitos y un punto con hasta dos decimales. */
export function sanitizePesosInput(input: string): string {
  const clean = input.replace(/[^\d.]/g, "");
  const [whole, ...rest] = clean.split(".");
  if (rest.length === 0) return whole.slice(0, 7);
  return `${whole.slice(0, 7)}.${rest.join("").slice(0, 2)}`;
}
