// ============================================================
// ConsultaMP - Cloudflare Worker
// Busca licitaciones en MercadoPublico.cl y notifica via ntfy
// Cron: 08:00 AM Santiago (11:00 UTC en horario de verano)
// ============================================================

// ============================================================
// CONFIGURACIÓN — editar aquí antes de desplegar
// ============================================================
const CONFIG = {
  // Tu ticket de la API de MercadoPúblico
  TICKET: "654A7B31-48B1-43AA-A190-911A7AC2E030",

  // Estados a consultar (pueden ser uno o varios)
  ESTADOS: ["activas", "publicadas"],

  // Términos de búsqueda (sin duplicados)
  TERMINOS: [
    "moodle",
    "elearning",
    "diseño instruccional",
    "plataforma educativa",
    "diseño de cursos",
    "virtualizacion",
    "web"
  ],

  // Configuración ntfy.sh
  // IMPORTANTE: cambia "consultaMP-XXXXXX" por un topic único y difícil de adivinar
  // Recomendado: usa un UUID o algo como "consultaMP-luisrodriguez-2025-xk9f"
  NTFY_TOPIC: "API-MercadoPublico",
  NTFY_URL: "https://ntfy.sh",

  // Límites de paginación (seguridad)
  MAX_PAGINAS: 100,
  MAX_REPETICIONES: 3,
  REINTENTOS: 3,
};

// ============================================================
// ENDPOINT DE LA API
// ============================================================
const API_URL = "https://api.mercadopublico.cl/servicios/v1/publico/licitaciones.json";

