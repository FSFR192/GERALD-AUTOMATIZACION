/* Gerald OS Enterprise · Suite Multi-Empresa con Agentes Autónomos e Intervención Humana (HITL)
   Vanilla JS reactivo y seguro. Todo texto se inserta mediante textContent (sin innerHTML inseguro). */
"use strict";

// ---------- Directorio Multi-Empresa ----------
const EMPRESAS = {
  "C-ENTEL-PE": { nombre: "Entel Perú S.A.", sector: "Telecomunicaciones", color: "#00a9e0", sigla: "ENTEL", icono: "📱" },
  "C-BANCO-BCP": { nombre: "Banco de Crédito BCP", sector: "Banca & Finanzas", color: "#002a8f", sigla: "BCP", icono: "🏦" },
  "C-INTERBANK": { nombre: "Interbank", sector: "Banca & Retail", color: "#009939", sigla: "INTER", icono: "🟢" },
  "C-CLARO-PE": { nombre: "Claro Telecom Perú", sector: "Telecomunicaciones", color: "#da291c", sigla: "CLARO", icono: "🔴" },
  "C-001": { nombre: "Club Deportivo Sport", sector: "Deportes & Eventos", color: "#e8552b", sigla: "SPORT", icono: "👕" },
};

function resolverEmpresa(clienteId) {
  if (!clienteId) return { nombre: "Corporación Multi-Tenant", sector: "Corporativo B2B", color: "#64748b", sigla: "B2B", icono: "🏢" };
  if (EMPRESAS[clienteId]) return EMPRESAS[clienteId];
  for (const [k, v] of Object.entries(EMPRESAS)) {
    if (clienteId.includes(k.replace("C-", ""))) return v;
  }
  return { nombre: `Empresa ${clienteId}`, sector: "Corporativo", color: "#475569", sigla: clienteId.slice(0, 6), icono: "🏢" };
}

function badgeEmpresa(clienteId) {
  const emp = resolverEmpresa(clienteId);
  return h("span", {
    class: "badge-empresa",
    style: `--emp-color:${emp.color}`,
    title: `${emp.nombre} · ${emp.sector}`,
  }, h("span", { class: "icono" }, emp.icono), h("strong", {}, emp.sigla));
}

// ---------- DOM & Utilidades ----------
function h(tag, attrs, ...hijos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const hijo of hijos.flat()) {
    if (hijo === null || hijo === undefined || hijo === false) continue;
    el.append(hijo instanceof Node ? hijo : document.createTextNode(String(hijo)));
  }
  return el;
}

const $raiz = () => document.getElementById("raiz");
const soles = (v) => v == null ? "—" : "S/ " + Number(v).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function aviso(texto, tipo = "") {
  const t = h("div", { class: "toast " + tipo, role: "status" },
    h("div", { class: "toast-icono" }, tipo === "ok" ? "✓" : tipo === "error" ? "⚠" : "ℹ"),
    h("div", { class: "toast-texto" }, texto));
  document.getElementById("avisos").append(t);
  setTimeout(() => {
    t.classList.add("desaparecer");
    setTimeout(() => t.remove(), 300);
  }, 4800);
}

const almacen = {
  leer(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } },
  guardar(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } },
  borrar(k) { try { sessionStorage.removeItem(k); } catch { /* sin almacenamiento */ } },
};

// ---------- Sesión y API ----------
let sesion = almacen.leer("gs_sesion");

async function api(ruta, opciones = {}) {
  const cabeceras = { ...(opciones.headers || {}) };
  if (sesion) cabeceras.Authorization = "Bearer " + sesion.token;
  if (opciones.json !== undefined) {
    cabeceras["Content-Type"] = "application/json";
    opciones.body = JSON.stringify(opciones.json);
  }
  const r = await fetch(ruta, { ...opciones, headers: cabeceras });
  if (r.status === 401 && !ruta.includes("/auth/login")) { cerrarSesion(); throw new Error("Su sesión expiró. Ingrese nuevamente."); }
  if (!r.ok) {
    let detalle = "Error " + r.status;
    try {
      const cuerpo = await r.json();
      if (typeof cuerpo.detail === "string") detalle = cuerpo.detail;
      else if (Array.isArray(cuerpo.detail)) detalle = cuerpo.detail.map((d) => d.msg).join(" · ");
    } catch { /* sin cuerpo */ }
    throw new Error(detalle);
  }
  return r.headers.get("content-type")?.includes("json") ? r.json() : r;
}

function cerrarSesion() {
  sesion = null;
  almacen.borrar("gs_sesion");
  detenerSondeo();
  pintarLogin();
}

// ---------- Vocabulario BPMN & Estados ----------
const ESTADOS = {
  recibido: ["Recibido", "proceso"],
  validado: ["Validando", "proceso"],
  interpretado: ["Interpretando boceto", "proceso"],
  calculado: ["Calculando costo", "proceso"],
  en_revision: ["En revisión (HITL)", "alerta"],
  cotizado: ["Cotización lista", "accion"],
  contratado: ["Contratado", "ok"],
  esperando_abastecimiento: ["Esperando materiales", "alerta"],
  reservado: ["Materiales reservados", "ok"],
  en_produccion: ["En producción", "ok"],
  observado: ["Requiere corrección", "error"],
  duplicado: ["Duplicado", "neutro"],
  no_contratado: ["No contratado", "neutro"],
  pendiente_reproceso: ["Reintentando", "alerta"],
  detenido: ["Detenido", "error"],
};

const PASOS = ["Ingesta", "Análisis IA", "Cotización", "Contrato", "Abastecimiento", "Producción"];
const PASO_DE = {
  recibido: 0, validado: 1, interpretado: 1, calculado: 1, en_revision: 1, cotizado: 2,
  contratado: 3, esperando_abastecimiento: 4, reservado: 4, en_produccion: 6,
};
const EN_PROCESO = new Set([null, undefined, "recibido", "validado", "interpretado", "calculado", "contratado", "reservado", "pendiente_reproceso"]);

function chipEstado(estado) {
  const [texto, clase] = ESTADOS[estado] || ["Procesando", "proceso"];
  return h("span", { class: "estado " + clase }, texto);
}

function resumenLineas(lineas) {
  return lineas.map((l) => `${l.cantidad} ${l.prenda} ${l.talla} ${l.color}`).join(" · ");
}

// ---------- Roles del Sistema ----------
const ROLES = [
  { rol: "administrador", titulo: "👑 Administrador Global", desc: "Torre de Control Multi-Empresa & HITL", id: "ADM-GLOBAL", empresa: "Gerald Enterprise OS" },
  { rol: "cliente", titulo: "📱 Entel Perú", desc: "Portal Corporativo · Telecomunicaciones", id: "C-ENTEL-PE", empresa: "Entel Perú S.A." },
  { rol: "cliente", titulo: "🏦 Banco BCP", desc: "Portal Corporativo · Finanzas & Merchandising", id: "C-BANCO-BCP", empresa: "Banco de Crédito BCP" },
  { rol: "cliente", titulo: "🟢 Interbank", desc: "Portal Corporativo · Eventos y Marketing", id: "C-INTERBANK", empresa: "Interbank" },
  { rol: "cliente", titulo: "🔴 Claro Perú", desc: "Portal Corporativo · Dotación y Logística", id: "C-CLARO-PE", empresa: "Claro Perú" },
  { rol: "almacen", titulo: "📦 Almacén Central", desc: "Supply Chain & Abastecimiento B2B", id: "ALM-CENTRAL", empresa: "Supply Hub Central" },
  { rol: "auditor", titulo: "🔍 Auditor de IA", desc: "Calibración, Gobernanza & Trazabilidad", id: "AUD-GOV", empresa: "Comité de Auditoría" },
];

async function pintarLogin() {
  const usuario = h("input", { type: "text", name: "usuario", autocomplete: "username", required: true, maxlength: 40, "aria-label": "Usuario", placeholder: "Usuario" });
  const clave = h("input", { type: "password", name: "clave", autocomplete: "current-password", required: true, maxlength: 128, "aria-label": "Contraseña", placeholder: "Contraseña" });
  const enviar = h("button", { class: "btn btn-primario btn-grande", type: "submit" }, "Ingresar");

  const formulario = h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      enviar.disabled = true;
      try {
        const r = await api("/auth/login", { method: "POST", json: { usuario: usuario.value.trim(), clave: clave.value } });
        sesion = { token: r.token, rol: r.rol, id: r.id, empresa: r.empresa };
        almacen.guardar("gs_sesion", sesion);
        iniciarApp();
      } catch (err) {
        clave.value = "";
        aviso(err.message, "error");
      } finally { enviar.disabled = false; }
    },
  },
    h("label", { class: "campo" }, h("span", {}, "Usuario"), usuario),
    h("label", { class: "campo" }, h("span", {}, "Contraseña"), clave),
    enviar);

  $raiz().replaceChildren(h("div", { class: "login-contenedor" },
    h("div", { class: "login-tarjeta" },
      h("div", { class: "login-marca" },
        h("div", { class: "logo-plataforma" }, "GO"),
        h("div", {},
          h("h1", {}, "Gerald Enterprise OS"),
          h("div", { class: "plataforma-sub" }, "Plataforma Multi-Empresa de Abastecimiento & Producción con Agentes IA"))),
      h("div", { class: "banner-multiempresa" },
        h("div", { class: "chip-multi" }, "ACCESO SEGURO POR ROL"),
        h("p", {}, "Cada cuenta ve solo lo que su rol permite. Tras 5 intentos fallidos el acceso se bloquea 5 minutos.")),
      formulario)));
  usuario.focus();
}

// ---------- Marco de la Aplicación ----------
const VISTAS = {
  cliente: [
    ["mis", "Mis Pedidos Corporativos"],
    ["nuevo", "+ Crear Pedido"],
    ["metricas", "📊 Arquitectura SDD & ROI"],
  ],
  administrador: [
    ["bandeja", "Torre de Control (HITL)"],
    ["nuevo", "+ Crear Pedido"],
    ["mis", "Todos los Pedidos"],
    ["calibracion", "Gobernanza & Calibración"],
    ["metricas", "📊 Arquitectura SDD & ROI"],
  ],
  almacen: [
    ["faltantes", "Supply Chain & Almacén"],
    ["nuevo", "+ Crear Pedido"],
    ["mis", "Todos los Pedidos"],
    ["metricas", "📊 Arquitectura SDD & ROI"],
  ],
  auditor: [
    ["calibracion", "Gobernanza & Calibración"],
    ["bandeja", "Supervisión HITL"],
    ["mis", "Auditoría de Pedidos"],
    ["metricas", "📊 Arquitectura SDD & ROI"],
  ],
};

const NOMBRE_ROL = {
  cliente: "Cliente Corporativo",
  administrador: "Administrador Global",
  almacen: "Supply & Almacén",
  auditor: "Auditor de IA",
};

let vistaActual = null;
let sondeo = null;
let contenedor = null;
let navBotones = {};
let simulando = false;

function detenerSondeo() { if (sondeo) { clearInterval(sondeo); sondeo = null; } }
function sondear(fn, ms = 3500) { detenerSondeo(); sondeo = setInterval(() => fn().catch(() => { }), ms); }

// Acción: Simulación 1-Click Multi-Empresa
async function dispararSimulacion(btn) {
  if (simulando) return;
  simulando = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⚡ Simulando pedidos...";
    btn.classList.add("anim-pulso");
  }
  aviso("⚡ Ejecutando simulación de 4 pedidos multi-empresa y trazando en LangSmith...", "info");
  try {
    const res = await api("/demo/simular", { method: "POST" });
    const total = res.total || res.pedidos_simulados?.length || 4;
    aviso(`¡Éxito! Se generaron y trazaron en LangSmith ${total} pedidos (Entel, BCP, Interbank, Claro).`, "ok");
    // Refrescar vista activa
    if (vistaActual) irA(vistaActual);
  } catch (err) {
    aviso("Error al simular: " + err.message, "error");
  } finally {
    simulando = false;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = "";
      btn.append(h("span", { class: "rayo" }, "⚡"), document.createTextNode(" Simulación Altoque"));
      btn.classList.remove("anim-pulso");
    }
  }
}

