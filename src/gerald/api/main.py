"""API REST de Gerald Sport. Puntos de contacto humanos: crear pedido, aceptar, revisar, abastecer."""

import hashlib
import os
import time
import uuid
from contextlib import asynccontextmanager
from decimal import Decimal
from pathlib import Path

import jwt
from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError

from gerald.api.seguridad import FIRMAS, Rol, Usuario, autenticar, limitar, requerir_rol, validar_archivo
from gerald.calibracion import informe
from gerald.config import settings
from gerald.usuarios import autenticar_credenciales
from gerald.graph import construir_grafo, ejecutar_pedido, reanudar, resumen, serializador
from gerald.observabilidad import configurar_trazas, forzar_flush_langsmith
from gerald.schemas.pedido import DatosPedido, PedidoEntrada
from gerald.servicios import Servicios
from gerald.traza import traza

ESTADO: dict = {}
DIR_WEB = Path(__file__).resolve().parent.parent / "web"


def construir_servicios_produccion():
    from langgraph.checkpoint.postgres import PostgresSaver
    from psycopg_pool import ConnectionPool

    from gerald.agents.a2_boceto import InterpreteVision, OcrVision
    from gerald.db.postgres import AlmacenPG, PedidosPG, cargar_parametros
    from gerald.decision.decide import EvaluadorLLM
    from gerald.notificaciones import NotificadorCorreo

    cfg = settings()
    pool = ConnectionPool(
        cfg.database_url.get_secret_value(),
        kwargs={"autocommit": True, "prepare_threshold": 0},
        open=True,
        timeout=2.0,
    )
    servicios = Servicios(
        pedidos=PedidosPG(pool),
        almacen=AlmacenPG(pool),
        notificador=NotificadorCorreo(
            host=cfg.smtp_host,
            port=cfg.smtp_port,
            remitente=cfg.correo_remitente or cfg.smtp_usuario,
            usuario=cfg.smtp_usuario,
            password=cfg.smtp_password,
            asincrono=True,
            brevo_api_key=cfg.brevo_api_key.get_secret_value() if cfg.brevo_api_key else "",
            resend_api_key=cfg.resend_api_key.get_secret_value() if cfg.resend_api_key else "",
        ),
        interprete=InterpreteVision(),
        evaluador=EvaluadorLLM(),
        parametros=cargar_parametros(pool),
        ocr=OcrVision(),
        correo_admin=cfg.correo_admin,
        correo_almacen=cfg.correo_almacen,
    )
    return construir_grafo(servicios, PostgresSaver(pool, serde=serializador())), servicios


@asynccontextmanager
async def ciclo_vida(app: FastAPI):
    configurar_trazas()
    modo = os.environ.get("GERALD_MODO") or settings().modo
    if modo == "demo":
        from gerald.demo import construir_servicios_demo

        ESTADO["grafo"], ESTADO["servicios"] = construir_servicios_demo()
    else:
        try:
            ESTADO["grafo"], ESTADO["servicios"] = construir_servicios_produccion()
        except Exception:
            from gerald.demo import construir_servicios_demo

            ESTADO["grafo"], ESTADO["servicios"] = construir_servicios_demo()
    yield


DESCRIPCION = """
Contratación de pedidos y coordinación de materiales (BPMN TO-BE). Cada grupo es un carril del BPMN:
el cliente envía y acepta con 1 clic, el administrador solo revisa excepciones y el almacén solo
interviene cuando faltan materiales.

**Cómo probar:** pulse **Authorize** y pegue un token JWT. En modo demo se generan con
`uv run python -m gerald.demo <rol> <id>` (roles: `cliente`, `administrador`, `almacen`, `auditor`).
"""

ETIQUETAS = [
    {"name": "Cliente", "description": "Enviar el pedido, consultar su estado y aceptar la cotización."},
    {"name": "Administrador", "description": "Revisión por excepción: confianza no alta o costo > umbral."},
    {"name": "Almacén", "description": "Registrar el ingreso de material faltante; reanuda los pedidos."},
    {"name": "Gobernanza", "description": "Bucle de calibración: confianza vs resultado real."},
]

app = FastAPI(
    title="Gerald Sport · Pedidos",
    version="0.1.0",
    description=DESCRIPCION,
    openapi_tags=ETIQUETAS,
    lifespan=ciclo_vida,
)

from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/", include_in_schema=False)
@app.get("/app", include_in_schema=False)
@app.get("/app/", include_in_schema=False)
def index_portal():
    archivo_index = DIR_WEB / "index.html"
    if archivo_index.is_file():
        return FileResponse(archivo_index, media_type="text/html")
    raiz_index = Path(__file__).resolve().parent.parent.parent / "public" / "index.html"
    if raiz_index.is_file():
        return FileResponse(raiz_index, media_type="text/html")
    return RedirectResponse(url="/docs")


