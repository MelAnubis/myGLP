// Funciones geométricas puras (sin dependencias del navegador) para poder probarlas con Node.

const R = 6371008.8; // radio medio de la Tierra en metros
const toRad = (d) => (d * Math.PI) / 180;

/** Distancia en metros entre dos puntos [lat, lon]. */
export function haversine(a, b) {
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Distancias acumuladas (m) a lo largo de una polilínea [[lat, lon], ...]. */
export function cumulativeDistances(line) {
  const out = new Float64Array(line.length);
  for (let i = 1; i < line.length; i++) out[i] = out[i - 1] + haversine(line[i - 1], line[i]);
  return out;
}

/** Caja envolvente {minLat, maxLat, minLon, maxLon} ampliada en `marginM` metros. */
export function bbox(line, marginM = 0) {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [lat, lon] of line) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const dLat = marginM / 111320;
  const dLon = marginM / (111320 * Math.cos(toRad((minLat + maxLat) / 2)));
  return { minLat: minLat - dLat, maxLat: maxLat + dLat, minLon: minLon - dLon, maxLon: maxLon + dLon };
}

/**
 * Simplificación Douglas-Peucker (tolerancia en metros). Devuelve los índices conservados,
 * para poder seguir usando las distancias acumuladas de la línea original.
 */
export function simplifyIndices(line, toleranceM) {
  const n = line.length;
  if (n <= 2) return line.map((_, i) => i);
  const lat0 = line[0][0];
  const kx = 111320 * Math.cos(toRad(lat0));
  const ky = 110540;
  const xy = line.map(([lat, lon]) => [lon * kx, lat * ky]);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = toleranceM * toleranceM;
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = -1, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = segDist2(xy[i], xy[s], xy[e]).d2;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol2 && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

// Distancia al cuadrado de p al segmento ab (coordenadas planas) y parámetro t de proyección.
function segDist2(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * dx - p[0], y = a[1] + t * dy - p[1];
  return { d2: x * x + y * y, t };
}

/**
 * Prepara una ruta para consultas rápidas de "¿a qué distancia está este punto?".
 * line: [[lat, lon], ...] con la geometría completa.
 */
export function prepareRoute(line, toleranceM = 25) {
  const cum = cumulativeDistances(line);
  const idx = simplifyIndices(line, toleranceM);
  const pts = idx.map((i) => line[i]);
  const km = idx.map((i) => cum[i]);
  return { line, pts, cum: km, length: cum[cum.length - 1] || 0 };
}

/**
 * Proyecta un punto sobre la ruta preparada.
 * Devuelve { distance: metros hasta la ruta, along: metros recorridos desde el origen, point: [lat, lon] }.
 */
export function projectOnRoute(route, p) {
  const { pts, cum } = route;
  const kx = 111320 * Math.cos(toRad(p[0]));
  const ky = 110540;
  const P = [p[1] * kx, p[0] * ky];
  let best = { d2: Infinity, along: 0, point: pts[0] };
  for (let i = 1; i < pts.length; i++) {
    const A = [pts[i - 1][1] * kx, pts[i - 1][0] * ky];
    const B = [pts[i][1] * kx, pts[i][0] * ky];
    const { d2, t } = segDist2(P, A, B);
    if (d2 < best.d2) {
      const segLen = cum[i] - cum[i - 1];
      best = {
        d2,
        along: cum[i - 1] + t * segLen,
        point: [pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0]), pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1])],
      };
    }
  }
  return { distance: Math.sqrt(best.d2), along: best.along, point: best.point };
}

/**
 * Filtra elementos {lat, lon} que estén a menos de maxDistM de la ruta.
 * Añade `distance` (m) y `along` (m) a cada resultado y los ordena por `along`.
 */
export function itemsNearRoute(route, items, maxDistM) {
  const bb = bbox(route.pts, maxDistM);
  const out = [];
  for (const it of items) {
    if (it.lat < bb.minLat || it.lat > bb.maxLat || it.lon < bb.minLon || it.lon > bb.maxLon) continue;
    const pr = projectOnRoute(route, [it.lat, it.lon]);
    if (pr.distance <= maxDistM) out.push({ ...it, distance: pr.distance, along: pr.along });
  }
  out.sort((a, b) => a.along - b.along);
  return out;
}

/** Puntos muestreados a lo largo de la ruta cada `stepM` metros (para consultas Overpass). */
export function samplePoints(route, stepM) {
  const { pts, cum } = route;
  const out = [pts[0]];
  let next = stepM;
  for (let i = 1; i < pts.length; i++) {
    while (cum[i] >= next) {
      const segLen = cum[i] - cum[i - 1] || 1;
      const t = (next - cum[i - 1]) / segLen;
      out.push([
        pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0]),
        pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1]),
      ]);
      next += stepM;
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Convierte "1,234" o "1.234" en número; devuelve NaN si está vacío. */
export function parseSpanishNumber(s) {
  if (s == null) return NaN;
  const t = String(s).trim().replace(',', '.');
  return t === '' ? NaN : Number(t);
}
