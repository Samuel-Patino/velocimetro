/* Velocímetro GPS v2 — app.js */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  // ---------- Constantes ----------
  const MS_TO = { kmh: 3.6, mph: 2.2369362920544 };            // m/s → unidad
  const DIST = { kmh: { f: 0.001, u: 'km' }, mph: { f: 0.000621371192, u: 'mi' } };
  const GAUGE_MAX = { kmh: 180, mph: 120 };
  const LIMIT_PRESETS = { kmh: [30, 40, 50, 60, 80, 90, 100, 120], mph: [25, 30, 35, 45, 55, 65, 70, 75] };
  const ACC_TARGET = { kmh: 100, mph: 60 };
  const DIM_LEVELS = [0, 0.35, 0.6];
  const SEGMENTS = 60;
  const STOP_MS = 0.28;            // < ~1 km/h se muestra 0 (ruido GPS)
  const STALE_MS = 5000;           // sin datos → señal perdida
  const DEMO = /[?&]demo\b/.test(location.search);

  // ---------- Estado persistente ----------
  const load = (k, d) => {
    try { return Object.assign({}, d, JSON.parse(localStorage.getItem(k) || '{}')); }
    catch (e) { return Object.assign({}, d); }
  };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sin espacio */ } };
  const newTrip = () => ({ dist: 0, moving: 0, max: 0, start: Date.now() });

  const S = load('vel.settings', { unit: 'kmh', limit: 80, tolerance: 0, sound: true, calib: 0, dim: 0, started: false });
  let T = load('vel.trip', newTrip());
  let A = load('vel.accel', { last: null, best: null, unit: S.unit });
  if (A.unit !== S.unit) A = { last: null, best: null, unit: S.unit };

  const saveSettings = () => save('vel.settings', S);
  const saveTrip = () => save('vel.trip', T);
  const saveAcc = () => save('vel.accel', A);

  // ---------- Estado en vivo ----------
  let target = 0;          // velocidad medida (m/s, calibrada)
  let shown = 0;           // velocidad animada (m/s)
  let last = null;
  let lastFixAt = 0;
  let accuracy = null;
  let headingDeg = null, prevHeading = null;
  let altitude = null;
  let accel = 0, accelShown = 0;   // m/s²
  let yaw = 0;                     // °/s (giro)
  let watchId = null;
  const derivedBuf = [];
  let acc = { armed: false, t0: null, prevSpd: 0, prevT: 0 };

  // ---------- Utilidades ----------
  const toRad = (d) => d * Math.PI / 180;
  const pad = (n) => String(n).padStart(2, '0');
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const median = (arr) => { const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371008.8;
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function bearing(lat1, lon1, lat2, lon2) {
    const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) - Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  const CARD = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  const cardinal = (h) => CARD[Math.round(h / 45) % 8];
  const fmtDur = (s) => {
    s = Math.floor(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`;
  };

  // =========================================================
  //  Dial (anillo segmentado)
  // =========================================================
  const NS = 'http://www.w3.org/2000/svg';
  const CX = 200, CY = 200, A0 = 135, SWEEP = 270;
  const polar = (r, deg) => [CX + r * Math.cos(toRad(deg)), CY + r * Math.sin(toRad(deg))];
  const arcPath = (r, a0, a1) => {
    const [x0, y0] = polar(r, a0), [x1, y1] = polar(r, a1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  let segEls = [], lblEls = [], litCount = -1, lastDialV = -1;

  function buildDial() {
    const max = GAUGE_MAX[S.unit];
    $('glowArc').setAttribute('d', arcPath(159, A0, A0 + SWEEP));
    $('fineTrack').setAttribute('d', arcPath(139, A0, A0 + SWEEP));
    $('fineArc').setAttribute('d', arcPath(139, A0, A0 + SWEEP));

    const segs = $('segs');
    segs.textContent = '';
    segEls = [];
    for (let i = 0; i < SEGMENTS; i++) {
      const a = A0 + SWEEP * (i + 0.5) / SEGMENTS;
      const [x0, y0] = polar(151, a), [x1, y1] = polar(167, a);
      const ln = document.createElementNS(NS, 'line');
      ln.setAttribute('x1', x0.toFixed(2)); ln.setAttribute('y1', y0.toFixed(2));
      ln.setAttribute('x2', x1.toFixed(2)); ln.setAttribute('y2', y1.toFixed(2));
      ln.setAttribute('class', 'seg');
      segs.appendChild(ln);
      segEls.push(ln);
    }

    const lbls = $('labels');
    lbls.textContent = '';
    lblEls = [];
    for (let v = 0; v <= max; v += 20) {
      const [x, y] = polar(190, A0 + SWEEP * v / max);
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', x.toFixed(1)); t.setAttribute('y', y.toFixed(1));
      t.setAttribute('class', 'lbl');
      t.textContent = v;
      lbls.appendChild(t);
      lblEls.push({ v, el: t, on: false });
    }
    litCount = -1; lastDialV = -1;
    updateLimitUI();
  }

  function setDial(v) {
    const max = GAUGE_MAX[S.unit];
    const vv = clamp(v, 0, max);
    if (Math.abs(vv - lastDialV) < 0.02) return;
    lastDialV = vv;
    const f = vv / max;
    const dash = `${(f * 1000).toFixed(1)} 1000`;
    const fine = $('fineArc');
    fine.style.strokeDasharray = dash;
    fine.style.opacity = f < 0.003 ? 0 : 1;
    const glow = $('glowArc');
    glow.style.strokeDasharray = dash;
    glow.style.opacity = f < 0.003 ? 0 : 0.42;

    const n = vv < 0.5 ? 0 : Math.max(1, Math.round(f * SEGMENTS));
    if (n !== litCount) {
      litCount = n;
      for (let i = 0; i < SEGMENTS; i++) {
        const cls = i < n - 1 ? 'seg on' : i === n - 1 ? 'seg on head' : 'seg';
        if (segEls[i].getAttribute('class') !== cls) segEls[i].setAttribute('class', cls);
      }
    }
    for (const l of lblEls) {
      const on = vv > 0.5 && l.v <= vv;
      if (on !== l.on) { l.on = on; l.el.setAttribute('class', on ? 'lbl on' : 'lbl'); }
    }
  }

  function updateLimitUI() {
    const lim = S.limit, max = GAUGE_MAX[S.unit];
    const btn = $('limitBtn'), dot = $('limitDot');
    if (lim > 0) {
      btn.classList.remove('off');
      $('limitVal').textContent = lim;
      const [x, y] = polar(177, A0 + SWEEP * clamp(lim, 0, max) / max);
      dot.setAttribute('cx', x.toFixed(2)); dot.setAttribute('cy', y.toFixed(2));
      dot.classList.toggle('hidden', lim > max);
      $('hudLimit').textContent = lim;
      $('hudLimit').classList.remove('off');
    } else {
      btn.classList.add('off');
      $('limitVal').innerHTML = 'SIN<br>LÍMITE';
      dot.classList.add('hidden');
      $('hudLimit').classList.add('off');
    }
    $('limitEdit').textContent = lim > 0 ? lim : '—';
    document.querySelectorAll('.preset').forEach((b) => b.classList.toggle('on', +b.dataset.v === lim));
  }

  // =========================================================
  //  Número con transición de dígitos
  // =========================================================
  const speedEl = $('speed'), hudSpeedEl = $('hudSpeed');
  let curStr = '';
  function setSpeedDigits(n) {
    const str = String(n);
    if (str === curStr) return;
    const up = curStr === '' || n > +curStr;
    if (str.length !== curStr.length) {
      speedEl.textContent = '';
      for (const ch of str) {
        const slot = document.createElement('span');
        slot.className = 'digit';
        const s = document.createElement('span');
        s.textContent = ch;
        if (curStr !== '') s.className = 'in-fade';
        slot.appendChild(s);
        speedEl.appendChild(slot);
      }
    } else {
      const slots = speedEl.children;
      for (let i = 0; i < str.length; i++) {
        if (str[i] === curStr[i]) continue;
        const slot = slots[i];
        slot.querySelectorAll('.out-up, .out-down').forEach((e) => e.remove());
        const old = slot.lastElementChild;
        if (old) {
          old.className = up ? 'out-up' : 'out-down';
          old.addEventListener('animationend', () => old.remove(), { once: true });
        }
        const s = document.createElement('span');
        s.textContent = str[i];
        s.className = up ? 'in-up' : 'in-down';
        slot.appendChild(s);
      }
    }
    curStr = str;
    hudSpeedEl.textContent = str;
  }

  // =========================================================
  //  Carretera en perspectiva
  // =========================================================
  const road = { cv: $('road'), ctx: null, W: 0, H: 0, off: 0, k: 0, rgb: [79, 125, 255], over: 0 };
  road.ctx = road.cv.getContext('2d');
  const DASH = 3, PERIOD = 10;
  const COLORS = { normal: [79, 125, 255], near: [255, 176, 32], over: [255, 59, 59], stale: [91, 97, 107] };

  function sizeRoad() {
    const r = road.cv.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    road.W = r.width; road.H = r.height;
    road.cv.width = Math.max(1, Math.round(r.width * dpr));
    road.cv.height = Math.max(1, Math.round(r.height * dpr));
    road.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if ('ResizeObserver' in window) new ResizeObserver(sizeRoad).observe(road.cv);
  else window.addEventListener('resize', sizeRoad);

  function drawRoad(dt, vms, state) {
    const { ctx, W, H } = road;
    if (W < 2 || H < 2) return;
    ctx.clearRect(0, 0, W, H);

    road.off = (road.off + vms * dt) % PERIOD;
    const kT = state === 'stale' || vms < 2 ? 0 : clamp(toRad(yaw) / Math.max(vms, 4), -0.005, 0.005) * 0.7;
    road.k += (kT - road.k) * (1 - Math.exp(-dt / 0.9));
    const tc = COLORS[state] || COLORS.normal;
    const kc = 1 - Math.exp(-dt / 0.35);
    road.rgb = road.rgb.map((c, i) => lerp(c, tc[i], kc));
    road.over = lerp(road.over, state === 'over' ? 1 : 0, kc);
    const [ar, ag, ab] = road.rgb.map(Math.round);

    const zN = 6, zF = 160;
    const yH = H * 0.02, cx = W / 2;
    const S0 = Math.min(W * 0.52, H * 1.7) / 3.6;
    const Y = (z) => yH + (H - yH) * (zN / z);
    const SC = (z) => S0 * zN / z;
    const SX = (X, z) => cx + (X + 0.5 * road.k * z * z) * SC(z);
    const fade = (z) => Math.pow(clamp(1 - (z - zN) / (zF * 0.55), 0, 1), 1.4);
    const zs = (n) => Array.from({ length: n + 1 }, (_, i) => zN * Math.pow(zF / zN, i / n));

    // Superficie
    const Z = zs(36);
    const g = ctx.createLinearGradient(0, yH, 0, H);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(1, 'rgba(160,175,200,0.07)');
    ctx.fillStyle = g;
    ctx.beginPath();
    Z.forEach((z, i) => { const x = SX(-5.6, z), y = Y(z); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    for (let i = Z.length - 1; i >= 0; i--) ctx.lineTo(SX(5.6, Z[i]), Y(Z[i]));
    ctx.closePath(); ctx.fill();

    // Carril propio (trayectoria resaltada)
    const pg = ctx.createLinearGradient(0, H, 0, Y(42));
    pg.addColorStop(0, `rgba(${ar},${ag},${ab},0.34)`);
    pg.addColorStop(1, `rgba(${ar},${ag},${ab},0)`);
    ctx.fillStyle = pg;
    const PZ = zs(24).filter((z) => z <= 60);
    ctx.beginPath();
    PZ.forEach((z, i) => { const x = SX(-1.35, z), y = Y(z); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    for (let i = PZ.length - 1; i >= 0; i--) ctx.lineTo(SX(1.35, PZ[i]), Y(PZ[i]));
    ctx.closePath(); ctx.fill();

    // Líneas
    const lr = Math.round(lerp(225, 255, road.over)), lg = Math.round(lerp(232, 90, road.over)), lb = Math.round(lerp(245, 90, road.over));
    const quad = (X, w, z1, z2, a) => {
      if (a <= 0.01) return;
      ctx.fillStyle = `rgba(${lr},${lg},${lb},${a})`;
      ctx.beginPath();
      ctx.moveTo(SX(X - w, z1), Y(z1)); ctx.lineTo(SX(X + w, z1), Y(z1));
      ctx.lineTo(SX(X + w, z2), Y(z2)); ctx.lineTo(SX(X - w, z2), Y(z2));
      ctx.closePath(); ctx.fill();
    };
    // Bordes continuos
    for (const X of [-5.4, 5.4]) {
      for (let i = 0; i < Z.length - 1; i++) quad(X, 0.08, Z[i], Z[i + 1], 0.55 * fade(Z[i]));
    }
    // Divisorias discontinuas (se mueven con la velocidad real)
    for (const X of [-1.8, 1.8]) {
      for (let z = -road.off; z < zF * 0.6; z += PERIOD) {
        const z1 = Math.max(zN, z), z2 = z + DASH;
        if (z2 <= zN) continue;
        quad(X, 0.075, z1, (z1 + z2) / 2, 0.75 * fade(z1));
        quad(X, 0.075, (z1 + z2) / 2, z2, 0.75 * fade(z2));
      }
    }

    // Marcador del carro
    const zp = zN + 3.2, px = SX(0, zp), py = Y(zp), s = SC(zp) * 0.62;
    const rg = ctx.createRadialGradient(px, py, 0, px, py, s * 1.9);
    rg.addColorStop(0, `rgba(${ar},${ag},${ab},0.55)`);
    rg.addColorStop(1, `rgba(${ar},${ag},${ab},0)`);
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.ellipse(px, py, s * 1.9, s * 0.8, 0, 0, Math.PI * 2); ctx.fill();
    const tilt = road.k * 900;   // gira levemente en las curvas
    ctx.save();
    ctx.translate(px, py - s * 0.15);
    ctx.rotate(toRad(clamp(tilt, -14, 14)));
    ctx.scale(1, 0.62);
    const cg = ctx.createLinearGradient(0, -s, 0, s);
    cg.addColorStop(0, '#ffffff'); cg.addColorStop(1, '#c9d3e6');
    ctx.fillStyle = cg;
    ctx.shadowColor = `rgba(${ar},${ag},${ab},0.9)`;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(0, -s); ctx.lineTo(s * 0.78, s * 0.75); ctx.lineTo(0, s * 0.36); ctx.lineTo(-s * 0.78, s * 0.75);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  // =========================================================
  //  GPS
  // =========================================================
  function onPos(p) {
    const c = p.coords;
    const t = p.timestamp || Date.now();
    lastFixAt = performance.now();
    accuracy = c.accuracy;

    let dt = 0, d = 0;
    if (last) {
      dt = (t - last.t) / 1000;
      if (dt <= 0) return;
      d = haversine(last.lat, last.lon, c.latitude, c.longitude);
    }

    // 1) Velocidad Doppler del GPS (la más precisa). iOS envía -1 si no es válida.
    let spd = null, doppler = false;
    if (typeof c.speed === 'number' && isFinite(c.speed) && c.speed >= 0) { spd = c.speed; doppler = true; }

    // 2) Respaldo: distancia / tiempo, con mediana para quitar ruido.
    if (spd === null && last && dt < 10 && c.accuracy <= 50) {
      const raw = d / dt;
      derivedBuf.push(raw);
      if (derivedBuf.length > 3) derivedBuf.shift();
      spd = median(derivedBuf);
      if (d < Math.min(c.accuracy, 20) * 0.5 && raw < 1.5) spd = 0;
    }
    if (spd === null) spd = last ? last.spd / (1 + S.calib / 100) : 0;
    if (spd < STOP_MS) spd = 0;
    spd *= 1 + S.calib / 100;

    // Distancia y tiempo en movimiento
    if (last && dt < 30 && c.accuracy <= 50 && (spd > 0.5 || last.spd > 0.5)) {
      T.dist += doppler ? ((spd + last.spd) / 2) * dt : d;
      T.moving += dt;
    }

    // Máxima (filtra picos imposibles > 15 m/s²)
    const plausible = !last || Math.abs(spd - last.spd) / dt < 15;
    if (c.accuracy <= 25 && plausible && spd > T.max) T.max = spd;

    // Aceleración longitudinal
    if (last && dt >= 0.3 && dt <= 4 && plausible) accel = accel * 0.35 + clamp((spd - last.spd) / dt, -12, 12) * 0.65;
    else if (!last || dt > 4) accel = 0;

    // Rumbo y giro
    if (spd > 1.4) {
      if (typeof c.heading === 'number' && isFinite(c.heading) && c.heading >= 0) headingDeg = c.heading;
      else if (last && d > 12) headingDeg = bearing(last.lat, last.lon, c.latitude, c.longitude);
    }
    if (spd > 3 && headingDeg != null && prevHeading != null && dt > 0 && dt <= 4) {
      const dh = ((headingDeg - prevHeading + 540) % 360) - 180;
      yaw = yaw * 0.4 + (dh / dt) * 0.6;
    } else yaw *= 0.4;
    prevHeading = spd > 1.4 ? headingDeg : null;

    if (typeof c.altitude === 'number' && isFinite(c.altitude)) altitude = c.altitude;

    accelUpdate(spd, t);
    target = spd;
    last = { lat: c.latitude, lon: c.longitude, t, spd };
    renderStats();
  }

  function onErr(e) {
    if (e.code === 1) {
      $('startOverlay').classList.remove('hidden');
      $('startErr').innerHTML = 'Permiso de ubicación denegado. En iPhone: Ajustes → Privacidad y seguridad → Localización → Sitios web de Safari → <b>Al usar la app</b> y activa <b>Ubicación exacta</b>. Luego vuelve a abrir la app.';
      watchId = null;
    }
  }

  function startGPS() {
    if (DEMO) { startDemo(); return; }
    if (!('geolocation' in navigator)) { $('startErr').textContent = 'Este navegador no tiene GPS disponible.'; return; }
    if (watchId !== null) return;
    watchId = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }

  // ---------- 0–100 km/h (0–60 mph) ----------
  function accelUpdate(spd, t) {
    const goal = ACC_TARGET[S.unit] / MS_TO[S.unit];
    const startThr = 0.5;
    if (spd < startThr) { acc = { armed: true, t0: null, prevSpd: spd, prevT: t }; return; }
    if (acc.armed && acc.t0 === null && spd > acc.prevSpd) {
      const f = clamp((startThr - acc.prevSpd) / (spd - acc.prevSpd), 0, 1);
      acc.t0 = acc.prevT + f * (t - acc.prevT);
      acc.armed = false;
    }
    if (acc.t0 !== null) {
      if (spd >= goal) {
        const f = spd > acc.prevSpd ? clamp((goal - acc.prevSpd) / (spd - acc.prevSpd), 0, 1) : 1;
        const secs = (acc.prevT + f * (t - acc.prevT) - acc.t0) / 1000;
        if (secs > 1.5 && secs < 60) {
          const best = !A.best || secs < A.best;
          A.last = secs;
          if (best) A.best = secs;
          A.unit = S.unit;
          saveAcc();
          const cell = $('accCell');
          cell.classList.remove('flash'); void cell.offsetWidth; cell.classList.add('flash');
          toast(`${S.unit === 'mph' ? '0–60 mph' : '0–100 km/h'}: ${secs.toFixed(1)} s${best ? ' · récord' : ''}`);
        }
        acc.t0 = null;
      } else if (spd < acc.prevSpd - 2.5 || (t - acc.t0) > 60000) {
        acc.t0 = null;
      }
    }
    acc.prevSpd = spd;
    acc.prevT = t;
  }

  // =========================================================
  //  Bucle de animación
  // =========================================================
  const els = { app: $('app'), hud: $('hud'), edge: $('edge'), gps: $('gps'), gpsText: $('gpsText'), power: $('powerFill') };
  let prevTs = performance.now(), overState = false, nearState = false, lastBeep = 0, sfShown = -1, stateName = 'normal';

  function frame(ts) {
    const dt = Math.min(2, Math.max(0, (ts - prevTs) / 1000));
    prevTs = ts;
    shown += (target - shown) * (1 - Math.exp(-dt / 0.22));
    if (Math.abs(target - shown) < 0.003) shown = target;

    const f = MS_TO[S.unit], max = GAUGE_MAX[S.unit];
    const v = shown * f;
    setSpeedDigits(Math.round(v));
    setDial(v);

    // Señal GPS
    const now = performance.now();
    const stale = lastFixAt > 0 && now - lastFixAt > STALE_MS;
    let gpsCls = 'searching', gpsTxt = 'Buscando';
    if (stale) { gpsCls = 'lost q0'; gpsTxt = 'Sin señal'; }
    else if (lastFixAt > 0 && accuracy != null) {
      gpsCls = accuracy <= 6 ? 'q4' : accuracy <= 12 ? 'q3' : accuracy <= 30 ? 'q2' : 'q1';
      gpsTxt = S.unit === 'mph' ? `±${Math.round(accuracy * 3.28084)} ft` : `±${Math.round(accuracy)} m`;
    }
    if (els.gps.dataset.cls !== gpsCls) { els.gps.className = 'pill gps ' + gpsCls; els.gps.dataset.cls = gpsCls; }
    if (els.gpsText.textContent !== gpsTxt) els.gpsText.textContent = gpsTxt;
    els.app.classList.toggle('stale', stale);

    // Alerta de límite (con la velocidad medida, no la animada)
    const vt = Math.round(target * f);
    const lim = S.limit, thr = lim + S.tolerance;
    const over = !stale && lim > 0 && (overState ? vt >= thr : vt > thr);
    const near = !over && !stale && lim > 0 && vt >= lim;
    if (over !== overState) {
      overState = over;
      els.app.classList.toggle('over', over);
      els.hud.classList.toggle('over', over);
      els.edge.classList.toggle('on', over);
      if (over) { beep(); lastBeep = now; }
    } else if (over && now - lastBeep > 8000) { beep(); lastBeep = now; }
    if (near !== nearState) { nearState = near; els.app.classList.toggle('near', near); }
    stateName = stale ? 'stale' : over ? 'over' : near ? 'near' : 'normal';

    // Brillo ambiental según velocidad
    const sf = Math.round(clamp(v / max, 0, 1) * 50) / 50;
    if (sf !== sfShown) { sfShown = sf; els.app.style.setProperty('--sf', sf); }

    // Barra de potencia: aceleración (blanco) / frenado (verde), escala ±0.45 g
    accelShown += ((stale ? 0 : accel) - accelShown) * (1 - Math.exp(-dt / 0.3));
    const pf = clamp(accelShown / 9.81 / 0.45, -1, 1);
    const w = Math.abs(pf) * 50;
    els.power.style.width = `${w.toFixed(2)}%`;
    els.power.style.left = `${(pf >= 0 ? 50 : 50 - w).toFixed(2)}%`;
    els.power.classList.toggle('regen', pf < 0);

    drawRoad(dt, stale ? 0 : shown, stateName);
    requestAnimationFrame(frame);
  }

  function renderStats() {
    const f = MS_TO[S.unit], du = DIST[S.unit];
    const dist = T.dist * du.f;
    $('stDist').textContent = dist < 100 ? dist.toFixed(2) : dist.toFixed(1);
    $('stTime').textContent = fmtDur(T.moving);
    $('stAvg').textContent = T.moving > 5 ? Math.round((T.dist / T.moving) * f) : 0;
    $('stMax').textContent = Math.round(T.max * f);
    $('stAlt').textContent = altitude == null ? '—' : Math.round(S.unit === 'mph' ? altitude * 3.28084 : altitude).toLocaleString('es-CO');

    const cell = $('accCell');
    if (acc.t0 !== null) {
      cell.classList.add('running');
      $('stAcc').textContent = ((Date.now() - acc.t0) / 1000).toFixed(1);
      $('stAccU').textContent = 's';
    } else {
      cell.classList.remove('running');
      $('stAcc').textContent = A.last ? A.last.toFixed(1) : '—';
      $('stAccU').textContent = A.last ? 's' : '';
    }
    $('stAccBest').textContent = A.best && A.best !== A.last ? `★ ${A.best.toFixed(1)}` : (A.best ? '★' : '');

    const hd = $('heading'), cp = $('compass');
    if (headingDeg == null) { hd.textContent = '—'; cp.classList.add('none'); }
    else {
      hd.textContent = `${cardinal(headingDeg)} ${Math.round(headingDeg)}°`;
      cp.classList.remove('none');
      $('compassArrow').style.transform = `rotate(${headingDeg}deg)`;
    }
  }

  function applyUnits() {
    const u = S.unit === 'mph' ? 'mph' : 'km/h';
    $('unit').textContent = u;
    $('hudUnit').textContent = u;
    document.querySelectorAll('.u-speed').forEach((e) => { e.textContent = u; });
    $('stDistU').textContent = DIST[S.unit].u;
    $('stAltU').textContent = S.unit === 'mph' ? 'ft' : 'm';
    $('accLabel').textContent = S.unit === 'mph' ? '0–60' : '0–100';
    buildPresets();
    buildDial();
    renderStats();
    curStr = '';
  }

  function tickClock() {
    $('clock').textContent = new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
  }

  // =========================================================
  //  Sonido
  // =========================================================
  let ac = null;
  function unlockAudio() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'transient'; } catch (e) { /* no soportado */ }
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return;
    if (!ac) ac = new C();
    if (ac.state === 'suspended') ac.resume();
    const b = ac.createBuffer(1, 1, 22050), s = ac.createBufferSource();
    s.buffer = b; s.connect(ac.destination); s.start(0);
  }
  function beep() {
    if (!S.sound || !ac) return;
    if (ac.state === 'suspended') ac.resume();
    const t = ac.currentTime + 0.02;
    [[0, 880], [0.16, 1318.5]].forEach(([o, hz]) => {
      const osc = ac.createOscillator(), g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, t + o);
      g.gain.exponentialRampToValueAtTime(0.55, t + o + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + o + 0.16);
      osc.connect(g); g.connect(ac.destination);
      osc.start(t + o); osc.stop(t + o + 0.18);
    });
  }

  // ---------- Pantalla siempre encendida ----------
  let wakeLock = null;
  async function keepAwake() {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) { /* requiere interacción o no soportado */ }
  }

  // =========================================================
  //  Interfaz
  // =========================================================
  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  function applyDim() {
    $('dim').style.opacity = DIM_LEVELS[S.dim] || 0;
    $('dimBadge').classList.toggle('on', S.dim > 0);
  }
  function applySound() { $('btnSound').classList.toggle('muted', !S.sound); }
  function syncSegments() {
    document.querySelectorAll('.seg[data-setting]').forEach((seg) => {
      const val = String(S[seg.dataset.setting]);
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.value === val));
    });
    $('calVal').textContent = (S.calib > 0 ? '+' : '') + S.calib.toFixed(1);
  }

  function buildPresets() {
    const box = $('limitPresets');
    box.textContent = '';
    LIMIT_PRESETS[S.unit].forEach((v) => {
      const b = document.createElement('button');
      b.className = 'preset';
      b.dataset.v = v;
      b.textContent = v;
      b.addEventListener('click', () => { setLimit(v); closeSheets(); toast(`Límite ${v} ${S.unit === 'mph' ? 'mph' : 'km/h'}`); });
      box.appendChild(b);
    });
  }
  function setLimit(v) { S.limit = clamp(v, 0, 250); saveSettings(); updateLimitUI(); }

  function openSheet(id) { $(id).classList.add('open'); }
  function closeSheets() { document.querySelectorAll('.sheet.open').forEach((s) => s.classList.remove('open')); }

  let cfResolve = null;
  function ask(title, text, okText) {
    $('cfTitle').textContent = title;
    $('cfText').textContent = text;
    $('cfYes').textContent = okText;
    openSheet('confirmSheet');
    return new Promise((res) => { cfResolve = res; });
  }
  function answer(v) { $('confirmSheet').classList.remove('open'); if (cfResolve) { cfResolve(v); cfResolve = null; } }

  async function resetTrip() {
    if (!(await ask('¿Reiniciar el viaje?', 'Se borran distancia, tiempo, promedio y máxima.', 'Reiniciar'))) return;
    T = newTrip();
    saveTrip();
    renderStats();
    toast('Viaje reiniciado');
  }

  function bind() {
    $('btnStart').addEventListener('click', () => {
      S.started = true;
      saveSettings();
      unlockAudio();
      keepAwake();
      $('startErr').textContent = '';
      $('startOverlay').classList.add('hidden');
      startGPS();
    });

    // Primer toque: habilita audio y pantalla encendida (iOS lo exige)
    document.addEventListener('pointerdown', () => { unlockAudio(); keepAwake(); }, { passive: true });

    $('btnReset').addEventListener('click', resetTrip);
    $('btnResetTrip').addEventListener('click', () => { closeSheets(); resetTrip(); });
    $('btnResetAcc').addEventListener('click', async () => {
      closeSheets();
      if (!(await ask('¿Borrar tiempos 0–100?', 'Se borran el último tiempo y el récord.', 'Borrar'))) return;
      A = { last: null, best: null, unit: S.unit };
      saveAcc();
      renderStats();
    });
    $('cfYes').addEventListener('click', () => answer(true));
    $('cfNo').addEventListener('click', () => answer(false));

    $('btnHud').addEventListener('click', () => $('hud').classList.add('on'));
    $('hud').addEventListener('click', () => $('hud').classList.remove('on'));

    $('btnDim').addEventListener('click', () => {
      S.dim = (S.dim + 1) % DIM_LEVELS.length;
      saveSettings(); applyDim(); syncSegments();
      toast(`Brillo ${Math.round((1 - DIM_LEVELS[S.dim]) * 100)} %`);
    });
    $('btnSound').addEventListener('click', () => {
      S.sound = !S.sound; saveSettings(); applySound(); syncSegments();
      toast(S.sound ? 'Alerta sonora activada' : 'Alerta sonora en silencio');
      if (S.sound) { unlockAudio(); beep(); }
    });
    $('btnSettings').addEventListener('click', () => { syncSegments(); openSheet('settingsSheet'); });
    $('limitBtn').addEventListener('click', () => { updateLimitUI(); openSheet('limitSheet'); });

    document.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
      const base = S.limit > 0 ? S.limit : (S.unit === 'mph' ? 50 : 80);
      setLimit(Math.max(5, Math.round((base + +b.dataset.step) / 5) * 5));
    }));
    $('limitOff').addEventListener('click', () => { setLimit(0); closeSheets(); toast('Sin límite'); });

    document.querySelectorAll('.sheet').forEach((sh) => {
      sh.addEventListener('click', (e) => {
        if (e.target !== sh) return;
        if (sh.id === 'confirmSheet') answer(false); else closeSheets();
      });
    });
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeSheets));

    document.querySelectorAll('.seg[data-setting]').forEach((seg) => {
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        const key = seg.dataset.setting, type = seg.dataset.type;
        let val = b.dataset.value;
        if (type === 'number') val = +val;
        if (type === 'bool') val = val === 'true';
        if (key === 'unit' && val !== S.unit) {
          const k = MS_TO[val] / MS_TO[S.unit];
          if (S.limit > 0) S.limit = Math.max(5, Math.round((S.limit * k) / 5) * 5);
          S.tolerance = [0, 3, 5, 10].reduce((p, x) => (Math.abs(x - S.tolerance * k) < Math.abs(p - S.tolerance * k) ? x : p), 0);
          S.unit = val;
          A = { last: null, best: null, unit: S.unit };
          acc = { armed: false, t0: null, prevSpd: 0, prevT: 0 };
          saveAcc(); saveSettings(); applyUnits();
        } else {
          S[key] = val;
          saveSettings();
        }
        if (key === 'sound') { applySound(); if (val) { unlockAudio(); beep(); } }
        if (key === 'dim') applyDim();
        syncSegments();
      });
    });

    const cal = (d) => { S.calib = clamp(Math.round((S.calib + d) * 10) / 10, -10, 10); saveSettings(); syncSegments(); };
    $('calMinus').addEventListener('click', () => cal(-0.5));
    $('calPlus').addEventListener('click', () => cal(0.5));

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') keepAwake();
      else saveTrip();
    });
    window.addEventListener('pagehide', saveTrip);
  }

  // =========================================================
  //  Modo demostración (?demo)
  // =========================================================
  function startDemo() {
    if (watchId !== null) return;
    let lat = 4.6767, lon = -74.0483, hdg = 32, prev = Date.now();
    const t0 = prev;
    const profile = (s) => {
      const c = s % 75;
      if (c < 3) return 0;
      if (c < 11) return 108 * ((c - 3) / 8) ** 0.85;
      if (c < 30) return 104 + 4 * Math.sin(c / 2);
      if (c < 38) return 104 - (c - 30) * 5.5;
      if (c < 55) return 60 + 3 * Math.sin(c);
      if (c < 66) return Math.max(0, 60 - (c - 55) * 6);
      return 0;
    };
    watchId = setInterval(() => {
      const now = Date.now(), dt = (now - prev) / 1000;
      prev = now;
      const s = (now - t0) / 1000;
      const kmh = Math.max(0, profile(s) + (Math.random() - 0.5) * 0.6);
      const ms = kmh / 3.6;
      if (ms > 1) hdg = (hdg + Math.sin(s / 6) * 7 * dt + 360) % 360;
      const dist = ms * dt;
      lat += (dist * Math.cos(toRad(hdg))) / 111320;
      lon += (dist * Math.sin(toRad(hdg))) / (111320 * Math.cos(toRad(lat)));
      onPos({ timestamp: now, coords: { latitude: lat, longitude: lon, accuracy: 3 + Math.random() * 3, speed: ms, heading: ms > 0.5 ? hdg : NaN, altitude: 2600 + Math.sin(now / 9000) * 8 } });
    }, 1000);
  }

  // =========================================================
  //  Inicio
  // =========================================================
  bind();
  applyUnits();
  applyDim();
  applySound();
  syncSegments();
  tickClock();
  sizeRoad();
  setInterval(tickClock, 5000);
  setInterval(renderStats, 1000);
  setInterval(saveTrip, 5000);
  requestAnimationFrame(frame);

  if (S.started || DEMO) {
    $('startOverlay').classList.add('hidden');
    startGPS();
    keepAwake();
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
