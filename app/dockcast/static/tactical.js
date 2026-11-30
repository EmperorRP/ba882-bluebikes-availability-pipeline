/* Dockcast Tactical HUD.
 *
 * Ported from the Claude Design artboard "D · Tactical HUD" to Preact + htm.
 * The page gets everything from two globals that dockcast/hud.py inlines:
 *   window.DOCKCAST_DATA  forecast payload (dockcast/data.py: build_payload)
 *   window.DOCKCAST_MAP   base map (static/boston_map.json)
 */
(function () {
  'use strict';

  const { html, render, Component } = window.htmPreact;
  const DATA = window.DOCKCAST_DATA || null;
  const GEO = window.DOCKCAST_MAP || null;
  const META = (DATA && DATA.meta) || {};

  // Every payload row is re-ordered into this layout by field name.
  const COLS = ['name', 'lat', 'lon', 'docks', 'city', 'p60', 'p180', 'p360', 'p1440', 'bikes', 'flags', 'free'];
  const HI = { 60: 5, 180: 6, 360: 7, 1440: 8 };
  const BIT = { 60: 1, 180: 2, 360: 4, 1440: 8 };
  const HORIZONS = [[60, '01H', '1 HOUR'], [180, '03H', '3 HOURS'], [360, '06H', '6 HOURS'], [1440, '24H', '24 HOURS']];
  const LV_COLOR = ['#39FF9C', '#FF7A00', '#FF2E3A', '#8FA59A'];
  const KM_PER_UNIT = 0.1113;
  const LV_ICON = ['M2.5 8.5l3.5 3.5L13.5 4.5', 'M8 1.8L14.8 14H1.2Z M8 6v3.6 M8 11.8v.2', 'M3.5 3.5l9 9M12.5 3.5l-9 9', 'M3.5 8h9'];
  const statusOf = (p, flagged) => (p == null ? ['NO FORECAST', '#8FA59A'] : flagged ? ['LIKELY EMPTY', '#FF2E3A'] : p < 90 ? ['UNCERTAIN', '#FF7A00'] : ['RELIABLE', '#39FF9C']);
  const known = (v) => typeof v === 'number' && v >= 0;
  const countText = (v) => (known(v) ? v : '?');
  const bikesWord = (v) => (v === 1 ? 'BIKE' : 'BIKES');
  // Free docks seen when the 1 h forecast was made; capacity minus bikes if the payload has no count.
  const freeDocks = (r) => (known(r[11]) ? r[11] : known(r[9]) ? Math.max(0, r[3] - r[9]) : null);
  const pctText = (p) => (p == null ? 'N/A' : p + '%');
  // Side panels shrink on short windows so they never run into the horizon dial or the ticker.
  const viewH = () => Math.max(540, window.innerHeight || 900);
  const fitFor = (h) => Math.max(0.6, Math.min(1, (h - 160) / 640));

  function clock(stamp) {
    const m = /T(\d{2}):(\d{2})/.exec(stamp || '');
    if (!m) return '--:--';
    const h = Number(m[1]);
    return (h % 12 || 12) + ':' + m[2] + (h < 12 ? ' AM' : ' PM');
  }
  const NOW = clock(DATA && DATA.made);
  const AT = clock(DATA && DATA.target);

  function normalize(d) {
    const at = COLS.map((c) => d.fields.indexOf(c));
    return d.rows.map((r) => {
      const row = at.map((k) => (k >= 0 && r[k] !== undefined ? r[k] : null));
      row[0] = String(row[0] == null ? '' : row[0]);
      row[3] = known(row[3]) ? row[3] : 0;
      row[4] = row[4] ? String(row[4]) : '';
      row[10] = row[10] | 0;
      return row;
    });
  }

  const dots = (left, right) => left + ' ' + '.'.repeat(Math.max(3, 76 - left.length)) + ' ' + right;
  function bootLines(n) {
    const table = META.table || 'ml_models.station_forecasts';
    const thr = HORIZONS.map(([h]) => (META.thresholds || {})[h]).filter((v) => typeof v === 'number');
    const lines = [
      ['DOCKCAST TACTICAL', '#FF7A00'],
      [dots((META.source === 'sample' ? 'LOAD  LOCAL COPY OF ' : 'LINK  ') + table, 'OK'), '#39FF9C'],
      [dots('LOAD  ' + n + ' STATIONS · 4 HORIZONS · TARGET ' + String((DATA && DATA.target) || '').replace('T', ' '), 'OK'), '#39FF9C'],
      [dots('MAP   BOSTON · CAMBRIDGE · LAND MASK', GEO ? 'OK' : 'MISSING'), GEO ? '#39FF9C' : '#FF7A00'],
    ];
    if (thr.length) lines.push([dots('LOAD  LIKELY-EMPTY THRESHOLDS ' + thr.map((v) => v.toFixed(2)).join(' / '), 'OK'), '#39FF9C']);
    lines.push(['SCAN  SWEEP ONLINE', '#3DE7FF'], ['FORECAST SYSTEM ONLINE', '#FF2E3A']);
    return lines;
  }

  // A tilted wireframe Boston on a 2D canvas: green coastline and grid on a round table, a radar sweep,
  // and a light pillar per station whose height is the chance its dock is empty.
  function createTactical(canvas, rows, geo, hooks) {
    hooks = hooks || {};
    const ctx = canvas.getContext('2d');
    const LAT0 = 42.357, LON0 = -71.078, KX = Math.cos(LAT0 * Math.PI / 180), S = 1000;
    const toW = (lat, lon) => [(lon - LON0) * KX * S, -(lat - LAT0) * S];
    const toLL = (x, z) => [LAT0 - z / S, LON0 + x / (KX * S)];
    const conv = (ring) => { const a = new Float32Array(ring.length); for (let k = 0; k < ring.length; k += 2) { const w = toW(ring[k + 1], ring[k]); a[k] = w[0]; a[k + 1] = w[1]; } return a; };
    const land = geo ? geo.land.map((p) => ({ k: p.k, polys: p.r.map((poly) => poly.map(conv)) })) : [];
    const water = geo ? geo.water.map((poly) => poly.map(conv)) : [];
    const labels = geo ? geo.labels.filter((l) => l.k === 'city' || l.k === 'hood' || l.k === 'water').map((l) => ({ t: l.t.toUpperCase(), k: l.k, w: toW(l.la, l.lo) })) : [];
    const st = rows.map((r, i) => { const [x, z] = toW(r[1], r[2]); return { i, x, z, risk: 0, flag: false, has: false, bx: 0, by: 0, tx: 0, ty: 0, vis: false, glow: 0, code: '' }; });

    const HOME = { tx: 0, tz: 4, D: 360, elev: 0.92, yaw: -0.16 };
    const DISC = 94;
    const cam = { tx: HOME.tx, tz: HOME.tz, D: 1100, elev: 1.4, yaw: HOME.yaw };
    const goal = { ...HOME };
    const look = { px: 0, py: 0 };
    let hover = -1, lock = -1, picked = -1, glitchUntil = 0, alive = true, raf = 0, flaggedCodes = [];
    let routeA = -1, routeB = -1, flight = null, revealT0 = 0;
    const easeIO = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
    function flyTo(to, dur, bump) {
      const dy = Math.atan2(Math.sin(to.yaw - cam.yaw), Math.cos(to.yaw - cam.yaw));
      const end = { tx: to.tx, tz: to.tz, D: to.D, elev: to.elev, yaw: cam.yaw + dy };
      flight = { t0: performance.now(), dur, bump, from: { tx: cam.tx, tz: cam.tz, D: cam.D, elev: cam.elev, yaw: cam.yaw }, to: end };
      Object.assign(goal, end);
    }
    const taken = [];
    const free = (x, y, w, h) => { const b = [x, y, x + w, y + h]; if (taken.some((q) => !(b[2] < q[0] || b[0] > q[2] || b[3] < q[1] || b[1] > q[3]))) return false; taken.push(b); return true; };
    const t0 = performance.now();

    let W = 1, H = 1, cY = 1, sY = 0, cE = 1, sE = 0, CX = 0, CY = 0, F = 1, padR = 0, padGoal = 0;
    function prep() {
      const yaw = cam.yaw + look.px * 0.09, elev = Math.max(0.42, Math.min(1.45, cam.elev - look.py * 0.06));
      cY = Math.cos(yaw); sY = Math.sin(yaw); cE = Math.cos(elev); sE = Math.sin(elev);
      const vw = Math.max(1, W - padR); CX = vw * 0.5; CY = H * 0.5; F = Math.min(vw * 1.75, H * 1.5);
    }
    const P = [0, 0, 0];
    function proj(X, Y, Z) {
      const x = X - cam.tx, z = Z - cam.tz;
      const xr = x * cY - z * sY, zr = x * sY + z * cY;
      const yc = Y * cE - zr * sE, zc = -Y * sE - zr * cE + cam.D;
      if (zc < 6) { P[2] = -1; return P; }
      P[0] = CX + F * xr / zc; P[1] = CY - F * yc / zc; P[2] = zc; return P;
    }
    function unproj(sx, sy) {
      const dx = (sx - CX) / F, dy = -(sy - CY) / F;
      const dirY = dy * cE - sE, dirZ = -dy * sE - cE, dirX = dx;
      if (dirY >= -1e-4) return null;
      const t = -(cam.D * sE) / dirY;
      const xr = dirX * t, zr = cam.D * cE + dirZ * t;
      const x = xr * cY + zr * sY, z = -xr * sY + zr * cY;
      return [x + cam.tx, z + cam.tz];
    }
    function tracePolys(polys) {
      for (const poly of polys) for (const ring of poly) {
        let started = false;
        for (let k = 0; k < ring.length; k += 2) {
          proj(ring[k], 0, ring[k + 1]);
          if (P[2] < 0) { started = false; continue; }
          if (!started) { ctx.moveTo(P[0], P[1]); started = true; } else ctx.lineTo(P[0], P[1]);
        }
        ctx.closePath();
      }
    }
    function traceDisc(r) {
      ctx.beginPath();
      for (let a = 0; a <= 96; a++) { const th = a / 96 * Math.PI * 2; proj(Math.cos(th) * r, 0, Math.sin(th) * r); if (a === 0) ctx.moveTo(P[0], P[1]); else ctx.lineTo(P[0], P[1]); }
      ctx.closePath();
    }
    let hatch = null;
    function hatchPattern() {
      const c = document.createElement('canvas'); c.width = 6; c.height = 6;
      const g = c.getContext('2d'); g.strokeStyle = 'rgba(57,255,156,0.07)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, 6); g.lineTo(6, 0); g.stroke();
      return ctx.createPattern(c, 'repeat');
    }

    function setHorizon(h) {
      const k = HI[h], bit = BIT[h];
      st.forEach((s) => { const p = rows[s.i][k]; s.risk = p == null ? 0 : 1 - p / 100; s.flag = !!(rows[s.i][10] & bit); s.has = p != null; });
      const order = st.filter((s) => s.has).sort((a, b) => b.risk - a.risk);
      st.forEach((s) => { s.code = ''; });
      order.forEach((s, n) => { if (n < 9) s.code = 'T-0' + (n + 1); });
      flaggedCodes = order.filter((s) => s.flag).slice(0, 12).map((s, n) => (s.flagCode = 'A-' + String(n + 1).padStart(2, '0'), s));
      glitchUntil = performance.now() + 420;
      if (hooks.onRank) hooks.onRank(order.map((s) => s.i));
    }

    function size() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = canvas.clientWidth || 1; H = canvas.clientHeight || 1;
      const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
      if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; hatch = null; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return dpr;
    }

    function draw(now) {
      const t = (now - t0) / 1000, dpr = size();
      if (!hatch) hatch = hatchPattern();
      prep();
      ctx.fillStyle = '#030405'; ctx.fillRect(0, 0, W, H);

      const step = 20, span = 320;
      const gx0 = Math.floor((cam.tx - span) / step) * step, gz0 = Math.floor((cam.tz - span) / step) * step;
      ctx.lineWidth = 1;
      for (let gx = gx0; gx <= cam.tx + span; gx += step) {
        ctx.beginPath(); let on = false;
        for (let gz = gz0; gz <= cam.tz + span; gz += step) { proj(gx, 0, gz); if (P[2] < 0) { on = false; continue; } if (!on) { ctx.moveTo(P[0], P[1]); on = true; } else ctx.lineTo(P[0], P[1]); }
        ctx.strokeStyle = gx % 100 === 0 ? 'rgba(57,255,156,0.10)' : 'rgba(57,255,156,0.045)'; ctx.stroke();
      }
      for (let gz = gz0; gz <= cam.tz + span; gz += step) {
        ctx.beginPath(); let on = false;
        for (let gx = gx0; gx <= cam.tx + span; gx += step) { proj(gx, 0, gz); if (P[2] < 0) { on = false; continue; } if (!on) { ctx.moveTo(P[0], P[1]); on = true; } else ctx.lineTo(P[0], P[1]); }
        ctx.strokeStyle = gz % 100 === 0 ? 'rgba(57,255,156,0.10)' : 'rgba(57,255,156,0.045)'; ctx.stroke();
      }

      ctx.save();
      traceDisc(DISC); ctx.fillStyle = 'rgba(57,255,156,0.025)'; ctx.fill(); ctx.clip();
      ctx.beginPath(); land.forEach((p) => tracePolys(p.polys));
      ctx.fillStyle = '#050C09'; ctx.fill('evenodd');
      ctx.fillStyle = hatch; ctx.fill('evenodd');
      ctx.beginPath(); tracePolys(water); ctx.fillStyle = '#030405'; ctx.fill('evenodd');
      ctx.lineJoin = 'round';
      ctx.beginPath(); land.forEach((p) => { if (p.k !== 'b') tracePolys(p.polys); });
      ctx.strokeStyle = 'rgba(57,255,156,0.10)'; ctx.lineWidth = 4; ctx.stroke();
      ctx.strokeStyle = 'rgba(57,255,156,0.55)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.beginPath(); land.forEach((p) => { if (p.k === 'b') tracePolys(p.polys); });
      ctx.strokeStyle = 'rgba(57,255,156,0.28)'; ctx.lineWidth = 0.8; ctx.stroke();
      ctx.beginPath(); tracePolys(water);
      ctx.strokeStyle = 'rgba(61,231,255,0.45)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.restore();

      traceDisc(DISC); ctx.strokeStyle = 'rgba(57,255,156,0.5)'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.font = '500 10px "Share Tech Mono", ui-monospace, monospace'; ctx.textAlign = 'center';
      for (let d = 0; d < 360; d += 5) {
        const th = (d - 90) * Math.PI / 180, r2 = d % 30 === 0 ? DISC + 5 : DISC + 2.5;
        proj(Math.cos(th) * DISC, 0, Math.sin(th) * DISC); const ax = P[0], ay = P[1];
        proj(Math.cos(th) * r2, 0, Math.sin(th) * r2);
        ctx.strokeStyle = 'rgba(57,255,156,' + (d % 30 === 0 ? 0.7 : 0.3) + ')'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(P[0], P[1]); ctx.stroke();
        if (d % 30 === 0) { proj(Math.cos(th) * (DISC + 10), 0, Math.sin(th) * (DISC + 10)); ctx.fillStyle = 'rgba(57,255,156,0.6)'; ctx.fillText(String(d).padStart(3, '0'), P[0], P[1]); }
      }
      ctx.textAlign = 'left';

      const rc = routeA >= 0 && st[routeA] ? st[routeA] : picked >= 0 && st[picked] ? st[picked] : null, rcx = rc ? rc.x : cam.tx, rcz = rc ? rc.z : cam.tz;
      ctx.setLineDash([3, 5]);
      [[18, '2 KM'], [45, '5 KM'], [72, '8 KM']].forEach(([r, txt]) => {
        ctx.beginPath(); let on = false;
        for (let a = 0; a <= 64; a++) { const th = a / 64 * Math.PI * 2; proj(rcx + Math.cos(th) * r, 0, rcz + Math.sin(th) * r); if (P[2] < 0) { on = false; continue; } if (!on) { ctx.moveTo(P[0], P[1]); on = true; } else ctx.lineTo(P[0], P[1]); }
        ctx.strokeStyle = 'rgba(255,122,0,0.32)'; ctx.lineWidth = 1; ctx.stroke();
        proj(rcx + r * 0.7071, 0, rcz + r * 0.7071);
        if (P[2] > 0) { ctx.font = '500 10px "Share Tech Mono", ui-monospace, monospace'; ctx.fillStyle = 'rgba(255,150,60,0.7)'; ctx.fillText(txt, P[0] + 4, P[1]); }
      });
      ctx.setLineDash([]);

      const sweep = (t * 0.85) % (Math.PI * 2), R = 95;
      for (let k = 0; k < 18; k++) {
        const a0 = sweep - (k + 1) * 0.035, a1 = sweep - k * 0.035;
        ctx.beginPath();
        proj(cam.tx, 0, cam.tz); ctx.moveTo(P[0], P[1]);
        for (let j = 0; j <= 3; j++) { const a = a0 + (a1 - a0) * j / 3; proj(cam.tx + Math.cos(a) * R, 0, cam.tz + Math.sin(a) * R); ctx.lineTo(P[0], P[1]); }
        ctx.closePath(); ctx.fillStyle = 'rgba(57,255,156,' + (0.16 * (1 - k / 18)).toFixed(3) + ')'; ctx.fill();
      }
      proj(cam.tx, 0, cam.tz); const ccx = P[0], ccy = P[1];
      proj(cam.tx + Math.cos(sweep) * R, 0, cam.tz + Math.sin(sweep) * R);
      ctx.beginPath(); ctx.moveTo(ccx, ccy); ctx.lineTo(P[0], P[1]); ctx.strokeStyle = 'rgba(120,255,190,0.7)'; ctx.lineWidth = 1.2; ctx.stroke();

      const focusOn = picked >= 0 && routeA < 0 && !!st[picked];
      if (focusOn) {
        proj(st[picked].x, 0, st[picked].z);
        if (P[2] > 0) {
          const sg = ctx.createRadialGradient(P[0], P[1], 36, P[0], P[1], Math.max(W, H) * 0.7);
          sg.addColorStop(0, 'rgba(3,4,5,0)'); sg.addColorStop(1, 'rgba(3,4,5,0.62)');
          ctx.fillStyle = sg; ctx.fillRect(0, 0, W, H);
        }
      }
      const routeOn = routeA >= 0 && routeB >= 0 && !!st[routeA] && !!st[routeB];
      if (routeOn) {
        proj(st[routeA].x, 0, st[routeA].z); const ax = P[0], ay = P[1], az = P[2];
        proj(st[routeB].x, 0, st[routeB].z);
        if (az > 0 && P[2] > 0) {
          const mx = (ax + P[0]) / 2, my = (ay + P[1]) / 2, r0 = Math.hypot(P[0] - ax, P[1] - ay) / 2 + 90;
          const rg = ctx.createRadialGradient(mx, my, r0, mx, my, Math.max(r0 + 80, Math.max(W, H) * 0.8));
          rg.addColorStop(0, 'rgba(3,4,5,0)'); rg.addColorStop(1, 'rgba(3,4,5,0.55)');
          ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
        }
      }
      ctx.globalAlpha = focusOn || routeOn ? 0.45 : 1;
      taken.length = 0;
      labels.forEach((l) => {
        if (Math.hypot(l.w[0], l.w[1]) > DISC - 4) return;
        if (l.k === 'hood' && cam.D > 300) return;
        proj(l.w[0], 0, l.w[1]); if (P[2] < 0 || P[0] < 0 || P[0] > W || P[1] < 0 || P[1] > H) return;
        const sc = Math.max(0.6, Math.min(1.2, 420 / P[2]));
        const tw = l.t.length * 7 * sc; if (!free(P[0] - tw / 2, P[1] - 7 * sc, tw, 14 * sc)) return;
        if (l.k === 'city') { ctx.font = '700 ' + Math.round(13 * sc) + 'px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.fillStyle = 'rgba(200,255,225,0.55)'; }
        else if (l.k === 'water') { ctx.font = '500 ' + Math.round(11 * sc) + 'px "Share Tech Mono", ui-monospace, monospace'; ctx.fillStyle = 'rgba(61,231,255,0.6)'; }
        else { ctx.font = '500 ' + Math.round(10 * sc) + 'px "Share Tech Mono", ui-monospace, monospace'; ctx.fillStyle = 'rgba(150,230,190,0.42)'; }
        ctx.textAlign = 'center'; ctx.fillText(l.t, P[0], P[1]);
      });
      ctx.textAlign = 'left';

      st.forEach((s) => {
        ctx.globalAlpha = focusOn && s.i !== picked ? 0.22 : 1;
        if (!s.has) { s.vis = false; return; }
        proj(s.x, 0, s.z); if (P[2] < 0) { s.vis = false; return; }
        s.bx = P[0]; s.by = P[1]; const depth = P[2];
        s.vis = s.bx > -20 && s.bx < W + 20 && s.by > -20 && s.by < H + 20;
        const ang = Math.atan2(s.z - cam.tz, s.x - cam.tx);
        const d = ((sweep - ang) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
        s.glow = Math.exp(-d * 1.6);
        if (Math.hypot(s.x, s.z) > DISC) { s.vis = false; return; }
        const onRoute = routeA >= 0;
        if (onRoute && s.i !== routeA && s.i !== routeB) {
          s.tx = s.bx; s.ty = s.by;
          if (s.vis) { ctx.fillStyle = 'rgba(57,255,156,0.16)'; ctx.fillRect(s.bx - 1, s.by - 1, 2, 2); }
          return;
        }
        if (onRoute) { s.tx = s.bx; s.ty = s.by; return; }
        const hgt = s.risk >= 0.1 ? 3 + s.risk * 38 + (s.flag ? 5 : 0) : 0;
        proj(s.x, hgt, s.z); s.tx = P[0]; s.ty = P[1];
        if (!s.vis) return;
        if (hgt === 0) {
          ctx.fillStyle = 'rgba(57,255,156,' + (0.32 + s.glow * 0.6).toFixed(3) + ')';
          ctx.fillRect(s.bx - 1, s.by - 1, 2, 2);
          return;
        }
        const col = s.flag ? '255,46,58' : '255,138,30';
        const blink = s.flag ? 0.75 + 0.25 * Math.sin(t * 6 + s.i) : 1;
        ctx.strokeStyle = 'rgba(' + col + ',' + (0.18 * blink).toFixed(3) + ')'; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(s.bx, s.by); ctx.lineTo(s.tx, s.ty); ctx.stroke();
        ctx.strokeStyle = 'rgba(' + col + ',' + (0.9 * blink).toFixed(3) + ')'; ctx.lineWidth = s.flag ? 1.8 : 1.2;
        ctx.beginPath(); ctx.moveTo(s.bx, s.by); ctx.lineTo(s.tx, s.ty); ctx.stroke();
        ctx.fillStyle = 'rgb(' + col + ')'; ctx.fillRect(s.tx - 2, s.ty - 2, 4, 4);
        if (s.flag) {
          const r = 3.6, rot = t * 0.9 + s.i;
          ctx.beginPath();
          for (let j = 0; j <= 6; j++) { const a = rot + j * Math.PI / 3; proj(s.x + Math.cos(a) * r, 0, s.z + Math.sin(a) * r); if (j === 0) ctx.moveTo(P[0], P[1]); else ctx.lineTo(P[0], P[1]); }
          ctx.strokeStyle = 'rgba(255,46,58,' + (0.85 * blink).toFixed(3) + ')'; ctx.lineWidth = 1.2; ctx.stroke();
        }
        if (s.flag && s.code && depth < 900 && free(s.tx + 4, s.ty - 14, 30, 12)) {
          ctx.font = '500 10px "Share Tech Mono", ui-monospace, monospace';
          ctx.fillStyle = 'rgba(255,90,100,0.95)';
          ctx.fillText(s.code, s.tx + 6, s.ty - 4);
        }
      });

      ctx.globalAlpha = 1;
      if (focusOn && st[picked].vis) drawFocus(st[picked], t);
      if (routeA >= 0 && routeB >= 0) drawRoute(t);
      [picked, lock, hover].forEach((i, n) => {
        if (i < 0 || !st[i] || !st[i].vis) return;
        const s = st[i], x = n === 0 ? s.bx : s.tx, y = n === 0 ? s.by : s.ty, sz = (n === 0 ? 22 : 16) + Math.sin(t * 6) * 2, a = t * (n === 0 ? 0.6 : 1.4);
        ctx.save(); ctx.translate(x, y); ctx.rotate(a);
        ctx.strokeStyle = n === 0 ? 'rgba(255,255,255,0.95)' : 'rgba(255,122,0,0.95)'; ctx.lineWidth = 1.5;
        for (let q = 0; q < 4; q++) { ctx.rotate(Math.PI / 2); ctx.beginPath(); ctx.moveTo(sz, sz - 6); ctx.lineTo(sz, sz); ctx.lineTo(sz - 6, sz); ctx.stroke(); }
        ctx.restore();
        ctx.strokeStyle = 'rgba(255,122,0,0.35)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x - 30, y); ctx.lineTo(x - 22, y); ctx.moveTo(x + 22, y); ctx.lineTo(x + 30, y); ctx.stroke();
      });

      const gl = glitchUntil - now;
      if (gl > 0) {
        const amt = gl / 420;
        for (let k = 0; k < 7; k++) {
          const y = Math.random() * H, h = 4 + Math.random() * 28, dx = (Math.random() - 0.5) * 60 * amt;
          ctx.drawImage(canvas, 0, y * dpr, W * dpr, h * dpr, dx, y, W, h);
        }
        ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.25 * amt;
        ctx.drawImage(canvas, 0, 0, W * dpr, H * dpr, 4 * amt, 0, W, H);
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      }
    }

    function drawFocus(s, t) {
      const pct = Math.round((1 - s.risk) * 100), col = s.flag ? '255,46,58' : pct < 90 ? '255,138,30' : '57,255,156';
      const ring = (rad, al, wd) => {
        ctx.beginPath();
        for (let j = 0; j <= 48; j++) { const th = j / 48 * Math.PI * 2; proj(s.x + Math.cos(th) * rad, 0, s.z + Math.sin(th) * rad); if (j === 0) ctx.moveTo(P[0], P[1]); else ctx.lineTo(P[0], P[1]); }
        ctx.strokeStyle = 'rgba(' + col + ',' + al.toFixed(3) + ')'; ctx.lineWidth = wd; ctx.stroke();
      };
      ctx.save();
      ring(2.4, 0.95, 2); ring(4.8, 0.45, 1);
      for (let q = 0; q < 3; q++) { const ph = (t * 0.55 + q / 3) % 1; ring(2.4 + ph * 14, 0.75 * (1 - ph), 1.6); }
      const hgt = s.risk >= 0.1 ? 3 + s.risk * 38 + (s.flag ? 5 : 0) : 0;
      proj(s.x, hgt + 16, s.z); const hx = P[0], hy = P[1];
      const beam = ctx.createLinearGradient(s.bx, s.by, hx, hy);
      beam.addColorStop(0, 'rgba(' + col + ',0.95)'); beam.addColorStop(1, 'rgba(' + col + ',0.15)');
      ctx.strokeStyle = beam; ctx.globalAlpha = 0.3; ctx.lineWidth = 12; ctx.beginPath(); ctx.moveTo(s.bx, s.by); ctx.lineTo(hx, hy); ctx.stroke();
      ctx.globalAlpha = 1; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(s.bx, s.by); ctx.lineTo(hx, hy); ctx.stroke();
      const big = pct + '%', name = String(rows[s.i][0]).toUpperCase();
      ctx.font = '800 24px "Barlow Condensed", "Arial Narrow", sans-serif'; const bw = ctx.measureText(big).width;
      ctx.font = '700 16px "Barlow Condensed", "Arial Narrow", sans-serif'; const nw = Math.min(240, ctx.measureText(name).width);
      const lw = bw + nw + 34, lh = 36, edge = W - padGoal + 14;
      const lx = Math.max(8, Math.min(hx + 16, edge - 24 - lw)), ly = Math.max(8, hy - lh - 10);
      ctx.strokeStyle = 'rgba(' + col + ',0.9)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(lx, ly + lh); ctx.stroke();
      ctx.fillStyle = 'rgb(' + col + ')'; ctx.fillRect(lx, ly, lw, lh);
      ctx.fillStyle = 'rgba(5,5,5,0.45)'; ctx.fillRect(lx + bw + 16, ly + 8, 1.5, lh - 16);
      ctx.fillStyle = '#050505'; ctx.textBaseline = 'middle';
      ctx.font = '800 24px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.fillText(big, lx + 10, ly + lh / 2 + 1);
      ctx.font = '700 16px "Barlow Condensed", "Arial Narrow", sans-serif';
      ctx.save(); ctx.beginPath(); ctx.rect(lx + bw + 24, ly, nw, lh); ctx.clip(); ctx.fillText(name, lx + bw + 24, ly + lh / 2 + 1); ctx.restore();
      if (padGoal > 0 && edge > lx + lw + 40) {
        const y1 = ly + lh / 2, y2 = Math.max(36, Math.min(420, y1));
        ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(' + col + ',0.55)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(lx + lw, y1); ctx.lineTo(edge - 20, y1); ctx.lineTo(edge, y2); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = 'rgb(' + col + ')'; ctx.fillRect(edge - 3, y2 - 3, 6, 6);
      }
      ctx.restore();
    }
    function drawRoute(t) {
      const a = st[routeA], b = st[routeB];
      const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
      const nx = -dz / L, nz = dx / L, bow = Math.min(12, L * 0.18), arc = Math.min(14, 4 + L * 0.12);
      const rv = flight ? 0 : Math.min(1, (performance.now() - revealT0) / 800), uMax = 1 - Math.pow(1 - rv, 3);
      const N = 48, pts = [];
      for (let k = 0; k <= N; k++) {
        const u = uMax * k / N, w = Math.sin(u * Math.PI);
        proj(a.x + dx * u + nx * bow * w, arc * w, a.z + dz * u + nz * bow * w);
        pts.push([P[0], P[1], P[2]]);
      }
      const path = () => { ctx.beginPath(); pts.forEach((p, k) => { if (p[2] < 0) return; if (k === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }); };
      // ground shadow of the arc
      ctx.setLineDash([4, 6]); ctx.beginPath();
      for (let k = 0; k <= N; k++) { const u = uMax * k / N, w = Math.sin(u * Math.PI); proj(a.x + dx * u + nx * bow * w, 0, a.z + dz * u + nz * bow * w); if (k === 0) ctx.moveTo(P[0], P[1]); else ctx.lineTo(P[0], P[1]); }
      ctx.strokeStyle = 'rgba(57,255,156,0.25)'; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
      // glow, core, moving dashes
      const p0 = pts[0], p1 = pts[N], grad = ctx.createLinearGradient(p0[0], p0[1], p1[0] + 0.01, p1[1]);
      grad.addColorStop(0, 'rgb(255,138,30)'); grad.addColorStop(1, 'rgb(57,255,156)');
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      path(); ctx.strokeStyle = grad; ctx.globalAlpha = 0.22; ctx.lineWidth = 16; ctx.stroke();
      ctx.globalAlpha = 1; path(); ctx.lineWidth = 4.5; ctx.stroke();
    
      ctx.setLineDash([10, 16]); ctx.lineDashOffset = -t * 50;
      path(); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]); ctx.lineDashOffset = 0;
      if (uMax > 0.25) for (let q = 1; q <= 4; q++) {
        const kk = Math.round(q * N / 5), pa = pts[kk - 1], pb = pts[kk + 1], pc = pts[kk];
        if (pa[2] < 0 || pb[2] < 0) continue;
        ctx.save(); ctx.translate(pc[0], pc[1]); ctx.rotate(Math.atan2(pb[1] - pa[1], pb[0] - pa[0]));
        ctx.beginPath(); ctx.moveTo(-5, -6); ctx.lineTo(4, 0); ctx.lineTo(-5, 6);
        ctx.strokeStyle = '#050505'; ctx.lineWidth = 4; ctx.stroke(); ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2; ctx.stroke();
        ctx.restore();
      }
      ctx.lineCap = 'butt';
      if (rv < 1) { const hd = pts[N]; ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(hd[0], hd[1], 5, 0, 6.2832); ctx.fill(); ctx.strokeStyle = 'rgba(57,255,156,0.85)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(hd[0], hd[1], 11, 0, 6.2832); ctx.stroke(); }
      // traveller
      if (rv >= 1) {
      const u = (t * 0.22) % 1, k = Math.min(N - 1, Math.floor(u * N)), f = u * N - k;
      const px = pts[k][0] + (pts[k + 1][0] - pts[k][0]) * f, py = pts[k][1] + (pts[k + 1][1] - pts[k][1]) * f;
      ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(px, py, 4, 0, 6.2832); ctx.fill();
      ctx.strokeStyle = 'rgba(57,255,156,0.9)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(px, py, 9 + Math.sin(t * 8) * 2, 0, 6.2832); ctx.stroke();
      }
      // endpoint markers
      const bFree = freeDocks(rows[b.i]), aInfo = a.has ? Math.round((1 - a.risk) * 100) + '% BIKE' : 'NO FORECAST', bInfo = bFree != null ? bFree + ' FREE DOCKS' : 'NO COUNT';
      [[a, 'A', '255,122,0', aInfo], [b, 'B', '57,255,156', bInfo]].forEach(([s, lab, col, info]) => {
        const x = s.bx, y = s.by, r = 7 + Math.sin(t * 4) * 1.5;
        ctx.strokeStyle = 'rgba(' + col + ',0.95)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, r + 8, 0, 6.2832); ctx.strokeStyle = 'rgba(' + col + ',0.35)'; ctx.lineWidth = 1; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, y - r - 8); ctx.lineTo(x, y - 34); ctx.strokeStyle = 'rgba(' + col + ',0.9)'; ctx.stroke();
        ctx.font = '800 15px "Barlow Condensed", "Arial Narrow", sans-serif'; const iw = ctx.measureText(info).width;
        ctx.fillStyle = 'rgb(' + col + ')'; ctx.fillRect(x - 15, y - 60, iw + 46, 28);
        ctx.fillStyle = 'rgba(5,5,5,0.35)'; ctx.fillRect(x + 11, y - 54, 1.5, 16);
        ctx.fillStyle = '#050505'; ctx.font = '800 19px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(lab, x - 2, y - 39);
        ctx.textAlign = 'left'; ctx.font = '800 15px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.fillText(info, x + 18, y - 40);
        ctx.textAlign = 'left';
      });
      if (rv < 1) return;
      // distance tag at the apex
      const m = pts[N >> 1];
      const kmv = L * KM_PER_UNIT, km = kmv.toFixed(1), mins = Math.max(1, Math.round(kmv / 14 * 60));
      const big = km + ' KM', small = '~' + mins + ' MIN RIDE';
      ctx.font = '800 22px "Barlow Condensed", "Arial Narrow", sans-serif'; const bw2 = ctx.measureText(big).width;
      ctx.font = '700 15px "Barlow Condensed", "Arial Narrow", sans-serif'; const sw2 = ctx.measureText(small).width;
      const tw = bw2 + sw2 + 34, th = 36, tx0 = m[0] - tw / 2, ty0 = m[1] - 30 - th;
      ctx.fillStyle = 'rgba(5,9,7,0.94)'; ctx.fillRect(tx0, ty0, tw, th);
      ctx.strokeStyle = 'rgba(57,255,156,0.9)'; ctx.lineWidth = 1.5; ctx.strokeRect(tx0, ty0, tw, th);
      ctx.beginPath(); ctx.moveTo(m[0], ty0 + th); ctx.lineTo(m[0], m[1] - 6); ctx.stroke();
      ctx.textBaseline = 'middle'; ctx.fillStyle = '#FFFFFF'; ctx.font = '800 22px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.fillText(big, tx0 + 12, ty0 + th / 2 + 1);
      ctx.fillStyle = '#BFFFE0'; ctx.font = '700 15px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.fillText(small, tx0 + 22 + bw2, ty0 + th / 2 + 1); ctx.textBaseline = 'alphabetic';
    }
    const drag = { on: false, x: 0, y: 0, sx: 0, sy: 0 };
    let lastCursor = 0;
    function local(e) { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    function nearest(x, y) {
      let best = -1, bd = 18 * 18;
      st.forEach((s) => {
        if (!s.vis) return;
        const d1 = (s.tx - x) ** 2 + (s.ty - y) ** 2, d2 = (s.bx - x) ** 2 + (s.by - y) ** 2, d = Math.min(d1, d2);
        if (d < bd) { bd = d; best = s.i; }
      });
      return best;
    }
    function onMove(e) {
      const [x, y] = local(e);
      look.px = (x / W - 0.5) * 2; look.py = (y / H - 0.5) * 2;
      if (drag.on) {
        goal.yaw += (e.clientX - drag.x) * 0.004; goal.elev = Math.max(0.5, Math.min(1.4, goal.elev - (e.clientY - drag.y) * 0.003));
        drag.x = e.clientX; drag.y = e.clientY; return;
      }
      const i = nearest(x, y);
      if (i !== hover) { hover = i; canvas.style.cursor = i >= 0 ? 'pointer' : 'crosshair'; }
      if (hooks.onHover) hooks.onHover(i, x, y);
      const now = performance.now();
      if (hooks.onCursor && now - lastCursor > 90) { lastCursor = now; const g = unproj(x, y); if (g) hooks.onCursor(toLL(g[0], g[1])); }
    }
    function onDown(e) { if (flight) { flight = null; revealT0 = performance.now(); } drag.on = true; drag.x = drag.sx = e.clientX; drag.y = drag.sy = e.clientY; }
    function onUp(e) {
      const click = drag.on && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5;
      drag.on = false;
      if (routeA >= 0) return;
      if (click && hover >= 0) focus(hover);
      else if (click && picked >= 0) { picked = -1; Object.assign(goal, HOME); glitchUntil = performance.now() + 300; if (hooks.onPick) hooks.onPick(-1); }
    }
    function onWheel(e) { e.preventDefault(); if (flight) { flight = null; revealT0 = performance.now(); } goal.D = Math.max(180, Math.min(1000, goal.D * Math.exp(e.deltaY * 0.001))); }
    function onLeave() { drag.on = false; look.px = 0; look.py = 0; if (hover !== -1) { hover = -1; if (hooks.onHover) hooks.onHover(-1, 0, 0); } }
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    function focus(i) {
      const s = st[i]; if (!s) return;
      flight = null; picked = i; goal.tx = s.x; goal.tz = s.z + 4; goal.D = 230; goal.elev = 1.12;
      glitchUntil = performance.now() + 300;
      if (hooks.onPick) hooks.onPick(i);
    }

    let last = performance.now();
    function loop(now) {
      if (!alive) return;
      const dt = Math.max(0, Math.min(0.05, (now - last) / 1000)); last = now;
      const k = 1 - Math.exp(-dt * 3.2);
      if (flight) {
        const u = Math.min(1, (now - flight.t0) / flight.dur), e = easeIO(u), f = flight.from, g = flight.to;
        cam.tx = f.tx + (g.tx - f.tx) * e; cam.tz = f.tz + (g.tz - f.tz) * e; cam.elev = f.elev + (g.elev - f.elev) * e; cam.yaw = f.yaw + (g.yaw - f.yaw) * e;
        cam.D = f.D + (g.D - f.D) * e + flight.bump * Math.sin(Math.PI * u);
        if (u >= 1) { flight = null; revealT0 = now; }
      } else {
        cam.tx += (goal.tx - cam.tx) * k; cam.tz += (goal.tz - cam.tz) * k; cam.D += (goal.D - cam.D) * k;
      cam.elev += (goal.elev - cam.elev) * k; cam.yaw += (goal.yaw - cam.yaw) * k;
      }
      padR += (padGoal - padR) * k;
      try { draw(now); } catch (err) { if (!loop.err) { loop.err = err; console.error('[dockcast] draw failed', err); } }
      raf = requestAnimationFrame(loop);
    }
    raf = requestAnimationFrame(loop);

    return {
      setHorizon,
      focus,
      setLock(i) { lock = i; },
      setPad(r) { padGoal = r; },
      setRoute(a, b) {
        routeA = a; routeB = b; picked = -1;
        const A = st[a], B = st[b]; if (!A || !B) return;
        const L = Math.hypot(B.x - A.x, B.z - A.z);
        const to = { tx: (A.x + B.x) / 2, tz: (A.z + B.z) / 2 + 3, D: Math.max(90, Math.min(520, L * 3.1 + 40)), elev: 1.0, yaw: HOME.yaw };
        flyTo(to, 1400, Math.max(cam.D, to.D) * 0.35 + 30);
      },
      clearRoute() { flight = null; routeA = routeB = -1; Object.assign(goal, HOME); glitchUntil = performance.now() + 300; },
      routeDistance(a, b) { const A = st[a], B = st[b]; return A && B ? Math.hypot(B.x - A.x, B.z - A.z) * KM_PER_UNIT : 0; },
      reset() { picked = -1; Object.assign(goal, HOME); glitchUntil = performance.now() + 300; if (hooks.onPick) hooks.onPick(-1); },
      destroy() {
        alive = false; cancelAnimationFrame(raf);
        canvas.removeEventListener('pointermove', onMove); canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointerleave', onLeave);
        canvas.removeEventListener('wheel', onWheel);
      },
    };
  }

  class Tactical extends Component {
    constructor(props) {
      super(props);
      this.state = { horizon: 1440, order: [], hover: -1, hx: 0, hy: 0, lock: -1, picked: -1, leftShown: false, fromText: '', toText: '', sugFor: '', routeA: -1, routeB: -1, boot: 0, booted: false, glitch: false, err: null, vh: viewH() };
      this.canvasRef = { current: null };
      this.rows = null;
      this.boot = bootLines(DATA && Array.isArray(DATA.rows) ? DATA.rows.length : 0);
    }

    componentDidMount() {
      this.alive = true;
      this.onResize = () => { const vh = viewH(); if (vh !== this.state.vh) this.setState({ vh }); };
      window.addEventListener('resize', this.onResize);
      this.bootTimer = setInterval(() => {
        if (!this.alive) return;
        const n = this.state.boot + 1;
        if (n <= this.boot.length + 1) { this.setState({ boot: n }); return; }
        if (this.engine) { clearInterval(this.bootTimer); this.setState({ booted: true }); }
      }, 230);
      if (!DATA || !Array.isArray(DATA.rows) || !Array.isArray(DATA.fields)) { this.setState({ err: 'DATA LINK FAILED: NO FORECAST PAYLOAD' }); return; }
      this.rows = normalize(DATA);
      if (!this.rows.length) { this.setState({ err: 'NO FORECASTS IN ' + String(META.table || 'THE PAYLOAD').toUpperCase() }); return; }
      this.geo = GEO;
      this.start(0);
    }
    componentWillUnmount() { this.alive = false; window.removeEventListener('resize', this.onResize); clearInterval(this.bootTimer); clearTimeout(this.glitchTimer); clearTimeout(this.startTimer); clearTimeout(this.blurTimer); if (this.engine) this.engine.destroy(); }
    start(tries) {
      if (!this.alive || this.engine) return;
      const c = this.canvasRef.current || document.querySelector('canvas[data-tac="map"]');
      if (!c || !c.clientWidth || !c.clientHeight) { clearTimeout(this.startTimer); this.startTimer = setTimeout(() => this.start(tries + 1), tries < 40 ? 50 : 300); return; }
      try {
        this.engine = createTactical(c, this.rows, this.geo, {
          onRank: (order) => this.setState({ order }),
          onHover: (i, x, y) => this.setState({ hover: i, hx: x, hy: y }),
          onPick: (i) => { if (this.state.routeA >= 0) return; const nm = i >= 0 && this.rows[i] ? this.rows[i][0] : ''; this.setState(nm ? { picked: i, leftShown: false, fromText: nm, toText: nm, sugFor: '' } : { picked: i, leftShown: false }); },
        });
        this.engine.setHorizon(this.state.horizon);
      } catch (err) {
        if (this.engine) this.engine.destroy();
        this.engine = null;
        this.setState({ err: 'MAP ENGINE ERROR: ' + String((err && err.message) || err).toUpperCase().slice(0, 90) });
        return;
      }
      this.forceUpdate();
    }
    findStation(v) {
      v = (v || '').trim().toUpperCase(); if (!v || !this.rows) return -1;
      const exact = this.rows.findIndex((r) => r[0].toUpperCase() === v); if (exact >= 0) return exact;
      return this.rows.findIndex((r) => r[0].toUpperCase().includes(v));
    }
    autoPlot() {
      const a = this.findStation(this.state.fromText), b = this.findStation(this.state.toText);
      if (a >= 0 && b >= 0 && a !== b && (a !== this.state.routeA || b !== this.state.routeB)) this.plot();
    }
    plot(e) {
      if (e && e.preventDefault) e.preventDefault();
      const a = this.findStation(this.state.fromText), b = this.findStation(this.state.toText);
      if (!(a >= 0 && b >= 0 && a !== b) || !this.engine) return;
      this.setState({ fromText: this.rows[a][0], toText: this.rows[b][0], routeA: a, routeB: b, picked: -1, leftShown: false, sugFor: '' });
      this.engine.setRoute(a, b); this.glitch();
    }
    suggest(text, key) {
      const q = (text || '').trim().toUpperCase(), rows = this.rows || [];
      return rows.map((r, i) => ({ r, i })).filter((x) => !q || x.r[0].toUpperCase().includes(q)).slice(0, 40)
        .map((x) => ({ name: x.r[0], city: x.r[4].toUpperCase(), pick: (e) => { e.preventDefault(); this.setState({ [key]: x.r[0], sugFor: '' }, () => this.autoPlot()); } }));
    }
    glitch() { this.setState({ glitch: true }); clearTimeout(this.glitchTimer); this.glitchTimer = setTimeout(() => this.alive && this.setState({ glitch: false }), 420); }
    setH(h) { this.setState({ horizon: h }); if (this.engine) this.engine.setHorizon(h); this.glitch(); }
    openSug(key) { clearTimeout(this.blurTimer); if (this.state.sugFor !== key) this.setState({ sugFor: key }); }

    renderVals() {
      const s = this.state, rows = this.rows || [];
      const hi = HI[s.horizon], bit = BIT[s.horizon];
      let flagged = 0, under = 0, bikesTotal = 0; const ps = [];
      rows.forEach((r) => { if (r[hi] == null) return; ps.push(r[hi]); if (r[10] & bit) flagged++; if (r[hi] < 90) under++; if (known(r[9])) bikesTotal += r[9]; });
      const codeOf = new Map(s.order.slice(0, 9).map((i, n) => [i, 'T-0' + (n + 1)]));
      const threats = s.order.slice(0, 8).map((i) => {
        const r = rows[i], p = r[hi], [, color] = statusOf(p, r[10] & bit);
        return {
          key: i, code: codeOf.get(i), name: r[0], pct: pctText(p), color,
          line: pctText(p) + ' CHANCE OF A BIKE · ' + countText(r[9]) + ' ' + bikesWord(r[9]) + ' DOCKED AT ' + NOW + ' · ' + r[3] + ' DOCKS' + (r[4] ? ' · ' + r[4].toUpperCase() : ''),
          fill: Math.max(4, 100 - (p || 0)) + '%',
          enter: () => { this.setState({ lock: i }); if (this.engine) this.engine.setLock(i); },
          leave: () => { this.setState({ lock: -1 }); if (this.engine) this.engine.setLock(-1); },
          pick: () => { if (this.engine) this.engine.focus(i); this.glitch(); },
        };
      });
      const ti = s.picked;
      const tr = ti >= 0 ? rows[ti] : null;
      const hz = HORIZONS.find((x) => x[0] === s.horizon);
      let tgt = { show: false, bars: [], name: '', meta: '', jp: '', color: '#8FA59A', bikes: '', bikesWord: 'BIKES', docks: '', pct: '', hAgo: '' };
      if (tr) {
        const [jp, color] = statusOf(tr[hi], tr[10] & bit);
        tgt = {
          show: true, name: tr[0], jp, color,
          meta: ((tr[4] || 'STATION') + (codeOf.get(ti) ? ' · ' + codeOf.get(ti) : '')).toUpperCase(),
          bikes: countText(tr[9]), bikesWord: bikesWord(tr[9]), docks: tr[3], pct: pctText(tr[hi]), hAgo: hz[2],
          bars: HORIZONS.map(([h, label]) => { const p = tr[HI[h]], st = statusOf(p, tr[10] & BIT[h]); return { label, pct: pctText(p), fill: Math.max(3, p || 0) + '%', color: st[1] }; }),
        };
      }
      const hv = s.hover >= 0 ? rows[s.hover] : null;
      const cv = this.canvasRef.current, ox = cv ? cv.offsetLeft : 0, oy = cv ? cv.offsetTop : 0;
      const tag = hv ? { show: true, text: (codeOf.get(s.hover) || 'STN') + ' · ' + hv[0].toUpperCase() + ' · ' + pctText(hv[hi]) + ' · ' + countText(hv[9]) + '/' + hv[3] + ' BIKES AT ' + NOW, left: (ox + s.hx + 22) + 'px', top: Math.max(70, oy + s.hy - 34) + 'px' } : { show: false };
      const tick = rows.map((r, i) => ({ r, i })).filter((x) => x.r[hi] != null && (x.r[10] & bit)).sort((a, b) => a.r[hi] - b.r[hi])
        .map((x) => ({ code: codeOf.get(x.i) || '', name: x.r[0].toUpperCase(), pct: x.r[hi] + '%' }));
      const routing = s.routeA >= 0 && s.routeB >= 0, locked = routing || s.picked >= 0, leftOut = locked && !s.leftShown;
      const z = fitFor(s.vh), at = (x) => +(x / z).toFixed(2) + 'px';
      if (this.engine) this.engine.setPad(routing ? 472 * z + 14 : locked ? 396 * z + 14 : 0);
      let rt = { dist: '', verdict: '', reason: '', vColor: '#8FA59A', vIcon: '', aName: '', aPct: '', aColor: '#8FA59A', aIcon: '', aState: '', aBikes: '', aBikesWord: 'BIKES', aBars: [], bName: '', bOpen: '', bColor: '#8FA59A', bIcon: '', bState: '', bDocks: '' };
      if (routing) {
        const a = rows[s.routeA], b = rows[s.routeB], pa = a[hi];
        const open = freeDocks(b);
        const km = this.engine ? this.engine.routeDistance(s.routeA, s.routeB) : 0;
        const aLv = pa == null ? 3 : (a[10] & bit) ? 2 : pa < 90 ? 1 : 0, bLv = open == null ? 3 : open < 2 ? 2 : open < 5 ? 1 : 0;
        const worst = Math.max(aLv === 3 ? 1 : aLv, bLv === 3 ? 1 : bLv);
        const why = [['', 'PICK-UP UNDER 90%', 'PICK-UP LIKELY EMPTY', 'NO PICK-UP FORECAST'][aLv], ['', 'FEW FREE DOCKS AT DROP-OFF', 'DROP-OFF ALMOST FULL', 'NO DROP-OFF COUNT'][bLv]].filter(Boolean);
        rt = {
          dist: km.toFixed(1) + ' KM · ~' + Math.max(1, Math.round(km / 14 * 60)) + ' MIN RIDE',
          verdict: ['GOOD TO GO', 'HAVE A BACKUP', 'CHOOSE ANOTHER STATION'][worst], reason: why.length ? why.join(' · ') : 'BIKE LIKELY AT A · ROOM TO DOCK AT B', vColor: LV_COLOR[worst], vIcon: LV_ICON[worst],
          aName: a[0], aPct: pctText(pa), aColor: LV_COLOR[aLv], aIcon: LV_ICON[aLv], aState: ['RELIABLE', 'UNCERTAIN', 'LIKELY EMPTY', 'NO FORECAST'][aLv], aBikes: countText(a[9]), aBikesWord: bikesWord(a[9]),
          aBars: HORIZONS.map(([h, label]) => { const p = a[HI[h]], stt = statusOf(p, a[10] & BIT[h]); return { label, pct: pctText(p), fill: Math.max(3, p || 0) + '%', color: stt[1], pressed: s.horizon === h, pick: () => this.setH(h) }; }),
          bName: b[0], bOpen: open == null ? '?' : open, bColor: LV_COLOR[bLv], bIcon: LV_ICON[bLv], bState: ['ROOM TO DOCK', 'FEW FREE DOCKS', 'ALMOST FULL', 'NO RECENT COUNT'][bLv], bDocks: b[3],
        };
      }
      const fa = this.findStation(s.fromText), fb = this.findStation(s.toText);
      const fromSug = this.suggest(s.fromText, 'fromText'), toSug = this.suggest(s.toText, 'toText');
      return {
        canvasRef: this.canvasRef,
        rootClass: (s.glitch ? 'tx-glitch ' : '') + (locked ? 'tx-locked' : '') + (leftOut ? ' tx-leftout' : ''),
        leftClass: 'tx-hud tx-panel' + (leftOut ? ' out' : ''), tabClass: 'tx-tab' + (leftOut ? '' : ' hide'),
        tableClass: 'tx-hud tx-panel' + (locked ? ' outr' : ''), hzClass: 'tx-hud tx-panel' + (locked ? ' out' : ''), targetClass: 'tx-hud tx-panel' + (s.picked >= 0 && !routing ? '' : ' outr'),
        mode: routing ? 'ROUTE' : locked ? 'STATION' : 'OVERVIEW', showLeft: () => this.setState({ leftShown: true }),
        routeClass: 'tx-hud tx-panel' + (routing ? '' : ' outr'), rt,
        fromText: s.fromText, toText: s.toText, setFrom: (e) => { clearTimeout(this.blurTimer); this.setState({ fromText: e.target.value, sugFor: 'from' }); }, setTo: (e) => { clearTimeout(this.blurTimer); this.setState({ toText: e.target.value, sugFor: 'to' }); },
        swap: () => this.setState({ fromText: this.state.toText, toText: this.state.fromText }, () => this.autoPlot()),
        plot: (e) => this.plot(e), keyIn: (e) => { if (e.key !== 'Enter' || e.keyCode === 229 || e.isComposing) return; e.preventDefault(); this.plot(); }, cantPlot: !(fa >= 0 && fb >= 0 && fa !== fb),
        focusFrom: () => this.openSug('from'), focusTo: () => this.openSug('to'),
        blurAny: () => { clearTimeout(this.blurTimer); this.blurTimer = setTimeout(() => { const id = document.activeElement && document.activeElement.id; if (this.alive && id !== 'fromIn' && id !== 'toIn') this.setState({ sugFor: '' }); }, 120); },
        fromSugClass: 'tx-sug' + (s.sugFor === 'from' ? ' on' : ''), toSugClass: 'tx-sug' + (s.sugFor === 'to' ? ' on' : ''),
        fromSug, toSug, fromNone: !!this.rows && !fromSug.length, toNone: !!this.rows && !toSug.length,
        clearRoute: () => { this.setState({ routeA: -1, routeB: -1 }); if (this.engine) this.engine.clearRoute(); this.glitch(); },
        hLong: hz[2], atRisk: under - flagged, clear: ps.length - under, count: ps.length,
        bootClass: 'tx-boot' + (s.booted ? ' done' : ''),
        bootLines: this.boot.slice(0, Math.min(this.boot.length, s.boot)).map(([text, color]) => ({ text, color })).concat(s.err ? [{ text: s.err, color: '#FF2E3A' }] : []),
        hLabel: hz[1],
        horizons: HORIZONS.map(([h, label, jp]) => ({ h, label, jp, pressed: s.horizon === h, pick: () => this.setH(h) })),
        flagged, under, bikesTotal, threats, tgt, tag,
        ticker: tick.concat(tick), tickDur: Math.max(60, Math.round(tick.reduce((n, x) => n + (x.code ? x.code.length + 1 : 0) + x.name.length + x.pct.length + 1, 0) * 8.2 / 40 + tick.length * 44 / 40)) + 's',
        reset: () => { if (this.engine) this.engine.reset(); this.glitch(); },
        posL: 'left: ' + at(24) + '; top: ' + at(86) + '; zoom: ' + z, posHz: 'left: ' + at(24) + '; bottom: ' + at(66) + '; zoom: ' + z,
        posR: 'right: ' + at(24) + '; top: ' + at(86) + '; zoom: ' + z, routeMax: at(s.vh - 110),
      };
    }

    render() {
      const v = this.renderVals(), rt = v.rt, tgt = v.tgt;
      const sug = (list, none) => [
        list.map((o) => html`<button type="button" key=${o.name} onMouseDown=${o.pick}><span>${o.name}</span><small>${o.city}</small></button>`),
        none ? html`<span class="tx-none">NO STATION MATCHES</span>` : null,
      ];
      return html`
<div class=${v.rootClass} style="position: relative; width: 100%; height: 100vh; min-height: 540px; overflow: hidden; background: #030405; color: #E9F1EC; font-family: 'Barlow Condensed', 'Arial Narrow', sans-serif">
  <canvas ref=${v.canvasRef} data-tac="map" role="img" aria-label="Wireframe map of Boston with a light pillar over every dock that may run out of bikes. Drag to turn, scroll to zoom, click a pillar to lock on." style="position: absolute; left: 330px; top: 70px; width: calc(100% - 740px); height: calc(100% - 114px); display: block; cursor: crosshair; touch-action: none"></canvas>
  <div class="tx-scan" aria-hidden="true"></div>
  <div class="tx-corner" aria-hidden="true" style="left: 10px; top: 10px; border-width: 2px 0 0 2px"></div>
  <div class="tx-corner" aria-hidden="true" style="right: 10px; top: 10px; border-width: 2px 2px 0 0"></div>
  <div class="tx-corner" aria-hidden="true" style="left: 10px; bottom: 50px; border-width: 0 0 2px 2px"></div>
  <div class="tx-corner" aria-hidden="true" style="right: 10px; bottom: 50px; border-width: 0 2px 2px 0"></div>

  <header class="tx-hud" style="position: absolute; z-index: 4; left: 24px; right: 24px; top: 18px; height: 44px; display: flex; gap: 10px; align-items: stretch">
    <div style="background: #FF7A00; color: #050505; display: flex; align-items: center; gap: 10px; padding: 0 24px 0 14px; clip-path: polygon(0 0, 100% 0, calc(100% - 16px) 100%, 0 100%)">
      <span style="font-weight: 800; font-size: 25px; letter-spacing: 0.05em">DOCKCAST</span>
    </div>
    <div class="tx-mono" role="search" aria-label="Plan a route" style="flex: 1 1 auto; min-width: 0; border: 1px solid rgba(255,122,0,0.55); display: flex; align-items: center; gap: 10px; padding: 0 12px; font-size: 12px; color: #FFB070; white-space: nowrap">
      <span class="tx-blink" style="display: inline-block; width: 8px; height: 8px; background: #39FF9C; flex: none"></span>
      <label for="fromIn" style="color: #8FA59A; flex: none">FROM</label>
      <span class="tx-field"><input id="fromIn" class="tx-in" placeholder="PICK-UP STATION" autocomplete="off" value=${v.fromText} onInput=${v.setFrom} onFocus=${v.focusFrom} onClick=${v.focusFrom} onKeyDown=${v.keyIn} onBlur=${v.blurAny} />
        <div class=${v.fromSugClass} role="listbox">${sug(v.fromSug, v.fromNone)}</div></span>
      <button type="button" class="tx-swap" aria-label="Swap from and to" onClick=${v.swap}>⇄</button>
      <label for="toIn" style="color: #8FA59A; flex: none">TO</label>
      <span class="tx-field"><input id="toIn" class="tx-in" placeholder="DROP-OFF STATION" autocomplete="off" value=${v.toText} onInput=${v.setTo} onFocus=${v.focusTo} onClick=${v.focusTo} onKeyDown=${v.keyIn} onBlur=${v.blurAny} />
        <div class=${v.toSugClass} role="listbox">${sug(v.toSug, v.toNone)}</div></span>
      <button type="button" class="tx-go" disabled=${v.cantPlot} onClick=${v.plot}>PLOT ROUTE</button>
    </div>
    <div class="tx-mono" style="border: 1px solid rgba(57,255,156,0.5); color: #39FF9C; display: flex; align-items: center; gap: 10px; padding: 0 14px; font-size: 12px; white-space: nowrap"><span style="color: #8FA59A">MODE</span><span>${v.mode}</span></div>
  </header>

  <section class=${v.leftClass} aria-label="Situation" style="position: absolute; ${v.posL}; width: 300px; display: flex; flex-direction: column; gap: 10px">
    <h1 class="tx-chroma" style="margin: 0 0 2px; font-size: 38px; font-weight: 800; line-height: 0.9; letter-spacing: 0.02em">BIKE AVAILABILITY<br />FORECAST</h1>
    <div class="tx-mono" style="font-size: 11px; line-height: 1.6; color: #FFB070">HOW LIKELY EACH DOCK IS TO HAVE AT LEAST ONE BIKE AT ${AT}, PREDICTED <span style="color: #FFFFFF">${v.hLong}</span> EARLIER.</div>
    <div class="tx-tile" style="border-color: #FF2E3A"><b style="color: #FF2E3A">${v.flagged}</b><span><strong>DOCKS LIKELY EMPTY</strong><small>THE MODEL'S OWN CALL: MOST LIKELY NO BIKE LEFT AT ${AT}. RED HEX ON THE MAP.</small></span></div>
    <div class="tx-tile"><b style="color: #FF7A00">${v.atRisk}</b><span><strong>DOCKS UNCERTAIN</strong><small>PROBABLY FINE, BUT UNDER A 90% CHANCE. ORANGE PILLAR, TALLER = LESS LIKELY.</small></span></div>
    <div class="tx-tile" style="border-color: rgba(57,255,156,0.4)"><b style="color: #39FF9C">${v.clear}</b><span><strong>DOCKS RELIABLE</strong><small>90% OR BETTER CHANCE OF A BIKE. GREEN DOT.</small></span></div>
    <div class="tx-tile" style="border-color: rgba(255,255,255,0.25)"><b style="color: #F2F2F2; font-size: 40px">${v.bikesTotal}</b><span><strong>BIKES DOCKED AT ${NOW}</strong><small>COUNTED AT THE LAST SNAPSHOT, ACROSS ${v.count} DOCKS. NOT A FORECAST.</small></span></div>
    <div class="tx-mono" style="font-size: 10px; line-height: 1.6; color: #8FA59A">DRAG TO TURN · SCROLL TO ZOOM · CLICK A PILLAR OR A ROW TO OPEN A STATION · CLICK EMPTY GROUND TO RETURN</div>
  </section>
  <button type="button" class=${v.tabClass} onClick=${v.showLeft}>SITUATION</button>

  <div class=${v.hzClass} role="group" aria-label="How far ahead" style="position: absolute; ${v.posHz}; display: flex; gap: 6px; align-items: center">
    <span class="tx-mono" style="font-size: 11px; color: #FFB070; letter-spacing: 0.12em; padding-right: 8px">HORIZON</span>
    ${v.horizons.map((h) => html`
      <button type="button" key=${h.h} class="tx-hex" aria-pressed=${h.pressed} onClick=${h.pick}>
        <span style="font-size: 22px; font-weight: 800; line-height: 1">${h.label}</span>
        <span class="tx-mono" style="font-size: 10px">${h.jp}</span>
      </button>`)}
  </div>

  <aside class=${v.tableClass} aria-label="Most likely to be empty" style="position: absolute; ${v.posR}; width: 372px; display: flex; flex-direction: column; gap: 2px">
    <div style="display: flex; justify-content: space-between; align-items: center; background: #FF2E3A; color: #050505; padding: 6px 12px">
      <span style="font-weight: 800; font-size: 19px; letter-spacing: 0.04em">LOWEST CHANCE OF A BIKE</span>
      <span class="tx-mono" style="font-size: 11px">${v.hLabel} AHEAD</span>
    </div>
    <ol style="list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px">
      ${v.threats.map((r) => html`
        <li key=${r.key}>
          <button type="button" class="tx-row" onMouseEnter=${r.enter} onMouseLeave=${r.leave} onFocus=${r.enter} onBlur=${r.leave} onClick=${r.pick}>
            <span class="tx-mono" style="font-size: 13px; color: ${r.color}">${r.code}</span>
            <span class="tx-name">${r.name}</span>
            <span style="font-size: 24px; font-weight: 800; text-align: right; line-height: 1; color: ${r.color}">${r.pct}</span>
            <span class="tx-seg" style="--f: ${r.fill}; color: ${r.color}"></span>
            <span class="tx-mono" style="grid-column: 2 / 4; font-size: 10px; color: #A9B8B0; line-height: 1.4">${r.line}</span>
          </button>
        </li>`)}
    </ol>
  </aside>

  ${v.tag.show ? html`<div class="tx-mono" style="position: absolute; left: ${v.tag.left}; top: ${v.tag.top}; pointer-events: none; background: rgba(5,5,5,0.85); border: 1px solid #FF7A00; color: #FFB070; padding: 4px 8px; font-size: 12px; white-space: nowrap">${v.tag.text}</div>` : null}

  <section class=${v.targetClass} aria-label="Station detail" style="position: absolute; ${v.posR}; width: 372px; border: 1px solid #FF7A00; background: rgba(6,8,7,0.88); padding: 12px 14px; display: flex; flex-direction: column; gap: 10px">
    <div style="display: flex; justify-content: space-between; gap: 10px">
      <span class="tx-mono" style="font-size: 12px; color: #FF7A00; letter-spacing: 0.12em">STATION FOCUS</span>
      <span class="tx-mono" style="font-size: 12px; color: ${tgt.color}">${tgt.jp}</span>
    </div>
    <div style="font-size: 28px; font-weight: 800; line-height: 1; text-transform: uppercase">${tgt.name}</div>
    <div class="tx-mono" style="font-size: 11px; color: #8FA59A; letter-spacing: 0.06em">${tgt.meta}</div>
    <div style="display: flex; flex-direction: column; gap: 6px; border-top: 1px solid rgba(233,241,236,0.14); padding-top: 10px">
      <span class="tx-mono" style="font-size: 11px; color: #8FA59A; letter-spacing: 0.12em">NOW · ${NOW}</span>
      <div style="display: flex; gap: 24px; align-items: baseline">
        <span style="font-size: 26px; font-weight: 800; line-height: 1; color: #E9F1EC">${tgt.bikes} <span class="tx-mono" style="font-size: 11px; font-weight: 400; color: #8FA59A">${tgt.bikesWord} DOCKED</span></span>
        <span style="font-size: 26px; font-weight: 800; line-height: 1; color: #E9F1EC">${tgt.docks} <span class="tx-mono" style="font-size: 11px; font-weight: 400; color: #8FA59A">DOCKS IN TOTAL</span></span>
      </div>
    </div>
    <span class="tx-mono" style="font-size: 11px; color: #FFB070; letter-spacing: 0.12em; border-top: 1px solid rgba(255,122,0,0.35); padding-top: 10px">FORECAST · ${AT}</span>
    <div style="display: flex; gap: 14px; align-items: baseline">
      <span style="font-size: 48px; font-weight: 800; line-height: .9; color: ${tgt.color}">${tgt.pct}</span>
      <span class="tx-mono" style="font-size: 11px; color: #C2D0C8; line-height: 1.4">CHANCE OF A BIKE · PREDICTED ${tgt.hAgo} EARLIER</span>
    </div>
    <div style="display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px">
      ${tgt.bars.map((b) => html`
        <div key=${b.label} style="display: flex; flex-direction: column; gap: 5px">
          <span class="tx-mono" style="font-size: 10px; color: #8FA59A">${b.label}</span>
          <span class="tx-seg" style="--f: ${b.fill}; color: ${b.color}"></span>
          <span style="font-size: 22px; font-weight: 700; line-height: 1; color: ${b.color}">${b.pct}</span>
        </div>`)}
    </div>
    <div role="group" aria-label="How far ahead" style="display: flex; gap: 6px; align-items: center; border-top: 1px solid rgba(255,122,0,0.35); padding-top: 10px">
      <span class="tx-mono" style="font-size: 10px; color: #FFB070; letter-spacing: 0.12em; padding-right: 6px">HORIZON</span>
      ${v.horizons.map((h) => html`<button type="button" key=${h.h} class="tx-hex sm" aria-pressed=${h.pressed} onClick=${h.pick}><span style="font-weight: 800; line-height: 1">${h.label}</span></button>`)}
    </div>
    <button type="button" class="tx-btn" onClick=${v.reset}>BACK TO OVERVIEW</button>
  </section>

  <section class=${v.routeClass} aria-label="Route" style="position:absolute;${v.posR};width:448px;max-height:${v.routeMax};overflow-y:auto;display:flex;flex-direction:column;gap:14px;padding:16px;border:1px solid rgba(57,255,156,.4);background:#050907">
    <div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px"><span class="tx-mono" style="font-size:12px;color:#39FF9C;letter-spacing:.14em">ROUTE PLAN</span><span class="tx-mono" style="font-size:14px;color:#E9F1EC;letter-spacing:.04em">${rt.dist}</span></div>
    <div role="status" style="display:flex;align-items:center;gap:14px;padding:14px 16px;background:${rt.vColor};color:#050505">
      <svg class="tx-ico" width="28" height="28" viewBox="0 0 16 16" aria-hidden="true"><path d=${rt.vIcon}></path></svg>
      <div style="display:flex;flex-direction:column;gap:5px;min-width:0">
        <span style="font-size:30px;font-weight:800;line-height:.95;letter-spacing:.03em">${rt.verdict}</span>
        <span class="tx-mono" style="font-size:12px;line-height:1.35;letter-spacing:.04em">${rt.reason}</span>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:28px">
      <div style="display:flex;flex-direction:column;gap:8px;min-width:0">
        <span style="display:flex;align-items:center;gap:8px"><span style="width:22px;height:20px;display:flex;align-items:center;justify-content:center;background:#FF7A00;color:#050505;font-size:15px;font-weight:800">A</span><span class="tx-mono" style="font-size:11px;color:#C2D0C8;letter-spacing:.14em">PICK UP</span></span>
        <span class="tx-name2" style="font-size:22px;font-weight:800;line-height:1.05;text-transform:uppercase;color:#E9F1EC">${rt.aName}</span>
        <span class="tx-mono" style="font-size:11px;color:#FFB070;letter-spacing:.12em">FORECAST · ${AT}</span>
        <span style="font-size:60px;font-weight:800;line-height:.85;color:#F4F7F5">${rt.aPct}</span>
        <span class="tx-mono" style="font-size:11px;line-height:1.4;color:#C2D0C8">CHANCE OF A BIKE</span>
        <span class="tx-chip" style="background:${rt.aColor}"><svg class="tx-ico" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d=${rt.aIcon}></path></svg>${rt.aState}</span>
        <span class="tx-mono" style="font-size:11px;line-height:1.4;color:#8FA59A">NOW · ${NOW}: ${rt.aBikes} ${rt.aBikesWord} DOCKED</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;min-width:0">
        <span style="display:flex;align-items:center;gap:8px"><span style="width:22px;height:20px;display:flex;align-items:center;justify-content:center;background:#39FF9C;color:#050505;font-size:15px;font-weight:800">B</span><span class="tx-mono" style="font-size:11px;color:#C2D0C8;letter-spacing:.14em">DROP OFF</span></span>
        <span class="tx-name2" style="font-size:22px;font-weight:800;line-height:1.05;text-transform:uppercase;color:#E9F1EC">${rt.bName}</span>
        <span class="tx-mono" style="font-size:11px;color:#8FA59A;letter-spacing:.12em">NOW · ${NOW}</span>
        <span style="font-size:60px;font-weight:800;line-height:.85;color:#F4F7F5">${rt.bOpen}</span>
        <span class="tx-mono" style="font-size:11px;line-height:1.4;color:#C2D0C8">FREE DOCKS</span>
        <span class="tx-chip" style="background:${rt.bColor}"><svg class="tx-ico" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d=${rt.bIcon}></path></svg>${rt.bState}</span>
        <span class="tx-mono" style="font-size:11px;line-height:1.4;color:#8FA59A">OUT OF ${rt.bDocks} DOCKS</span>
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;border-top:1px solid rgba(255,154,64,.3);padding-top:12px">
      <span class="tx-mono" style="font-size:11px;color:#FFB070;letter-spacing:.12em">PICK-UP FORECAST BY HORIZON</span>
      <div role="group" aria-label="How far ahead" style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px">${rt.aBars.map((b) => html`<button type="button" key=${b.label} class="tx-hz" aria-pressed=${b.pressed} onClick=${b.pick}><span class="tx-mono" style="font-size:11px;color:#C2D0C8">${b.label}</span><span class="tx-seg trk" style="--f: ${b.fill}; color: ${b.color}"></span><span style="font-size:20px;font-weight:700;line-height:1;color:#F4F7F5">${b.pct}</span></button>`)}</div>
    </div>
    <button type="button" class="tx-ghost" onClick=${v.clearRoute}>BACK TO OVERVIEW</button>
  </section>
  <div class="tx-band" aria-hidden="true" style="position: absolute; left: 0; right: 0; bottom: 0; height: 40px; background: repeating-linear-gradient(-45deg, #FF7A00 0 12px, #0A0A0A 12px 24px)">
    <div style="position: absolute; left: 110px; right: 110px; top: 7px; bottom: 7px; background: #050505; overflow: hidden; display: flex; align-items: center">
      <span class="tx-mono" style="position: relative; z-index: 1; flex: none; align-self: stretch; display: flex; align-items: center; margin-right: 18px; padding: 0 12px; background: #FF2E3A; color: #050505; font-size: 12px; letter-spacing: 0.1em; white-space: nowrap">LIKELY EMPTY · ${v.hLabel}</span>
      <div class="tx-track tx-mono" style="font-size: 13px; color: #FF9A40; letter-spacing: 0.08em; animation-duration: ${v.tickDur}">
        ${v.ticker.map((t) => html`<span style="white-space: nowrap"><span style="color: #FF2E3A">${t.code}</span> ${t.name} <span style="color: #F2F2F2">${t.pct}</span></span>`)}
      </div>
    </div>
  </div>

  <div class=${v.bootClass} aria-hidden="true">
    ${v.bootLines.map((b) => html`<div class="tx-line" style="color: ${b.color}">${b.text}</div>`)}
  </div>
</div>`;
    }
  }

  render(html`<${Tactical} />`, document.getElementById('app'));
})();