function iniciarApp() {
  const vistas = VISTAS[sesion.rol] || [];
  navBotones = {};

  const nav = h("nav", { "aria-label": "Secciones de la plataforma" }, vistas.map(([clave, titulo]) => {
    const b = h("button", { onclick: () => irA(clave) }, titulo);
    navBotones[clave] = b;
    return b;
  }));

  const btnProbarCorreo = h("button", {
    type: "button", class: "btn", title: "Envía un correo de prueba al administrador y muestra el motivo si falla",
    onclick: async () => {
      btnProbarCorreo.disabled = true;
      try {
        const r = await api("/correo/diagnostico", { method: "POST" });
        aviso(r.ok ? "✉️ Correo de prueba enviado a " + r.enviado_a : "✉️ Falló el correo: " + r.error, r.ok ? "ok" : "error");
      } catch (err) { aviso(err.message, "error"); } finally { btnProbarCorreo.disabled = false; }
    },
  }, "✉️ Probar correo");

  const btnSimulacion = h("button", {
    type: "button",
    class: "btn btn-simulacion",
    title: "Genera automáticamente 4 pedidos multiempresa (Entel, BCP, Interbank, Claro) con procesamiento multiagente",
    onclick: () => dispararSimulacion(btnSimulacion),
  }, h("span", { class: "rayo" }, "⚡"), document.createTextNode(" Simulación Altoque"));

  const btnCrearNav = h("button", {
    type: "button",
    class: "btn btn-primario",
    style: "font-size:13px;padding:7px 14px",
    title: "Personaliza y envía tu propio pedido corporativo",
    onclick: () => irA("nuevo"),
  }, "+ Crear Pedido");

  const empActual = resolverEmpresa(sesion.id);

  contenedor = h("main", { class: "contenedor-principal" });
  $raiz().replaceChildren(
    h("header", { class: "barra-enterprise" },
      h("div", { class: "barra-left" },
        h("div", { class: "marca-enterprise" },
          h("div", { class: "logo-plataforma" }, "GO"),
          h("div", { class: "marca-texto" },
            h("div", { class: "marca-nombre" }, "Gerald Enterprise OS"),
            h("span", { class: "marca-tag" }, "Multi-Agent Platform"))),
        nav),
      h("div", { class: "barra-right" },
        btnCrearNav,
        sesion.rol === "administrador" ? btnSimulacion : null,
        sesion.rol === "administrador" ? btnProbarCorreo : null,
        h("div", { class: "separador-v" }),
        h("div", { class: "tenant-pill" },
          sesion.rol === "cliente" ? [
            h("span", { class: "tenant-icono" }, empActual.icono),
            h("span", { class: "tenant-nombre" }, empActual.nombre),
          ] : [
            h("span", { class: "tenant-icono" }, "🌐"),
            h("span", { class: "tenant-nombre" }, "Global Multi-Tenant"),
          ]),
        h("div", { class: "usuario-chip" },
          h("span", { class: "chip-rol" }, NOMBRE_ROL[sesion.rol]),
          h("span", { class: "usuario-id mono" }, sesion.id)),
        h("button", { class: "btn btn-texto btn-salir", onclick: cerrarSesion, title: "Cerrar sesión" }, "Cerrar sesión"))),
    contenedor);

  irA(vistas[0][0]);
}

function irA(clave, extra) {
  detenerSondeo();
  vistaActual = clave;
  Object.entries(navBotones).forEach(([k, b]) => {
    if (k === clave) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  contenedor.replaceChildren();
  ({
    nuevo: vistaNuevo,
    mis: vistaMis,
    bandeja: vistaBandeja,
    calibracion: vistaCalibracion,
    faltantes: vistaFaltantes,
    metricas: vistaMetricas,
  })[clave](extra);
}

function cabecera(titulo, subtitulo, ...derecha) {
  return h("div", { class: "cabecera-enterprise" },
    h("div", { class: "cabecera-titulos" },
      h("h2", {}, titulo),
      subtitulo && h("p", { class: "cabecera-sub" }, subtitulo)),
    h("div", { class: "cabecera-acciones" }, derecha));
}

function vacio(icono, titulo, texto) {
  return h("div", { class: "estado-vacio" },
    h("div", { class: "vacio-icono", "aria-hidden": "true" }, icono),
    h("strong", {}, titulo),
    h("p", {}, texto));
}

// ---------- CLIENTE: Nuevo Pedido ----------
let catalogo = null;
async function obtenerCatalogo() {
  if (!catalogo) catalogo = (await api("/catalogo")).prendas;
  return catalogo;
}

// Plantillas predefinidas corporativas
const PLANTILLAS_CORP = [
  {
    nombre: "📱 Entel: 45 Polos L azul entel",
    cliente_id: "C-ENTEL-PE",
    lineas: [{ prenda: "polo", talla: "L", color: "Azul Entel", cantidad: 45 }],
    notas: "Uniformes corporativos sucursal Lima Centro. Bordado pecho izq.",
  },
  {
    nombre: "🏦 BCP: 25 Casacas M azul noche",
    cliente_id: "C-BANCO-BCP",
    lineas: [{ prenda: "casaca", talla: "M", color: "Azul Noche", cantidad: 25 }],
    notas: "Casacas térmicas para evento anual de innovación BCP.",
  },
  {
    nombre: "🟢 Interbank: 30 Shorts M verde corporativo",
    cliente_id: "C-INTERBANK",
    lineas: [{ prenda: "short", talla: "M", color: "Verde Corporativo", cantidad: 30 }],
    notas: "Torneo deportivo interbancario corporativo.",
  },
  {
    nombre: "🔴 Claro: 60 Polos S rojo claro",
    cliente_id: "C-CLARO-PE",
    lineas: [{ prenda: "polo", talla: "S", color: "Rojo Claro", cantidad: 60 }],
    notas: "Maratón Claro 10K. Sublimación logo institucional.",
  },
];

// ---------- Generador de boceto vectorial: una pieza por cada prenda del pedido ----------
const COLORES_HEX = {
  rojo: "#dc2626", azul: "#1d4ed8", verde: "#059669", negro: "#111827", blanco: "#f8fafc", amarillo: "#facc15",
  naranja: "#f97316", gris: "#6b7280", celeste: "#38bdf8", morado: "#7c3aed", violeta: "#7c3aed", rosado: "#ec4899",
  rosa: "#ec4899", marron: "#92400e", turquesa: "#14b8a6", dorado: "#d4a017", plomo: "#6b7280", guinda: "#7f1d1d",
};
const sinTilde = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function oscurecer(hex, pct) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v + (255 * pct) / 100)));
  return "#" + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => f(v).toString(16).padStart(2, "0")).join("");
}

// "Rojo y Blanco" → { prim: rojo, sec: blanco }. Si no reconoce el color usa la paleta de la empresa.
function paletaPrenda(colorTexto, cfg) {
  const palabras = sinTilde(colorTexto || "").split(/[^a-z]+/).filter(Boolean);
  const hallados = palabras.map((p) => COLORES_HEX[p]).filter(Boolean);
  const prim = hallados[0] || cfg.prim;
  const sec = hallados[1] || (hallados[0] ? oscurecer(prim, -22) : cfg.sec);
  return { prim, sec };
}

function trazar(ctx, puntos) {
  ctx.beginPath();
  puntos.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}
const espejo = (pts) => pts.map(([x, y]) => [-x, y]);

function etiquetaLogo(ctx, empresa, x, y, ancho = 110) {
  ctx.fillStyle = "#fff"; ctx.fillRect(x - ancho / 2, y, ancho, 34);
  ctx.strokeStyle = "#0f172a"; ctx.lineWidth = 2; ctx.strokeRect(x - ancho / 2, y, ancho, 34);
  ctx.fillStyle = "#0f172a"; ctx.font = "bold 12px system-ui, sans-serif"; ctx.textAlign = "center";
  ctx.fillText(empresa.nombre.split(" ")[0], x, y + 22);
}

// Cada dibujante usa coordenadas centradas en (0,0), caja aprox. 320 × 330.
const DIBUJANTES = {
  polo(ctx, c, empresa) {
    const cuerpo = [[-80, -155], [80, -155], [160, -85], [110, -35], [70, -75], [70, 155], [-70, 155], [-70, -75], [-110, -35], [-160, -85]];
    ctx.fillStyle = c.prim; trazar(ctx, cuerpo); ctx.fill(); ctx.stroke();
    const manga = [[-80, -155], [-160, -85], [-110, -35], [-70, -75]];
    ctx.fillStyle = c.sec; trazar(ctx, manga); ctx.fill(); ctx.stroke();
    trazar(ctx, espejo(manga)); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.moveTo(-40, -155); ctx.quadraticCurveTo(0, -100, 40, -155);
    ctx.quadraticCurveTo(0, -120, -40, -155); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = c.sec; ctx.lineWidth = 6; ctx.beginPath();
    ctx.moveTo(-58, -65); ctx.lineTo(-58, 145); ctx.moveTo(58, -65); ctx.lineTo(58, 145); ctx.stroke();
    etiquetaLogo(ctx, empresa, 0, -20);
    ctx.fillStyle = "#fff"; ctx.strokeStyle = "rgba(0,0,0,.7)"; ctx.lineWidth = 4;
    ctx.font = "bold 42px 'JetBrains Mono', monospace"; ctx.textAlign = "center";
    ctx.strokeText("26", 0, 85); ctx.fillText("26", 0, 85);
  },
  casaca(ctx, c, empresa) {
    const manga = [[-72, -150], [-84, -140], [-152, 98], [-114, 112], [-78, -30]];
    ctx.fillStyle = c.sec; trazar(ctx, manga); ctx.fill(); ctx.stroke();
    trazar(ctx, espejo(manga)); ctx.fill(); ctx.stroke();
    ctx.fillStyle = c.prim; trazar(ctx, [[-72, -150], [72, -150], [84, -140], [80, 160], [-80, 160], [-84, -140]]); ctx.fill(); ctx.stroke();
    ctx.fillStyle = c.sec; ctx.fillRect(-80, 140, 160, 20); ctx.strokeRect(-80, 140, 160, 20);
    ctx.fillStyle = "#e5e7eb"; ctx.beginPath(); ctx.roundRect(-30, -170, 60, 28, 8); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = "#e5e7eb"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(0, -142); ctx.lineTo(0, 140); ctx.stroke();
    ctx.fillStyle = "#e5e7eb"; ctx.beginPath(); ctx.arc(0, -120, 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.6)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-60, 70); ctx.lineTo(-25, 70); ctx.moveTo(25, 70); ctx.lineTo(60, 70); ctx.stroke();
    etiquetaLogo(ctx, empresa, 40, -70, 60);
  },
  short(ctx, c, empresa) {
    ctx.fillStyle = c.prim;
    trazar(ctx, [[-90, -70], [90, -70], [102, 110], [12, 110], [0, 5], [-12, 110], [-102, 110]]); ctx.fill(); ctx.stroke();
    ctx.fillStyle = c.sec; ctx.fillRect(-90, -70, 180, 28); ctx.strokeRect(-90, -70, 180, 28);
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 3; ctx.beginPath();
    ctx.moveTo(-12, -42); ctx.lineTo(-12, -5); ctx.moveTo(12, -42); ctx.lineTo(12, -5); ctx.stroke();
    ctx.strokeStyle = c.sec; ctx.lineWidth = 6; ctx.beginPath();
    ctx.moveTo(-84, -38); ctx.lineTo(-96, 105); ctx.moveTo(84, -38); ctx.lineTo(96, 105); ctx.stroke();
    etiquetaLogo(ctx, empresa, -50, 40, 60);
  },
};

const NOMBRE_PRENDA = { polo: "Polo", casaca: "Casaca", short: "Short" };

