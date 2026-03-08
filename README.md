# API MercadoPublico — Cloudflare Worker

Consulta mediante API a [MercadoPublico.cl](https://www.mercadopublico.cl) integrando notificación push diaria a las **08:00 AM**, para términos de búsqueda determinados, los cuales en este caso fueron:

- `moodle`
- `elearning`
- `diseño instruccional`
- `plataforma educativa`
- `diseño de cursos`
- `virtualizacion`
- `web`

## ¿Qué hace?

Este [Cloudflare Worker](https://workers.cloudflare.com/) se ejecuta automáticamente cada día a las 08:00 AM (hora de Santiago de Chile) mediante un **Cron Trigger**. Realiza lo siguiente:

1. Consulta la API pública de MercadoPublico buscando licitaciones en estado `activas` y `publicadas`.
2. Filtra las licitaciones cuyos nombres coincidan con los términos configurados.
3. Obtiene el detalle completo de cada licitación encontrada.
4. Genera un archivo **CSV** con los resultados (código, nombre, fechas, monto, organismo, región, etc.).
5. Envía una **notificación push** vía [ntfy.sh](https://ntfy.sh) con el resumen y el CSV adjunto.

## Arquitectura

```
Cloudflare Cron (08:00 AM Santiago)
        │
        ▼
  Cloudflare Worker (src/index.js)
        │
        ├──► API MercadoPublico.cl  →  Filtra por términos
        │
        └──► ntfy.sh  →  Notificación push al celular/PC
                          + CSV adjunto con resultados
```

## Tecnologías

| Tecnología | Uso |
|---|---|
| [Cloudflare Workers](https://workers.cloudflare.com/) | Ejecución serverless + Cron Trigger |
| [API MercadoPúblico](https://api.mercadopublico.cl) | Fuente de datos de licitaciones |
| [ntfy.sh](https://ntfy.sh) | Notificaciones push gratuitas |
| [Wrangler](https://developers.cloudflare.com/workers/wrangler/) | CLI para despliegue |

## Configuración (`src/index.js`)

Edita el objeto `CONFIG` antes de desplegar:

```js
const CONFIG = {
  TICKET: "TU_TICKET_API",        // Ticket de la API de MercadoPúblico
  ESTADOS: ["activas", "publicadas"],
  TERMINOS: [
    "moodle",
    "elearning",
    "diseño instruccional",
    "plataforma educativa",
    "diseño de cursos",
    "virtualizacion",
    "web"
  ],
  NTFY_TOPIC: "tu-topic-unico",   // Topic de ntfy.sh (debe ser único)
  NTFY_URL: "https://ntfy.sh",
  MAX_PAGINAS: 100,
  MAX_REPETICIONES: 3,
  REINTENTOS: 3,
};
```

> **Nota:** Obtén tu ticket gratuito en [https://api.mercadopublico.cl](https://api.mercadopublico.cl)

## Cron Trigger

El horario está configurado en `wrangler.toml`:

```toml
[triggers]
crons = ["0 11 * * *"]   # 08:00 AM Santiago horario de invierno (UTC-3)
# crons = ["0 12 * * *"] # 08:00 AM Santiago horario de verano  (UTC-4)
```

## Endpoints HTTP (ejecución manual)

| Ruta | Descripción |
|---|---|
| `GET /run` | Ejecuta la consulta en background de forma inmediata |
| `GET /ping` | Retorna el estado y configuración del worker |

## Despliegue

```bash
# Instalar Wrangler
npm install -g wrangler

# Autenticarse en Cloudflare
wrangler login

# Desplegar
wrangler deploy
```

## Campos del CSV generado

| Campo | Descripción |
|---|---|
| `CodigoExterno` | Código único de la licitación |
| `Nombre` | Nombre de la licitación |
| `Termino_Coincidente` | Término de búsqueda que coincidió |
| `FechaInicio` | Fecha de inicio |
| `FechaCierre` | Fecha de cierre |
| `FechaAdjudicacion` | Fecha de adjudicación |
| `MontoEstimado` | Monto estimado (CLP) |
| `Descripcion` | Descripción de la licitación |
| `RegionUnidad` | Región del organismo comprador |
| `NombreOrganismo` | Nombre del organismo comprador |

## Licencia

MIT