@app.api_route("/debug-headers", methods=["GET", "POST"], include_in_schema=False)
@app.api_route("/api/debug-headers", methods=["GET", "POST"], include_in_schema=False)
def debug_headers(request: Request):
    return {
        "url_path": request.url.path,
        "scope_path": request.scope.get("path"),
        "headers": dict(request.headers),
    }


@app.get("/app.js", include_in_schema=False)
@app.get("/app/app.js", include_in_schema=False)
def portal_js():
    archivo_js = DIR_WEB / "app.js"
    if archivo_js.is_file():
        return FileResponse(archivo_js, media_type="application/javascript")
    raise HTTPException(status.HTTP_404_NOT_FOUND, "app.js no encontrado")


@app.get("/estilos.css", include_in_schema=False)
@app.get("/app/estilos.css", include_in_schema=False)
def portal_css():
    archivo_css = DIR_WEB / "estilos.css"
    if archivo_css.is_file():
        return FileResponse(archivo_css, media_type="text/css")
    raise HTTPException(status.HTTP_404_NOT_FOUND, "estilos.css no encontrado")


@app.get("/informe", include_in_schema=False)
@app.get("/informe.html", include_in_schema=False)
def portal_informe():
    headers_inline = {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": "inline",
    }
    raiz = Path(__file__).resolve().parent.parent.parent
    for p in (
        raiz / "INFORME_LANGCHAIN_GERALD_SPORT.html",
        raiz / "public" / "informe.html",
        DIR_WEB / "informe.html",
        raiz / "index.html",
    ):
        if p.is_file():
            return FileResponse(p, media_type="text/html; charset=utf-8", headers=headers_inline)
    raise HTTPException(status.HTTP_404_NOT_FOUND, "informe.html no encontrado")


@app.get("/diagrama_arquitectura.jpg", include_in_schema=False)
@app.get("/images/diagrama_arquitectura.jpg", include_in_schema=False)
def img_diagrama_arq():
    raiz = Path(__file__).resolve().parent.parent.parent
    for p in (raiz / "diagrama_arquitectura.jpg", DIR_WEB / "diagrama_arquitectura.jpg", raiz / "public" / "diagrama_arquitectura.jpg"):
        if p.is_file():
            return FileResponse(p, media_type="image/jpeg")
    raise HTTPException(status.HTTP_404_NOT_FOUND, "No encontrada")


@app.get("/diagrama_bpmn.jpg", include_in_schema=False)
@app.get("/images/diagrama_bpmn.jpg", include_in_schema=False)
def img_diagrama_bpmn():
    raiz = Path(__file__).resolve().parent.parent.parent
    for p in (raiz / "diagrama_bpmn.jpg", DIR_WEB / "diagrama_bpmn.jpg", raiz / "public" / "diagrama_bpmn.jpg"):
        if p.is_file():
            return FileResponse(p, media_type="image/jpeg")
    raise HTTPException(status.HTTP_404_NOT_FOUND, "No encontrada")


_CAPTURAS = {"langsmith_dashboard", "langsmith_traza", "langsmith_traces", "langsmith_agentes", "langsmith_agentes2",
    "langsmith_llm", "portal_pedidos", "portal_detalle", "portal_boceto", "correo_bandeja", "correo_recepcion",
    "correo_cotizacion", "correo_revision"}


@app.get("/captura_{nombre}.png", include_in_schema=False)
@app.get("/images/captura_{nombre}.png", include_in_schema=False)
def img_captura(nombre: str):
    if nombre not in _CAPTURAS:  # lista cerrada: nunca se arma una ruta con entrada del usuario
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No encontrada")
    raiz = Path(__file__).resolve().parent.parent.parent
    archivo = f"captura_{nombre}.png"
    for p in (raiz / archivo, DIR_WEB / archivo, raiz / "public" / archivo):
        if p.is_file():
            return FileResponse(p, media_type="image/png")
    raise HTTPException(status.HTTP_404_NOT_FOUND, "No encontrada")


@app.middleware("http")
async def vaciar_correos_en_serverless(request: Request, call_next):
    """En Vercel el proceso se congela al responder: esperamos (máx. 25 s) a que salga la cola de correos.
    En local no se espera, así la interfaz responde al instante y el correo sale en segundo plano."""
    respuesta = await call_next(request)
    if os.environ.get("VERCEL"):
        vaciar = getattr(ESTADO.get("servicios") and ESTADO["servicios"].notificador, "vaciar", None)
        if vaciar:
            from starlette.concurrency import run_in_threadpool

            await run_in_threadpool(vaciar)
    return respuesta


def _grafo():
    configurar_trazas()
    if "grafo" not in ESTADO or "servicios" not in ESTADO:
        if settings().modo == "demo":
            from gerald.demo import construir_servicios_demo

            ESTADO["grafo"], ESTADO["servicios"] = construir_servicios_demo()
        else:
            ESTADO["grafo"], ESTADO["servicios"] = construir_servicios_produccion()
    return ESTADO["grafo"], ESTADO["servicios"]


def _valores(pedido_id: str) -> dict:
    grafo, _ = _grafo()
    return grafo.get_state({"configurable": {"thread_id": pedido_id}}).values