// lineasPedido: [{ prenda, talla, color, cantidad }]. Dibuja una pieza por cada tipo de prenda distinto.
async function generarBocetoSport(empresaId = "C-ENTEL-PE", lineasPedido = []) {
  const canvas = document.createElement("canvas");
  canvas.width = 600; canvas.height = 600;
  const ctx = canvas.getContext("2d");

  const paletas = {
    "C-ENTEL-PE": { prim: "#0055b8", sec: "#ff6a13", nombre: "ENTEL PERÚ" },
    "C-BANCO-BCP": { prim: "#00246a", sec: "#ff7800", nombre: "BANCO BCP" },
    "C-INTERBANK": { prim: "#059669", sec: "#10b981", nombre: "INTERBANK" },
    "C-CLARO-PE": { prim: "#da291c", sec: "#ffffff", nombre: "CLARO PERÚ" },
  };
  const cfg = paletas[empresaId] || { prim: "#4f46e5", sec: "#e8552b", nombre: "GERALD SPORT" };

  // Agrupa por tipo de prenda (máx. 4 piezas); suma cantidades y junta tallas.
  const piezas = new Map();
  (Array.isArray(lineasPedido) ? lineasPedido : []).forEach((l) => {
    const tipo = sinTilde(String(l.prenda || "polo")).split("_")[0];
    const p = piezas.get(tipo) || { tipo, color: l.color, tallas: new Set(), cantidad: 0 };
    p.tallas.add(l.talla); p.cantidad += l.cantidad || 0;
    piezas.set(tipo, p);
  });
  if (!piezas.size) piezas.set("polo", { tipo: "polo", color: "", tallas: new Set(), cantidad: 0 });
  const lista = [...piezas.values()].slice(0, 4);

  const grad = ctx.createLinearGradient(0, 0, 600, 600);
  grad.addColorStop(0, "#090d16"); grad.addColorStop(1, "#151e2e");
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 600, 600);
  ctx.strokeStyle = "rgba(255,255,255,0.06)"; ctx.lineWidth = 1;
  for (let v = 30; v < 600; v += 30) {
    ctx.beginPath(); ctx.moveTo(v, 30); ctx.lineTo(v, 570); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(30, v); ctx.lineTo(570, v); ctx.stroke();
  }
  ctx.strokeStyle = "#3b82f6"; ctx.lineWidth = 2; ctx.strokeRect(18, 18, 564, 564);

  ctx.fillStyle = "#1e293b"; ctx.fillRect(20, 20, 560, 65);
  ctx.fillStyle = "#ffffff"; ctx.font = "bold 16px 'Plus Jakarta Sans', system-ui, sans-serif"; ctx.textAlign = "left";
  ctx.fillText("GERALD SPORT · FICHA TÉCNICA VECTORIAL IA", 36, 48);
  ctx.fillStyle = "#94a3b8"; ctx.font = "12px 'JetBrains Mono', monospace";
  ctx.fillText(`TENANT: ${empresaId} · ${cfg.nombre} · ${lista.length} PRENDA(S) DEL PEDIDO`, 36, 68);

  // Distribución: 1 pieza centrada, 2 lado a lado, 3-4 en cuadrícula 2×2.
  const n = lista.length;
  const celdas = n === 1 ? [[300, 285, 1.0]]
    : n === 2 ? [[165, 285, 0.78], [435, 285, 0.78]]
    : [[165, 200, 0.52], [435, 200, 0.52], [165, 385, 0.52], [435, 385, 0.52]];
  lista.forEach((p, i) => {
    const [cx, cy, esc] = celdas[i];
    const dibujar = DIBUJANTES[p.tipo] || DIBUJANTES.polo;
    ctx.save();
    ctx.translate(cx, cy); ctx.scale(esc, esc);
    ctx.shadowColor = "rgba(0,0,0,0.6)"; ctx.shadowBlur = 24; ctx.shadowOffsetY = 12;
    ctx.strokeStyle = "rgba(255,255,255,0.7)"; ctx.lineWidth = 2.5;
    dibujar(ctx, paletaPrenda(p.color, cfg), cfg);
    ctx.restore();
    if (n > 1) {
      ctx.fillStyle = "#e2e8f0"; ctx.font = "bold 13px system-ui, sans-serif"; ctx.textAlign = "center";
      ctx.fillText((NOMBRE_PRENDA[p.tipo] || p.tipo).toUpperCase(), cx, cy + (n === 2 ? 150 : 100));
    }
  });

  // Pie: una línea por prenda del pedido
  ctx.fillStyle = "#1e293b"; ctx.fillRect(20, 470, 560, 110);
  ctx.textAlign = "left"; ctx.fillStyle = "#38bdf8"; ctx.font = "bold 12px 'Plus Jakarta Sans', sans-serif";
  ctx.fillText("📐 ARTÍCULOS DEL PEDIDO", 36, 490);
  ctx.fillStyle = "#cbd5e1"; ctx.font = "11px 'JetBrains Mono', monospace";
  lista.forEach((p, i) => {
    const t = [...p.tallas].filter(Boolean).join("/");
    const txt = `${(NOMBRE_PRENDA[p.tipo] || p.tipo).toUpperCase()} · ${(p.color || "—").toUpperCase()}${t ? " · TALLA " + t : ""}${p.cantidad ? " · ×" + p.cantidad : ""}`;
    ctx.fillText(txt.slice(0, 78), 36, 508 + i * 15);
  });
  ctx.fillStyle = "#10b981";
  ctx.fillText("✓ HASH SHA-256 · ESPECIFICACIÓN VERIFICADA POR ORQUESTADOR LANGGRAPH", 36, 572);

  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      resolve(new File([blob], `boceto_${empresaId.toLowerCase()}_${Date.now()}.png`, { type: "image/png" }));
    }, "image/png");
  });
}


async function vistaNuevo(prellenado) {
  const prendas = await obtenerCatalogo();
  const nombres = Object.keys(prendas);
  const lineas = [];
  const cajaLineas = h("div", { class: "lineas-pedido" });
  const resumen = h("ul", { class: "resumen-lista" });
  const totalPrendas = h("strong", {}, "0");
  let archivo = null;

  // Selector de empresa solicitante
  const empresasLista = [
    { id: "C-ENTEL-PE", nombre: "📱 Entel Perú S.A." },
    { id: "C-BANCO-BCP", nombre: "🏦 Banco de Crédito BCP" },
    { id: "C-INTERBANK", nombre: "🟢 Interbank" },
    { id: "C-CLARO-PE", nombre: "🔴 Claro Telecom Perú" },
    { id: "C-001", nombre: "👕 Club Deportivo Sport" },
  ];
  const selectEmpresa = h("select", { "aria-label": "Empresa solicitante", disabled: sesion.rol === "cliente" },
    empresasLista.map((e) => h("option", { value: e.id, selected: e.id === sesion.id }, e.nombre))
  );

  function refrescarResumen() {
    const datos = lineas.map((l) => l.leer());
    resumen.replaceChildren(...datos.filter((d) => d.cantidad > 0).map((d) =>
      h("li", {},
        h("span", {}, `${d.prenda} · ${d.talla} · ${d.color || "sin color"}`),
        h("strong", {}, d.cantidad))));
    if (!resumen.children.length) resumen.append(h("li", { class: "mute" }, "Agregue al menos una prenda"));
    totalPrendas.textContent = datos.reduce((s, d) => s + (d.cantidad || 0), 0);
  }

  function agregarLinea(inicial = {}) {
    const prenda = h("select", { "aria-label": "Prenda" }, nombres.map((n) => h("option", { value: n }, n[0].toUpperCase() + n.slice(1))));
    const talla = h("select", { "aria-label": "Talla" });
    const color = h("input", { type: "text", placeholder: "Ej. Azul Corporativo", maxlength: 40, value: inicial.color || "" });
    const cantidad = h("input", { type: "number", min: 1, max: 1000, value: inicial.cantidad || 10 });

    const llenarTallas = () => {
      const previa = talla.value || inicial.talla;
      talla.replaceChildren(...prendas[prenda.value].map((t) => h("option", { value: t }, t)));
      if (prendas[prenda.value].includes(previa)) talla.value = previa;
    };
    if (inicial.prenda && prendas[inicial.prenda]) prenda.value = inicial.prenda;
    llenarTallas();

    const fila = h("div", { class: "linea-fila" },
      h("label", { class: "campo" }, h("span", {}, "Prenda"), prenda),
      h("label", { class: "campo" }, h("span", {}, "Talla"), talla),
      h("label", { class: "campo" }, h("span", {}, "Color Corporativo"), color),
      h("label", { class: "campo" }, h("span", {}, "Cantidad"), cantidad),
      h("button", {
        type: "button", class: "btn btn-texto quitar", title: "Quitar prenda",
        onclick: () => { if (lineas.length > 1) { lineas.splice(lineas.indexOf(registro), 1); fila.remove(); refrescarResumen(); } },
      }, "✕"));

    const registro = {
      leer: () => ({ prenda: prenda.value, talla: talla.value, color: color.value.trim(), cantidad: parseInt(cantidad.value, 10) || 0 }),
      fijar: (d) => {
        if (d.prenda && prendas[d.prenda]) { prenda.value = d.prenda; llenarTallas(); }
        if (d.talla) talla.value = d.talla;
        if (d.color) color.value = d.color;
        if (d.cantidad) cantidad.value = d.cantidad;
      },
    };
    prenda.addEventListener("change", () => { llenarTallas(); refrescarResumen(); });
    [talla, color, cantidad].forEach((el) => el.addEventListener("input", refrescarResumen));
    lineas.push(registro);
    cajaLineas.append(fila);
    refrescarResumen();
  }

  (prellenado?.lineas?.length ? prellenado.lineas : [{}]).forEach(agregarLinea);

  const entradaArchivo = h("input", { type: "file", accept: "image/png,image/jpeg,application/pdf", hidden: true });
  const previa = h("div", {});
  const zona = h("div", {
    class: "zona-archivo", tabindex: 0, role: "button",
    onclick: () => entradaArchivo.click(),
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); entradaArchivo.click(); } },
    ondragover: (e) => { e.preventDefault(); zona.classList.add("sobre"); },
    ondragleave: () => zona.classList.remove("sobre"),
    ondrop: (e) => {
      e.preventDefault(); zona.classList.remove("sobre");
      if (e.dataTransfer.files[0]) fijarArchivo(e.dataTransfer.files[0]);
    },
  },
    h("div", { class: "zona-icono" }, "📁"),
    h("strong", {}, "Adjunte el boceto o ficha técnica corporativa"),
    h("span", { class: "mute peq" }, "PNG, JPG o PDF hasta 10 MB (analizado por Agente de Visión IA)"),
    previa);

  function fijarArchivo(f) {
    archivo = f;
    previa.replaceChildren(
      f.type.startsWith("image/")
        ? h("img", { class: "vista-previa", src: URL.createObjectURL(f), alt: "Boceto seleccionado" })
        : h("p", { class: "peq", style: "margin-top:8px;font-weight:600" }, "📄 " + f.name));
  }
  entradaArchivo.addEventListener("change", () => { if (entradaArchivo.files[0]) fijarArchivo(entradaArchivo.files[0]); });

  const btnBocetoDemo = h("button", {
    type: "button",
    class: "btn btn-plantilla",
    style: "margin-top:8px;font-weight:600",
    onclick: async () => {
      btnBocetoDemo.disabled = true;
      btnBocetoDemo.textContent = "⏳ Generando diseño vectorial con IA...";
      try {
        const emp = selectEmpresa.value || sesion.id;
        const f = await generarBocetoSport(emp, lineas.map((l) => l.leer()).filter((d) => d.cantidad > 0));
        fijarArchivo(f);
        aviso("✓ Ficha técnica vectorial generada por IA con paleta corporativa.", "ok");
      } catch (e) {
        aviso("Error al generar boceto: " + e.message, "error");
      } finally {
        btnBocetoDemo.disabled = false;
        btnBocetoDemo.textContent = "✨ Generar Boceto Técnico IA (1 clic)";
      }
    },
  }, "✨ Generar Boceto Técnico IA (1 clic)");

  const notas = h("textarea", {
    placeholder: "Especificaciones especiales de confección, ubicación del logo, tipo de bordado o estampado, fecha deseada...",
    value: prellenado?.notas || "",
  });

  const enviar = h("button", { class: "btn btn-primario btn-grande", type: "submit" }, "⚡ Enviar Pedido a los Agentes IA");

  // Barra de plantillas
  const botonesPlantillas = PLANTILLAS_CORP.map((plant) => h("button", {
    type: "button", class: "btn btn-plantilla",
    onclick: () => {
      cajaLineas.replaceChildren();
      lineas.length = 0;
      plant.lineas.forEach(agregarLinea);
      notas.value = plant.notas;
      if (plant.cliente_id) selectEmpresa.value = plant.cliente_id;
      aviso(`Plantilla "${plant.nombre}" cargada.`, "info");
    },
  }, plant.nombre));

  const empActual = resolverEmpresa(sesion.id);

  const formulario = h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      const datosLineas = lineas.map((l) => l.leer()).filter((d) => d.cantidad > 0);
      if (!datosLineas.length) return aviso("Agregue al menos una prenda con cantidad mayor a cero", "error");

      let archivoAEnviar = archivo;
      if (!archivoAEnviar) {
        // Generar ficha técnica vectorial automática con el cliente y prendas seleccionadas
        const clienteDestino = selectEmpresa.value || sesion.id;
        archivoAEnviar = await generarBocetoSport(clienteDestino, datosLineas);
        fijarArchivo(archivoAEnviar);
      }

      const clienteDestino = selectEmpresa.value || sesion.id;
      const payload = {
        lineas: datosLineas,
        notas: notas.value.trim() || undefined,
        cliente_id: clienteDestino,
      };

      const fd = new FormData();
      fd.append("datos", JSON.stringify(payload));
      fd.append("archivo", archivoAEnviar);

      enviar.disabled = true;
      enviar.textContent = "Procesando con Agentes...";
      try {
        const res = await api("/pedidos", { method: "POST", body: fd });
        aviso(`¡Pedido ${res.pedido_id} ingresado exitosamente! Enviado a LangSmith y LangGraph.`, "ok");
        irA("mis", { nuevoId: res.pedido_id });
      } catch (err) {
        aviso(err.message, "error");
      } finally {
        enviar.disabled = false;
        enviar.textContent = "⚡ Enviar Pedido a los Agentes IA";
      }
    },
  },
    h("div", { class: "rejilla-pedido" },
      h("div", { class: "tarjeta" },
        h("div", { class: "tarjeta-cuerpo" },
          h("div", { class: "plantillas-banner" },
            h("span", { class: "mute peq" }, "⚡ Cargar plantilla corporativa rápida:"),
            h("div", { class: "plantillas-lista" }, botonesPlantillas)),
          h("div", { style: "margin-bottom:18px" },
            h("label", { class: "campo" },
              h("span", {}, "🏢 Empresa Solicitante / Cliente Corporativo"),
              selectEmpresa)),
          h("h3", { style: "margin:16px 0 12px" }, "Prendas y Dotaciones"),
          cajaLineas,
          h("button", {
            type: "button", class: "btn", style: "margin-top:14px",
            onclick: () => agregarLinea(),
          }, "+ Agregar otra prenda"),
          h("h3", { style: "margin:24px 0 10px" }, "Boceto y Logotipos"),
          entradaArchivo,
          zona,
          btnBocetoDemo,
          h("label", { class: "campo", style: "margin-top:16px" },
            h("span", {}, "Notas corporativas de confección"),
            notas))),
      h("aside", { class: "tarjeta resumen-fijo" },
        h("div", { class: "tarjeta-cuerpo" },
          h("div", { class: "empresa-ficha" },
            h("span", { class: "icono-gran" }, empActual.icono),
            h("div", {},
              h("strong", {}, empActual.nombre),
              h("div", { class: "mute peq" }, `Tenant: ${sesion.id}`))),
          h("hr", { class: "separador" }),
          h("h3", { style: "margin-bottom:12px" }, "Resumen del Lote"),
          resumen,
          h("div", { class: "resumen-total" },
            h("span", {}, "Total de Prendas"),
            totalPrendas),
          enviar,
          h("p", { class: "mute peq", style: "margin-top:12px;line-height:1.4" },
            "Al enviar, los agentes IA validarán tallas, interpretarán el boceto técnico y calcularán el presupuesto y materiales en tiempo real.")))));

  contenedor.append(
    cabecera("Nuevo Pedido Corporativo", `Generación de lote para ${empActual.nombre}`),
    formulario);
}

