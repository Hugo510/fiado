/** Avatar del cliente: iniciales y uno de los cinco colores de la marca. */

export const AVATAR_TONES = ["durazno", "maiz", "menta", "cielo", "lila"] as const;
export type AvatarTone = (typeof AVATAR_TONES)[number];

const TREATMENTS = new Set(["don", "doña", "dona", "señor", "señora", "sr", "sra", "sr.", "sra."]);

function words(name: string): string[] {
  const all = name.trim().split(/\s+/).filter(Boolean);
  const plain = all.filter((word) => !TREATMENTS.has(word.toLocaleLowerCase("es-MX")));
  return plain.length > 0 ? plain : all;
}

/** «Don Chuy Ramírez» es CR: el trato no cuenta. Con una sola palabra, una letra. */
export function avatarInitials(name: string): string {
  const parts = words(name);
  if (parts.length === 0) return "?";
  const first = [...parts[0]][0] ?? "";
  const last = parts.length > 1 ? ([...parts[parts.length - 1]][0] ?? "") : "";
  return (first + last).toLocaleUpperCase("es-MX");
}

/**
 * El color sale del nombre, sin importar mayúsculas, acentos ni espacios de
 * más: el mismo cliente tiene siempre el mismo color en todas las pantallas.
 */
export function avatarTone(name: string): AvatarTone {
  const key = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  let hash = 0;
  for (const character of key) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}