ESTADOS_DE_ERROR = {
    "detenido": "Detenido por un error del sistema; se alertó al responsable.",
    "pendiente_reproceso": "Servicio no disponible; se reintentará automáticamente.",
}


def _detalle(pedido_id: str, con_materiales: bool) -> dict:
    """Resumen para la interfaz. Los precios unitarios del almacén solo los ve el administrador."""
    grafo, servicios = _grafo()
    valores = _valores(pedido_id)
    pedido, calculo = valores["pedido"], valores.get("calculo")
    detalle = {
        "pedido_id": pedido_id,
        **resumen(grafo, pedido_id),
        "cliente_id": pedido.cliente_id,
        "lineas": [linea.model_dump() for linea in pedido.lineas],
        "notas": pedido.notas,
        "costo_total_pen": str(calculo.costo_total_pen) if calculo and calculo.lineas else None,
        "actividad": traza(grafo, pedido_id, detallado=con_materiales),
    }
    registrado = servicios.pedidos.estado_de(pedido_id)
    if registrado in ESTADOS_DE_ERROR:  # el grafo quedó a mitad de camino: mostrar la verdad
        detalle["estado"] = registrado
        for paso in detalle["actividad"]:
            if paso["estado"] == "esperando":
                paso["estado"], paso["detalle"] = "error", ESTADOS_DE_ERROR[registrado]
    if con_materiales and calculo:
        detalle["materiales"] = [linea.model_dump(mode="json") for linea in calculo.lineas]
        veredicto = valores.get("veredicto")
        detalle["motivo"] = veredicto.motivo if veredicto else None
    return detalle


def _pedido_visible(pedido_id: str, usuario: Usuario) -> dict:
    valores = _valores(pedido_id)
    if not valores:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Pedido no encontrado")
    pedido = valores.get("pedido")
    if (
        usuario.rol == "cliente"
        and pedido
        and pedido.cliente_id != usuario.id
        and getattr(pedido, "correo_cliente", None) != usuario.correo
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "No autorizado para ver este pedido")
    return valores


def _pausa(pedido_id: str, tipo: str):
    grafo, _ = _grafo()
    info = resumen(grafo, pedido_id)
    if not info["pausa"] or info["pausa"]["tipo"] != tipo:
        raise HTTPException(status.HTTP_409_CONFLICT, "El pedido no espera esta acción")
    return info


# ---------- Cliente ----------
EJEMPLO_DATOS = '{"lineas": [{"prenda": "polo", "talla": "M", "color": "azul", "cantidad": 10}]}'


@app.post(
    "/pedidos",
    status_code=status.HTTP_202_ACCEPTED,
    tags=["Cliente"],
    summary="Enviar pedido con boceto, tallas, colores y cantidad",
    description="Inicia el flujo multiagente. Prendas del catálogo: polo (XS–XXL), short y casaca "
    "(S–XL). Para corregir un pedido observado, envíelo de nuevo con los cambios.",
)
@app.post("/api/pedidos", status_code=status.HTTP_202_ACCEPTED, include_in_schema=False)
async def crear_pedido(
    tareas: BackgroundTasks,
    datos: str = Form(None, description="JSON con las líneas del pedido"),
    lineas: str = Form(None, description="JSON alternativo de líneas"),
    notas: str = Form(None, description="Notas"),
    cliente_id: str = Form(None, description="Cliente corporativo destino"),
    archivo: UploadFile = File(None, description="Boceto JPG, PNG o PDF (máx. 10 MB)"),
    boceto: UploadFile = File(None, description="Alias para archivo de boceto"),
    usuario: Usuario = Depends(limitar),
):
    if usuario.rol not in ("cliente", "administrador"):  # almacén y auditor no crean pedidos
        raise HTTPException(status.HTTP_403_FORBIDDEN, "No autorizado")

    archivo_final = archivo or boceto
    if archivo_final is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Se requiere adjuntar un archivo o boceto")

    if datos:
        try:
            cuerpo = DatosPedido.model_validate_json(datos)
        except ValidationError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, exc.errors(include_url=False)) from exc
    elif lineas:
        import json

        try:
            lineas_lista = json.loads(lineas)
            cuerpo = DatosPedido(lineas=lineas_lista, notas=notas, cliente_id=cliente_id)
        except Exception as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Error en líneas del pedido: {exc}") from exc
    else:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Se requieren los datos o líneas del pedido")

    contenido = await validar_archivo(archivo_final)

    pedido_id = f"P-{uuid.uuid4().hex[:10].upper()}"
    try:
        destino = Path(settings().dir_bocetos) / f"{pedido_id}{Path(archivo_final.filename or '').suffix[:5]}"
        destino.parent.mkdir(parents=True, exist_ok=True)
        destino.write_bytes(contenido)
    except OSError:
        destino = Path("/tmp/bocetos") / f"{pedido_id}{Path(archivo_final.filename or '').suffix[:5]}"
        destino.parent.mkdir(parents=True, exist_ok=True)
        destino.write_bytes(contenido)

    # Asignar cliente destino: usa el cliente especificado en payload o usuario.id
    cid = usuario.id if usuario.rol == "cliente" else (getattr(cuerpo, "cliente_id", None) or cliente_id or usuario.id)

    pedido = PedidoEntrada(
        pedido_id=pedido_id,
        cliente_id=cid,
        correo_cliente=usuario.correo,
        boceto_uri=str(destino),
        boceto_sha256=hashlib.sha256(contenido).hexdigest(),
        lineas=cuerpo.lineas,
        notas=cuerpo.notas,
    )
    grafo, servicios = _grafo()
    # En entornos serverless (Vercel) las BackgroundTasks se congelan al responder el HTTP.
    # Ejecutamos de forma síncrona para que el grafo complete y envíe las trazas a LangSmith inmediatamente.
    res_ejecucion = ejecutar_pedido(grafo, pedido, servicios)
    forzar_flush_langsmith()
    estado_final = res_ejecucion.get("estado", "recibido") if isinstance(res_ejecucion, dict) else "recibido"
    return {"pedido_id": pedido_id, "estado": estado_final, "cliente_id": cid}