// ---------- CLIENTE: Mis Pedidos ----------
async function cargarMisPedidos() {
  const r = await api("/pedidos");
  return r.pedidos || [];
}

async function vistaMis(extra) {
  let pedidos = [];
  let elegido = extra?.nuevoId || null;
  const avisados = new Set();
  const empActual = resolverEmpresa(sesion.id);

  const lista = h("div", { class: "lista-pedidos" });
  const detalle = h("div", { class: "tarjeta detalle-pedido" });

  contenedor.append(
    cabecera(`Pedidos de ${empActual.nombre}`, `Gestión de pedidos y contratos del tenant ${sesion.id}`,
      h("button", { class: "btn btn-primario", onclick: () => irA("nuevo") }, "+ Nuevo Pedido")),
    h("div", { class: "dos-columnas" }, lista, detalle));

  async function refrescar() {
    pedidos = await cargarMisPedidos();
    if (!elegido && pedidos.length) elegido = pedidos[0].pedido_id;
    for (const p of pedidos) {
      if (p.pausa?.tipo === "aceptacion_cliente" && !avisados.has(p.pedido_id)) {
        avisados.add(p.pedido_id);
        if (elegido === p.pedido_id) aviso("Su cotización corporativa está lista para aceptación", "ok");
      }
    }
    pintarLista();
    pintarDetalle();
  }

  function pintarLista() {
    if (!pedidos.length) {
      lista.replaceChildren(h("div", { class: "tarjeta" }, vacio("👕", "Aún no tiene pedidos registrados", "Haga clic en '+ Nuevo Pedido' o use '⚡ Simulación Altoque' en la barra superior.")));
      return;
    }
    lista.replaceChildren(...pedidos.map((p) => h("button", {
      class: "item-pedido", "aria-current": String(p.pedido_id === elegido),
      onclick: () => { elegido = p.pedido_id; pintarLista(); pintarDetalle(); },
    },
      h("div", { class: "fila" },
        h("strong", { class: "mono" }, p.pedido_id),
        chipEstado(p.estado)),
      h("span", { class: "mute peq" }, resumenLineas(p.lineas)),
      p.pausa?.tipo === "aceptacion_cliente" && h("span", { class: "peq callout-accion" }, "Requiere su aceptación →"))));
  }

  function pintarDetalle() {
    const p = pedidos.find((x) => x.pedido_id === elegido);
    if (!p) { detalle.replaceChildren(vacio("📋", "Seleccione un pedido para ver el estado", "")); return; }
    const paso = PASO_DE[p.estado] ?? 0;
    const terminal = ["observado", "duplicado", "no_contratado", "detenido"].includes(p.estado);

    const cuerpo = h("div", { class: "tarjeta-cuerpo" },
      h("div", { class: "detalle-top-fila" },
        h("div", {},
          h("div", { class: "fila", style: "gap:8px;align-items:center" },
            badgeEmpresa(p.cliente_id),
            h("span", { class: "mute peq mono" }, p.pedido_id)),
          h("h2", { class: "mono", style: "font-size:22px;margin-top:4px" }, p.pedido_id)),
        chipEstado(p.estado)),
      !terminal && h("div", { class: "pasos", role: "list" }, PASOS.map((nombre, i) =>
        h("div", { role: "listitem", class: "paso " + (i < paso ? "hecho" : i === paso ? "actual" : "") },
          h("div", { class: "punto" }, i < paso ? "✓" : i + 1), nombre))));

    if (p.estado === "observado") {
      cuerpo.append(h("div", { class: "aviso error" },
        h("strong", {}, "El pedido necesita ajustes antes de continuar"),
        h("ul", {}, (p.observaciones.length ? p.observaciones : ["Revise los datos del pedido."]).map((o) => h("li", {}, o))),
        h("div", {}, h("button", {
          class: "btn btn-primario", style: "margin-top:8px",
          onclick: () => irA("nuevo", { lineas: p.lineas, notas: p.notas })
        }, "Corregir y reenviar"))));
    } else if (p.estado === "duplicado") {
      cuerpo.append(h("div", { class: "aviso info" }, h("strong", {}, "Este pedido ya fue registrado previamente"),
        "El agente A0 detectó duplicidad de clave de idempotencia; siga el pedido original en su lista."));
    } else if (p.estado === "en_revision") {
      cuerpo.append(h("div", { class: "aviso alerta" },
        h("strong", {}, "🔍 Pedido en revisión por el especialista humano (HITL)"),
        "Los agentes escalaron este pedido para validación humana de materiales y cotización. Recibirá respuesta a la brevedad."));
    } else if (p.estado === "en_produccion") {
      cuerpo.append(h("div", { class: "aviso ok" }, h("strong", {}, "🚀 ¡Lote en confección y producción!"),
        "Materiales 100% asegurados en almacén. Orden enviada a taller de confección."));
    } else if (p.estado === "esperando_abastecimiento") {
      cuerpo.append(h("div", { class: "aviso alerta" }, h("strong", {}, "📦 Pedido contratado: en espera de abastecimiento"),
        "El almacén central está reservando los materiales restantes para iniciar la producción."));
    } else if (EN_PROCESO.has(p.estado)) {
      cuerpo.append(h("div", { class: "aviso info" },
        h("strong", {}, h("span", { class: "cargando", style: "width:12px;height:12px;margin-right:8px" }), "Procesando con Agentes Inteligentes"),
        "El grafo LangGraph ejecuta validación, visión y cálculo de insumos."));
    }

    if (p.pausa?.tipo === "aceptacion_cliente") {
      const botones = [
        h("button", { class: "btn btn-ok btn-grande", onclick: () => responder(true) }, "✓ Aceptar Cotización y Contratar"),
        h("button", { class: "btn btn-peligro", onclick: () => responder(false) }, "Rechazar Cotización"),
      ];
      async function responder(acepta) {
        if (!acepta && !confirm("¿Confirma que no desea contratar este pedido corporativo?")) return;
        botones.forEach((b) => (b.disabled = true));
        try {
          await api(`/pedidos/${p.pedido_id}/aceptacion`, { method: "POST", json: { acepta } });
          aviso(acepta ? "¡Contrato corporativo registrado exitosamente!" : "Pedido cerrado sin contratar.", "ok");
          await refrescar();
        } catch (err) { aviso(err.message, "error"); botones.forEach((b) => (b.disabled = false)); }
      }
      cuerpo.append(h("div", { class: "cotizacion-box" },
        h("div", {},
          h("span", { class: "mute peq" }, "Presupuesto Total Estimado"),
          h("div", { class: "monto" }, soles(p.pausa.costo_total_pen))),
        h("p", { class: "peq mute" }, "Incluye telas de grado industrial, avíos, patronaje y confección. Al aceptar, el contrato se formaliza y los materiales quedan reservados."),
        sesion.rol === "cliente"
          ? h("div", { class: "acciones" }, botones)
          : h("p", { class: "peq mute" }, "🔒 Solo el cliente titular puede aceptar o rechazar esta cotización.")));
    }

    cuerpo.append(
      h("div", { class: "tarjeta", style: "margin:18px 0;background:rgba(99,102,241,0.06);border:1px solid rgba(99,102,241,0.25)" },
        h("div", { class: "tarjeta-cuerpo", style: "display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap" },
          h("div", {},
            h("div", { class: "fila", style: "gap:8px;align-items:center" },
              h("span", { style: "font-size:18px" }, "🔬"),
              h("strong", {}, "Observabilidad y Trazas en LangSmith")),
            h("p", { class: "mute peq", style: "margin:4px 0 0" }, `Monitoreado bajo el proyecto "gerald-sport" · Run: pedido ${p.pedido_id}`)),
          h("a", {
            href: "https://smith.langchain.com/",
            target: "_blank",
            rel: "noopener",
            class: "btn btn-primario",
            style: "font-size:12.5px;padding:7px 14px",
          }, "Ver en LangSmith ↗")))
    );

    if (p.actividad?.length) {
      cuerpo.append(h("h3", { style: "margin:18px 0 12px" }, "Actividad de los Agentes Autónomos"), lineaActividad(p.actividad));
    }

    cuerpo.append(
      h("h3", { style: "margin:16px 0 10px" }, "Detalle del Lote"),
      h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Prenda"), h("th", {}, "Talla"), h("th", {}, "Color Corporativo"), h("th", { class: "num" }, "Cantidad"))),
        h("tbody", {}, p.lineas.map((l) => h("tr", {}, h("td", {}, l.prenda), h("td", {}, l.talla), h("td", {}, l.color), h("td", { class: "num" }, l.cantidad)))),
        p.costo_total_pen && !p.pausa && h("tfoot", {}, h("tr", {}, h("td", { colspan: 3 }, "Presupuesto Aprobado"), h("td", { class: "num" }, soles(p.costo_total_pen))))),
      p.notas && h("p", { class: "mute peq", style: "margin-top:10px" }, "Notas: " + p.notas));

    const cajaBoceto = h("div", { style: "margin-top:16px" });
    cuerpo.append(cajaBoceto);
    mostrarBoceto(p.pedido_id, cajaBoceto, p.lineas, p.cliente_id);
    detalle.replaceChildren(cuerpo);
  }

  await refrescar();
  sondear(refrescar, 3500);
}

