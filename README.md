# myGLP · Rutas en coche con GLP

App web para el móvil que, como Google Maps, calcula una ruta en coche y además marca:

- **Gasolineras con GLP** a lo largo del trayecto, con su **precio actual** (datos oficiales del Ministerio para la Transición Ecológica), coloreadas de más barata (verde) a más cara (rojo).
- **Sitios para comer** cerca de la ruta (restaurantes, cafeterías, áreas de servicio de OpenStreetMap), destacando con ★ los recomendados y los que tienen **GLP al lado**.
- Botón **«Abrir en Google Maps»** con las paradas elegidas ya añadidas, para navegar con voz.

Se instala en el móvil como una app (PWA), sin tiendas de aplicaciones y sin coste.

## Uso

1. Escribe el origen (o toca el icono de ubicación) y el destino.
2. Elige a qué distancia máxima de la ruta buscar gasolineras (1, 2, 5 o 10 km).
3. Pulsa **Calcular ruta**. Si hay rutas alternativas, aparecen como botones arriba de la lista.
4. En la lista **GLP** verás cada gasolinera con su punto kilométrico del viaje y su precio. «Orden» alterna entre orden de ruta y precio.
5. En **Comer**, los ★ son los sitios mejor puntuados en cada tramo de ~50 km. «Ver reseñas» abre el sitio en Google Maps para consultar sus valoraciones.
6. Toca **+** en las gasolineras o restaurantes donde quieras parar y después **Abrir en Google Maps**.

## Publicarla (GitHub Pages)

1. En GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch**.
2. Elige la rama (`main` cuando se fusione, o la rama de trabajo) y la carpeta `/ (root)`. Guarda.
3. A los pocos minutos estará en `https://<tu-usuario>.github.io/myGLP/`.

## Instalarla en el móvil

- **Android (Chrome):** abre la dirección → menú ⋮ → **Instalar aplicación** / **Añadir a pantalla de inicio**.
- **iPhone (Safari):** abre la dirección → botón Compartir → **Añadir a pantalla de inicio**.

## De dónde salen los datos

| Dato | Fuente | Notas |
|---|---|---|
| Precios del GLP | Servicio REST de precios de carburantes del Ministerio (MITECO) | Se descargan en el móvil y se guardan 1 hora. Si fallan, se prueban dos proxies públicos y después la copia `data/glp.json`. |
| Rutas | OSRM (servidor público de demostración) | Gratuito, sin clave. |
| Direcciones | Photon y Nominatim (OpenStreetMap) | Gratuito, sin clave. |
| Comida | Overpass (OpenStreetMap) | OpenStreetMap no tiene valoraciones: la ★ es una puntuación orientativa (tipo de local, cocina, horario, web, cercanía a GLP). |
| Mapa | Teselas de OpenStreetMap | Las zonas ya vistas quedan guardadas para usarlas sin cobertura. |

### Copia automática de precios

La acción `.github/workflows/update-glp.yml` descarga los precios tres veces al día y guarda solo las gasolineras con GLP en `data/glp.json` (unos cientos de KB), que la app usa si el servicio del Ministerio no responde. Las acciones programadas solo se ejecutan desde la rama principal; también puede lanzarse a mano en **Actions → Actualizar precios GLP → Run workflow**.

> El servicio del Ministerio a veces rechaza conexiones desde fuera de España (los servidores de GitHub están en EE. UU.). Si la acción falla por eso, la app sigue funcionando descargando los precios directamente desde el móvil.

## Desarrollo

Sin compilación ni dependencias: HTML, CSS y JavaScript (módulos ES) con Leaflet incluido en `vendor/`.

```bash
npm start      # servidor local en http://localhost:8080
npm test       # pruebas de geometría y del formato de datos del Ministerio
```

Estructura:

- `index.html`, `css/app.css`: interfaz.
- `js/app.js`: lógica de la app (mapa, listas, paradas, Google Maps).
- `js/geo.js`: cálculo de distancias a la ruta y punto kilométrico.
- `js/stations.js`, `js/stations-parse.js`: descarga y lectura de los precios.
- `js/services.js`: direcciones, rutas y sitios para comer.
- `sw.js`, `manifest.webmanifest`, `icons/`: instalación como app y uso sin conexión.

## Próximas mejoras posibles

- Valoraciones reales de restaurantes con la API de Google Places (requiere clave con facturación).
- Calcular la autonomía del coche y avisar de dónde repostar GLP como muy tarde.
- Desvío real (en minutos) a cada gasolinera en lugar de la distancia en línea recta.
- Paradas intermedias en la ruta (vía).