@app.get(
    "/pedidos/{pedido_id}",
    tags=["Cliente"],
    summary="Consultar estado del pedido",
    description="Estado, acción pendiente (`pausa`) y observaciones.",
)
@app.get("/api/pedidos/{pedido_id}", tags=["Cliente"], include_in_schema=False)
def ver_pedido(pedido_id: str, usuario: Usuario = Depends(requerir_rol("cliente", "administrador", "almacen", "auditor"))):
    _pedido_visible(pedido_id, usuario)
    return _detalle(pedido_id, con_materiales=usuario.rol in ("administrador", "almacen", "auditor"))


@app.get("/pedidos", tags=["Cliente"], summary="Mis pedidos")
@app.get("/api/pedidos", tags=["Cliente"], include_in_schema=False)
def mis_pedidos(usuario: Usuario = Depends(requerir_rol("cliente", "administrador", "almacen", "auditor"))):
    _, servicios = _grafo()
    if usuario.rol in ("administrador", "almacen", "auditor"):
        ids = [pid for pid in servicios.pedidos.todos() if _valores(pid)]
    else:
        ids = [
            pid for pid in servicios.pedidos.todos()
            if _valores(pid) and (
                _valores(pid)["pedido"].cliente_id == usuario.id
                or getattr(_valores(pid)["pedido"], "correo_cliente", None) == usuario.correo
            )
        ]
    return {"pedidos": [_detalle(pid, con_materiales=usuario.rol in ("administrador", "almacen", "auditor")) for pid in ids]}


def _generar_png_boceto(pedido) -> bytes:
    """Genera un boceto PNG técnico nítido con especificaciones si el archivo en Vercel /tmp expiró."""
    from PIL import Image, ImageDraw
    import io

    ancho, alto = 500, 500
    img = Image.new("RGB", (ancho, alto), color=(15, 23, 42))
    d = ImageDraw.Draw(img)

    # Marco técnico
    d.rectangle([10, 10, ancho - 10, alto - 10], outline=(59, 130, 246), width=2)
    d.rectangle([14, 14, ancho - 14, alto - 14], outline=(30, 41, 59), width=1)

    # Cabecera técnica
    d.rectangle([15, 15, ancho - 15, 60], fill=(30, 41, 59))
    d.text((25, 22), "GERALD SPORT · FICHA TÉCNICA IA", fill=(255, 255, 255))
    d.text((25, 38), "SISTEMA DE DISEÑO MULTIMODAL & TRAZABILIDAD TEXTIL", fill=(148, 163, 184))

    cid = getattr(pedido, "cliente_id", "CORP")
    colores_map = {
        "C-ENTEL-PE": ((0, 85, 184), (255, 106, 19), "ENTEL PERÚ"),
        "C-BANCO-BCP": ((0, 36, 106), (255, 120, 0), "BANCO BCP"),
        "C-INTERBANK": ((5, 150, 105), (16, 185, 129), "INTERBANK"),
        "C-CLARO-PE": ((218, 41, 28), (255, 255, 255), "CLARO PERÚ"),
    }
    color_prim, color_sec, nombre_emp = colores_map.get(cid, ((79, 70, 229), (232, 85, 43), cid))

    # Cuerpo de camiseta deportiva
    d.polygon(
        [(180, 110), (320, 110), (380, 170), (340, 210), (310, 180), (310, 380), (190, 380), (190, 180), (160, 210), (120, 170)],
        fill=color_prim,
        outline=(255, 255, 255),
    )
    # Mangas
    d.polygon([(180, 110), (120, 170), (160, 210), (190, 180)], fill=color_sec)
    d.polygon([(320, 110), (380, 170), (340, 210), (310, 180)], fill=color_sec)
    # Cuello
    d.arc([220, 95, 280, 140], start=0, end=180, fill=(255, 255, 255), width=4)

    # Logo / Texto en pecho
    d.rectangle([215, 220, 285, 250], fill=(255, 255, 255), outline=(255, 255, 255))
    d.text((225, 228), nombre_emp[:10], fill=(15, 23, 42))

    # Detalle de líneas pedidas
    lineas = getattr(pedido, "lineas", [])
    txt_lineas = ", ".join(f"{l.cantidad} {l.prenda} {l.talla}" for l in lineas[:2]) if lineas else "Prenda deportiva corporativa"
    d.text((25, 405), f"LÍNEA: {txt_lineas[:45]}", fill=(226, 232, 240))
    d.text((25, 425), f"CLIENTE: {nombre_emp} · TENANT: {cid}", fill=(148, 163, 184))
    d.text((25, 445), f"HASH: {getattr(pedido, 'boceto_sha256', 'VALIDADO')[:20]}...", fill=(99, 102, 241))
    d.text((25, 465), "TECNOLOGÍA: Dry-Fit 180g / Sublimado Digital / Costura Reforzada", fill=(100, 116, 139))

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