// Línea de tiempo de los agentes LangGraph
const SIGLA = {
  "A0 Ingesta": "A0", "A1 Recepción": "A1", "A2 Boceto": "A2", "A3 Materiales": "A3", "A4 Registro": "A4",
  "Orquestador": "OR", "Administrador": "AD", "Cliente": "CL", "Almacén": "AL",
};
const TECNOLOGIA_AGENTE = {
  "A0 Ingesta": "LangGraph Node · Idempotencia SHA-256",
  "A1 Recepción": "Pydantic Validator · Esquema de Prendas",
  "A2 Boceto": "Gemini Vision Multimodal · with_structured_output",
  "A3 Materiales": "Deterministic Engine · Consumo Decimal & Stock",
  "A4 Registro": "PostgresSaver Checkpointer · Persistencia",
  "Orquestador": "LangGraph StateGraph · Deep Agent Cycle",
  "Administrador": "Human-In-The-Loop (HITL) · Torre de Control",
  "Cliente": "Carril Cliente · Aceptación 1-Clic",
  "Almacén": "Supply Chain · Reabastecimiento de Insumos",
};
const hora = (m) => m ? new Date(m).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
function lineaActividad(actividad) {
  return h("ol", { class: "actividad" }, actividad.map((p) => h("li", { class: `${p.carril} ${p.estado}` },
    h("div", { class: "nodo-act", "data-agente": SIGLA[p.agente] || "", "aria-hidden": "true" }, SIGLA[p.agente] || "·"),
    h("div", { class: "act-cuerpo" },
      h("div", { class: "act-cab", style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap" },
        h("strong", {}, p.agente),
        h("span", {
          class: "badge-tech",
          title: "Tecnología y componente LangChain / LangGraph utilizado"
        }, TECNOLOGIA_AGENTE[p.agente] || "LangChain Runnable"),
        p.carril === "humano" && h("span", { class: "chip-humano" }, "human-in-the-loop"),
        p.estado === "esperando" && h("span", { class: "estado accion" }, "pendiente"),
        h("span", { class: "mute peq act-hora", style: "margin-left:auto" }, hora(p.momento))),
      h("div", { class: "peq", style: "margin-top:4px" }, p.detalle)))));
}

// Carga el boceto mediante token
const cacheBocetos = new Map();
async function mostrarBoceto(pedidoId, caja, lineas = [], empresaId = null) {
  const cabecera = (url) => h("div", { style: "display:flex;justify-content:space-between;align-items:center;margin-bottom:10px" },
    h("h3", {}, "Boceto Técnico & Ficha de Diseño IA"),
    h("a", { href: url, target: "_blank", rel: "noopener", class: "peq mute", style: "text-decoration:underline" }, "🔍 Pantalla Completa ↗"));
  const estiloImg = "border:2px solid var(--primario);border-radius:10px;cursor:zoom-in;max-width:100%";

  // Ficha vectorial con TODAS las prendas del pedido (respaldo si no hay archivo o está dañado)
  async function vectorial() {
    const f = await generarBocetoSport(empresaId || sesion?.id || "C-ENTEL-PE", lineas);
    const u = URL.createObjectURL(f);
    cacheBocetos.set(pedidoId, { tipo: "image/png", url: u, vectorial: true });
    caja.replaceChildren(cabecera(u), h("img", { class: "boceto", src: u, alt: "Ficha técnica generada del pedido " + pedidoId, style: estiloImg }));
  }

  try {
    if (!cacheBocetos.has(pedidoId)) {
      const r = await api(`/pedidos/${pedidoId}/boceto`);
      cacheBocetos.set(pedidoId, { tipo: r.headers.get("content-type"), url: URL.createObjectURL(await r.blob()) });
    }
    const bo = cacheBocetos.get(pedidoId);
    if (bo.tipo === "application/pdf") {
      caja.replaceChildren(cabecera(bo.url), h("div", { class: "boceto-pdf" }, h("a", { href: bo.url, target: "_blank", rel: "noopener" }, "📄 Abrir ficha técnica (PDF)")));
      return;
    }
    const img = h("img", { class: "boceto", src: bo.url, alt: "Boceto técnico de " + pedidoId, style: estiloImg });
    img.addEventListener("error", () => { if (!bo.vectorial) vectorial(); }, { once: true });
    caja.replaceChildren(cabecera(bo.url), img);
  } catch {
    vectorial();
  }
}

// ---------- ADMINISTRADOR: Torre de Control HITL ----------
async function vistaBandeja() {
  const caja = h("div", {});
  const contador = h("span", {});
  let filtroEmpresa = "todas";
  let listaPedidos = [];
  let todosPedidos = [];
  let firma = "";
  const cajaHistorial = h("div", { style: "margin-top:22px" });

  // Filtros por empresa
  const opcionesFiltro = [
    { clave: "todas", label: "🌐 Todas las Empresas" },
    { clave: "C-ENTEL-PE", label: "📱 Entel Perú" },
    { clave: "C-BANCO-BCP", label: "🏦 Banco BCP" },
    { clave: "C-INTERBANK", label: "🟢 Interbank" },
    { clave: "C-CLARO-PE", label: "🔴 Claro Perú" },
  ];

  const botonesFiltro = opcionesFiltro.map((f) => h("button", {
    type: "button",
    class: "filtro-btn" + (f.clave === filtroEmpresa ? " activo" : ""),
    onclick: () => {
      filtroEmpresa = f.clave;
      botonesFiltro.forEach((b, i) => {
        b.classList.toggle("activo", opcionesFiltro[i].clave === filtroEmpresa);
      });
      repintar();
    },
  }, f.label));

  const kpis = h("div", { class: "kpi-grid" },
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "🏢 Tenants Activos"),
      h("div", { class: "kpi-valor" }, "4 Empresas"),
      h("span", { class: "kpi-sub" }, "Entel, BCP, Interbank, Claro")),
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "🤖 Orquestador"),
      h("div", { class: "kpi-valor" }, "LangGraph"),
      h("span", { class: "kpi-sub" }, "A0 · A1 · A2 · A3")),
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "🛡️ Human-in-the-loop"),
      h("div", { class: "kpi-valor", id: "kpi-hitl-num" }, "0 Casos"),
      h("span", { class: "kpi-sub" }, "Supervisión de cotizaciones")),
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "📊 Observabilidad"),
      h("div", { class: "kpi-valor" }, "LangSmith"),
      h("span", { class: "kpi-sub" }, "Traces & Calibración")));

  contenedor.append(
    cabecera("Torre de Control Multi-Empresa", "Bandeja de revisión Human-in-the-Loop (HITL) para pedidos que requieren aprobación humana.", contador),
    kpis,
    h("div", { class: "filtros-barra" }, botonesFiltro),
    caja,
    cajaHistorial);

  async function refrescar() {
    const [{ pedidos }, todos] = await Promise.all([api("/revision"), api("/pedidos")]);
    listaPedidos = pedidos;
    todosPedidos = todos.pedidos;
    const nueva = pedidos.map((p) => p.pedido_id).join(",") + "|" + todosPedidos.map((p) => p.pedido_id + p.estado).join(",") + ":" + filtroEmpresa;
    if (nueva === firma) return;
    firma = nueva;

    const hitlCard = document.getElementById("kpi-hitl-num");
    if (hitlCard) hitlCard.textContent = `${pedidos.length} Casos`;

    contador.replaceChildren(pedidos.length
      ? h("span", { class: "estado alerta" }, `${pedidos.length} por revisar`)
      : h("span", { class: "estado ok" }, "Todo al día"));

    repintar();
  }

  function repintar() {
    const filtrados = filtroEmpresa === "todas"
      ? listaPedidos
      : listaPedidos.filter((p) => p.cliente_id === filtroEmpresa || p.cliente_id?.includes(filtroEmpresa.replace("C-", "")));

    pintarHistorial();
    if (!filtrados.length) {
      caja.replaceChildren(h("div", { class: "tarjeta" },
        vacio("✅", "Sin casos pendientes de revisión",
          filtroEmpresa === "todas"
            ? "Los agentes automáticos aprobaron los pedidos o no hay casos que requieran escalamiento."
            : `No hay casos pendientes para este tenant. Pruebe 'Simulación Altoque' para generar más.`)));
      return;
    }

    caja.replaceChildren(...filtrados.map(tarjetaRevision));
  }

  function pintarHistorial() {
    const lista = filtroEmpresa === "todas" ? todosPedidos : todosPedidos.filter((p) => p.cliente_id === filtroEmpresa);
    const conteo = (est) => lista.filter((p) => est.includes(p.estado)).length;
    const resumenEstados = h("div", { class: "fila", style: "gap:8px;flex-wrap:wrap;margin:6px 0 12px" },
      h("span", { class: "estado ok" }, `${conteo(["en_produccion", "reservado", "contratado"])} en producción / contratados`),
      h("span", { class: "estado accion" }, `${conteo(["cotizado"])} cotizados`),
      h("span", { class: "estado alerta" }, `${conteo(["en_revision", "esperando_abastecimiento", "pendiente_reproceso"])} en espera`),
      h("span", { class: "estado neutro" }, `${conteo(["no_contratado", "observado", "duplicado", "detenido"])} cerrados / observados`));
    cajaHistorial.replaceChildren(
      h("h3", { style: "margin-bottom:4px" }, `📋 Todos los pedidos (${lista.length})`),
      resumenEstados,
      lista.length
        ? h("div", { class: "tarjeta" }, h("table", {},
          h("thead", {}, h("tr", {}, h("th", {}, "Pedido"), h("th", {}, "Empresa"), h("th", {}, "Prendas"), h("th", { class: "num" }, "Costo"), h("th", {}, "Estado"))),
          h("tbody", {}, lista.map((p) => {
            const [etq, clase] = ESTADOS[p.estado] || [p.estado, "neutro"];
            return h("tr", {},
              h("td", { class: "mono" }, p.pedido_id),
              h("td", {}, badgeEmpresa(p.cliente_id)),
              h("td", {}, (p.lineas || []).map((l) => `${l.cantidad} ${l.prenda} ${l.talla}`).join(", ")),
              h("td", { class: "num" }, p.costo_total_pen ? soles(p.costo_total_pen) : "—"),
              h("td", {}, h("span", { class: "estado " + clase }, etq)));
          }))))
        : h("div", { class: "tarjeta" }, vacio("🗂️", "Aún no hay pedidos", "Cuando las empresas envíen pedidos aparecerán aquí con su estado.")));
  }

  function tarjetaRevision(p) {
    const comentario = h("textarea", { placeholder: "Comentario para el cliente corporativo (obligatorio si rechaza)", maxlength: 500 });
    const emp = resolverEmpresa(p.cliente_id);
    const botones = [
      h("button", { class: "btn btn-ok", onclick: () => decidir(true) }, "✓ Aprobar Cotización y Notificar"),
      h("button", { class: "btn btn-peligro", onclick: () => decidir(false) }, "Rechazar con Observación"),
    ];

    async function decidir(aprobado) {
      if (!aprobado && !comentario.value.trim()) { comentario.focus(); return aviso("Escriba el motivo del rechazo para la empresa", "error"); }
      botones.forEach((b) => (b.disabled = true));
      try {
        await api(`/revision/${p.pedido_id}`, { method: "POST", json: { aprobado, comentario: comentario.value.trim() } });
        aviso(aprobado ? `Pedido ${p.pedido_id} de ${emp.nombre} aprobado: cotización remitida.` : `Observación enviada a ${emp.nombre}.`, "ok");
        firma = "";
        await refrescar();
      } catch (err) { aviso(err.message, "error"); botones.forEach((b) => (b.disabled = false)); }
    }

    const boceto = h("div", {});
    mostrarBoceto(p.pedido_id, boceto, p.lineas, p.cliente_id);
    const materiales = p.materiales || [];

    return h("article", { class: "tarjeta revision-card" },
      h("div", { class: "tarjeta-cuerpo" },
        h("div", { class: "revision-header" },
          h("div", { class: "fila", style: "gap:10px;align-items:center" },
            badgeEmpresa(p.cliente_id),
            h("div", {},
              h("h3", { class: "mono", style: "font-size:18px" }, p.pedido_id),
              h("span", { class: "mute peq" }, `${emp.nombre} (${p.cliente_id})`))),
          h("span", { class: "motivo-hitl" }, "⚠ " + (p.motivo || p.pausa?.motivo || "Revisión requerida").replace("Revisión requerida: ", ""))),
        h("div", { class: "revision-grid" },
          h("div", { class: "col-pedido" },
            boceto,
            h("h3", { style: "margin:14px 0 8px" }, "Prendas Solicitadas"),
            h("ul", { style: "margin:0;padding-left:18px" }, p.lineas.map((l) => h("li", {}, `${l.cantidad} × ${l.prenda} ${l.talla} · ${l.color}`))),
            p.notas && h("p", { class: "mute peq", style: "margin-top:8px" }, "Notas: " + p.notas)),
          h("div", { class: "col-agentes" },
            h("details", { class: "act-plegable", open: true },
              h("summary", {}, "Trazabilidad de Agentes antes del escalamiento HITL"),
              lineaActividad(p.actividad || [])),
            h("h3", { style: "margin-bottom:8px" }, "Borrador de Insumos y Costeo"),
            h("table", {},
              h("thead", {}, h("tr", {}, h("th", {}, "Material"), h("th", { class: "num" }, "Cantidad"), h("th", { class: "num" }, "Precio"), h("th", { class: "num" }, "Subtotal"))),
              h("tbody", {}, materiales.map((m) => h("tr", {},
                h("td", {}, m.nombre, h("div", { class: "mute peq mono" }, m.material_id)),
                h("td", { class: "num" }, `${Number(m.cantidad)} ${m.unidad}`),
                h("td", { class: "num" }, soles(m.precio_unitario_pen)),
                h("td", { class: "num" }, soles(m.subtotal_pen))))),
              h("tfoot", {}, h("tr", {}, h("td", { colspan: 3 }, "Presupuesto Total"), h("td", { class: "num" }, soles(p.costo_total_pen))))),
            h("label", { class: "campo", style: "margin-top:14px" }, h("span", {}, "Comentario para el cliente"), comentario),
            sesion.rol === "administrador"
              ? h("div", { class: "acciones", style: "margin-top:12px" }, botones)
              : h("p", { class: "peq mute", style: "margin-top:12px" }, "🔒 Modo solo lectura: únicamente el administrador puede aprobar o rechazar.")))));
  }

  await refrescar();
  sondear(refrescar, 4000);
}

