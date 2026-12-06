"""Genera los íconos de la PWA en web/public/icons. Requiere Pillow.

    python web/scripts/generate_icons.py

Los PNG resultantes están en el repositorio; solo hay que volver a correrlo si
cambia el diseño del ícono.
"""

from pathlib import Path

from PIL import Image, ImageDraw

OUTPUT = Path(__file__).resolve().parents[1] / "public" / "icons"
GREEN = (15, 118, 110, 255)  # --color-brand
PAPER = (255, 253, 247, 255)
INK = (19, 78, 74, 255)


def draw(size: int, *, maskable: bool) -> Image.Image:
    """Una libreta con tres renglones y una palomita de "pagado"."""
    scale = 4  # se dibuja grande y se reduce para suavizar bordes
    side = size * scale
    image = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas = ImageDraw.Draw(image)

    # Los íconos "maskable" llenan todo el lienzo y dejan el dibujo en la zona segura.
    if maskable:
        canvas.rectangle((0, 0, side, side), fill=GREEN)
        inset = 0.24
    else:
        canvas.rounded_rectangle((0, 0, side - 1, side - 1), radius=side * 0.22, fill=GREEN)
        inset = 0.18

    left, top = side * inset, side * (inset - 0.02)
    right, bottom = side * (1 - inset), side * (1 - inset + 0.02)
    canvas.rounded_rectangle((left, top, right, bottom), radius=side * 0.05, fill=PAPER)

    width = right - left
    line = max(int(side * 0.035), 1)
    for row, length in enumerate((0.62, 0.62, 0.34)):
        y = top + (bottom - top) * (0.24 + row * 0.2)
        canvas.line(
            (left + width * 0.16, y, left + width * (0.16 + length), y),
            fill=INK,
            width=line,
            joint="curve",
        )

    check_y = top + (bottom - top) * 0.66
    canvas.line(
        (
            left + width * 0.56, check_y,
            left + width * 0.68, check_y + width * 0.12,
            left + width * 0.88, check_y - width * 0.14,
        ),
        fill=GREEN,
        width=int(line * 1.6),
        joint="curve",
    )
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    targets = {
        "icon-192.png": (192, False),
        "icon-512.png": (512, False),
        "icon-maskable-512.png": (512, True),
        "apple-touch-icon.png": (180, True),
    }
    for name, (size, maskable) in targets.items():
        draw(size, maskable=maskable).save(OUTPUT / name, optimize=True)
        print(f"{name}: {size}x{size}")


if __name__ == "__main__":
    main()
