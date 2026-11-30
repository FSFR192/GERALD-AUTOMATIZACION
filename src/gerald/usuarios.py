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
                       clave_hash="scrypt$0cf21966eb5485dc82802399b9070820$9f7b875b7f4fc27115352e90f821d11e5478e79541d03977e1996de4d805f2f1"),
    "almacen": Cuenta(id="ALM-CENTRAL", rol="almacen", nombre="Almacén Central", correo_de="almacen",
                       clave_hash="scrypt$9cb6d7d97d60dfea1319e771701a0f35$754ea7284c0fda00c03bf37be6429026b6cfdde4870f38d13805d06d854b0168"),
    "auditor": Cuenta(id="AUD-GOV", rol="auditor", nombre="Comité de Auditoría", correo_de="admin",
                       clave_hash="scrypt$7444a798dd3e9dbe06e98f96cd3e4bf0$b3dfa2d0fe093f8195d3d71bfa4e36a8eaf67a28174339356b6f24295e64c922"),
    "entel": Cuenta(id="C-ENTEL-PE", rol="cliente", nombre="Entel Perú S.A.", correo_de="cliente",
                       clave_hash="scrypt$023eb78ec893d460572eaa02927b76e8$ebc489b841c9d4fc9c2abb5f53aac1c10da306ea8a043fd0951a25faffafd5e4"),
    "bcp": Cuenta(id="C-BANCO-BCP", rol="cliente", nombre="Banco de Crédito BCP", correo_de="cliente",
                       clave_hash="scrypt$daa470020102f4faa5e4acd015eeade5$d58639a24fe1666ca9cc2ebd9741111152b265203268e2e1489eada38cec157b"),
    "interbank": Cuenta(id="C-INTERBANK", rol="cliente", nombre="Interbank", correo_de="cliente",
                       clave_hash="scrypt$d1c6a0c0f8be9939d825cbff8846ba3f$30bcbdcda9720b27b47e435a611d184dc3b36a5c70dd340efbaaafc16d2a477d"),
    "claro": Cuenta(id="C-CLARO-PE", rol="cliente", nombre="Claro Perú", correo_de="cliente",
                       clave_hash="scrypt$467ee07a22c2636fb83b20c9becd81a7$528b53ccd919b6f2befa879d1edff565b10d7afdecdb41a49b98f4f9f622283e"),
    "club": Cuenta(id="C-001", rol="cliente", nombre="Club Deportivo Sport", correo_de="cliente",
                       clave_hash="scrypt$ef95bf46751c6485a5b9b7f2de9da096$8e2ddda0a517cce2ab9c96ebed164cb2dbce640c16bb8decab9a3f5016ef5033"),
}

_N, _R, _P = 2**14, 8, 1


def hashear(clave: str) -> str:
    sal = secrets.token_bytes(16)
    h = hashlib.scrypt(clave.encode(), salt=sal, n=_N, r=_R, p=_P, dklen=32)
    return f"scrypt${sal.hex()}${h.hex()}"


def _coincide(clave: str, almacenado: str) -> bool:
    try:
        _, sal, esperado = almacenado.split("$")
        h = hashlib.scrypt(clave.encode(), salt=bytes.fromhex(sal), n=_N, r=_R, p=_P, dklen=32)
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
        nueva = secrets.token_urlsafe(9)
        print(f"{nombre}: contraseña nueva = {nueva}\n  clave_hash=\"{hashear(nueva)}\"")
