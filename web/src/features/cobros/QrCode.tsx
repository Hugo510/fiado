import QRCode from "qrcode";
import { useMemo } from "react";

/**
 * Dibuja el QR en el navegador a partir del texto que entrega pey, sin pedir la
 * imagen. Siempre negro sobre blanco, también en modo oscuro: así lo leen las
 * cámaras de las apps bancarias.
 */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { modules } = QRCode.create(value, { errorCorrectionLevel: "M" });
    let d = "";
    for (let row = 0; row < modules.size; row++) {
      for (let column = 0; column < modules.size; column++) {
        if (modules.get(row, column)) d += `M${column} ${row}h1v1h-1z`;
      }
    }
    return { size: modules.size, path: d };
  }, [value]);

  const quiet = 2; // margen claro alrededor, en módulos
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${-quiet} ${-quiet} ${size + quiet * 2} ${size + quiet * 2}`}
      shapeRendering="crispEdges"
      className="aspect-square w-full rounded-radio"
      style={{ background: "white" }}
    >
      <path d={path} fill="black" />
    </svg>
  );
}
