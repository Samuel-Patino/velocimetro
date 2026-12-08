/* Velocímetro GPS — app.js */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  // ---------- Constantes ----------
  const MS_TO = { kmh: 3.6, mph: 2.2369362920544 };          // m/s → unidad
  const DIST = { kmh: { f: 0.001, u: 'km' }, mph: { f: 0.000621371192, u: 'mi' } };
  const GAUGE_MAX = { kmh: 180, mph: 120 };
  const LIMIT_PRESETS = { kmh: [30, 40, 50, 60, 80, 90, 100, 120], mph: [25, 30, 35, 45, 55, 65, 70, 75] };
  const ACC_TARGET = { kmh: 100, mph: 60 };
  const DIM_LEVELS = [0, 0.35, 0.6];
  const STOP_MS = 0.28;           // < ~1 km/h se muestra 0 (ruido GPS)
  const STALE_MS = 5000;          // sin datos → señal perdida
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
  let target = 0;          // velocidad objetivo (m/s, calibrada)
  let shown = 0;           // velocidad animada (m/s)
  let last = null;         // último fix aceptado
  let lastFixAt = 0;       // performance.now() del último fix
  let accuracy = null;
  let headingDeg = null;
  let altitude = null;
  let watchId = null;
  const derivedBuf = [];
  let acc = { armed: false, t0: null, prevSpd: 0, prevT: 0 };

  // ---------- Utilidades ----------
  const toRad = (d) => d * Math.PI / 180;
  const pad = (n) => String(n).padStart(2, '0');
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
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

  // ---------- Medidor (SVG) ----------
  const NS = 'http://www.w3.org/2000/svg';
  const CX = 200, CY = 200, R = 168, A0 = 150, SWEEP = 240;
  const polar = (r, deg) => [CX + r * Math.cos(toRad(deg)), CY + r * Math.sin(toRad(deg))];
  const arcPath = (r, a0, a1) => {
    const [x0, y0] = polar(r, a0), [x1, y1] = polar(r, a1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  let tickEls = [];

  function buildGauge() {
    const max = GAUGE_MAX[S.unit];
    const full = arcPath(R, A0, A0 + SWEEP);
    $('track').setAttribute('d', full);
    $('progress').setAttribute('d', full);
    const g = $('ticks');
    g.textContent = '';
    tickEls = [];
    for (let v = 0; v <= max; v += 10) {
      const major = v % 20 === 0;
      const a = A0 + SWEEP * v / max;
      const [x0, y0] = polar(major ? 145 : 149, a), [x1, y1] = polar(155, a);
      const ln = document.createElementNS(NS, 'line');
      ln.setAttribute('x1', x0.toFixed(2)); ln.setAttribute('y1', y0.toFixed(2));
      ln.setAttribute('x2', x1.toFixed(2)); ln.setAttribute('y2', y1.toFixed(2));
      ln.setAttribute('class', major ? 'tick major' : 'tick');
      g.appendChild(ln);
      const item = { v, line: ln, label: null };
      if (major) {
        const [tx, ty] = polar(128, a);
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('x', tx.toFixed(1)); t.setAttribute('y', ty.toFixed(1));
        t.setAttribute('class', 'tick-label');
        t.textContent = v;
        g.appendChild(t);
        item.label = t;
      }
      tickEls.push(item);
    }
    lastGaugeV = -1;
    updateLimitUI();
  }

  let lastGaugeV = -1;
  function setGauge(v) {
    const max = GAUGE_MAX[S.unit];
    const vv = clamp(v, 0, max);
    if (Math.abs(vv - lastGaugeV) < 0.02) return;
    lastGaugeV = vv;
    const f = vv / max;
    const p = $('progress');
    p.style.strokeDasharray = `${(f * 1000).toFixed(2)} 1000`;
    p.style.opacity = f < 0.002 ? 0 : 1;
    const [x, y] = polar(R, A0 + SWEEP * f);
    const tip = $('tip');
    tip.setAttribute('cx', x.toFixed(2)); tip.setAttribute('cy', y.toFixed(2));
    for (const t of tickEls) {
      const passed = t.v <= vv && vv > 0.5;
      if (t.passed !== passed) {
        t.passed = passed;
        t.line.classList.toggle('passed', passed);
        if (t.label) t.label.classList.toggle('passed', passed);
      }
    }
  }

  function updateLimitUI() {
    const lim = S.limit;
    const btn = $('limitBtn'), mark = $('limitMark');
    if (lim > 0) {
      btn.classList.remove('off');
      $('limitVal').textContent = lim;
      const max = GAUGE_MAX[S.unit];
      const a = A0 + SWEEP * clamp(lim, 0, max) / max;
      const [x0, y0] = polar(178, a), [x1, y1] = polar(191, a);
      mark.setAttribute('x1', x0.toFixed(2)); mark.setAttribute('y1', y0.toFixed(2));
      mark.setAttribute('x2', x1.toFixed(2)); mark.setAttribute('y2', y1.toFixed(2));
      mark.classList.toggle('hidden', lim > max);
      $('hudLimit').textContent = lim;
      $('hudLimit').classList.remove('off');
    } else {
      btn.classList.add('off');
      $('limitVal').textContent = 'SIN LÍMITE';
      mark.classList.add('hidden');
      $('hudLimit').classList.add('off');
    }
    $('limitEdit').textContent = lim > 0 ? lim : '—';
    document.querySelectorAll('.preset').forEach((b) => b.classList.toggle('on', +b.dataset.v === lim));
  }

  // ---------- GPS ----------
  function onPos(p) {
    const c = p.coords;
    const t = p.timestamp || Date.now();
    lastFixAt = performance.now();
    accuracy = c.accuracy;

    let dt = 0, d = 0;
    if (last) {
      dt = (t - last.t) / 1000;
      if (dt <= 0) return;                       // fix repetido
      d = haversine(last.lat, last.lon, c.latitude, c.longitude);
    }

    // 1) Velocidad Doppler del GPS (la más precisa). iOS envía -1 si no es válida.
    let spd = null, doppler = false;
    if (typeof c.speed === 'number' && isFinite(c.speed) && c.speed >= 0) { spd = c.speed; doppler = true; }

    // 2) Respaldo: distancia / tiempo entre posiciones, con mediana para quitar ruido.
    if (spd === null && last && dt < 10 && c.accuracy <= 50) {
      const raw = d / dt;
      derivedBuf.push(raw);
      if (derivedBuf.length > 3) derivedBuf.shift();
      spd = median(derivedBuf);
      if (d < Math.min(c.accuracy, 20) * 0.5 && raw < 1.5) spd = 0;   // deriva estando quieto
    }
    if (spd === null) spd = last ? last.spd / (1 + S.calib / 100) : 0;
    if (spd < STOP_MS) spd = 0;
    spd *= 1 + S.calib / 100;

    // Distancia y tiempo en movimiento
    if (last && dt < 30 && c.accuracy <= 50) {
      const moving = spd > 0.5 || last.spd > 0.5;
      if (moving) {
        const seg = doppler ? ((spd + last.spd) / 2) * dt : d;
        T.dist += seg;
        T.moving += dt;
      }
    }

    // Velocidad máxima (filtra picos imposibles: > 15 m/s²)
    const plausible = !last || dt <= 0 || Math.abs(spd - last.spd) / dt < 15;
    if (c.accuracy <= 25 && plausible && spd > T.max) T.max = spd;

    // Rumbo
    if (spd > 1.4) {
      if (typeof c.heading === 'number' && isFinite(c.heading) && c.heading >= 0) headingDeg = c.heading;
      else if (last && d > 12) headingDeg = bearing(last.lat, last.lon, c.latitude, c.longitude);
    }
    if (typeof c.altitude === 'number' && isFinite(c.altitude)) altitude = c.altitude;

    accelUpdate(spd, t);
    target = spd;
    last = { lat: c.latitude, lon: c.longitude, t, spd };
    renderStats();
  }

  function onErr(e) {
    if (e.code === 1) {
      $('startOverlay').classList.remove('hidden');
      $('startErr').innerHTML = 'Permiso de ubicación denegado. En iPhone: Ajustes → Privacidad y seguridad → Localización → Safari (o Sitios web de Safari) → <b>Al usar la app</b> y activa <b>Ubicación exacta</b>. Luego vuelve a abrir la app.';
      watchId = null;
    }
    // Código 2/3 (sin señal / tiempo agotado): watchPosition sigue intentando.
  }

  function startGPS() {
    if (DEMO) { startDemo(); return; }
    if (!('geolocation' in navigator)) {
      $('startErr').textContent = 'Este navegador no tiene GPS disponible.';
      return;
    }
    if (watchId !== null) return;
    watchId = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }

  // ---------- 0–100 km/h (0–60 mph) ----------
  function accelUpdate(spd, t) {
    const goal = ACC_TARGET[S.unit] / MS_TO[S.unit];
    const startThr = 0.5;
    if (spd < startThr) {
      acc = { armed: true, t0: null, prevSpd: spd, prevT: t };
      return;
    }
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
          A.last = secs;
          if (!A.best || secs < A.best) A.best = secs;
          A.unit = S.unit;
          saveAcc();
          const tile = $('accTile');
          tile.classList.remove('flash'); void tile.offsetWidth; tile.classList.add('flash');
        }
        acc.t0 = null;
      } else if (spd < acc.prevSpd - 2.5 || (t - acc.t0) > 60000) {
        acc.t0 = null;                                   // frenó: se cancela
      }
    }
    acc.prevSpd = spd;
    acc.prevT = t;
  }

  // ---------- Render ----------
  const els = {
    app: $('app'), speed: $('speed'), hud: $('hud'), hudSpeed: $('hudSpeed'),
    glow: $('edgeGlow'), gps: $('gps'), gpsText: $('gpsText'),
  };
  let prevTs = performance.now(), shownTxt = '', overState = false, nearState = false, lastBeep = 0;

  function frame(ts) {
    const dt = Math.min(2, Math.max(0, (ts - prevTs) / 1000));
    prevTs = ts;
    shown += (target - shown) * (1 - Math.exp(-dt / 0.22));
    if (Math.abs(target - shown) < 0.003) shown = target;

    const f = MS_TO[S.unit];
    const txt = String(Math.round(shown * f));
    if (txt !== shownTxt) { els.speed.textContent = txt; els.hudSpeed.textContent = txt; shownTxt = txt; }
    setGauge(shown * f);

    // GPS y señal
    const now = performance.now();
    const stale = lastFixAt > 0 && now - lastFixAt > STALE_MS;
    let gpsCls = 'searching', gpsTxt = 'Buscando GPS';
    if (stale) { gpsCls = 'lost'; gpsTxt = 'Sin señal'; }
    else if (lastFixAt > 0 && accuracy != null) {
      gpsCls = accuracy <= 10 ? 'good' : accuracy <= 30 ? 'fair' : 'poor';
      gpsTxt = `GPS ±${Math.round(S.unit === 'mph' ? accuracy * 3.28084 : accuracy)} ${S.unit === 'mph' ? 'ft' : 'm'}`;
    }
    if (els.gps.dataset.cls !== gpsCls) { els.gps.className = 'gps ' + gpsCls; els.gps.dataset.cls = gpsCls; }
    if (els.gpsText.textContent !== gpsTxt) els.gpsText.textContent = gpsTxt;
    els.app.classList.toggle('stale', stale);

    // Alerta de límite (usa la velocidad real, no la animada)
    const vt = Math.round(target * f);
    const lim = S.limit, thr = lim + S.tolerance;
    const over = !stale && lim > 0 && (overState ? vt >= thr : vt > thr);
    const near = !over && !stale && lim > 0 && vt >= lim;
    if (over !== overState) {
      overState = over;
      els.app.classList.toggle('over', over);
      els.hud.classList.toggle('over', over);
      els.glow.classList.toggle('on', over);
      if (over) { beep(); lastBeep = now; }
    } else if (over && now - lastBeep > 8000) { beep(); lastBeep = now; }
    if (near !== nearState) { nearState = near; els.app.classList.toggle('near', near); }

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

    const tile = $('accTile');
    if (acc.t0 !== null) {
      tile.classList.add('running');
      $('stAcc').textContent = ((Date.now() - acc.t0) / 1000).toFixed(1);
      $('stAccU').textContent = 's';
    } else {
      tile.classList.remove('running');
      $('stAcc').textContent = A.last ? A.last.toFixed(1) : '—';
      $('stAccU').textContent = A.last ? 's' : '';
    }
    $('stAccBest').textContent = A.best ? `Mejor ${A.best.toFixed(1)}` : '';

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
    $('accLabel').textContent = S.unit === 'mph' ? '0–60 mph' : '0–100 km/h';
    buildPresets();
    buildGauge();
    renderStats();
    shownTxt = '';
  }

  function tickClock() {
    $('clock').textContent = new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
  }

  // ---------- Sonido ----------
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
    [[0, 880], [0.17, 1175]].forEach(([o, hz]) => {
      const osc = ac.createOscillator(), g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, t + o);
      g.gain.exponentialRampToValueAtTime(0.6, t + o + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + o + 0.15);
      osc.connect(g); g.connect(ac.destination);
      osc.start(t + o); osc.stop(t + o + 0.17);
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

  // ---------- Controles ----------
  function applyDim() {
    $('dim').style.opacity = DIM_LEVELS[S.dim] || 0;
    $('dimLabel').textContent = `${Math.round((1 - (DIM_LEVELS[S.dim] || 0)) * 100)}%`;
  }
  function applySound() {
    $('btnSound').classList.toggle('muted', !S.sound);
    $('soundLabel').textContent = S.sound ? 'Sonido' : 'Silencio';
  }
  function syncSegments() {
    document.querySelectorAll('.seg').forEach((seg) => {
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
      b.addEventListener('click', () => { setLimit(v); closeSheets(); });
      box.appendChild(b);
    });
  }
  function setLimit(v) {
    S.limit = clamp(v, 0, 250);
    saveSettings();
    updateLimitUI();
  }

  function openSheet(id) { $(id).classList.add('open'); }
  function closeSheets() { document.querySelectorAll('.sheet.open').forEach((s) => s.classList.remove('open')); }

  function resetTrip() {
    if (!confirm('¿Reiniciar el viaje? Se borran distancia, tiempo, promedio y máxima.')) return;
    T = newTrip();
    saveTrip();
    renderStats();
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
    const firstTouch = () => { unlockAudio(); keepAwake(); };
    document.addEventListener('pointerdown', firstTouch, { passive: true });

    $('btnReset').addEventListener('click', resetTrip);
    $('btnResetTrip').addEventListener('click', resetTrip);
    $('btnResetAcc').addEventListener('click', () => {
      if (!confirm('¿Borrar los tiempos de 0–100?')) return;
      A = { last: null, best: null, unit: S.unit };
      saveAcc();
      renderStats();
    });

    $('btnHud').addEventListener('click', () => $('hud').classList.add('on'));
    $('hud').addEventListener('click', () => $('hud').classList.remove('on'));

    $('btnDim').addEventListener('click', () => { S.dim = (S.dim + 1) % DIM_LEVELS.length; saveSettings(); applyDim(); });
    $('btnSound').addEventListener('click', () => {
      S.sound = !S.sound; saveSettings(); applySound(); syncSegments();
      if (S.sound) { unlockAudio(); beep(); }
    });
    $('btnSettings').addEventListener('click', () => { syncSegments(); openSheet('settingsSheet'); });
    $('limitBtn').addEventListener('click', () => { updateLimitUI(); openSheet('limitSheet'); });

    document.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
      const base = S.limit > 0 ? S.limit : (S.unit === 'mph' ? 50 : 80);
      setLimit(Math.max(5, Math.round((base + +b.dataset.step) / 5) * 5));
    }));
    $('limitOff').addEventListener('click', () => { setLimit(0); closeSheets(); });

    document.querySelectorAll('.sheet').forEach((sh) => {
      sh.addEventListener('click', (e) => { if (e.target === sh) closeSheets(); });
    });
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeSheets));

    document.querySelectorAll('.seg').forEach((seg) => {
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        const key = seg.dataset.setting, type = seg.dataset.type;
        let val = b.dataset.value;
        if (type === 'number') val = +val;
        if (type === 'bool') val = val === 'true';
        if (key === 'unit' && val !== S.unit) {
          // Convierte el límite y la tolerancia a la nueva unidad
          const k = MS_TO[val] / MS_TO[S.unit];
          if (S.limit > 0) S.limit = Math.max(5, Math.round((S.limit * k) / 5) * 5);
          S.tolerance = [0, 3, 5, 10].reduce((p, x) => (Math.abs(x - S.tolerance * k) < Math.abs(p - S.tolerance * k) ? x : p), 0);
          S.unit = val;
          A = { last: null, best: null, unit: S.unit };
          acc = { armed: false, t0: null, prevSpd: 0, prevT: 0 };
          saveAcc();
          saveSettings();
          applyUnits();
        } else {
          S[key] = val;
          saveSettings();
        }
        if (key === 'sound') { applySound(); if (val) { unlockAudio(); beep(); } }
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

  // ---------- Modo demostración (?demo) ----------
  function startDemo() {
    if (watchId !== null) return;
    let lat = 4.6767, lon = -74.0483, hdg = 32, prev = Date.now();
    const t0 = prev;
    const profile = (s) => {                      // km/h según segundos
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
      const kmh = Math.max(0, profile((now - t0) / 1000) + (Math.random() - 0.5) * 0.6);
      const ms = kmh / 3.6;
      hdg = (hdg + (Math.random() - 0.5) * 6 + 360) % 360;
      const dist = ms * dt;
      lat += (dist * Math.cos(toRad(hdg))) / 111320;
      lon += (dist * Math.sin(toRad(hdg))) / (111320 * Math.cos(toRad(lat)));
      onPos({ timestamp: now, coords: { latitude: lat, longitude: lon, accuracy: 4 + Math.random() * 3, speed: ms, heading: ms > 0.5 ? hdg : NaN, altitude: 2600 + Math.sin(now / 9000) * 8 } });
    }, 1000);
  }

  // ---------- Inicio ----------
  bind();
  applyUnits();
  applyDim();
  applySound();
  syncSegments();
  tickClock();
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
