"""El orden de los avisos de mostrador dentro de un mismo segundo."""

from fiado.infrastructure.event_keys import event_sort_key
from tests.fakes import FAKE_NOW


def test_dos_avisos_del_mismo_segundo_ordenan_como_se_escribieron() -> None:
    # El identificador del pago no decide el orden: «B» se escribió antes que «A».
    first = event_sort_key(FAKE_NOW, "SIMTXB", millis=120)
    second = event_sort_key(FAKE_NOW, "SIMTXA", millis=480)

    assert first == "EVT#2027-01-15T08:00:00Z#120-SIMTXB"
    assert first < second


def test_un_segundo_posterior_siempre_va_despues_y_el_cursor_por_segundo_sigue_sirviendo() -> None:
    late_in_second = event_sort_key(FAKE_NOW, "X", millis=999)
    next_second = event_sort_key(FAKE_NOW + 1, "X", millis=0)

    assert late_in_second < next_second
    # Un `since` sin identificador (solo el segundo) queda antes de todos los de ese segundo.
    assert "EVT#2027-01-15T08:00:00Z" < event_sort_key(FAKE_NOW, "X", millis=0)


def test_sin_milesimas_dadas_usa_las_del_reloj_del_sistema() -> None:
    key = event_sort_key(FAKE_NOW, "X")

    prefix, fraction = key.removesuffix("-X").rsplit("#", 1)
    assert prefix == "EVT#2027-01-15T08:00:00Z"
    assert len(fraction) == 3 and 0 <= int(fraction) <= 999