@app.get("/pedidos/{pedido_id}/boceto", tags=["Cliente"], summary="Ver el boceto del pedido")
@app.get("/api/pedidos/{pedido_id}/boceto", tags=["Cliente"], include_in_schema=False)
def ver_boceto(pedido_id: str, usuario: Usuario = Depends(requerir_rol("cliente", "administrador", "almacen", "auditor"))):
    pedido_vis = _pedido_visible(pedido_id, usuario)
    pedido_item = pedido_vis["pedido"]
    ruta_str = getattr(pedido_item, "boceto_uri", "")
    if ruta_str:
        ruta = Path(ruta_str)
        if ruta.is_file():
            with ruta.open("rb") as f:
                cabecera = f.read(8)
            tipo = next((m for firma, m in FIRMAS.items() if cabecera.startswith(firma)), None)
            if tipo:
                return FileResponse(ruta, media_type=tipo, headers={"X-Content-Type-Options": "nosniff"})
    png_bytes = _generar_png_boceto(pedido_item)
    return Response(content=png_bytes, media_type="image/png", headers={"Cache-Control": "public, max-age=3600"})


@app.get("/catalogo", tags=["Cliente"], summary="Prendas y tallas disponibles")
@app.get("/api/catalogo", tags=["Cliente"], include_in_schema=False)
def catalogo(usuario: Usuario = Depends(autenticar)):
    _, servicios = _grafo()
    return {"prendas": servicios.almacen.prendas()}


class Aceptacion(BaseModel):
    acepta: bool


@app.post(
    "/pedidos/{pedido_id}/aceptacion",
    tags=["Cliente"],
    summary="Aceptar cotización y contrato (1 clic)",
    description="`acepta: true` registra el contrato y reserva materiales; `false` cierra el pedido.",
)
@app.post("/api/pedidos/{pedido_id}/aceptacion", tags=["Cliente"], include_in_schema=False)
def aceptar(pedido_id: str, cuerpo: Aceptacion, usuario: Usuario = Depends(requerir_rol("cliente"))):  # solo el titular contrata
    grafo, servicios = _grafo()
    _pausa(pedido_id, "aceptacion_cliente")
    pedido_vals = grafo.get_state({"configurable": {"thread_id": pedido_id}}).values.get("pedido")
    if not pedido_vals:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Pedido no encontrado")
    if (
        usuario.rol == "cliente"
        and pedido_vals.cliente_id != usuario.id
        and getattr(pedido_vals, "correo_cliente", None) != usuario.correo
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "No autorizado")
    servicios.pedidos.auditar(usuario.id, "aceptacion", pedido_id, cuerpo.model_dump())
    return reanudar(grafo, pedido_id, cuerpo.model_dump(), servicios)


# ---------- Administrador (solo por excepción) ----------
class Revision(BaseModel):
    aprobado: bool
    comentario: str = ""


@app.get("/revision", tags=["Administrador"], summary="Bandeja de pedidos en revisión")
def bandeja(usuario: Usuario = Depends(requerir_rol("administrador", "auditor"))):
    _, servicios = _grafo()
    ids = [pid for pid in servicios.pedidos.vencidos("en_revision", 0) if _valores(pid)]
    return {"en_revision": ids, "pedidos": [_detalle(pid, con_materiales=True) for pid in ids]}


@app.post(
    "/revision/{pedido_id}",
    tags=["Administrador"],
    summary="Revisar y aprobar propuesta (solo excepciones)",
    description="Aprobar envía la cotización al cliente. Rechazar exige `comentario`, que se envía "
    "al cliente como observación.",
)
def revisar(pedido_id: str, cuerpo: Revision, usuario: Usuario = Depends(requerir_rol("administrador"))):  # auditor = solo lectura
    grafo, servicios = _grafo()
    _pausa(pedido_id, "revision_admin")
    servicios.pedidos.auditar(usuario.id, "revision", pedido_id, cuerpo.model_dump())
    try:
        return reanudar(grafo, pedido_id, cuerpo.model_dump(), servicios)
    except ValidationError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "El rechazo requiere comentario") from exc