// ============================================================
// FETCH CON REINTENTOS
// ============================================================
async function fetchConReintentos(url, params, descripcion = "") {
  const urlCompleta = new URL(url);
  Object.entries(params).forEach(([k, v]) => urlCompleta.searchParams.set(k, v));

  for (let intento = 1; intento <= CONFIG.REINTENTOS; intento++) {
    try {
      const resp = await fetch(urlCompleta.toString(), {
        headers: { "User-Agent": "ConsultaMP-Worker/1.0" },
        cf: { cacheTtl: 0 }
      });

      if (resp.ok) return resp;

      if (resp.status === 500 && intento < CONFIG.REINTENTOS) {
        await sleep(2 ** intento * 1000);
        continue;
      }
      return null;
    } catch (e) {
      if (intento < CONFIG.REINTENTOS) {
        await sleep(2 ** intento * 1000);
      } else {
        return null;
      }
    }
  }
  return null;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================
// OBTENER TODAS LAS LICITACIONES DE UN ESTADO
// ============================================================
async function obtenerTodasPorEstado(estado) {
  const todasLicitaciones = [];
  const codigosVistos = new Set();
  let pagina = 1;
  let repeticionesConsecutivas = 0;

  while (repeticionesConsecutivas < CONFIG.MAX_REPETICIONES && pagina <= CONFIG.MAX_PAGINAS) {
    const resp = await fetchConReintentos(
      API_URL,
      { estado, pagina, ticket: CONFIG.TICKET },
      `página ${pagina} (${estado})`
    );

    if (!resp) {
      pagina++;
      continue;
    }

    let data;
    try {
      data = await resp.json();
    } catch (e) {
      pagina++;
      continue;
    }

    const listado = data?.Listado ?? [];

    if (!listado.length) break;

    let nuevosEnPagina = 0;
    for (const lic of listado) {
      const codigo = lic?.CodigoExterno;
      if (codigo && !codigosVistos.has(codigo)) {
        codigosVistos.add(codigo);
        todasLicitaciones.push(lic);
        nuevosEnPagina++;
      }
    }

    if (nuevosEnPagina === 0) {
      repeticionesConsecutivas++;
    } else {
      repeticionesConsecutivas = 0;
    }

    pagina++;
    await sleep(300);
  }

  return todasLicitaciones;
}

// ============================================================
// FILTRAR POR TÉRMINOS
// ============================================================
function filtrarPorTerminos(licitaciones, terminos) {
  const terminosLower = terminos.map(t => t.toLowerCase());
  const coincidencias = [];

  for (const lic of licitaciones) {
    const nombre = (lic?.Nombre ?? "").toLowerCase();
    for (const termino of terminosLower) {
      if (nombre.includes(termino)) {
        coincidencias.push({
          codigo: lic.CodigoExterno,
          nombre: lic.Nombre,
          terminoCoincidente: termino
        });
        break;
      }
    }
  }

  return coincidencias;
}

// ============================================================
// OBTENER DETALLE COMPLETO DE UNA LICITACIÓN
// ============================================================
async function obtenerDetalle(codigo) {
  const resp = await fetchConReintentos(
    API_URL,
    { codigo, ticket: CONFIG.TICKET },
    `código ${codigo}`
  );
  if (!resp) return null;

  try {
    const data = await resp.json();
    return data?.Listado?.[0] ?? null;
  } catch {
    return null;
  }
}

// ============================================================
// EXTRAER CAMPOS RELEVANTES
// ============================================================
function extraerCampos(detalle, terminoCoincidente = "") {
  if (!detalle) return null;
  return {
    CodigoExterno: detalle.CodigoExterno ?? "",
    Nombre: detalle.Nombre ?? "",
    Termino_Coincidente: terminoCoincidente,
    FechaInicio: detalle.Fechas?.FechaInicio ?? "",
    FechaCierre: detalle.Fechas?.FechaCierre ?? "",
    FechaAdjudicacion: detalle.Fechas?.FechaAdjudicacion ?? "",
    MontoEstimado: detalle.MontoEstimado ?? "",
    Descripcion: detalle.Descripcion ?? "",
    RegionUnidad: detalle.Comprador?.RegionUnidad ?? "",
    NombreOrganismo: detalle.Comprador?.NombreOrganismo ?? ""
  };
}

// ============================================================
// GENERAR CSV EN MEMORIA
// ============================================================
function generarCSV(filas) {
  const headers = [
    "CodigoExterno", "Nombre", "Termino_Coincidente",
    "FechaInicio", "FechaCierre", "FechaAdjudicacion",
    "MontoEstimado", "Descripcion", "RegionUnidad", "NombreOrganismo"
  ];

  const escaparCSV = (val) => {
    const str = String(val ?? "");
    if (str.includes(",") || str.includes('"') || str.includes("\n")) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lineas = [headers.join(",")];
  for (const fila of filas) {
    lineas.push(headers.map(h => escaparCSV(fila[h])).join(","));
  }

  return lineas.join("\n");
}

// ============================================================
// ENVIAR NOTIFICACIÓN POR NTFY
// ============================================================
async function enviarNotificacion(totalCoincidencias, estadosConsultados, resumenPorTermino, csvContent) {
  const fecha = new Date().toLocaleDateString("es-CL", {
    timeZone: "America/Santiago",
    day: "2-digit", month: "2-digit", year: "numeric"
  });

  // Mensaje principal
  const titulo = `🔔 MercadoPublico: ${totalCoincidencias} licitaciones encontradas`;

  let cuerpo = `📅 ${fecha}\n`;
  cuerpo += `📌 Estados: ${estadosConsultados.join(", ")}\n\n`;
  cuerpo += `📊 Por término:\n`;

  for (const [termino, count] of Object.entries(resumenPorTermino)) {
    if (count > 0) {
      cuerpo += `  • ${termino}: ${count}\n`;
    }
  }

  cuerpo += `\n🔗 Ver en mercadopublico.cl`;

  // Notificación principal con prioridad alta
  await fetch(`${CONFIG.NTFY_URL}/${CONFIG.NTFY_TOPIC}`, {
    method: "POST",
    headers: {
      "Title": titulo,
      "Priority": "high",
      "Tags": "mag,chile",
      "Content-Type": "text/plain; charset=utf-8"
    },
    body: cuerpo
  });

  // Segunda notificación con el CSV adjunto (si hay resultados)
  if (csvContent && totalCoincidencias > 0) {
    const csvBlob = new Blob([csvContent], { type: "text/csv" });
    const fechaArchivo = new Date().toISOString().slice(0, 10).replace(/-/g, "");

    await fetch(`${CONFIG.NTFY_URL}/${CONFIG.NTFY_TOPIC}`, {
      method: "PUT",
      headers: {
        "Title": `📎 CSV adjunto — ${totalCoincidencias} licitaciones (${fecha})`,
        "Priority": "default",
        "Tags": "paperclip",
        "Filename": `licitaciones_${fechaArchivo}.csv`,
        "Content-Type": "text/csv"
      },
      body: csvContent
    });
  }
}

// ============================================================
// NOTIFICACIÓN DE ERROR
// ============================================================
async function enviarNotificacionError(mensaje) {
  await fetch(`${CONFIG.NTFY_URL}/${CONFIG.NTFY_TOPIC}`, {
    method: "POST",
    headers: {
      "Title": "❌ ConsultaMP — Error en ejecución",
      "Priority": "urgent",
      "Tags": "warning",
      "Content-Type": "text/plain; charset=utf-8"
    },
    body: mensaje
  });
}

// ============================================================
// LÓGICA PRINCIPAL
// ============================================================
async function ejecutarConsulta() {
  console.log(`[ConsultaMP] Iniciando consulta — ${new Date().toISOString()}`);

  const todasLasFilas = [];
  const resumenPorTermino = {};
  CONFIG.TERMINOS.forEach(t => resumenPorTermino[t] = 0);

  for (const estado of CONFIG.ESTADOS) {
    console.log(`[ConsultaMP] Consultando estado: ${estado}`);

    const licitaciones = await obtenerTodasPorEstado(estado);
    console.log(`[ConsultaMP] ${estado}: ${licitaciones.length} licitaciones totales`);

    if (!licitaciones.length) continue;

    const coincidencias = filtrarPorTerminos(licitaciones, CONFIG.TERMINOS);
    console.log(`[ConsultaMP] ${estado}: ${coincidencias.length} coincidencias`);

    for (const item of coincidencias) {
      const detalle = await obtenerDetalle(item.codigo);
      if (detalle) {
        const campos = extraerCampos(detalle, item.terminoCoincidente);
        if (campos) {
          todasLasFilas.push(campos);
          resumenPorTermino[item.terminoCoincidente] = (resumenPorTermino[item.terminoCoincidente] ?? 0) + 1;
        }
      }
      await sleep(500);
    }
  }

  console.log(`[ConsultaMP] Total filas encontradas: ${todasLasFilas.length}`);

  if (todasLasFilas.length > 0) {
    const csvContent = generarCSV(todasLasFilas);
    await enviarNotificacion(
      todasLasFilas.length,
      CONFIG.ESTADOS,
      resumenPorTermino,
      csvContent
    );
    console.log(`[ConsultaMP] Notificación enviada. ${todasLasFilas.length} resultados.`);
  } else {
    console.log("[ConsultaMP] Sin coincidencias hoy. No se envía notificación.");
  }

  return todasLasFilas.length;
}

// ============================================================
// HANDLER PRINCIPAL — Cron + HTTP trigger manual
// ============================================================
export default {
  // Ejecutado por el Cron Trigger de Cloudflare
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      ejecutarConsulta().catch(async (err) => {
        console.error("[ConsultaMP] Error fatal:", err);
        await enviarNotificacionError(`Error al ejecutar consulta: ${err.message}`);
      })
    );
  },

  // Permite ejecutar manualmente via GET https://tu-worker.workers.dev/run
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/run") {
      ctx.waitUntil(
        ejecutarConsulta().catch(async (err) => {
          console.error("[ConsultaMP] Error fatal:", err);
          await enviarNotificacionError(`Error al ejecutar consulta: ${err.message}`);
        })
      );
      return new Response(JSON.stringify({
        status: "ok",
        message: "Consulta iniciada en background. Revisa ntfy para resultados.",
        timestamp: new Date().toISOString()
      }), {
        headers: { "Content-Type": "application/json" }
      });
    }

    if (url.pathname === "/ping") {
      return new Response(JSON.stringify({
        status: "online",
        worker: "ConsultaMP",
        config: {
          estados: CONFIG.ESTADOS,
          terminos: CONFIG.TERMINOS,
          ntfy_topic: CONFIG.NTFY_TOPIC
        }
      }), {
        headers: { "Content-Type": "application/json" }
      });
    }

    return new Response("ConsultaMP Worker — endpoints: /run (ejecutar ahora) | /ping (estado)", {
      status: 200
    });
  }
};
