"""Regresión: un correo caído marcaba como "duplicado" a pedidos nuevos y detenía el flujo.

Causa: A1 registraba el pedido, el acuse por correo fallaba (ErrorTransitorio), RetryPolicy repetía A1
y este encontraba su propia clave → "duplicado". Ahora A1 reconoce su propio registro y el correo
caído no bloquea a los agentes (P08).
"""

from gerald.errores import ErrorTransitorio
from gerald.graph import ejecutar_pedido
from gerald.notificaciones import NotificadorCorreo


class NotificadorQueFallaUnaVez:
    def __init__(self):
        self.enviados, self.fallos = [], 0

    def enviar(self, evento, destinatario, pedido_id, datos):
        if self.fallos == 0:
            self.fallos += 1
            raise ErrorTransitorio("notificacion", "servidor de correo no disponible")
        self.enviados.append(evento)


def test_reintento_de_a1_no_es_duplicado(construir, nuevo_pedido):
    grafo, s = construir()
    s.notificador = NotificadorQueFallaUnaVez()
    r = ejecutar_pedido(grafo, nuevo_pedido(), s)
    assert r["estado"] == "cotizado"
    assert r["pausa"]["tipo"] == "aceptacion_cliente"
    assert [a["accion"] for a in s.pedidos.auditoria].count("registrar_pedido") == 1


def test_duplicado_real_sigue_detectandose(construir, nuevo_pedido):
    grafo, s = construir()
    original = nuevo_pedido()
    ejecutar_pedido(grafo, original, s)
    copia = original.model_copy(update={"pedido_id": "P-COPIA"})
    assert ejecutar_pedido(grafo, copia, s)["estado"] == "duplicado"


def test_correo_caido_no_detiene_el_flujo_y_queda_en_bandeja(construir, nuevo_pedido):
    grafo, s = construir()
    s.notificador = NotificadorCorreo(host="127.0.0.1:1")  # puerto sin servidor SMTP
    r = ejecutar_pedido(grafo, nuevo_pedido(), s)
    assert r["pausa"]["tipo"] == "aceptacion_cliente"  # el cliente acepta desde el portal
    assert {e[0] for e in s.notificador.bandeja_salida} >= {"recepcion", "cotizacion"}
    assert s.notificador.reintentar_pendientes() == 0  # sigue caído: se conservan
    assert s.notificador.bandeja_salida


def test_envio_asincrono_reutiliza_una_sola_conexion(monkeypatch):
    """Antes cada correo abría su propia conexión SMTP (varios segundos c/u). Ahora van por una sola, en segundo plano."""
    import smtplib

    conexiones, enviados = [], []

    class SMTPFalso:
        def __init__(self, *a, **k):
            conexiones.append(1)

        def ehlo(self): ...
        def starttls(self): ...
        def login(self, *a): ...
        def send_message(self, msg): enviados.append(msg["Subject"])
        def quit(self): ...

    monkeypatch.setattr(smtplib, "SMTP", SMTPFalso)
    n = NotificadorCorreo(host="x", password="clave", asincrono=True)
    for i in range(4):
        n.enviar("recepcion", "a@b.pe", f"P-{i}", {})
    n.enviar("recepcion", "a@b.pe", "P-0", {})  # duplicado: no se reenvía
    n.vaciar()
    assert len(enviados) == 4 and len(conexiones) == 1


def test_gmail_cae_al_puerto_465_si_el_587_se_corta(monkeypatch):
    """El 587 cortado («Broken pipe») no debe tumbar los correos: se prueba el 465 SSL."""
    import smtplib

    from gerald.notificaciones import conectar_smtp

    usados = []

    class Cortado:
        def __init__(self, host, port, *a, **k):
            usados.append(("587", port))
            raise smtplib.SMTPServerDisconnected("Connection unexpectedly closed: [Errno 32] Broken pipe")

    class Ssl:
        def __init__(self, host, port, *a, **k):
            usados.append(("ssl", port))

        def login(self, *a): ...

    monkeypatch.setattr(smtplib, "SMTP", Cortado)
    monkeypatch.setattr(smtplib, "SMTP_SSL", Ssl)
    assert isinstance(conectar_smtp("smtp.gmail.com", 587, "u@gmail.com", "clave"), Ssl)
    assert usados == [("587", 587), ("ssl", 465)]