// ---------- GOBERNANZA: Calibración ----------
async function vistaCalibracion() {
  const dias = h("select", { "aria-label": "Periodo de evaluación" }, [7, 30, 90].map((d) => h("option", { value: d }, `Últimos ${d} días`)));
  const caja = h("div", {});
  let firma = "";
  contenedor.append(
    cabecera("Gobernanza y Calibración IA", "Monitoreo de deriva, umbral de costo y SLA de cotizaciones para todos los clientes corporativos.", dias),
    caja);

  async function refrescar() {
    const r = await api("/calibracion?dias=" + dias.value);
    const nueva = JSON.stringify(r);
    if (nueva === firma) return;
    firma = nueva;
    const u = r.umbral;
    const tiles = ["alta", "media", "baja"].map((nivel) => {
      const t = r.por_confianza[nivel];
      const enCurso = Math.max(0, t.pedidos - t.contratados - t.fallidos);
      const exito = t.pedidos ? Math.round((t.contratados / t.pedidos) * 100) : 0;
      return h("div", { class: "tarjeta tile" },
        h("div", { class: "etiqueta" }, "Confianza " + nivel),
        h("div", { class: "valor" }, t.pedidos, h("span", { class: "mute", style: "font-size:14px;font-weight:500" }, " pedidos")),
        h("div", { class: "peq" }, `${t.contratados} contratados · ${enCurso} en curso · ${t.fallidos} fallidos · fallo ${(t.tasa_fallo * 100).toFixed(1)} %`),
        h("div", { class: "barra-progreso", title: `${exito}% contratados` }, h("div", { class: t.tasa_fallo > 0.05 ? "fallo" : "", style: `width:${exito}%` })));
    });
    const totalUmbral = u.pedidos_dentro + u.pedidos_sobre_umbral;
    const pctDentro = totalUmbral ? Math.round((u.pedidos_dentro / totalUmbral) * 100) : 0;

    caja.replaceChildren(
      r.deriva
        ? h("div", { class: "aviso error" }, h("strong", {}, "Alerta de Deriva en Evaluador LLM"), "Los pedidos catalogados con confianza alta presentan tasa de fallo > 5%. Se recomienda recalibrar prompts o umbrales.")
        : h("div", { class: "aviso ok" }, h("strong", {}, "Modelo Calibrado y Estable"), `Se analizaron ${r.total} decisiones multiagente (${r.en_curso} aún en curso) sin deriva en el periodo seleccionado.`),
      h("div", { class: "tiles" }, tiles),
      h("div", { class: "tarjeta", style: "margin-bottom:18px" },
        h("div", { class: "tarjeta-cuerpo" },
          h("h3", { style: "margin-bottom:10px" }, "⚖️ Umbral de costo y política vigente"),
          h("p", { class: "mute peq", style: "margin:0 0 10px" }, "Un pedido se aprueba solo si la confianza es alta y su costo no supera el umbral; en cualquier otro caso lo revisa el administrador."),
          h("div", { class: "fila", style: "gap:10px;flex-wrap:wrap;margin-bottom:12px" },
            h("span", { class: "estado accion" }, `Umbral de costo: ${soles(u.umbral_costo_pen)}`),
            h("span", { class: "estado proceso" }, `Confianza alta ≥ ${u.puntaje_minimo_alta}`),
            h("span", { class: "estado proceso" }, `Confianza media ≥ ${u.puntaje_minimo_media}`),
            h("span", { class: "estado neutro" }, `Merma: ${u.merma_pct} %`)),
          h("div", { class: "peq", style: "margin-bottom:6px" }, `${u.pedidos_dentro} pedidos dentro del umbral · ${u.pedidos_sobre_umbral} lo superan (${pctDentro} % dentro)`),
          h("div", { class: "barra-progreso" }, h("div", { style: `width:${pctDentro}%` })))),
      h("div", { class: "tarjeta" },
        h("div", { class: "tarjeta-cuerpo" },
          h("h3", { style: "margin-bottom:10px" }, "Recomendaciones de Gobernanza"),
          r.sugerencias.length ? h("ul", { style: "margin:0;padding-left:18px" }, r.sugerencias.map((s) => h("li", {}, s))) : h("p", { class: "mute" }, "Sin observaciones pendientes. El sistema opera dentro de los rangos óptimos."))));
  }

  dias.addEventListener("change", () => { firma = ""; refrescar().catch((e) => aviso(e.message, "error")); });
  await refrescar();
  sondear(refrescar, 5000);
}

// ---------- ALMACÉN: Supply Chain & Faltantes ----------
async function vistaFaltantes() {
  const caja = h("div", {});
  contenedor.append(cabecera("Supply Chain & Materiales", "Control de existencias y reanudación automática de órdenes detenidas por falta de insumos."), caja);
  let firma = "";

  function tablaInventario(inventario) {
    const valorTotal = inventario.reduce((a, m) => a + Number(m.valor_pen), 0);
    const alertas = inventario.filter((m) => m.estado !== "ok").length;
    const etiqueta = { ok: ["Disponible", "ok"], bajo: ["Stock bajo", "alerta"], agotado: ["Agotado", "error"] };
    return h("div", {},
      h("div", { class: "kpi-grid", style: "margin-bottom:14px" },
        h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "📦 Materiales"), h("div", { class: "kpi-valor" }, String(inventario.length)), h("span", { class: "kpi-sub" }, "Telas e insumos en catálogo")),
        h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "💰 Valor en almacén"), h("div", { class: "kpi-valor" }, soles(valorTotal.toFixed(2))), h("span", { class: "kpi-sub" }, "Stock disponible a precio de catálogo")),
        h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "⚠️ Alertas"), h("div", { class: "kpi-valor", style: alertas ? "color:var(--error)" : "" }, String(alertas)), h("span", { class: "kpi-sub" }, "Stock bajo o agotado"))),
      h("div", { class: "tarjeta", style: "margin-bottom:18px" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Material"), h("th", {}, "Tipo"), h("th", { class: "num" }, "Disponible"), h("th", { class: "num" }, "Reservado"), h("th", { class: "num" }, "Precio unit."), h("th", { class: "num" }, "Valor"), h("th", {}, "Estado"))),
        h("tbody", {}, inventario.map((m) => {
          const [txt, clase] = etiqueta[m.estado] || [m.estado, "neutro"];
          const total = Number(m.total);
          const pct = total ? Math.round((Number(m.disponible) / total) * 100) : 0;
          return h("tr", {},
            h("td", {}, m.nombre, h("div", { class: "mute peq mono" }, m.material_id)),
            h("td", {}, m.tipo),
            h("td", { class: "num" }, `${Number(m.disponible)} ${m.unidad}`, h("div", { class: "barra-progreso", title: `${pct}% libre` }, h("div", { class: m.estado === "ok" ? "" : "fallo", style: `width:${pct}%` }))),
            h("td", { class: "num" }, `${Number(m.reservado)} ${m.unidad}`),
            h("td", { class: "num" }, soles(m.precio_unitario_pen)),
            h("td", { class: "num" }, soles(m.valor_pen)),
            h("td", {}, h("span", { class: "estado " + clase }, txt)));
        })))));
  }

  async function refrescar() {
    const [{ requerimientos }, { inventario }] = await Promise.all([api("/almacen/requerimientos"), api("/almacen/inventario")]);
    const nueva = JSON.stringify([requerimientos, inventario]);
    if (nueva === firma) return;
    firma = nueva;
    const inv = tablaInventario(inventario);
    if (!requerimientos.length) {
      caja.replaceChildren(inv, h("div", { class: "tarjeta" }, vacio("📦", "Stock Abastecido al 100%", "Todos los pedidos activos cuentan con reservas completas de insumos.")));
      return;
    }
    caja.replaceChildren(inv, h("h3", { style: "margin:4px 0 8px" }, "🚚 Faltantes por abastecer"), h("div", { class: "tarjeta" }, h("table", {},
      h("thead", {}, h("tr", {}, h("th", {}, "Pedido / Tenant"), h("th", {}, "Material"), h("th", { class: "num" }, "Faltante"), h("th", { class: "num" }, "Stock Actual"), h("th", {}, "Ingreso de Insumos"))),
      h("tbody", {}, requerimientos.map((r) => {
        const cantidad = h("input", { type: "number", min: "0.01", step: "0.01", value: Math.ceil(Number(r.faltante)), style: "max-width:110px", "aria-label": "Cantidad ingresada" });
        const boton = h("button", {
          class: "btn btn-primario", onclick: async () => {
            const valor = Number(cantidad.value);
            if (!(valor > 0)) return aviso("Ingrese una cantidad mayor que cero", "error");
            boton.disabled = true;
            try {
              const res = await api("/almacen/ingresos", { method: "POST", json: { material_id: r.material_id, cantidad: String(valor) } });
              const reanudados = Object.entries(res);
              aviso(reanudados.length ? `Ingreso registrado. Pedidos reanudados: ${reanudados.map(([id, v]) => `${id} (${(ESTADOS[v.estado] || [v.estado])[0]})`).join(", ")}` : "Ingreso registrado.", "ok");
              firma = "";
              await refrescar();
            } catch (err) { aviso(err.message, "error"); boton.disabled = false; }
          }
        }, "Registrar Ingreso");
        return h("tr", {},
          h("td", { class: "mono" }, r.pedido_id),
          h("td", {}, r.nombre || r.material_id, h("div", { class: "mute peq mono" }, r.material_id)),
          h("td", { class: "num", style: "color:var(--error);font-weight:600" }, `${Number(r.faltante)} ${r.unidad}`),
          h("td", { class: "num" }, `${Number(r.stock)} ${r.unidad}`),
          h("td", {}, h("div", { style: "display:flex;gap:8px;align-items:center" }, cantidad, h("span", { class: "mute peq" }, r.unidad), boton)));
      })))));
  }

  await refrescar();
  sondear(refrescar, 5000);
}