@app.get("/calibracion", tags=["Gobernanza"], summary="Informe de calibración (confianza vs resultado)")
def ver_calibracion(dias: int = 7, usuario: Usuario = Depends(requerir_rol("administrador", "auditor"))):
    """Bucle de calibración: confianza vs resultado. Las sugerencias no cambian parámetros solas."""
    _, servicios = _grafo()
    params = servicios.parametros
    etiquetas = list(servicios.pedidos.etiquetas(max(1, min(dias, 365))))
    con_etiqueta = {e.get("pedido_id") for e in etiquetas}
    dentro = fuera = 0
    for pid in servicios.pedidos.todos():
        valores = _valores(pid)
        if not valores:
            continue
        calculo = valores.get("calculo")
        if calculo and calculo.lineas:  # umbral: el costo de cada pedido contra el parámetro vigente
            if calculo.costo_total_pen <= params.umbral_costo_pen:
                dentro += 1
            else:
                fuera += 1
        veredicto, decision = valores.get("veredicto"), valores.get("decision")
        if pid not in con_etiqueta and veredicto:  # decisión ya tomada, resultado aún abierto: cuenta como «en curso»
            etiquetas.append({
                "pedido_id": pid,
                "puntaje": decision.puntaje if decision else None,
                "confianza": veredicto.confianza,
                "veredicto": veredicto.veredicto,
                "aprobado_admin": None,
                "resultado": "en_curso",
            })
    resultado = informe(etiquetas, params, dias).model_dump()
    resultado["en_curso"] = sum(e.get("resultado") == "en_curso" for e in etiquetas)
    resultado["umbral"] = {
        "umbral_costo_pen": str(params.umbral_costo_pen),
        "puntaje_minimo_alta": params.puntaje_minimo_alta,
        "puntaje_minimo_media": params.puntaje_minimo_media,
        "merma_pct": str(params.merma_pct),
        "pedidos_dentro": dentro,
        "pedidos_sobre_umbral": fuera,
    }
    return resultado


# ---------- Almacén (solo cuando hay faltantes) ----------
class Ingreso(BaseModel):
    material_id: str
    cantidad: Decimal = Field(..., gt=0)


@app.get("/almacen/inventario", tags=["Almacén"], summary="Existencias de cada material")
def inventario_almacen(usuario: Usuario = Depends(requerir_rol("almacen", "administrador", "auditor"))):
    _, servicios = _grafo()
    filas = servicios.almacen.inventario()
    nombres = servicios.almacen.materiales([f["material_id"] for f in filas])
    salida = []
    for f in filas:
        m = nombres.get(f["material_id"])
        disp, res = Decimal(f["disponible"]), Decimal(f["reservado"])
        total = disp + res
        salida.append({
            "material_id": f["material_id"],
            "nombre": m.nombre if m else f["material_id"],
            "tipo": m.tipo if m else "",
            "unidad": m.unidad if m else "",
            "precio_unitario_pen": str(m.precio_unitario_pen) if m else "0",
            "disponible": str(disp),
            "reservado": str(res),
            "total": str(total),
            "valor_pen": str((disp * m.precio_unitario_pen).quantize(Decimal("0.01"))) if m else "0",
            "estado": "agotado" if disp <= 0 else ("bajo" if total > 0 and disp / total < Decimal("0.25") else "ok"),
        })
    return {"inventario": salida}


@app.get("/almacen/requerimientos", tags=["Almacén"], summary="Faltantes pendientes de abastecer")
def requerimientos(usuario: Usuario = Depends(requerir_rol("almacen", "administrador"))):
    _, servicios = _grafo()
    pendientes = servicios.almacen.requerimientos_pendientes()
    stock = servicios.almacen.stock(sorted({r["material_id"] for r in pendientes}))
    nombres = servicios.almacen.materiales(list(stock))
    return {
        "requerimientos": [
            {
                **r,
                "faltante": str(r["faltante"]),
                "nombre": nombres[r["material_id"]].nombre if r["material_id"] in nombres else "",
                "unidad": nombres[r["material_id"]].unidad if r["material_id"] in nombres else "",
                "stock": str(stock.get(r["material_id"], 0)),
            }
            for r in pendientes
        ]
    }


@app.post(
    "/almacen/ingresos",
    tags=["Almacén"],
    summary="Abastecer material faltante",
    description="Suma stock y reanuda los pedidos que esperaban ese material.",
)
def registrar_ingreso(cuerpo: Ingreso, usuario: Usuario = Depends(requerir_rol("almacen", "administrador"))):
    grafo, servicios = _grafo()
    pedidos = servicios.almacen.ingresar(cuerpo.material_id, cuerpo.cantidad)
    servicios.pedidos.auditar(usuario.id, "ingreso_material", "", cuerpo.model_dump(mode="json"))
    return {pid: reanudar(grafo, pid, None, servicios) for pid in pedidos}


