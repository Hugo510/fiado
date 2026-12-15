"""CLABE: 18 dígitos y dígito de control. Todas las de aquí son ficticias."""

import pytest

from fiado.domain.clabe import control_digit, is_valid_clabe, last_four, require_clabe
from fiado.domain.errors import ValidationError
from fiado.domain.stores import CodiStatus, codi_status, is_store_id, new_application


def _clabe(first_seventeen: str) -> str:
    return f"{first_seventeen}{control_digit(first_seventeen)}"


def test_el_digito_de_control_sale_de_los_pesos_3_7_1() -> None:
    # 0·3 + 3·7 + 2·1 + 1·3 + 8·7 + … : ejemplo público de la especificación de la CLABE.
    assert control_digit("03218000011835971") == 9
    assert is_valid_clabe("032180000118359719")
    assert control_digit("00000000000000000") == 0


@pytest.mark.parametrize("first", ["64618000000000001", "01232000000000007", "99999999999999999"])
def test_una_clabe_bien_calculada_pasa_y_con_un_digito_cambiado_no(first: str) -> None:
    clabe = _clabe(first)
    assert is_valid_clabe(clabe)
    for position in range(18):
        changed = clabe[:position] + str((int(clabe[position]) + 1) % 10) + clabe[position + 1 :]
        assert not is_valid_clabe(changed), position


@pytest.mark.parametrize(
    "value",
    [
        "",
        "1234",
        "6461800000000000a1",
        "６４６１８００００００００００００１０",
        None,
        646180000000000010,
    ],
)
def test_lo_que_no_son_18_digitos_no_es_una_clabe(value: object) -> None:
    assert not is_valid_clabe(value)
    with pytest.raises(ValidationError) as error:
        require_clabe(value)
    assert error.value.code == "INVALID_CLABE"


def test_se_acepta_como_se_dicta_con_espacios_o_guiones_y_el_error_no_la_repite() -> None:
    clabe = _clabe("64618000000000001")
    assert require_clabe(f" {clabe[:3]} {clabe[3:6]}-{clabe[6:]} ") == clabe
    assert last_four(clabe) == clabe[-4:]
    wrong = clabe[:17] + str((int(clabe[17]) + 5) % 10)
    with pytest.raises(ValidationError) as error:
        require_clabe(wrong)
    assert wrong not in str(error.value) and "no es válida" in str(error.value)


def test_el_alta_valida_nombre_titular_y_tipo() -> None:
    clabe = _clabe("64618000000000001")
    done = new_application(
        store_name="  Tienda   El Girasol ", holder="Titular Ficticia", clabe=clabe, entity="PERSON"
    )
    assert done.store_name == "Tienda El Girasol" and done.entity.value == "PERSON"
    for changes, code in (
        ({"store_name": "x" * 61}, "INVALID_STORE_NAME"),
        ({"holder": None}, "INVALID_HOLDER"),
        ({"entity": "persona"}, "INVALID_ENTITY"),
    ):
        fields = {
            "store_name": "Tienda",
            "holder": "Titular",
            "clabe": clabe,
            "entity": "BUSINESS",
        } | changes
        with pytest.raises(ValidationError) as error:
            new_application(**fields)
        assert error.value.code == code


def test_un_estado_desconocido_de_pey_no_deja_cobrar_y_el_id_de_tienda_tiene_forma() -> None:
    assert codi_status("ACTIVE") is CodiStatus.ACTIVE
    assert codi_status("ALGO_NUEVO") is CodiStatus.PROCESSING
    assert codi_status(None) is CodiStatus.PROCESSING
    assert is_store_id("t0123456789abcdef")
    for bad in ("main", "t0123", "T0123456789ABCDEF", "t0123456789abcdef~x", None):
        assert not is_store_id(bad)