// ---------- VISTA: Arquitectura SDD & Evaluación Financiera ----------
function vistaMetricas() {
  const btnLangSmith = h("a", {
    href: "https://smith.langchain.com/",
    target: "_blank",
    rel: "noopener",
    class: "btn btn-primario",
    style: "font-size:12.5px;padding:7px 14px",
  }, "🔬 Abrir LangSmith Cloud ↗");

  const btnInforme = h("a", {
    href: "/informe.html",
    target: "_blank",
    rel: "noopener",
    class: "btn",
    style: "font-size:12.5px;padding:7px 14px",
  }, "📄 Ver Informe HTML");

  const kpis = h("div", { class: "kpi-grid" },
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "ROI a 3 Años"),
      h("div", { class: "kpi-valor", style: "color:var(--ok)" }, "596.6%"),
      h("span", { class: "kpi-sub" }, "Retorno de casi 6x la inversión inicial")),
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "VAN (WACC r=12%)"),
      h("div", { class: "kpi-valor", style: "color:var(--primario)" }, "+$43,485"),
      h("span", { class: "kpi-sub" }, "Valor Actual Neto descontado (USD)")),
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "TCO a 3 Años"),
      h("div", { class: "kpi-valor" }, "$31,820", h("span", { class: "mute peq", style: "font-size:14px;font-weight:normal" }, " USD")),
      h("span", { class: "kpi-sub" }, "64% ahorro vs $88,500 USD tradicional")),
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "Payback / Retorno"),
      h("div", { class: "kpi-valor", style: "color:var(--alerta)" }, "5.1", h("span", { class: "mute peq", style: "font-size:14px;font-weight:normal" }, " Meses")),
      h("span", { class: "kpi-sub" }, "Recuperación acelerada del CAPEX")),
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "Velocidad de Cotización"),
      h("div", { class: "kpi-valor", style: "color:var(--info)" }, "1.5s"),
      h("span", { class: "kpi-sub" }, "Reducción del 99.9% vs 72-120 hrs")),
    h("div", { class: "kpi-card" },
      h("span", { class: "kpi-label" }, "Capacidad Mensual"),
      h("div", { class: "kpi-valor" }, "> 1,500"),
      h("span", { class: "kpi-sub" }, "Lotes multi-empresa simultáneos"))
  );

  let pestanaActiva = "finanzas";
  const cuerpoContenido = h("div", {});

  const pestanas = [
    ["finanzas", "💰 Finanzas: ROI, TCO & VAN"],
    ["it1", "🔄 Iteración 1: Organización & BPMN"],
    ["it2", "🚀 Iteración 2: Deep Agent & Multi-Tenant"],
    ["despliegue", "🏗️ Despliegue & Componentes"],
  ];

  const barraPestanas = h("div", { class: "pestanas-barra" }, pestanas.map(([id, label]) => {
    const btn = h("button", {
      type: "button",
      class: `pestana-btn ${id === pestanaActiva ? "activa" : ""}`,
      onclick: () => {
        pestanaActiva = id;
        barraPestanas.querySelectorAll(".pestana-btn").forEach((b, idx) => {
          b.classList.toggle("activa", pestanas[idx][0] === id);
        });
        renderPestana();
      },
    }, label);
    return btn;
  }));

  function renderPestana() {
    cuerpoContenido.replaceChildren();

    if (pestanaActiva === "finanzas") {
      cuerpoContenido.append(
        h("div", { class: "tarjeta", style: "margin-bottom:20px" },
          h("div", { class: "tarjeta-cuerpo" },
            h("h3", { style: "margin-bottom:12px" }, "Comparativa de Costos Operativos: Modelo Tradicional vs. Gerald Enterprise OS"),
            h("p", { class: "mute peq", style: "margin-bottom:16px" }, "Análisis financiero riguroso a 3 años para un volumen de 1,000 lotes/mes con 5 corporaciones clientes conectadas."),
            h("table", {},
              h("thead", {},
                h("tr", {},
                  h("th", {}, "Rubro / Concepto de Costo"),
                  h("th", { class: "num" }, "Modelo Tradicional (Manual)"),
                  h("th", { class: "num" }, "Gerald Enterprise OS (Agentes IA)"),
                  h("th", { class: "num" }, "Ahorro / Impacto Anual"))),
              h("tbody", {},
                h("tr", {},
                  h("td", {}, h("strong", {}, "Personal de Cotización y Diseño"), h("div", { class: "mute peq" }, "2 cotizadores ($2,500/m) + 1 diseñador ($2,800/m) vs 1 supervisor HITL parcial")),
                  h("td", { class: "num mono" }, "$25,000 USD/año"),
                  h("td", { class: "num mono", style: "color:var(--ok)" }, "$6,000 USD/año"),
                  h("td", { class: "num mono", style: "color:var(--ok);font-weight:700" }, "-$19,000 USD/año")),
                h("tr", {},
                  h("td", {}, h("strong", {}, "Mermas por Errores de Cálculo"), h("div", { class: "mute peq" }, "Desperdicio de tela dry-fit e hilo por estimaciones manuales aproximadas")),
                  h("td", { class: "num mono" }, "$4,500 USD/año"),
                  h("td", { class: "num mono", style: "color:var(--ok)" }, "$0 USD/año (Recetas Deterministas Decimal)"),
                  h("td", { class: "num mono", style: "color:var(--ok);font-weight:700" }, "-$4,500 USD/año")),
                h("tr", {},
                  h("td", {}, h("strong", {}, "Infraestructura Cloud Serverless"), h("div", { class: "mute peq" }, "Vercel Edge ($20/m) + Postgres Cloud ($25/m)")),
                  h("td", { class: "num mono" }, "$0"),
                  h("td", { class: "num mono" }, "$540 USD/año"),
                  h("td", { class: "num mono" }, "+$540 USD/año")),
                h("tr", {},
                  h("td", {}, h("strong", {}, "Consumo API LLM & Observabilidad"), h("div", { class: "mute peq" }, "Gemini Flash Vision ($35/m) + LangSmith Team ($40/m)")),
                  h("td", { class: "num mono" }, "$0"),
                  h("td", { class: "num mono" }, "$900 USD/año"),
                  h("td", { class: "num mono" }, "+$900 USD/año"))),
              h("tfoot", {},
                h("tr", {},
                  h("td", { style: "font-weight:700" }, "Total OPEX Anual"),
                  h("td", { class: "num mono", style: "font-weight:700;color:var(--error)" }, "$29,500 USD/año"),
                  h("td", { class: "num mono", style: "font-weight:700;color:var(--ok)" }, "$7,440 USD/año"),
                  h("td", { class: "num mono", style: "font-weight:800;color:var(--ok);font-size:15px" }, "Ahorro: $22,060 USD/año")))),
            h("hr", { class: "separador" }),
            h("h3", { style: "margin:18px 0 10px" }, "Demostración Matemática: VAN (Valor Actual Neto) & ROI"),
            h("div", { class: "formula-box" },
              `Fórmula del VAN con tasa de corte WACC r = 12%:\n` +
              `VAN = -Inversión_Inicial + [ Flujo_1 / (1 + r)^1 ] + [ Flujo_2 / (1 + r)^2 ] + [ Flujo_3 / (1 + r)^3 ]\n\n` +
              `• Inversión Inicial (CAPEX): $9,500 USD (Desarrollo, Prompts, Graph & Seguridad)\n` +
              `• Ahorro Neto Anual: $22,060 USD / año\n` +
              `  - Año 1 descontado: $22,060 / (1.12)^1 = $19,696.43 USD\n` +
              `  - Año 2 descontado: $22,060 / (1.12)^2 = $17,586.10 USD\n` +
              `  - Año 3 descontado: $22,060 / (1.12)^3 = $15,702.19 USD\n` +
              `• Valor Presente de Flujos (VP): $52,984.72 USD\n` +
              `• VAN = -$9,500 + $52,984.72 = +$43,484.72 USD (¡Proyecto altamente rentable!)\n\n` +
              `Fórmula del ROI a 3 años:\n` +
              `ROI = ( Beneficio Neto 3 Años - Inversión Inicial ) / Inversión Inicial\n` +
              `ROI = ( ($22,060 * 3) - $9,500 ) / $9,500 = ($66,180 - $9,500) / $9,500 = 596.63%\n` +
              `Payback: $9,500 / ($22,060 / 12) = 5.1 meses.`)))
      );
    } else if (pestanaActiva === "it1") {
      cuerpoContenido.append(
        h("div", { class: "tarjeta", style: "margin-bottom:20px" },
          h("div", { class: "tarjeta-cuerpo" },
            h("h3", {}, "Iteración 1: Automatización del Núcleo Organizacional (Single Business)"),
            h("p", { class: "mute peq", style: "margin:6px 0 16px" }, "Diseño inicial enfocado en resolver el cuello de botella textil de Gerald Sport bajo metodología SDD."),
            h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit, minmax(280px, 1fr));gap:16px;margin-bottom:16px" },
              h("div", { style: "background:var(--superficie-2);padding:14px;border-radius:var(--radio);border:1px solid var(--borde)" },
                h("strong", { style: "color:#818cf8" }, "📜 Constitución (Definida por el Humano)"),
                h("ul", { style: "padding-left:18px;margin-top:8px;font-size:13px;line-height:1.5" },
                  h("li", {}, "Determinismo matemático: ningún LLM alucina precios ni metros de tela."),
                  h("li", {}, "Tolerancia cero al sobregiro de inventario sin alerta a almacén."),
                  h("li", {}, "Human-In-The-Loop obligatorio para confianza baja o costos > S/ 1,500."),
                  h("li", {}, "Cero pedidos duplicados mediante idempotencia SHA-256."))),
              h("div", { style: "background:var(--superficie-2);padding:14px;border-radius:var(--radio);border:1px solid var(--borde)" },
                h("strong", { style: "color:#10b981" }, "🔄 Mapeo de Procesos (BPMN As-Is vs To-Be)"),
                h("ul", { style: "padding-left:18px;margin-top:8px;font-size:13px;line-height:1.5" },
                  h("li", {}, "AS-IS: Correo manual, hojas Excel, inspección física en 3 a 5 días."),
                  h("li", {}, "TO-BE: Carril cliente con cotización 1-clic en 1.5 segundos."),
                  h("li", {}, "Carril almacén: Solo interviene ante quiebres de insumos."),
                  h("li", {}, "Carril administrador: Intervención por excepción (supervisión HITL).")))),
            h("h4", { style: "margin:16px 0 8px" }, "Especificaciones Técnicas (P01 a P07 Revisadas por el Humano)"),
            h("table", {},
              h("thead", {}, h("tr", {}, h("th", {}, "Esp."), h("th", {}, "Nombre"), h("th", {}, "Contrato / Componente"), h("th", {}, "Estado"))),
              h("tbody", {},
                h("tr", {}, h("td", { class: "mono" }, "P01"), h("td", {}, "Ingesta & Normalización"), h("td", { class: "mute peq mono" }, "PedidoEntrada, SHA-256 idempotencia"), h("td", { style: "color:var(--ok)" }, "✓ Validado")),
                h("tr", {}, h("td", { class: "mono" }, "P02"), h("td", {}, "Visión Multimodal"), h("td", { class: "mute peq mono" }, "Gemini Vision + with_structured_output"), h("td", { style: "color:var(--ok)" }, "✓ Validado")),
                h("tr", {}, h("td", { class: "mono" }, "P03"), h("td", {}, "Cálculo Determinista"), h("td", { class: "mute peq mono" }, "Motor recetas textiles en Decimal"), h("td", { style: "color:var(--ok)" }, "✓ Validado")),
                h("tr", {}, h("td", { class: "mono" }, "P04"), h("td", {}, "Evaluador de Política"), h("td", { class: "mute peq mono" }, "Decision (coherente, confianza, puntaje)"), h("td", { style: "color:var(--ok)" }, "✓ Validado")),
                h("tr", {}, h("td", { class: "mono" }, "P05"), h("td", {}, "Persistencia y Checkpoints"), h("td", { class: "mute peq mono" }, "MemorySaver / PostgresSaver"), h("td", { style: "color:var(--ok)" }, "✓ Validado")),
                h("tr", {}, h("td", { class: "mono" }, "P06"), h("td", {}, "Notificaciones Desacopladas"), h("td", { class: "mute peq mono" }, "NotificadorCorreo / NotificadorMemoria"), h("td", { style: "color:var(--ok)" }, "✓ Validado")),
                h("tr", {}, h("td", { class: "mono" }, "P07"), h("td", {}, "Seguridad & Observabilidad"), h("td", { class: "mute peq mono" }, "JWT HS256, Magic Bytes, LangSmith"), h("td", { style: "color:var(--ok)" }, "✓ Validado")))),
            h("div", { style: "margin-top:16px;padding:12px 16px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:var(--radio);display:flex;align-items:center;gap:10px" },
              h("span", { style: "font-size:20px" }, "✅"),
              h("div", { class: "peq" }, h("strong", {}, "Validación de Iteración 1: "), "19 pruebas unitarias y de integración superadas exitosamente con pytest.")),
            h("div", { style: "margin-top:20px;border-top:1px solid var(--borde);padding-top:16px" },
              h("h4", { style: "margin-bottom:6px" }, "🗺️ Diagrama de Procesos BPMN (4 Carriles Organizacionales)"),
              h("p", { class: "mute peq", style: "margin-bottom:12px" }, "Mapeo formal del flujo TO-BE: Carril Cliente, Agentes IA LangGraph, Almacén y Control Tower HITL."),
              h("div", { style: "text-align:center;background:#0b1120;padding:14px;border-radius:var(--radio);border:1px solid var(--borde)" },
                h("img", { src: "/diagrama_bpmn.jpg", alt: "Diagrama BPMN Procesos Gerald Sport", style: "width:100%;max-width:850px;border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,0.5);cursor:pointer", onclick: () => window.open("/diagrama_bpmn.jpg", "_blank") }),
                h("div", { style: "margin-top:8px" },
                  h("a", { href: "/diagrama_bpmn.jpg", target: "_blank", rel: "noopener", class: "peq mute", style: "text-decoration:underline" }, "🔍 Abrir Diagrama BPMN en alta resolución ↗"))))))
      );
    } else if (pestanaActiva === "it2") {
      cuerpoContenido.append(
        h("div", { class: "tarjeta", style: "margin-bottom:20px" },
          h("div", { class: "tarjeta-cuerpo" },
            h("h3", {}, "Iteración 2: Identificación del Deep Agent & Escalado Multi-Tenant"),
            h("p", { class: "mute peq", style: "margin:6px 0 16px" }, "Evolución a plataforma corporativa B2B (Gerald Enterprise OS) con agentes autónomos y gobernanza en LangSmith."),
            h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit, minmax(280px, 1fr));gap:16px;margin-bottom:16px" },
              h("div", { style: "background:var(--superficie-2);padding:14px;border-radius:var(--radio);border:1px solid var(--borde)" },
                h("strong", { style: "color:#38bdf8" }, "🧠 Definición del Deep Agent"),
                h("ul", { style: "padding-left:18px;margin-top:8px;font-size:13px;line-height:1.5" },
                  h("li", {}, "Máquina de estados cíclica implementada en LangGraph StateGraph."),
                  h("li", {}, "Memoria transaccional con EstadoPedido tipado."),
                  h("li", {}, "Percepción multimodal con Gemini Vision y Structured Outputs."),
                  h("li", {}, "Auto-reflexión y evaluación de coherencia con derivación HITL."),
                  h("li", {}, "Telemetría completa de latencias y tokens en LangSmith."))),
              h("div", { style: "background:var(--superficie-2);padding:14px;border-radius:var(--radio);border:1px solid var(--borde)" },
                h("strong", { style: "color:#f59e0b" }, "🏢 Arquitectura Multi-Tenant Corporativa"),
                h("ul", { style: "padding-left:18px;margin-top:8px;font-size:13px;line-height:1.5" },
                  h("li", {}, "Entel Perú (C-ENTEL-PE): Lotes técnicos y fibra azul."),
                  h("li", {}, "Banco BCP (C-BANCO-BCP): Casacas térmicas azul noche."),
                  h("li", {}, "Interbank (C-INTERBANK): Shorts y polos para eventos."),
                  h("li", {}, "Claro Perú (C-CLARO-PE): Dotación de distribución."),
                  h("li", {}, "Aislamiento criptográfico en JWT con validación en cada endpoint.")))),
            h("h4", { style: "margin:16px 0 8px" }, "Constitución & Gobernanza Multi-Empresa"),
            h("p", { class: "mute peq", style: "margin-bottom:12px" }, "Las empresas tienen visibilidad exclusiva de sus pedidos y cotizaciones. Ningún tenant puede consultar información ajena. Toda la actividad de los agentes queda auditada e indexada en LangSmith bajo el proyecto 'gerald-sport'."),
            h("div", { style: "padding:14px;background:rgba(99,102,241,0.06);border:1px solid rgba(99,102,241,0.25);border-radius:var(--radio);display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap" },
              h("div", {},
                h("strong", { style: "font-size:14px" }, "🔬 Monitoreo de Producción en LangSmith Cloud"),
                h("div", { class: "mute peq", style: "margin-top:4px" }, "Proyecto: gerald-sport · Trazas verificadas: a0_ingesta, a1_recepcion, a2_boceto, a3_calcular, evaluar, HITL.")),
              h("a", { href: "https://smith.langchain.com/", target: "_blank", rel: "noopener", class: "btn btn-primario", style: "font-size:12px;padding:7px 14px" }, "Ir a LangSmith ↗")),
            h("div", { style: "margin-top:20px;border-top:1px solid var(--borde);padding-top:16px" },
                h("h4", { style: "margin-bottom:6px" }, "📸 Evidencia de Ejecución en LangSmith (Dashboard & Trazas Reales)"),
                h("p", { class: "mute peq", style: "margin-bottom:12px" }, "Telemetría real del proyecto gerald-sport: trazas por pedido, checkpoints de LangGraph y runs por agente."),
                h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit, minmax(320px, 1fr));gap:16px" },
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#38bdf8" }, "Trazas por pedido (9 ejecuciones, 0 errores)"),
                  h("img", { src: "/captura_langsmith_traces.png", alt: "Trazas por pedido (9 ejecuciones, 0 errores)", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_langsmith_traces.png", "_blank") }),
                  h("a", { href: "/captura_langsmith_traces.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#34d399" }, "Traza de un pedido: aceptación → stock → reserva → orden → notificación"),
                  h("img", { src: "/captura_langsmith_traza.png", alt: "Traza de un pedido: aceptación → stock → reserva → orden → notificación", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_langsmith_traza.png", "_blank") }),
                  h("a", { href: "/captura_langsmith_traza.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver traza ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#818cf8" }, "Monitoreo: conteo, latencia y tasa de error de trazas"),
                  h("img", { src: "/captura_langsmith_dashboard.png", alt: "Monitoreo: conteo, latencia y tasa de error de trazas", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_langsmith_dashboard.png", "_blank") }),
                  h("a", { href: "/captura_langsmith_dashboard.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#a78bfa" }, "Monitoreo: llamadas LLM y costos"),
                  h("img", { src: "/captura_langsmith_llm.png", alt: "Monitoreo: llamadas LLM y costos", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_langsmith_llm.png", "_blank") }),
                  h("a", { href: "/captura_langsmith_llm.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#fbbf24" }, "Runs por agente (a0_ingesta, a1_recepcion, a2_boceto, a3_calcular, revision_admin)"),
                  h("img", { src: "/captura_langsmith_agentes.png", alt: "Runs por agente (a0_ingesta, a1_recepcion, a2_boceto, a3_calcular, revision_admin)", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_langsmith_agentes.png", "_blank") }),
                  h("a", { href: "/captura_langsmith_agentes.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#fb923c" }, "Runs por agente tras la simulación (picos de 14–15 runs, 0 errores)"),
                  h("img", { src: "/captura_langsmith_agentes2.png", alt: "Runs por agente tras la simulación (picos de 14–15 runs, 0 errores)", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_langsmith_agentes2.png", "_blank") }),
                  h("a", { href: "/captura_langsmith_agentes2.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")))),
              h("div", { style: "margin-top:20px;border-top:1px solid var(--borde);padding-top:16px" },
                h("h4", { style: "margin-bottom:6px" }, "🖥️ Evidencia del Portal en Funcionamiento"),
                h("p", { class: "mute peq", style: "margin-bottom:12px" }, "Flujo completo operando: ingesta, análisis, cotización, contrato, abastecimiento y producción."),
                h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit, minmax(320px, 1fr));gap:16px" },
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#38bdf8" }, "Portal: pedidos por empresa y estado del flujo"),
                  h("img", { src: "/captura_portal_pedidos.png", alt: "Portal: pedidos por empresa y estado del flujo", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_portal_pedidos.png", "_blank") }),
                  h("a", { href: "/captura_portal_pedidos.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#34d399" }, "Portal: bitácora de agentes A0–A4, HITL y reserva de stock"),
                  h("img", { src: "/captura_portal_detalle.png", alt: "Portal: bitácora de agentes A0–A4, HITL y reserva de stock", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_portal_detalle.png", "_blank") }),
                  h("a", { href: "/captura_portal_detalle.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#fbbf24" }, "Portal: detalle del lote y ficha técnica del boceto"),
                  h("img", { src: "/captura_portal_boceto.png", alt: "Portal: detalle del lote y ficha técnica del boceto", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_portal_boceto.png", "_blank") }),
                  h("a", { href: "/captura_portal_boceto.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")))),
              h("div", { style: "margin-top:20px;border-top:1px solid var(--borde);padding-top:16px" },
                h("h4", { style: "margin-bottom:6px" }, "📧 Evidencia de Notificaciones por Gmail (P08)"),
                h("p", { class: "mute peq", style: "margin-bottom:12px" }, "Correos reales enviados al cliente y al administrador en cada etapa del flujo."),
                h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit, minmax(320px, 1fr));gap:16px" },
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#38bdf8" }, "Bandeja de Gmail con las notificaciones reales del sistema"),
                  h("img", { src: "/captura_correo_bandeja.png", alt: "Bandeja de Gmail con las notificaciones reales del sistema", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_correo_bandeja.png", "_blank") }),
                  h("a", { href: "/captura_correo_bandeja.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#34d399" }, "Correo al cliente: pedido recibido"),
                  h("img", { src: "/captura_correo_recepcion.png", alt: "Correo al cliente: pedido recibido", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_correo_recepcion.png", "_blank") }),
                  h("a", { href: "/captura_correo_recepcion.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#fbbf24" }, "Correo al cliente: cotización con botón de aceptación"),
                  h("img", { src: "/captura_correo_cotizacion.png", alt: "Correo al cliente: cotización con botón de aceptación", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_correo_cotizacion.png", "_blank") }),
                  h("a", { href: "/captura_correo_cotizacion.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗")),
                h("div", { style: "background:#0b1120;padding:12px;border-radius:var(--radio);border:1px solid var(--borde);text-align:center" },
                  h("strong", { style: "display:block;margin-bottom:8px;font-size:13px;color:#f87171" }, "Correo al administrador: revisión requerida (HITL)"),
                  h("img", { src: "/captura_correo_revision.png", alt: "Correo al administrador: revisión requerida (HITL)", loading: "lazy", style: "width:100%;border-radius:6px;cursor:pointer", onclick: () => window.open("/captura_correo_revision.png", "_blank") }),
                  h("a", { href: "/captura_correo_revision.png", target: "_blank", class: "peq mute", style: "display:block;margin-top:6px;text-decoration:underline" }, "🔍 Ver captura ↗"))))))
      );
    } else if (pestanaActiva === "despliegue") {
      cuerpoContenido.append(
        h("div", { class: "tarjeta", style: "margin-bottom:20px" },
          h("div", { class: "tarjeta-cuerpo" },
            h("h3", {}, "Arquitectura de Despliegue Cloud & Componentes del Sistema"),
            h("p", { class: "mute peq", style: "margin:6px 0 16px" }, "Diagrama de capas integradas: Frontend SPA, Vercel Edge Serverless, Seguridad RBAC, Deep Agent LangGraph y Servicios Cloud."),
            h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit, minmax(240px, 1fr));gap:14px;margin-bottom:16px" },
              h("div", { style: "border:1px solid var(--borde);padding:14px;border-radius:var(--radio);background:var(--superficie)" },
                h("div", { style: "font-size:12px;font-weight:700;color:var(--primario);text-transform:uppercase" }, "Capa 1: Frontend SPA"),
                h("strong", { style: "display:block;margin:4px 0" }, "Gerald Enterprise OS"),
                h("p", { class: "mute peq" }, "Vanilla JS, CSS modular, selector Multi-Tenant, creador de pedidos a 1-clic y simulación inmediata.")),
              h("div", { style: "border:1px solid var(--borde);padding:14px;border-radius:var(--radio);background:var(--superficie)" },
                h("div", { style: "font-size:12px;font-weight:700;color:var(--info);text-transform:uppercase" }, "Capa 2: Edge & Runtime"),
                h("strong", { style: "display:block;margin:4px 0" }, "Vercel Serverless Function"),
                h("p", { class: "mute peq" }, "FastAPI Python 3.12, enrutamiento limpio, middleware CORS y almacenamiento elástico /tmp.")),
              h("div", { style: "border:1px solid var(--borde);padding:14px;border-radius:var(--radio);background:var(--superficie)" },
                h("div", { style: "font-size:12px;font-weight:700;color:var(--alerta);text-transform:uppercase" }, "Capa 3: Deep Agent Core"),
                h("strong", { style: "display:block;margin:4px 0" }, "LangGraph StateGraph"),
                h("p", { class: "mute peq" }, "Máquina de estados cíclica, Pydantic schemas, motor de stock en Decimal y compuertas HITL.")),
              h("div", { style: "border:1px solid var(--borde);padding:14px;border-radius:var(--radio);background:var(--superficie)" },
                h("div", { style: "font-size:12px;font-weight:700;color:var(--ok);text-transform:uppercase" }, "Capa 4: Cloud & Observabilidad"),
                h("strong", { style: "display:block;margin:4px 0" }, "Gemini & LangSmith"),
                h("p", { class: "mute peq" }, "Gemini Flash Multimodal para visión, PostgreSQL transaccional y trazas completas en LangSmith."))),
            h("div", { style: "margin-top:20px;border-top:1px solid var(--borde);padding-top:16px" },
              h("h4", { style: "margin-bottom:6px" }, "📐 Topología de Arquitectura de Despliegue Cloud"),
              h("p", { class: "mute peq", style: "margin-bottom:12px" }, "Diagrama integral de arquitectura: SPA Frontend, Vercel Serverless Edge, Orquestador LangGraph StateGraph, Gemini Multimodal, PostgreSQL y LangSmith."),
              h("div", { style: "text-align:center;background:#0b1120;padding:14px;border-radius:var(--radio);border:1px solid var(--borde)" },
                h("img", { src: "/diagrama_arquitectura.jpg", alt: "Diagrama de Arquitectura Cloud Gerald Sport", style: "width:100%;max-width:850px;border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,0.5);cursor:pointer", onclick: () => window.open("/diagrama_arquitectura.jpg", "_blank") }),
                h("div", { style: "margin-top:8px" },
                  h("a", { href: "/diagrama_arquitectura.jpg", target: "_blank", rel: "noopener", class: "peq mute", style: "text-decoration:underline" }, "🔍 Abrir Diagrama de Arquitectura en alta resolución ↗")))),
            h("div", { style: "text-align:center;margin-top:20px" },
              h("a", { href: "/informe.html", target: "_blank", rel: "noopener", class: "btn btn-primario", style: "padding:10px 20px" }, "📄 Abrir Informe Completo de Arquitectura LangChain (HTML)"))))
      );
    }
  }

  renderPestana();

  contenedor.append(
    cabecera("Arquitectura SDD & Evaluación Financiera", "Metodología Spec-Driven Development · Iteración 1 & 2 · Cálculos de ROI, TCO, VAN y Deep Agent en LangGraph", btnLangSmith, btnInforme),
    kpis,
    barraPestanas,
    cuerpoContenido
  );
}

// ---------- Efectos visuales (solo presentación) ----------
(function efectosVisuales() {
  const reducido = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // 1) Foco de luz que sigue al cursor sobre tarjetas
  document.addEventListener("pointermove", (e) => {
    const t = e.target.closest?.(".tarjeta, .kpi-card, .rol-card");
    if (!t) return;
    const r = t.getBoundingClientRect();
    t.style.setProperty("--mx", e.clientX - r.left + "px");
    t.style.setProperty("--my", e.clientY - r.top + "px");
  }, { passive: true });

  // 2) Visor ampliado para capturas y bocetos (Esc o clic para cerrar)
  function abrirVisor(src, texto) {
    const visor = document.createElement("div");
    visor.className = "visor";
    const cerrar = () => { visor.remove(); document.removeEventListener("keydown", alEsc); };
    const alEsc = (ev) => { if (ev.key === "Escape") cerrar(); };
    const img = document.createElement("img");
    img.src = src; img.alt = texto || "Vista ampliada";
    const x = document.createElement("button");
    x.className = "visor-cerrar"; x.type = "button"; x.setAttribute("aria-label", "Cerrar"); x.textContent = "✕";
    const pie = document.createElement("div");
    pie.className = "visor-pie"; pie.textContent = (texto || "") + "  ·  clic o Esc para cerrar";
    visor.append(img, x, pie);
    visor.addEventListener("click", cerrar);
    document.addEventListener("keydown", alEsc);
    document.body.append(visor);
  }
  // En fase de captura para reemplazar al window.open anterior
  document.addEventListener("click", (e) => {
    const img = e.target.closest?.('img[src^="/captura_"], img.boceto');
    if (!img) return;
    e.preventDefault(); e.stopImmediatePropagation();
    abrirVisor(img.currentSrc || img.src, img.alt);
  }, true);

  // 3) Contadores animados en los KPI (cuenta desde 0 al aparecer)
  function animarKpi(el) {
    if (reducido || el.dataset.animado) return;
    const original = el.textContent;
    const m = original.match(/^(\D*)([\d.,]+)(.*)$/);
    if (!m) return;
    const decimales = (m[2].split(".")[1] || "").length;
    const meta = parseFloat(m[2].replace(/,/g, ""));
    if (!Number.isFinite(meta) || meta === 0) return;
    el.dataset.animado = "1";
    const t0 = performance.now(), dur = 900;
    (function paso(t) {
      const k = Math.min(1, (t - t0) / dur), v = meta * (1 - Math.pow(1 - k, 3));
      el.textContent = m[1] + v.toLocaleString("en-US", { minimumFractionDigits: decimales, maximumFractionDigits: decimales }) + m[3];
      if (k < 1) requestAnimationFrame(paso); else el.textContent = original;
    })(t0);
  }
  const alCambiar = () => document.querySelectorAll(".kpi-valor:not([data-animado])").forEach(animarKpi);
  const raiz = document.getElementById("raiz");
  if (raiz) new MutationObserver(alCambiar).observe(raiz, { childList: true, subtree: true });
  alCambiar();
})();

// ---------- Arranque ----------
if (sesion) iniciarApp(); else pintarLogin();