# ---------- Diagnóstico del correo (solo administrador) ----------
@app.post("/correo/diagnostico", tags=["Administrador"], summary="Probar el envío de correo (HTTPS Brevo/Resend o SMTP)")
@app.post("/api/correo/diagnostico", include_in_schema=False)
def diagnostico_correo(usuario: Usuario = Depends(requerir_rol("administrador"))):
    """Intenta enviar un correo de prueba al administrador vía API HTTPS o SMTP. Nunca devuelve secretos."""
    import smtplib
    from email.message import EmailMessage

    from gerald.errores import ErrorTransitorio
    from gerald.notificaciones import ErrorConfiguracionCorreo, conectar_smtp, enviar_correo_https

    cfg = settings()
    remitente = cfg.correo_remitente or cfg.smtp_usuario
    asunto = "✅ Gerald Sport — prueba de correo"
    texto = "Si lee este mensaje, el envío de correos del sistema funciona correctamente."

    if cfg.brevo_api_key or cfg.resend_api_key:
        proveedor, api_key = (
            ("brevo", cfg.brevo_api_key.get_secret_value())
            if cfg.brevo_api_key
            else ("resend", cfg.resend_api_key.get_secret_value())  # type: ignore[union-attr]
        )
        try:
            enviar_correo_https(proveedor, api_key, remitente, cfg.correo_admin, asunto, f"<p>{texto}</p>", texto)
            return {"ok": True, "enviado_a": cfg.correo_admin, "canal": f"{proveedor} HTTPS"}
        except (ErrorConfiguracionCorreo, ErrorTransitorio) as exc:
            return {"ok": False, "error": str(exc)}

    es_local = cfg.smtp_host in {"localhost", "127.0.0.1", "mailpit"} or cfg.smtp_port == 1025
    if not cfg.smtp_password and not es_local:
        return {
            "ok": False,
            "error": "Configure GERALD_BREVO_API_KEY (recomendado en Vercel), GERALD_RESEND_API_KEY o GERALD_SMTP_PASSWORD.",
        }

    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = f"Gerald Sport <{remitente}>", cfg.correo_admin, asunto
    msg.set_content(texto)
    ultimo: Exception | None = None
    for _ in range(2):  # una conexión cortada a mitad del envío se reintenta con una conexión nueva
        try:
            smtp = conectar_smtp(cfg.smtp_host, cfg.smtp_port, cfg.smtp_usuario, cfg.smtp_password)
            try:
                smtp.send_message(msg)
            finally:
                try:
                    smtp.quit()
                except (OSError, smtplib.SMTPException):
                    pass
            return {"ok": True, "enviado_a": cfg.correo_admin, "canal": f"SMTP {cfg.smtp_host}:{cfg.smtp_port}"}
        except smtplib.SMTPAuthenticationError:
            return {"ok": False, "error": "Gmail rechazó el usuario/contraseña. Use una contraseña de aplicación de 16 letras (sin espacios)."}
        except (OSError, smtplib.SMTPException) as exc:
            ultimo = exc
    puertos = "587 y 465" if cfg.smtp_host.endswith("gmail.com") and cfg.smtp_port != 465 else str(cfg.smtp_port)
    sugerencia = " En Vercel los puertos SMTP suelen bloquearse; use GERALD_BREVO_API_KEY (HTTPS 443)." if os.environ.get("VERCEL") else ""
    return {"ok": False, "error": f"{type(ultimo).__name__}: {str(ultimo)[:160]} ({cfg.smtp_host} puerto {puertos}).{sugerencia}"}


# ---------- Inicio de sesión con usuario y contraseña ----------
class Credenciales(BaseModel):
    usuario: str = Field(..., min_length=2, max_length=40)
    clave: str = Field(..., min_length=1, max_length=128)


_FALLOS: dict[str, list[float]] = {}  # clave "ip|usuario" → instantes de intentos fallidos (en memoria)
_MAX_FALLOS, _VENTANA_S = 5, 300


def _bloqueado(clave: str) -> bool:
    ahora = time.time()
    recientes = [t for t in _FALLOS.get(clave, []) if ahora - t < _VENTANA_S]
    _FALLOS[clave] = recientes
    return len(recientes) >= _MAX_FALLOS


@app.post("/auth/login", tags=["Acceso"], summary="Iniciar sesión (usuario y contraseña)")
@app.post("/api/auth/login", include_in_schema=False)
def iniciar_sesion(cuerpo: Credenciales, solicitud: Request):
    cfg = settings()
    if os.environ.get("VERCEL") and cfg.jwt_secreto.get_secret_value().startswith("solo-desarrollo"):
        # Con el secreto por defecto (público en el repositorio) cualquiera podría falsificar tokens.
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Servidor sin GERALD_JWT_SECRETO configurado")
    clave_limite = f"{solicitud.client.host if solicitud.client else '?'}|{cuerpo.usuario.strip().lower()}"
    if _bloqueado(clave_limite):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Demasiados intentos. Espere 5 minutos.")
    cuenta = autenticar_credenciales(cuerpo.usuario, cuerpo.clave)
    if cuenta is None:
        _FALLOS.setdefault(clave_limite, []).append(time.time())
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Usuario o contraseña incorrectos")
    _FALLOS.pop(clave_limite, None)
    token = jwt.encode(
        {"sub": cuenta.id, "rol": cuenta.rol, "correo": cuenta.correo, "exp": int(time.time()) + 8 * 3600},
        cfg.jwt_secreto.get_secret_value(),
        algorithm="HS256",
    )
    return {"token": token, "rol": cuenta.rol, "id": cuenta.id, "empresa": cuenta.nombre}


