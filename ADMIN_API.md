# Admin API

Todas las rutas exigen `Authorization: Bearer <ADMIN_TOKEN>` (variable de entorno
del proceso Next, mínimo 32 caracteres, comparada en tiempo constante).

Errores comunes a todas:

| Código | Cuerpo | Cuándo |
| --- | --- | --- |
| 401 | `{"error":"Unauthorized"}` + `WWW-Authenticate: Bearer` | falta el token o no coincide |
| 503 | `{"error":"Admin API not configured"}` | `ADMIN_TOKEN` sin definir o < 32 caracteres |
| 405 | `{"error":"Method not allowed"}` + `Allow` | método no soportado |
| 400 | `{"error":"<motivo>"}` | parámetros inválidos |
| 500 | `{"error":"Internal server error"}` | error de BD |

Precios en EUR. `unitPrice` = precio del artículo en lineal; `bulkPrice` = precio
por unidad de referencia (`referenceFormat`: `kg`, `L`, `ud`…). Los ids de producto
son `Product.id` (UUID); donde se indica, también vale el `externalId` de Mercadona.

## GET /api/admin/changes

Query: `days` (1–365, def. 7), `limit` (1–100, def. 20), `direction` (`up` | `down`,
opcional; sin él ordena por |%|).
Productos cuyo último precio se registró en los últimos `days` días, comparado con el
precio que tenían hace `days` días. Orden por `changePercent`.

```json
{
  "days": 7, "direction": "down", "since": "2026-11-29T11:45:16.843Z",
  "changes": [{
    "id": "3333…", "externalId": "1003", "displayName": "Aceite de oliva virgen extra",
    "referenceFormat": "L", "image": "https://…",
    "previousPrice": 9.5, "currentPrice": 7.95, "change": -1.55, "changePercent": -16.32,
    "previousBulkPrice": 9.5, "currentBulkPrice": 7.95,
    "previousAt": "2026-11-06T11:45:00.874Z", "changedAt": "2026-12-03T11:45:00.874Z"
  }]
}
```

## GET /api/admin/cheapest

Query: `query` (obligatorio), `sort` (`bulk` def. = por kg/L/ud, `unit` = precio de
lineal), `limit` (1–50, def. 10), `format` (opcional, filtra `referenceFormat`, p.ej. `kg`).

```json
{ "query": "leche", "sort": "bulk", "results": [{
  "id": "2222…", "externalId": "1002", "displayName": "Leche semidesnatada Hacendado",
  "referenceFormat": "L", "image": "https://…", "unitPrice": 0.79, "bulkPrice": 0.79,
  "recordedAt": "2026-12-05T11:45:00.874Z" }] }
```

## POST /api/admin/basket

Body: `{"ids": ["<uuid o externalId>", …], "weeks": 12}` — 1–100 ids, `weeks` 1–52
(def. 12). Repetir un id cuenta como cantidad 2. Coste con `unitPrice`. `weekly` da el
coste al final de cada una de las últimas `weeks` semanas (la última = ahora);
`complete:false` si algún producto aún no tenía precio en esa fecha.

```json
{
  "total": 16.89, "currency": "EUR",
  "items": [{ "id": "3333…", "externalId": "1003", "displayName": "Aceite…",
    "referenceFormat": "L", "deleted": false, "quantity": 2, "unitPrice": 7.95,
    "bulkPrice": 7.95, "subtotal": 15.9, "priceRecordedAt": "2026-12-03T11:45:00.874Z" }],
  "missing": ["nope"],
  "weekly": [{ "weekEnding": "2026-11-15T11:45:24.053Z", "total": 19.89, "complete": true }],
  "changeOverPeriod": -3, "changeOverPeriodPercent": -15.08
}
```

## /api/admin/watchlist

- `GET` → lista; `belowTarget` = `currentPrice <= targetPrice` (unitPrice). Los que
  están por debajo van primero.
  ```json
  { "items": [{ "id": 2, "productId": "1111…", "externalId": "1001",
    "displayName": "Leche entera Hacendado", "referenceFormat": "L", "image": "https://…",
    "deleted": false, "targetPrice": 1, "currentPrice": 0.99, "currentBulkPrice": 0.99,
    "priceRecordedAt": "2026-12-04T11:45:00.874Z", "belowTarget": true,
    "difference": -0.01, "createdAt": "2026-12-06T11:45:24.102Z" }],
    "belowTargetCount": 1 }
  ```
- `POST` body `{"productId": "<uuid o externalId>", "targetPrice": 1.0}` → upsert.
  `201 {"item": {…}, "created": true}` o `200 {"item": {…}, "created": false}`.
  `400` si `targetPrice` no es número > 0; `404 {"error":"Product not found"}`.
- `DELETE ?productId=<uuid o externalId>` (o body `{"productId": …}`) →
  `200 {"deleted": true, "productId": "<uuid>"}`; `404 {"error":"Not in watchlist"}`.

## GET /api/admin/scraper/status

Query: `lines` (0–500, def. 50) líneas finales del `load-data-*.log` más reciente.

```json
{
  "running": true,
  "lock": { "pid": 79304, "startedAt": "2026-12-06T03:00:00Z", "source": "cron" },
  "lastRun": {
    "state": "running", "pid": 79304, "source": "cron",
    "startedAt": "2026-12-06T03:00:00.000Z", "updatedAt": "…", "finishedAt": null,
    "totalUrls": 5000, "processed": 1200, "newProducts": 3, "updatedProducts": 5,
    "updatedPrices": 40, "deletedProducts": 1, "invalidUrls": 0,
    "errorCount": 1, "lastErrors": ["2026-12-06T03:10:00Z Error processing product 123: …"],
    "error": null, "durationSec": 600
  },
  "log": { "file": "load-data-20261206-0300.log", "modifiedAt": "…", "lines": ["…"] }
}
```

`state`: `running` | `success` | `failed` (una ejecución que murió sin cerrar se ve como
`failed` con `error: "interrupted"`). `lastRun` es `null` hasta la primera ejecución con
este código; `log` es `null` si no hay logs. `lock` es `null` cuando no hay ejecución viva
(`running` puede ser `true` con `lock: null` durante los 60 s siguientes a un `run`).

## POST /api/admin/scraper/run

Lanza `scripts/wrapper-load-data.sh` desacoplado del proceso web.
`202 {"started": true, "startedAt": "…", "statusUrl": "/api/admin/scraper/status"}`;
`409 {"error": "Scraper already running", "lock": {…} | null}`;
`500 {"error": "Could not start scraper"}`. El propio scraper toma un lock, así que
cron y API nunca corren a la vez.

## Otras rutas tocadas

- `POST /api/update-product` — ahora admin-only (mismo token). Body
  `{"data": {"id": "<uuid>"}, "originalData": <JSON de producto de Mercadona>}` →
  `200 {"message":"Product updated","priceUpdated":…,"nameUpdated":…,"imageUpdated":…}`,
  `404` si el producto no existe.
- `POST /api/refresh-product/<uuid>` — pública y sin cuerpo: el servidor consulta a
  Mercadona y guarda los cambios (como mucho una vez cada 10 min por producto). La usa la
  página de producto en lugar de la antigua llamada a `update-product`.

## Variables de entorno

- `ADMIN_TOKEN` (obligatoria para la API admin; `openssl rand -hex 32`).
- `SCRAPER_LOG_DIR` (opcional, def. `<cwd>/logs`) — dónde están lock, status y logs.
- `SCRAPER_WRAPPER` (opcional, def. `<cwd>/scripts/wrapper-load-data.sh`).
