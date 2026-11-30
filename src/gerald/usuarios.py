"""Cuentas de acceso (usuario + contraseña). Solo se guardan hashes scrypt, nunca las contraseñas.

Para cambiar una contraseña: `uv run python -m gerald.usuarios <usuario>` genera una nueva y muestra el hash
para pegarlo aquí. El correo de cada cuenta sale de la configuración (`GERALD_CORREO_*`).
"""

import hashlib
import hmac
import secrets
import sys
from typing import Literal

from pydantic import BaseModel

from gerald.config import settings

Rol = Literal["cliente", "administrador", "almacen", "auditor"]


class Cuenta(BaseModel):
    id: str
    rol: Rol
    nombre: str
    correo_de: Literal["admin", "almacen", "cliente"]
    clave_hash: str

    @property
    def correo(self) -> str:
        cfg = settings()
        return {"admin": cfg.correo_admin, "almacen": cfg.correo_almacen, "cliente": cfg.correo_cliente_demo}[
            self.correo_de
        ]


CUENTAS: dict[str, Cuenta] = {
    "admin": Cuenta(id="ADM-GLOBAL", rol="administrador", nombre="Administrador Global", correo_de="admin",
                       clave_hash="scrypt$0890f8901bc8e4b342ae9f00153729be$f9f73309fb8cd4947155273540e9148d7d1af73510fa9a5b11e85cd115fd755d"),
    "almacen": Cuenta(id="ALM-CENTRAL", rol="almacen", nombre="Almacén Central", correo_de="almacen",
                       clave_hash="scrypt$19533b52bc98caf3bce06bc0d7b75154$97262e431efe69a1253f50eb1ae7c188b1a141de24aa14046dae2d1872142f42"),
    "auditor": Cuenta(id="AUD-GOV", rol="auditor", nombre="Comité de Auditoría", correo_de="admin",
                       clave_hash="scrypt$cb6e085547c8f9069bd84e281ab4fc3e$95565857cfdecb740d63b4a048ac8ad766b21d77af2001be06b1750814c5287b"),
    "entel": Cuenta(id="C-ENTEL-PE", rol="cliente", nombre="Entel Perú S.A.", correo_de="cliente",
                       clave_hash="scrypt$78664565f3fbaac67c885edd7aa350ec$ee16db6bb7420a30be5977308cb721734daea10ef6e9b48cb3dc5d0f509acc0b"),
    "bcp": Cuenta(id="C-BANCO-BCP", rol="cliente", nombre="Banco de Crédito BCP", correo_de="cliente",
                       clave_hash="scrypt$dea88636a667bf5e15e03cf2a24448df$138189c3ac13e1e924ba916a7249ce81a5404da2667af09ece5d6237787f6dc4"),
    "interbank": Cuenta(id="C-INTERBANK", rol="cliente", nombre="Interbank", correo_de="cliente",
                       clave_hash="scrypt$1462fabffd4f37de642ed64d19bda71c$06f73729622b90544ee8e546e414b8a61fdf463919cee0e5349f2f9227c9f55a"),
    "claro": Cuenta(id="C-CLARO-PE", rol="cliente", nombre="Claro Perú", correo_de="cliente",
                       clave_hash="scrypt$a8fa1b4bcc1c20117521dd755513fbad$ddfaddde2547f2355cedbe278babd558435c9db1363d135a0e39554924e12016"),
    "club": Cuenta(id="C-001", rol="cliente", nombre="Club Deportivo Sport", correo_de="cliente",
                       clave_hash="scrypt$78b4beef0dc4e3143f6583b5c2f52f01$e3ec65ef3d2c5715103f0ab5df08ebdc19be71884aa9eab5fd604e0634885839"),
}

_N, _R, _P = 2**14, 8, 1


def normalizar(clave: str) -> str:
    """Ignora mayúsculas, guiones y espacios (alfabeto sin caracteres confusos)."""
    return "".join(clave.split("-")).replace(" ", "").upper()


def hashear(clave: str) -> str:
    sal = secrets.token_bytes(16)
    h = hashlib.scrypt(normalizar(clave).encode(), salt=sal, n=_N, r=_R, p=_P, dklen=32)
    return f"scrypt${sal.hex()}${h.hex()}"


def _coincide(clave: str, almacenado: str) -> bool:
    try:
        _, sal, esperado = almacenado.split("$")
        h = hashlib.scrypt(normalizar(clave).encode(), salt=bytes.fromhex(sal), n=_N, r=_R, p=_P, dklen=32)
        return hmac.compare_digest(h.hex(), esperado)
    except ValueError:
        return False


_FALSO = hashear(secrets.token_urlsafe(12))  # mismo costo cuando el usuario no existe (evita enumeración)


def autenticar_credenciales(usuario: str, clave: str) -> Cuenta | None:
    cuenta = CUENTAS.get(usuario.strip().lower())
    ok = _coincide(clave, cuenta.clave_hash if cuenta else _FALSO)
    return cuenta if cuenta and ok else None


if __name__ == "__main__":
    for nombre in sys.argv[1:] or ["<usuario>"]:
        nueva = "-".join("".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(4)) for _ in range(3))
        print(f"{nombre}: contraseña nueva = {nueva}\n  clave_hash=\"{hashear(nueva)}\"")
