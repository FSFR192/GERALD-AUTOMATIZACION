"""Modo demo (GERALD_MODO=demo): API completa sin PostgreSQL ni Docker, con la semilla real en memoria.

Sin GERALD_GOOGLE_API_KEY no hay LLM: el boceto no se interpreta (se registra como dato) y la
evaluación usa las reglas fijas con confianza baja, así que TODO pedido pasa por el administrador.
Nunca hay aprobación automática sin modelo (regla 1).

Tokens de prueba:  uv run python -m gerald.demo cliente C-001
"""

import logging
import sys
import time

import jwt
from langgraph.checkpoint.memory import MemorySaver

from gerald.config import settings
from gerald.db import semilla
from gerald.db.memoria import AlmacenMemoria, NotificadorMemoria, PedidosMemoria
from gerald.decision.decide import reglas_fijas
from gerald.graph import construir_grafo, serializador
from gerald.errores import ErrorTransitorio
from gerald.notificaciones import NotificadorCorreo
from gerald.schemas.pedido import PedidoEntrada
from gerald.schemas.resultados import InterpretacionBoceto
from gerald.servicios import Servicios

log = logging.getLogger("gerald.demo")


class InterpreteSinLLM:
    """Sin modelo de visión: toma la prenda declarada por el cliente y marca confianza baja."""

    def __call__(self, pedido: PedidoEntrada) -> InterpretacionBoceto:
        return InterpretacionBoceto(
            legible=True,
            prenda=pedido.lineas[0].prenda,
            confianza="baja",
            evidencias=["sin modelo de visión: boceto no interpretado"],
        )


class _Disyuntor:
    """Estado compartido: tras una falla transitoria del modelo, no vuelve a llamarlo durante ``pausa_s``."""

    def __init__(self, pausa_s: float = 90.0) -> None:
        self.pausa_s = pausa_s
        self._abierto_hasta = 0.0

    @property
    def abierto(self) -> bool:
        return time.monotonic() < self._abierto_hasta

    def abrir(self) -> None:
        self._abierto_hasta = time.monotonic() + self.pausa_s


class ConRespaldoLocal:
    """Modo demo: si el modelo no responde (503/timeout) usa la regla local AL INSTANTE.

    Sin esto cada llamada agotaba 3 reintentos (~30-100 s por pedido) y una simulación tardaba minutos.
    El resultado sigue siendo un borrador de baja confianza: la política determinista lo manda a revisión del
    administrador (regla inviolable 1). En producción NO se usa: allí rige RetryPolicy + cola de pendientes (P05).
    """

    def __init__(self, principal, respaldo, disyuntor: _Disyuntor, nombre: str) -> None:
        self._principal, self._respaldo, self._disyuntor, self._nombre = principal, respaldo, disyuntor, nombre

    def __call__(self, *args, **kwargs):
        if self._disyuntor.abierto:
            return self._respaldo(*args, **kwargs)
        try:
            return self._principal(*args, **kwargs)
        except ErrorTransitorio as exc:
            self._disyuntor.abrir()
            log.warning("Modelo no disponible en [%s] (%s): se usa la regla local y se reintenta en %ss",
                        self._nombre, exc, int(self._disyuntor.pausa_s))
            return self._respaldo(*args, **kwargs)


class NotificadorConsola(NotificadorMemoria):
    """Notificador de demo: logea a consola y envía correo real vía HTTPS (Brevo/Resend) o SMTP si hay credenciales."""

    def __init__(self) -> None:
        super().__init__()
        cfg = settings()  # lee GERALD_* también desde .env (os.environ no lo carga)
        brevo_key = cfg.brevo_api_key.get_secret_value() if cfg.brevo_api_key else ""
        resend_key = cfg.resend_api_key.get_secret_value() if cfg.resend_api_key else ""
        es_local_plano = cfg.smtp_host in {"localhost", "127.0.0.1", "mailpit"} or cfg.smtp_port == 1025
        if brevo_key or resend_key or cfg.smtp_password or es_local_plano:
            self._gmail = NotificadorCorreo(
                host=cfg.smtp_host,
                port=cfg.smtp_port,
                remitente=cfg.correo_remitente or cfg.smtp_usuario,
                usuario=cfg.smtp_usuario,
                password=cfg.smtp_password,
                asincrono=True,
                brevo_api_key=brevo_key,
                resend_api_key=resend_key,
            )
            canal = "Brevo HTTPS" if brevo_key else "Resend HTTPS" if resend_key else f"SMTP {cfg.smtp_host}:{cfg.smtp_port}"
            log.info("📧 Notificador activo (%s): correos habilitados", canal)
        else:
            self._gmail = None
            log.info("📧 Notificador en modo consola (sin GERALD_BREVO_API_KEY / GERALD_RESEND_API_KEY / GERALD_SMTP_PASSWORD)")

    def vaciar(self, timeout: float = 25.0) -> None:
        if self._gmail:
            self._gmail.vaciar(timeout)

    def enviar(self, evento, destinatario, pedido_id, datos) -> None:
        super().enviar(evento, destinatario, pedido_id, datos)
        log.info("correo [%s] → %s · %s", evento, destinatario, pedido_id)
        if self._gmail:
            try:
                self._gmail.enviar(evento, destinatario, pedido_id, datos)
            except Exception as exc:
                log.warning("Gmail falló para [%s] → %s: %s", evento, destinatario, exc)


def construir_servicios_demo():
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    cfg = settings()
    if cfg.google_api_key is not None or cfg.llm_proveedor == "ollama":
        from gerald.agents.a2_boceto import InterpreteVision, OcrVision
        from gerald.decision.decide import EvaluadorLLM

        d = _Disyuntor()
        interprete = ConRespaldoLocal(InterpreteVision(), InterpreteSinLLM(), d, "boceto")
        evaluador = ConRespaldoLocal(EvaluadorLLM(), reglas_fijas, d, "decide")
        ocr = ConRespaldoLocal(OcrVision(), lambda pedido: [], d, "ocr")
    else:
        interprete, evaluador, ocr = InterpreteSinLLM(), reglas_fijas, None
        log.warning("Modo demo sin LLM: todos los pedidos irán a revisión del administrador.")
    servicios = Servicios(
        pedidos=PedidosMemoria(),
        almacen=AlmacenMemoria(semilla.MATERIALES, semilla.RECETAS, semilla.INVENTARIO),
        notificador=NotificadorConsola(),
        interprete=interprete,
        evaluador=evaluador,
        ocr=ocr,
        correo_admin=cfg.correo_admin,
        correo_almacen=cfg.correo_almacen,
    )
    return construir_grafo(servicios, MemorySaver(serde=serializador())), servicios


def token(rol: str, sub: str, correo: str | None = None, horas: int = 24) -> str:
    """JWT de desarrollo firmado con GERALD_JWT_SECRETO."""
    return jwt.encode(
        {"sub": sub, "rol": rol, "correo": correo or f"{sub.lower()}@demo.pe", "exp": int(time.time()) + horas * 3600},
        settings().jwt_secreto.get_secret_value(),
        algorithm="HS256",
    )


if __name__ == "__main__":
    rol = sys.argv[1] if len(sys.argv) > 1 else "cliente"
    sub = sys.argv[2] if len(sys.argv) > 2 else "C-001"
    correo = sys.argv[3] if len(sys.argv) > 3 else None
    print(token(rol, sub, correo))
