"""Notificador de producción (P08): correo con plantillas e idempotencia por (pedido, evento, destino).

Soporta envío por API HTTPS (Brevo / Resend en puerto 443, ideal para Vercel/serverless),
Gmail SMTP con TLS (587 / 465 SSL) y SMTP plano local (Mailpit).
"""

import http.client
import json
import logging
import os
import queue
import smtplib
import ssl
import threading
import time
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any

from gerald.errores import ErrorTransitorio

log = logging.getLogger("gerald.notificaciones")

PLANTILLAS: dict[str, tuple[str, str]] = {
    "recepcion": (
        "✅ Gerald Sport — Pedido {pedido_id} recibido",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0f172a;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
            <p style="margin:4px 0 0;color:#94a3b8;font-size:13px">Sistema Multi-Agente de Producción Textil</p>
        </div>
        <div style="background:#f8fafc;padding:24px;border:1px solid #e2e8f0;border-top:none">
            <h2 style="color:#1e293b;margin:0 0 12px">Pedido recibido correctamente</h2>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:16px;margin:12px 0">
                <p style="margin:0"><strong>ID del Pedido:</strong> <code style="background:#ede9fe;color:#4f46e5;padding:2px 8px;border-radius:4px">{pedido_id}</code></p>
            </div>
            <p style="color:#475569">Su pedido fue registrado y está siendo procesado por nuestros agentes autónomos de IA. Recibirá notificaciones en cada etapa del flujo.</p>
            <p style="color:#64748b;font-size:12px;margin-top:20px;border-top:1px solid #e2e8f0;padding-top:12px">Este correo fue generado automáticamente por el sistema Gerald Sport Enterprise.</p>
        </div></div>""",
    ),
    "observaciones": (
        "⚠️ Gerald Sport — Pedido {pedido_id} requiere ajustes",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0f172a;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
        </div>
        <div style="background:#f8fafc;padding:24px;border:1px solid #e2e8f0;border-top:none">
            <h2 style="color:#ea580c;margin:0 0 12px">⚠️ Se requieren correcciones</h2>
            <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:16px;margin:12px 0">
                <p style="margin:0 0 8px"><strong>Pedido:</strong> <code>{pedido_id}</code></p>
                <p style="margin:0"><strong>Observaciones:</strong></p>
                <div style="color:#9a3412;margin-top:8px">{observaciones}</div>
            </div>
            <p style="color:#475569">Por favor corrija los puntos indicados y vuelva a enviar el pedido desde el portal.</p>
        </div></div>""",
    ),
    "duplicado": (
        "ℹ️ Gerald Sport — Pedido duplicado",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0f172a;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
        </div>
        <div style="background:#f8fafc;padding:24px;border:1px solid #e2e8f0;border-top:none">
            <h2 style="color:#1e293b;margin:0 0 12px">Pedido duplicado detectado</h2>
            <p>Este pedido ya fue registrado con el identificador <code style="background:#ede9fe;color:#4f46e5;padding:2px 8px;border-radius:4px">{pedido_id}</code>.</p>
        </div></div>""",
    ),
    "revision": (
        "🔍 Gerald Sport — Revisión requerida: {pedido_id}",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0f172a;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
            <p style="margin:4px 0 0;color:#fbbf24;font-size:13px">⚡ Acción del Administrador Requerida</p>
        </div>
        <div style="background:#f8fafc;padding:24px;border:1px solid #e2e8f0;border-top:none">
            <h2 style="color:#dc2626;margin:0 0 12px">🔍 Revisión de pedido pendiente</h2>
            <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:16px;margin:12px 0">
                <p style="margin:0 0 8px"><strong>Pedido:</strong> <code>{pedido_id}</code></p>
                <p style="margin:0"><strong>Motivo:</strong> {motivo}</p>
            </div>
            <p style="color:#475569">Ingrese a la <strong>Torre de Control</strong> para aprobar o rechazar esta propuesta.</p>
            <div style="text-align:center;margin:20px 0">
                <a href="https://gerald-automatizacion.vercel.app" style="background:#4f46e5;color:#fff;text-decoration:none;padding:12px 32px;border-radius:8px;font-weight:bold;display:inline-block">Ir al Panel →</a>
            </div>
        </div></div>""",
    ),
    "cotizacion": (
        "💰 Gerald Sport — Cotización pedido {pedido_id}",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0f172a;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
        </div>
        <div style="background:#f8fafc;padding:24px;border:1px solid #e2e8f0;border-top:none">
            <h2 style="color:#059669;margin:0 0 12px">💰 Cotización lista</h2>
            <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;padding:16px;margin:12px 0;text-align:center">
                <p style="margin:0 0 4px;font-size:14px;color:#065f46">Costo total del pedido</p>
                <p style="margin:0;font-size:28px;font-weight:bold;color:#059669">S/ {costo_total_pen}</p>
            </div>
            <p style="color:#475569">Acepte la cotización con un clic desde el portal para continuar con la producción.</p>
            <div style="text-align:center;margin:20px 0">
                <a href="https://gerald-automatizacion.vercel.app" style="background:#059669;color:#fff;text-decoration:none;padding:12px 32px;border-radius:8px;font-weight:bold;display:inline-block">Aceptar Cotización →</a>
            </div>
        </div></div>""",
    ),
    "recordatorio": (
        "⏰ Gerald Sport — Recordatorio pedido {pedido_id}",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0f172a;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
        </div>
        <div style="background:#f8fafc;padding:24px;border:1px solid #e2e8f0;border-top:none">
            <h2 style="color:#d97706;margin:0 0 12px">⏰ Tiene una acción pendiente</h2>
            <p>El pedido <code>{pedido_id}</code> requiere su atención. Ingrese al portal para continuar.</p>
        </div></div>""",
    ),
    "abastecimiento": (
        "📦 Gerald Sport — Abastecimiento requerido: {pedido_id}",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0f172a;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
            <p style="margin:4px 0 0;color:#fbbf24;font-size:13px">📦 Almacén — Materiales Faltantes</p>
        </div>
        <div style="background:#f8fafc;padding:24px;border:1px solid #e2e8f0;border-top:none">
            <h2 style="color:#dc2626;margin:0 0 12px">Materiales faltantes para producción</h2>
            <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:16px;margin:12px 0">
                <p style="margin:0 0 8px"><strong>Pedido:</strong> <code>{pedido_id}</code></p>
                <p style="margin:0"><strong>Faltantes:</strong></p>
                <div style="margin-top:8px">{faltantes}</div>
            </div>
        </div></div>""",
    ),
    "confirmado": (
        "🎉 Gerald Sport — Pedido {pedido_id} confirmado y en producción",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#059669;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
            <p style="margin:4px 0 0;color:#a7f3d0;font-size:13px">✅ Producción Confirmada</p>
        </div>
        <div style="background:#ecfdf5;padding:24px;border:1px solid #a7f3d0;border-top:none">
            <h2 style="color:#065f46;margin:0 0 12px">🎉 ¡Pedido en producción!</h2>
            <div style="background:#fff;border:1px solid #a7f3d0;border-radius:8px;padding:16px;margin:12px 0">
                <p style="margin:0 0 8px"><strong>Pedido:</strong> <code style="background:#ede9fe;color:#4f46e5;padding:2px 8px;border-radius:4px">{pedido_id}</code></p>
                <p style="margin:0 0 8px"><strong>Fecha estimada de entrega:</strong> {fecha_estimada}</p>
                <p style="margin:0"><strong>Materiales:</strong></p>
                <div style="margin-top:8px">{lista_materiales}</div>
            </div>
            <p style="color:#065f46">Los materiales fueron reservados y el lote está siendo preparado para confección.</p>
        </div></div>""",
    ),
    "alerta": (
        "🚨 ALERTA Gerald Sport: {pedido_id}",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#dc2626;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🚨 ALERTA DEL SISTEMA</h1>
        </div>
        <div style="background:#fef2f2;padding:24px;border:1px solid #fecaca;border-top:none">
            <p><strong>Pedido:</strong> <code>{pedido_id}</code></p>
            <p><strong>Origen:</strong> {origen}</p>
            <p><strong>Error:</strong> {error}</p>
        </div></div>""",
    ),
    "calibracion": (
        "📊 Gerald Sport — Alerta de calibración",
        """<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#0f172a;color:#fff;padding:20px;border-radius:12px 12px 0 0;text-align:center">
            <h1 style="margin:0;font-size:22px">🏭 Gerald Sport Enterprise</h1>
        </div>
        <div style="background:#f8fafc;padding:24px;border:1px solid #e2e8f0;border-top:none">
            <h2 style="color:#d97706;margin:0 0 12px">📊 Deriva en calibración detectada</h2>
            <div style="margin:12px 0">{sugerencias}</div>
        </div></div>""",
    ),
}


class ErrorConfiguracionCorreo(Exception):
    """Error no transitorio al enviar correo (credenciales inválidas, remitente no verificado, etc.)."""


def _payload_brevo(remitente: str, destinatario: str, asunto: str, cuerpo_html: str, texto_plano: str) -> dict[str, Any]:
    return {
        "sender": {"name": "Gerald Sport", "email": remitente},
        "to": [{"email": destinatario}],
        "subject": asunto,
        "htmlContent": cuerpo_html,
        "textContent": texto_plano,
    }


def _payload_resend(remitente: str, destinatario: str, asunto: str, cuerpo_html: str, texto_plano: str) -> dict[str, Any]:
    return {
        "from": f"Gerald Sport <{remitente}>",
        "to": [destinatario],
        "subject": asunto,
        "html": cuerpo_html,
        "text": texto_plano,
    }


_PROVEEDORES_HTTPS: dict[str, tuple[str, str, str, Any]] = {
    "brevo": ("api.brevo.com", "/v3/smtp/email", "api-key", _payload_brevo),
    "resend": ("api.resend.com", "/emails", "Authorization", _payload_resend),
}


def enviar_correo_https(
    proveedor: str,
    api_key: str,
    remitente: str,
    destinatario: str,
    asunto: str,
    cuerpo_html: str,
    texto_plano: str = "",
    timeout: float = 15.0,
) -> None:
    """Envía un correo por API HTTPS (puerto 443), evitando bloqueos SMTP en serverless/Vercel."""
    host, path, header_auth, construir_payload = _PROVEEDORES_HTTPS[proveedor]
    token = f"Bearer {api_key.strip()}" if proveedor == "resend" else api_key.strip()
    payload = construir_payload(remitente.strip(), destinatario.strip(), asunto, cuerpo_html, texto_plano or asunto)
    headers = {
        header_auth: token,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "gerald-sport/1.0",
    }
    conn = http.client.HTTPSConnection(host, timeout=timeout, context=ssl.create_default_context())
    try:
        conn.request("POST", path, body=json.dumps(payload).encode("utf-8"), headers=headers)
        resp = conn.getresponse()
        cuerpo = resp.read().decode("utf-8", "replace")
    except (OSError, http.client.HTTPException) as exc:
        raise ErrorTransitorio("notificacion", f"{proveedor} HTTPS falló: {exc}") from exc
    finally:
        conn.close()

    if 200 <= resp.status < 300:
        return
    if 400 <= resp.status < 500 and resp.status != 429:
        raise ErrorConfiguracionCorreo(f"{proveedor} HTTP {resp.status}: {cuerpo[:220]}")
    raise ErrorTransitorio("notificacion", f"{proveedor} HTTP {resp.status}: {cuerpo[:220]}")


def conectar_smtp(host: str, port: int, usuario: str, password: str, timeout: float = 15) -> smtplib.SMTP:
    """Abre sesión SMTP autenticada. Con Gmail, si el 587 (STARTTLS) se corta o no conecta, prueba el 465 (SSL).

    Algunas redes (p. ej. serverless) cierran el 587 con «Broken pipe / Connection unexpectedly closed»;
    el 465 usa TLS implícito y suele pasar. Un error de credenciales no se reintenta (no sirve de nada).
    """
    host = host.strip()
    usuario = usuario.strip()
    password = password.strip()
    if host.endswith("gmail.com"):
        password = password.replace(" ", "")
    if not password and (host in {"localhost", "127.0.0.1", "mailpit"} or port == 1025):
        return smtplib.SMTP(host, port, timeout=timeout)

    intentos: list[tuple[int, bool]] = [(port, port == 465)]
    if host.endswith("gmail.com") and port != 465:
        intentos.append((465, True))
    ultimo: Exception | None = None
    for puerto, implicito in intentos:
        smtp: smtplib.SMTP | None = None
        try:
            if implicito:
                smtp = smtplib.SMTP_SSL(host, puerto, timeout=timeout, context=ssl.create_default_context())
            else:
                smtp = smtplib.SMTP(host, puerto, timeout=timeout)
                smtp.ehlo()
                smtp.starttls()
                smtp.ehlo()
            smtp.login(usuario, password)
            return smtp
        except smtplib.SMTPAuthenticationError:
            raise
        except (smtplib.SMTPException, OSError) as exc:
            ultimo = exc
            log.warning("SMTP %s:%s falló (%s: %s)", host, puerto, type(exc).__name__, exc)
            if smtp is not None:
                try:
                    smtp.close()
                except OSError:
                    pass
    assert ultimo is not None
    raise ultimo


class NotificadorCorreo:
    """Notificador con soporte HTTPS (Brevo/Resend) y Gmail SMTP TLS (P08).

    Un correo caído nunca detiene a los agentes: el aviso queda en la bandeja de salida y la
    tarea programada lo reintenta. El portal web es el canal principal de las acciones del cliente.

    Con ``asincrono=True`` los correos se encolan y los envía un hilo aparte reutilizando UNA sola
    conexión SMTP (conectar + STARTTLS + login cuesta varios segundos; antes se hacía por cada correo y
    el flujo de agentes esperaba cada uno). ``vaciar()`` espera a que la cola termine (útil en serverless).
    """

    PAUSA_TRAS_FALLO_S = 60
    ESPERA_OCIOSA_S = 2.0  # el hilo cierra la conexión si no llegan más correos

    def __init__(
        self,
        host: str = "smtp.gmail.com",
        port: int = 587,
        remitente: str | None = None,
        usuario: str | None = None,
        password: str | None = None,
        asincrono: bool = False,
        brevo_api_key: str = "",
        resend_api_key: str = "",
    ) -> None:
        self.host = host.strip()
        self.port = port
        self.remitente = (remitente or os.environ.get("GERALD_SMTP_REMITENTE", "fenandofloresrivera@gmail.com")).strip()
        self.usuario = (usuario or os.environ.get("GERALD_SMTP_USUARIO", self.remitente)).strip()
        self.password = (password or os.environ.get("GERALD_SMTP_PASSWORD", "")).strip()
        self.brevo_api_key = brevo_api_key.strip()
        self.resend_api_key = resend_api_key.strip()
        self.asincrono = asincrono
        self._enviados: set[tuple[str, str, str]] = set()
        self._encolados: set[tuple[str, str, str]] = set()
        self.bandeja_salida: list[tuple[str, str, str, dict[str, Any]]] = []
        self._caido_hasta = 0.0
        self._cola: queue.Queue[tuple[str, str, str, dict[str, Any]]] = queue.Queue()
        self._hilo: threading.Thread | None = None
        self._candado = threading.Lock()
        self._smtp: smtplib.SMTP | None = None

    # ---------- API pública ----------
    def enviar(self, evento: str, destinatario: str, pedido_id: str, datos: dict[str, Any]) -> None:
        clave = (pedido_id, evento, destinatario)
        if evento != "recordatorio" and (clave in self._enviados or clave in self._encolados):
            return
        if self.asincrono:
            self._encolados.add(clave)
            self._cola.put((evento, destinatario, pedido_id, datos))
            self._arrancar_hilo()
            return
        self._procesar(evento, destinatario, pedido_id, datos)

    def vaciar(self, timeout: float = 25.0) -> None:
        """Espera (hasta ``timeout`` s) a que se envíen los correos encolados."""
        fin = time.monotonic() + timeout
        while self._cola.unfinished_tasks and time.monotonic() < fin:
            time.sleep(0.05)

    def reintentar_pendientes(self) -> int:
        """Reenvía la bandeja de salida. Devuelve cuántos se enviaron."""
        pendientes, self.bandeja_salida, self._caido_hasta = self.bandeja_salida, [], 0.0
        enviados = 0
        for evento, destinatario, pedido_id, datos in pendientes:
            try:
                self._enviar_smtp(evento, destinatario, pedido_id, datos)
            except ErrorTransitorio:
                self.bandeja_salida.append((evento, destinatario, pedido_id, datos))
                continue
            self._enviados.add((pedido_id, evento, destinatario))
            enviados += 1
        self._cerrar()
        return enviados

    # ---------- Cola y envío ----------
    def _procesar(self, evento: str, destinatario: str, pedido_id: str, datos: dict[str, Any]) -> None:
        try:
            self._enviar_smtp(evento, destinatario, pedido_id, datos)
        except ErrorTransitorio:
            log.warning("correo [%s] a %s en cola: servidor no disponible", evento, pedido_id)
            self.bandeja_salida.append((evento, destinatario, pedido_id, datos))
            return
        finally:
            if not self.asincrono:
                self._cerrar()
        self._enviados.add((pedido_id, evento, destinatario))

    def _arrancar_hilo(self) -> None:
        with self._candado:
            if self._hilo is None or not self._hilo.is_alive():
                self._hilo = threading.Thread(target=self._trabajar, name="gerald-correo", daemon=True)
                self._hilo.start()

    def _trabajar(self) -> None:
        try:
            while True:
                try:
                    item = self._cola.get(timeout=self.ESPERA_OCIOSA_S)
                except queue.Empty:
                    return
                try:
                    self._procesar(*item)
                except Exception:  # el hilo no debe morir con un correo defectuoso; se registra con traza
                    log.exception("correo [%s] falló de forma inesperada", item[0])
                finally:
                    self._cola.task_done()
        finally:
            self._cerrar()
            with self._candado:
                self._hilo = None
            if not self._cola.empty():  # llegó algo justo al cerrar
                self._arrancar_hilo()

    def _abrir(self) -> smtplib.SMTP:
        if self.password:  # Gmail SMTP con TLS y autenticación (587 y, si falla, 465)
            return conectar_smtp(self.host, self.port, self.usuario, self.password)
        return smtplib.SMTP(self.host, self.port, timeout=5)  # SMTP plano (desarrollo con mailpit)

    def _cerrar(self) -> None:
        smtp, self._smtp = self._smtp, None
        if smtp is not None:
            try:
                smtp.quit()
            except (OSError, smtplib.SMTPException):
                pass

    def _transmitir(self, msg: MIMEMultipart) -> None:
        for intento in (1, 2):
            if self._smtp is None:
                self._smtp = self._abrir()
            try:
                self._smtp.send_message(msg)
                return
            except smtplib.SMTPServerDisconnected:  # la conexión reutilizada caducó: reabrir una vez
                self._cerrar()
                if intento == 2:
                    raise

    def _enviar_smtp(self, evento: str, destinatario: str, pedido_id: str, datos: dict[str, Any]) -> None:
        if time.monotonic() < self._caido_hasta:
            raise ErrorTransitorio("notificacion", "servidor de correo no disponible")

        plantilla = PLANTILLAS.get(evento)
        if not plantilla:
            log.warning("evento no reconocido: %s", evento)
            return

        asunto_tpl, cuerpo_tpl = plantilla
        valores = {"pedido_id": pedido_id, **{k: _texto(v) for k, v in datos.items()}}
        asunto = asunto_tpl.format_map(_Seguro(valores))
        cuerpo_html = cuerpo_tpl.format_map(_Seguro(valores))

        # Versión texto plano como fallback
        texto_plano = asunto + "\n\n" + _strip_html(cuerpo_html)
        if self.brevo_api_key or self.resend_api_key:
            proveedor, api_key = (
                ("brevo", self.brevo_api_key) if self.brevo_api_key else ("resend", self.resend_api_key)
            )
            try:
                enviar_correo_https(
                    proveedor,
                    api_key,
                    self.remitente,
                    destinatario,
                    asunto,
                    cuerpo_html,
                    texto_plano,
                )
                log.info("✅ correo [%s] enviado (%s) a %s · %s", evento, proveedor, destinatario, pedido_id)
                return
            except (ErrorTransitorio, ErrorConfiguracionCorreo) as exc:
                self._caido_hasta = time.monotonic() + self.PAUSA_TRAS_FALLO_S
                log.error("❌ correo [%s] (%s) falló para %s · %s: %s", evento, proveedor, destinatario, pedido_id, exc)
                raise ErrorTransitorio("notificacion", str(exc)) from exc

        msg = MIMEMultipart("alternative")
        msg["From"] = f"Gerald Sport <{self.remitente}>"
        msg["To"] = destinatario
        msg["Subject"] = asunto
        msg["X-Gerald-Pedido"] = pedido_id
        msg["X-Gerald-Evento"] = evento
        msg.attach(MIMEText(texto_plano, "plain", "utf-8"))
        msg.attach(MIMEText(cuerpo_html, "html", "utf-8"))

        try:
            self._transmitir(msg)
            log.info("✅ correo [%s] enviado a %s · %s", evento, destinatario, pedido_id)
        except (OSError, smtplib.SMTPException) as exc:
            self._cerrar()
            self._caido_hasta = time.monotonic() + self.PAUSA_TRAS_FALLO_S
            log.error("❌ correo [%s] falló para %s · %s: %s", evento, destinatario, pedido_id, exc)
            raise ErrorTransitorio("notificacion", f"servidor de correo no disponible: {exc}") from exc


class _Seguro(dict):
    def __missing__(self, clave: str) -> str:
        return ""


def _texto(valor: Any) -> str:
    if isinstance(valor, list):
        return "\n".join(f"- {v}" for v in valor)
    return str(valor)


def _strip_html(html: str) -> str:
    """Convierte HTML básico a texto plano para el fallback."""
    import re
    text = re.sub(r"<br\s*/?>", "\n", html)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()
