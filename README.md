# BA FairPrice · Chau Tourist Tax

App web para turistas extranjeros en Buenos Aires (inglés, portugués, español y alemán).

Muestra la cotización del dólar en vivo (Blue y oficial), busca lugares en Google Maps, ayuda a detectar precios inflados por categoría y barrio, revisa la cuenta del restaurante, simula pagos, explica el traslado desde el aeropuerto con precios fechados, avisa feriados, junta los teléfonos de emergencia, sugiere salidas, parrillas y tango, y da consejos y frases porteñas.

## Contenido

- `index.html`: la app completa (JavaScript puro).
- `styles.css`: los estilos de Tailwind ya armados, así la app se ve bien también sin internet. Si agregás clases nuevas en `index.html`, volvé a generarlo con `npx tailwindcss@3 -i in.css -o styles.css --minify` (content: index.html).
- `manifest.webmanifest`, `sw.js` e íconos: para instalarla en el celular.
- `_headers`: encabezados para el hosting.
- `supabase/`: funciones y migración del pase pago con Polar (activación automática al volver del pago).

La app cobra el pase (`FREE_MODE = false`): cada dispositivo tiene 15 usos gratis (`FREE_USES`) y el pase de 7 días a 10 USD (`PASS_DAYS`, `PASS_PRICE_USD`).
