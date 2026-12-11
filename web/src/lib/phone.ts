/** Celulares de 10 dígitos, como se dictan en México: "55 1234 5678". */
export function formatPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length !== 10) return phone.trim();
  return `${digits.slice(0, 2)} ${digits.slice(2, 6)} ${digits.slice(6)}`;
}

/** Los últimos cuatro dígitos, de un número completo o de uno enmascarado. */
export function lastFourDigits(phone: string): string {
  return phone.replace(/\D/g, "").slice(-4);
}

/**
 * A qué número saldrá una solicitud de cobro, con lo que esta persona puede
 * ver: el dueño recibe el número completo; el empleado, solo la terminación
 * (aviso de privacidad).
 */
export function pushDestination(customer: { phone?: string; phoneMasked: string }): {
  readonly full: string | null;
  readonly lastFour: string;
} {
  const full = customer.phone ? formatPhone(customer.phone) : null;
  return { full, lastFour: lastFourDigits(customer.phone ?? customer.phoneMasked) };
}
