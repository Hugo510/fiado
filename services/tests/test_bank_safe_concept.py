"""El concepto que se manda a pey va en ASCII: hay bancos que rechazan el cobro con acentos."""

import pytest

from fiado.domain.charges import bank_safe_concept, new_charge, pey_concept, split_whole_debts
from fiado.domain.customers import new_customer
from fiado.domain.debts import new_debt
from fiado.domain.payments import Channel
from fiado.infrastructure.pey_client import require_bank_safe_concept
from tests.fakes import FAKE_NOW


@pytest.mark.parametrize(
    ("typed", "sent"),
    [
        ("Jabón", "Jabon"),
        ("Peña", "Pena"),
        ("Hernández", "Hernandez"),
        ("PIÑATA Y ÚTILES", "PINATA Y UTILES"),
        ("Pingüinos, 2 pzas. - niño", "Pinguinos, 2 pzas. - nino"),
        ("¿Pan? ¡Sí! (dulce) $20 #3", "Pan Si dulce 20 3"),
        ("Café   con\tleche", "Cafe con leche"),
        ("🍞", "Fiado"),
        ("", "Fiado"),
    ],
)
def test_quita_acentos_y_signos_pero_deja_letras_numeros_y_puntuacion_basica(
    typed: str, sent: str
) -> None:
    assert bank_safe_concept(typed) == sent
    assert sent.isascii()


def test_recorta_a_los_40_caracteres_que_acepta_pey_sin_dejar_espacios_al_final() -> None:
    long = "Despensa de la quincena con atún, jamón y más cosas"

    sent = bank_safe_concept(long)

    assert sent == "Despensa de la quincena con atun, jamon"
    assert len(sent) <= 40 and sent == sent.strip()


def test_la_nota_conserva_sus_acentos_y_solo_cambia_lo_que_ve_el_banco() -> None:
    customer = new_customer(
        customer_id="c1", name="Chela Robles", phone="5500000101", consent=True, now=FAKE_NOW
    )
    debt = new_debt(
        debt_id="d1",
        customer_id="c1",
        concept="Jabón y piña",
        amount_cents=4_500,
        created_by="dev-owner",
        now=FAKE_NOW,
    )
    charge = new_charge(
        charge_id="k1",
        customer=customer,
        split=split_whole_debts(customer, [debt]),
        channel=Channel.QR,
        created_by="dev-owner",
        now=FAKE_NOW,
        validity_seconds=600,
    )

    assert debt.concept == "Jabón y piña"
    assert pey_concept(charge, [debt]) == "Jabon y pina"


def test_el_simulador_rechaza_lo_que_rechazaria_el_banco() -> None:
    require_bank_safe_concept("Jabon")
    with pytest.raises(ValueError):
        require_bank_safe_concept("Jabón")
