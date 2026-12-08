# Velocímetro GPS

Velocímetro web instalable (PWA), pensado para un teléfono fijo en el carro.

**App:** https://samuel-patino.github.io/velocimetro/
**Demo con GPS simulado:** https://samuel-patino.github.io/velocimetro/?demo

## Instalar en iPhone
1. Abre el link en **Safari**.
2. Toca **Compartir** → **Agregar a inicio**.
3. Abre la app desde el ícono: arranca directo. Acepta la ubicación con **Ubicación exacta** activada.

## Qué incluye
- Se abre directamente en el velocímetro, sin pantallas previas.
- Anillo segmentado con brillo, número grande con transición de dígitos y tarjetas de cristal.
- Carretera en perspectiva que se mueve a tu velocidad real y se curva cuando giras.
- Barra de potencia: aceleración (blanco) y frenado (verde).
- Velocidad con el Doppler del GPS (la medición más precisa del teléfono), con respaldo por distancia/tiempo.
- Viaje: distancia, tiempo en movimiento y velocidad máxima. Altitud, rumbo, señal GPS y hora.
- Modo HUD en espejo para el parabrisas, brillo de 3 niveles, pantalla siempre encendida y funciona sin internet.

## Archivos
`index.html`, `styles.css`, `app.js`, `sw.js` (modo sin conexión), `manifest.webmanifest`, `icons/`.
Al publicar cambios, sube la versión de `CACHE` en `sw.js` para que el teléfono descargue la nueva versión.