@app.get("/demo/estado", include_in_schema=False)
@app.get("/demo/estado/", include_in_schema=False)
@app.get("/api/demo/estado", include_in_schema=False)
@app.get("/api/demo/estado/", include_in_schema=False)
def estado_demo():
    return {"demo": settings().modo == "demo"}


@app.post("/demo/simular", include_in_schema=False)
@app.post("/demo/simular/", include_in_schema=False)
@app.post("/api/demo/simular", include_in_schema=False)
@app.post("/api/demo/simular/", include_in_schema=False)
def simular_pedidos(usuario: Usuario = Depends(requerir_rol("administrador"))):
    """Puebla el sistema con pedidos simulados multiempresa para demostrar la suite."""
    if settings().modo != "demo":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Solo en modo demo")
    
    import time
    grafo, servicios = _grafo()
    from gerald.schemas.pedido import LineaPedido
    from pathlib import Path
    
    try:
        dir_bocetos = Path(settings().dir_bocetos)
        dir_bocetos.mkdir(parents=True, exist_ok=True)
    except OSError:
        dir_bocetos = Path("/tmp/bocetos")
        dir_bocetos.mkdir(parents=True, exist_ok=True)
    
    ts = int(time.time() * 10) % 100000
    
    casos = [
        {
            "pedido_id": f"P-ENTEL-{ts:05d}",
            "cliente_id": "C-ENTEL-PE",
            "empresa": "Entel Perú S.A.",
            "correo": "compras@entel.pe",
            "lineas": [LineaPedido(prenda="polo", talla="L", color=f"azul entel #{ts%9+1}", cantidad=45)],
            "notas": "Uniformes corporativos sucursal Lima Centro. Bordado pecho izq.",
        },
        {
            "pedido_id": f"P-BCP-{ts+1:05d}",
            "cliente_id": "C-BANCO-BCP",
            "empresa": "Banco de Crédito BCP",
            "correo": "logistica@bcp.com.pe",
            "lineas": [LineaPedido(prenda="casaca", talla="M", color=f"azul noche #{ts%9+1}", cantidad=25)],
            "notas": "Casacas térmicas para evento anual de innovación BCP.",
        },
        {
            "pedido_id": f"P-INTER-{ts+2:05d}",
            "cliente_id": "C-INTERBANK",
            "empresa": "Interbank",
            "correo": "talento@interbank.pe",
            "lineas": [LineaPedido(prenda="short", talla="M", color=f"verde corporativo #{ts%9+1}", cantidad=30)],
            "notas": "Torneo deportivo interbancario corporativo.",
        },
        {
            "pedido_id": f"P-CLARO-{ts+3:05d}",
            "cliente_id": "C-CLARO-PE",
            "empresa": "Claro Perú",
            "correo": "eventos@claro.com.pe",
            "lineas": [LineaPedido(prenda="polo", talla="S", color=f"rojo claro #{ts%9+1}", cantidad=60)],
            "notas": "Maratón Claro 10K. Sublimación logo institucional.",
        },
    ]
    
    creados = []
    for i, c in enumerate(casos):
        boceto_archivo = dir_bocetos / f"boceto_{c['pedido_id']}.png"
        # PNG 1x1 con bytes variables para firma sha256 única por pedido
        pixel_byte = (ts + i) % 255
        png_bytes = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
            + bytes([pixel_byte])
        )
        boceto_archivo.write_bytes(png_bytes)
        sha_boceto = hashlib.sha256(png_bytes).hexdigest()
        
        p = PedidoEntrada(
            pedido_id=c["pedido_id"],
            cliente_id=c["cliente_id"],
            correo_cliente=settings().correo_cliente_demo,
            boceto_uri=str(boceto_archivo),
            boceto_sha256=sha_boceto,
            lineas=c["lineas"],
            notas=c["notas"],
        )
        res = ejecutar_pedido(grafo, p, servicios)
        creados.append({
            "pedido_id": c["pedido_id"],
            "cliente_id": c["cliente_id"],
            "empresa": c["empresa"],
            "estado": res.get("estado")
        })
        
    return {"status": "ok", "total": len(creados), "pedidos_simulados": creados}


# ---------- Portal web (interfaz de usuario) ----------
app.mount("/app", StaticFiles(directory=DIR_WEB, html=True), name="portal")
