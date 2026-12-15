/**
 * CLABE: 18 dígitos, el último de control. Lógica pura, la misma regla que
 * aplica el servidor: aquí solo sirve para avisar antes de enviar.
 */
const WEIGHTS = [3, 7, 1] as const;

/** Lo escrito, sin espacios ni guiones. */
export function clabeDigits(text: string): string {
  return text.replace(/[\s-]/g, "");
}

/** Dígito de control de los primeros 17 dígitos. */
export function clabeControlDigit(first17: string): number {
  let sum = 0;
  for (let index = 0; index < 17; index += 1) {
    sum += (Number(first17[index]) * WEIGHTS[index % 3]) % 10;
  }
  return (10 - (sum % 10)) % 10;
}

/** `null` si la CLABE es válida; si no, qué decirle a la persona. */
export function clabeProblem(text: string): string | null {
  const digits = clabeDigits(text);
  if (digits === "") return "Escribe la CLABE de la cuenta donde quieres recibir los pagos.";
  if (!/^\d+$/.test(digits)) return "La CLABE solo lleva números.";
  if (digits.length !== 18) {
    return `La CLABE son 18 dígitos y llevas ${digits.length}.`;
  }
  if (clabeControlDigit(digits) !== Number(digits[17])) {
    return "Esa CLABE no es válida: revisa los dígitos, alguno está mal.";
  }
  return null;
}

/** De 3 en 3 al principio, como viene en el estado de cuenta: más fácil de revisar. */
export function formatClabe(text: string): string {
  const digits = clabeDigits(text).replace(/\D/g, "").slice(0, 18);
  return [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6, 17), digits.slice(17)]
    .filter((part) => part !== "")
    .join(" ");
}
