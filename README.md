# Velocímetro GPS

Velocímetro web instalable (PWA), pensado para un teléfono fijo en el carro.

**App:** https://samuel-patino.github.io/velocimetro/
**Demo con GPS simulado:** https://samuel-patino.github.io/velocimetro/?demo

## Instalar en iPhone
1. Abre el link en **Safari**.
2. Toca **Compartir** → **Agregar a inicio**.
3. Abre la app desde el ícono y toca **Iniciar**. Acepta la ubicación con **Ubicación exacta** activada.

## Qué incluye
- Velocidad con el Doppler del GPS (la medición más precisa disponible en el teléfono), con respaldo por distancia/tiempo.
- Medidor con arco, marca del límite y número grande; km/h o mph.
- Señal de límite de velocidad: tócala para cambiarlo. Si lo pasas, el número se pone rojo, la pantalla brilla en rojo y suena un aviso (opcional, con tolerancia de +0/+3/+5/+10).
- Viaje: distancia, tiempo en movimiento, promedio y máxima (se guardan hasta que reinicies).
- Rumbo (brújula por GPS), altitud, precisión del GPS y hora.
- Cronómetro 0–100 km/h automático (último y mejor tiempo).
- Modo HUD: imagen en espejo para reflejarla en el parabrisas de noche.
- Brillo de 3 niveles, pantalla siempre encendida y funciona sin internet.
- Calibración opcional (±%) para igualar el tablero del carro.

## Archivos
`index.html`, `styles.css`, `app.js`, `sw.js` (modo sin conexión), `manifest.webmanifest`, `icons/`.
Al publicar cambios, sube la versión de `CACHE` en `sw.js` para que el teléfono descargue la nueva versión.
