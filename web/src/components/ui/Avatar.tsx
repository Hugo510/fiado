import { cx } from "@/lib/cx";

const TONES = [
  "bg-brand-soft text-brand-strong",
  "bg-amber-soft text-amber-ink",
  "bg-ok-soft text-ok",
  "bg-surface-2 text-ink",
];

function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  return ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? "")).toUpperCase() || "?";
}

function tone(name: string): string {
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return TONES[Math.abs(hash) % TONES.length];
}

/** Iniciales del cliente con un tono estable por nombre. Decorativo: el nombre va al lado. */
export function Avatar({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  return (
    <span
      aria-hidden
      className={cx(
        "grid shrink-0 place-items-center rounded-2xl font-bold",
        size === "lg" ? "size-16 text-xl" : "size-12 text-[0.95rem]",
        tone(name),
      )}
    >
      {initials(name)}
    </span>
  );
}
