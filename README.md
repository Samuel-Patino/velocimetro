# Velocímetro GPS

Velocímetro web instalable (PWA), pensado para un teléfono fijo en el carro.

**App:** https://samuel-patino.github.io/velocimetro/
**Demo con GPS simulado:** https://samuel-patino.github.io/velocimetro/?demo

## Instalar en iPhone
1. Abre el link en **Safari**.
2. Toca **Compartir** → **Agregar a inicio**.
3. Abre la app desde el ícono y toca **Iniciar**. Acepta la ubicación con **Ubicación exacta** activada.

## Qué incluye
- Diseño oscuro moderno: anillo segmentado con brillo, número grande con transición de dígitos y tarjetas de cristal.
- Carretera en perspectiva que se mueve a tu velocidad real y se curva cuando giras.
- Barra de potencia: aceleración (blanco) y frenado (verde).
- Velocidad con el Doppler del GPS (la medición más precisa del teléfono), con respaldo por distancia/tiempo.
- Señal de límite: tócala para cambiarlo. Si te pasas, todo se tiñe de rojo y suena un aviso (tolerancia +0/+3/+5/+10).
- Viaje: distancia, tiempo en movimiento, promedio y máxima.
- Rumbo, altitud, intensidad de señal GPS y hora.
- Cronómetro 0–100 km/h automático con récord.
- Modo HUD en espejo para el parabrisas, brillo de 3 niveles, pantalla siempre encendida y funciona sin internet.

## Archivos
`index.html`, `styles.css`, `app.js`, `sw.js` (modo sin conexión), `manifest.webmanifest`, `icons/`.
Al publicar cambios, sube la versión de `CACHE` en `sw.js` para que el teléfono descargue la nueva versión.
