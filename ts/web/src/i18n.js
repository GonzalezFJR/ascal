/* Texts of the web app in English (default) and Spanish. Elements with data-i18n get their textContent, with
 * data-i18n-html their innerHTML, with data-i18n-title / data-i18n-ph their title / placeholder. t(key, vars) for
 * texts built in code ({name} placeholders). */

const PAPER = {
  authors: "J. R. González Fernández, L. Hermosa Muñoz, M. Fernández Alonso, L. González Cuesta",
  title: "Automatic astrometric calibration of low-cost all-sky cameras",
  journal: "The Open Journal of Astrophysics 9, 173392 (2026)",
  doi: "https://doi.org/10.33232/001c.173392",
  arxiv: "https://arxiv.org/abs/2609.15724",
};

export { PAPER };

const CODE = (lines) => `<pre class="code"><code>${lines}</code></pre>`;

export const I18N = {
  en: {
    "meta.title": "ASCAL · astrometric calibration of all-sky frames",
    "nav.calibrate": "Calibrate",
    "nav.about": "About ASCAL",
    "nav.paper": "Paper",
    "nav.code": "Code",
    "lang.label": "Language",

    "landing.kicker": "ASCAL",
    "landing.title": "Astrometric calibration of all-sky frames",
    "landing.lead":
      "Give ASCAL one night image of a fisheye all-sky camera. It finds the stars, identifies them without any prior calibration, mask or manual step, and fits the mapping between every pixel and the sky: optical centre, focal length, lens distortion and tilt of the camera.",
    "landing.enter": "Enter",
    "landing.f1":
      "<b>One frame is enough.</b> The site and the time of the exposure are all it needs, and it reads them from the file when they are there.",
    "landing.f2": "<b>In your browser.</b> The calibration runs on your computer: your images are never uploaded.",
    "landing.f3":
      "<b>Ready to use.</b> Download the fitted parameters as JSON and apply them to every frame with the open-source Python package.",
    "landing.paper": "Reference paper",
    "landing.read": "Read the paper",

    "app.title": "Calibrate your frames",
    "app.lead":
      "Drop one or several night frames. ASCAL reads the time and the site from each file (FITS header, EXIF and GPS tags) and starts as soon as both are known; if they are missing, it asks you.",
    "drop.title": "Drop frames here",
    "drop.sub": "or click to choose files",
    "drop.formats": "JPEG, PNG, TIFF, FITS (also .fz), camera raw · processed in this browser",
    privacy: "<b>No upload.</b> Everything runs in this browser: your images never leave your computer.",
    "examples.title": "Try an example",
    "examples.sub": "A real frame is downloaded and calibrated live in your browser.",
    "examples.credit": "Data",
    "examples.from": "converted from {f}",
    "footer.credits": "Star positions from Hipparcos (ESA 1997); constellation figures from d3-celestial (O. Frohn).",

    "queue.title": "Frames",
    "queue.together": "Calibrate together",
    "queue.togetherHint":
      "Fits one model to all the frames that have a time and a site: they must come from the same camera, without moving it. Useful when each frame has few stars.",
    "queue.clear": "Clear list",
    "queue.group": "Together: {n} frames",
    "st.reading": "Reading the file…",
    "st.ready": "Ready",
    "st.queued": "Waiting",
    "st.running": "Calibrating… {s} s",
    "st.done": "{n} stars · median {m} px",
    "st.failed": "Not calibrated",
    "st.needs": "Time or site needed",
    "st.cancelled": "Cancelled",
    "st.groupDone": "{n} stars in total",
    "dtp.now": "Now (UTC)",
    "dtp.done": "Done",
    "meta.time": "Time",
    "meta.site": "Site",
    "meta.missing": "not found",
    "meta.local": "camera clock, time zone unknown",
    "src.fits": "FITS header",
    "src.exif": "EXIF",
    "src.gps": "GPS",
    "src.filename": "file name",
    "src.example": "example",
    "src.user": "entered by you",
    "act.view": "View",
    "act.edit": "Edit",
    "act.remove": "Remove",
    "act.cancel": "Cancel",
    "act.retry": "Retry",
    "act.log": "Log",

    "needs.title": "Time and site of {name}",
    "needs.lead":
      "They could not be read reliably from the file. Enter the start of the exposure and where the camera is.",
    "needs.found": "Found {t} ({src}). Check it and choose its time zone.",
    "f.utc": "Exposure start",
    "f.tz": "Time zone of this time",
    "f.exposure": "Exposure (s)",
    "f.optional": "optional",
    "f.lat": "Latitude (° N)",
    "f.lon": "Longitude (° E)",
    "f.elev": "Elevation (m)",
    "f.geo": "Use my current location",
    "f.applyAll": "Use this site (and this time zone for camera clocks) for the other frames",
    "f.submit": "Calibrate",
    "f.later": "Not now",
    "adv.title": "Advanced options (all frames)",
    "adv.maxtime": "Search time budget (s)",
    "adv.maxtimeTip": "Time allowed for the search of the calibration, star detection not included",
    "adv.parity": "Image parity",
    "adv.auto": "automatic",
    "adv.direct": "direct",
    "adv.mirror": "mirrored",
    "adv.kernel": "Detection kernel",
    "adv.kernelTip": "Star-detection kernel FWHM: auto, or 1.5 to 15 pixels",

    "err.fill": "Fill in the time, latitude and longitude.",
    "err.time": "Write the time as YYYY-MM-DD hh:mm:ss.",
    "err.elev": "The elevation must be between {a} and {b} m.",
    "err.latlon": "Latitude must be within ±90° and longitude within ±180°.",
    "err.kernel": 'The detection kernel must be "auto" or between {a} and {b} px.',
    "err.maxtime": "The search time budget must be between 10 and {b} s.",
    "err.size": "The file is larger than {b} MB.",
    "err.memory": "This image needs about {g} GB of memory, more than a browser tab can use.",
    "err.memoryAsk":
      "This image needs about {g} GB of memory and this device reports {d} GB. The tab may run out of memory. Continue?",
    "err.geo": "Could not read your location.",
    "err.nogeo": "Geolocation is not available in this browser.",
    "err.together": "Calibrating together needs at least two frames with a time and the same site (within 1 km).",
    "err.example": "The example could not be downloaded.",
    "fail.calibration": "The image could not be calibrated",
    "fail.input": "The file could not be read",
    "fail.internal": "Error",
    "fail.tips":
      "<li>Check the time (UTC, not local time) and the coordinates (longitude east positive).</li><li>The frame must be a clear night image of most of the sky, with stars down to magnitude 4–5.</li><li>For mirrored images try the parity option; for blurred or bloated stars a wider detection kernel (e.g. 6 px).</li><li>Very large or star-poor images may need a longer time budget.</li>",

    "res.sub": "{t} UTC (mid-exposure) · {lat}°, {lon}° · {n} stars, median {m} px",
    "res.local": "These results exist only in this tab: download what you need with the Export buttons.",
    "res.joint": "Calibrated together with {n} frames ({p} stars in total); this view shows the stars of this frame.",
    "v.layers": "Layers",
    "v.image": "Image",
    "v.bright": "Brightness",
    "v.contrast": "Contrast",
    "v.arrows": "Residual arrows ×",
    "v.export": "Export",
    "v.png": "Image with layers (PNG)",
    "v.cal": "Calibration parameters (JSON)",
    "v.all": "All results (JSON)",
    "v.csv": "Matched stars (CSV)",
    "v.panel": "Summary figure (PNG)",
    "v.drawing": "Drawing…",
    "v.move": "Move over the image",
    "v.outside": "outside the image",
    "v.hint": "Scroll or pinch to zoom · drag to pan · double-click to zoom in",
    "v.zin": "Zoom in",
    "v.zout": "Zoom out",
    "v.zfit": "Fit",
    "v.z1": "1 image pixel = 1 screen pixel",
    "v.rejected": "rejected by the robust fit",
    "v.notmatched": "catalogue position, not matched",
    "v.residual": "residual",
    "v.zenith": "zenith",
    "v.centre": "optical centre",
    "L.image": "Image",
    "L.pairs": "Matched stars",
    "L.vectors": "Residual arrows",
    "L.detections": "All detections",
    "L.catalog": "Catalogue stars",
    "L.names": "Star names",
    "L.grid": "Alt/az grid",
    "L.cardinal": "Cardinal points",
    "L.constellations": "Constellations",
    "L.constnames": "Constellation names",
    "L.markers": "Zenith and optical centre",

    "k.stars": "matched stars",
    "k.median": "median residual ({a}′)",
    "k.rms": "rms residual",
    "k.within": "stars within 1 px",
    "k.tilt": "tilt of the camera",
    "k.time": "processing time",
    "t.model": "Camera model",
    "t.quality": "Fit quality",
    "t.frame": "Frame and processing",
    "r.centre": "Optical centre (x, y)",
    "r.centreNote": "px",
    "r.centreMirror": "px, in the un-mirrored frame",
    "r.f": "Focal length f",
    "r.fNote": "px/rad ({a} px/°)",
    "r.psi": "Image rotation ψ",
    "r.psiNote": "°, azimuth of the image up direction",
    "r.tau": "Tilt τx, τy",
    "r.tilt": "Total tilt",
    "r.tiltNote": "° between optical axis and zenith",
    "r.dec": "Decentering p₁, p₂",
    "r.notFitted": "not fitted",
    "r.mirror": "Mirrored image",
    "r.yes": "yes",
    "r.no": "no",
    "r.zenith": "Zenith at pixel",
    "r.horizon": "Horizon radius",
    "r.horizonNote": "px from the optical centre",
    "r.scale": "Plate scale",
    "r.scaleNote": "′ per px, on the axis / at the horizon",
    "r.matched": "Matched stars",
    "r.matchedNote": "of {a} candidate pairs, {b} detections",
    "r.median": "Median residual",
    "r.medianNote": "px = {a}″ on the axis",
    "r.rms": "RMS residual",
    "r.p90": "90th percentile",
    "r.within": "Within 1 px",
    "r.band": "Altitude {a}°",
    "r.bandNote": "{a} stars, p90 {b} px",
    "r.image": "Image",
    "r.mid": "Mid-exposure",
    "r.midNote": "UTC, exposure {a} s",
    "r.site": "Site",
    "r.detections": "Detections",
    "r.detNote": "star FWHM {a} px, kernel {b} px",
    "r.disc": "Sky disc",
    "r.hyp": "Accepted hypothesis",
    "r.hypNote": "{a} parity, {b} prior{c}",
    "r.hypDet": ", detection repeated with a {a}× kernel",
    "r.margin": "Pose margin",
    "r.marginNote": "best pose against the next one",
    "r.smooth": "Pre-smoothing",
    "r.smoothNote": "undersampled stars are smoothed",
    "r.tiles": "Tiles",
    "r.tilesNote": "parallel detection above 16 Mpx",
    "r.time": "Time",
    "r.timeNote": "{a} s detection + {b} s calibration",
    "r.refraction": "Refraction",
    "r.applied": "applied",
    "r.refractionNote": "Saemundsson (1986), pressure from the elevation",
    "r.frames": "Frames calibrated together",
    "disc.sky_disc": "detected sky disc",
    "disc.circumscribed": "circle circumscribed to the sensor",
    "disc.inscribed": "circle inscribed in the sensor",
    "disc.hough": "Hough circle",
    "prior.equisolid": "equisolid-like",
    "prior.stereographic": "stereographic-like",
    "prior.equidistant": "equidistant",
    "par.direct": "direct",
    "par.mirror": "mirrored",

    "c.diag": "Diagnostics",
    "c.diagNote":
      "Every chart is interactive: hover for details, drag a box or use the wheel to zoom, and click a star to centre it in the image.",
    "c.log": "Calibration log",
    "c.nolib": "The charts library could not be loaded.",
    "c.proj": "Projection: altitude vs radius",
    "c.projNote":
      "Altitude in the camera frame (tilt removed) against distance to the optical centre, for the fitted model, the ideal fisheye projections with the same focal length, and the matched stars.",
    "c.projX": "distance to the optical centre (px)",
    "c.projY": "altitude in the camera frame (°)",
    "c.resAlt": "Residual vs altitude",
    "c.resAltNote":
      "Distance between detected and predicted position of each star. The lowest altitudes are limited by the detections (extinction, small plate scale, edge of the field).",
    "c.alt": "altitude (°)",
    "c.res": "residual (px)",
    "c.vec": "Residual vectors on the sensor",
    "c.vecNote":
      "Each arrow goes from the predicted to the detected position, magnified ×{k} and coloured by the residual. Systematic patterns would reveal a missing term of the model.",
    "c.hist": "Residual distribution",
    "c.histNote": "Histogram of the residuals of the matched stars (bins of {a} px); the dashed line is the median.",
    "c.stars": "stars",
    "c.comp": "Residual components",
    "c.compNote":
      "Δx and Δy of every matched star (detected minus predicted). The circle marks 1 px. A shifted cloud would mean a timing or position error.",
    "c.mag": "Residual vs magnitude",
    "c.magNote": "Bright stars are often saturated and faint ones noisy; both show here.",
    "c.magX": "Hipparcos magnitude",
    "c.scale": "Plate scale",
    "c.scaleNote": "Arcminutes per pixel along the radius and across it, from the zenith of the camera to its horizon.",
    "c.scaleX": "zenith distance in the camera frame (°)",
    "c.scaleY": "arcmin per pixel",
    "c.bands": "Residuals by altitude band",
    "c.bandsNote":
      "Median and 90th percentile of the residual in each altitude band; the number of stars is in the tooltip.",
    "c.bandsX": "altitude band (°)",
    "s.matched": "matched stars",
    "s.matched2": "matched",
    "s.rejected": "rejected",
    "s.model": "model",
    "s.bandMedian": "median per band",
    "s.radial": "radial",
    "s.tangential": "tangential",

    "about.title": "About ASCAL",
    "about.html": `
<p><b>ASCAL</b> is open-source software that obtains the <b>astrometric calibration of an all-sky camera</b> — the
mapping between every pixel of its images and a direction in the sky (altitude and azimuth) — from a single night
frame, the site and the time. It was developed for the light-pollution monitoring network
<a href="https://lumaria.allandestars.com" target="_blank" rel="noopener">Lumaria</a> and works with most fisheye
cameras that see the whole sky, from a Raspberry Pi to scientific CCDs. The method and its validation on 23 systems
are described in the <a href="${PAPER.doi}" target="_blank" rel="noopener">paper</a>.</p>

<h2>How it works</h2>
<ol class="steps">
  <li><b>Detects the stars</b> inside the illuminated disc of the lens, after removing the sky background.</li>
  <li><b>Finds the pose blindly:</b> it rotates, shifts and scales the Hipparcos catalogue as seen from your site at
    that time until its stars fall on the detections — no mask, initial guess or manual step.</li>
  <li><b>Fits the camera model</b> with a progressive, robust association of stars: a 3-D rotation of the optical
    axis (the camera need not be levelled), a Kannala–Brandt fisheye function, the optical centre and the image
    rotation — eight parameters.</li>
  <li><b>Checks the result</b> against a quality gate and, if it fails, tries the next hypothesis (another disc,
    a mirrored image, another lens type, a wider detection kernel).</li>
</ol>
<p>On a good frame the median residual is 0.3–1 pixel. Clouds, a bright Moon, dew on the dome or trees hiding most of
the sky can make it fail.</p>

<h2>How to use it</h2>
<ol class="steps">
  <li><b>Calibrate</b> one or several clear frames of your camera on this page. If each frame has few stars, calibrate
    several frames of the same night together.</li>
  <li><b>Check it</b> with the layers of the viewer (matched stars, alt/az grid, constellations) and the residual
    charts. The calibration remains valid while the camera does not move: calibrate a frame of another night and
    compare.</li>
  <li><b>Download the parameters</b> with <i>Export → Calibration parameters (JSON)</i>. Anyone can download them; the
    file holds the eight parameters, the image size and how they were obtained.</li>
  <li><b>Use them in your software</b> with the Python package, to convert between pixels and the sky in every frame
    of the camera:</li>
</ol>
${CODE(`git clone https://github.com/GonzalezFJR/ascal.git
cd ascal
pip install .`)}
${CODE(`from ascal import CameraModel

model = CameraModel.load("calibration.json")
alt, az = model.unproject(x, y)    # pixel  -> altitude, azimuth (degrees)
x, y = model.project(alt, az)      # sky    -> pixel (NaN below the camera horizon)`)}
<p>From the command line: <code>ascal project calibration.json --x 2010 --y 1530</code> converts one point, and
<code>ascal check calibration.json new_frame.jpg --lat 43.26 --lon -6.60 --report check/</code> scores the calibration
on a new frame and draws the stars over it. To recalibrate after moving the camera, run
<code>ascal calibrate</code> again, or pass the old model as the starting point
(<code>calibrate(frames, site, initial=model)</code>). Everything is documented in the
<a href="https://github.com/GonzalezFJR/ascal" target="_blank" rel="noopener">repository</a>.</p>

<h2>Credits</h2>
<p>Star positions from the Hipparcos catalogue (ESA 1997); constellation figures from d3-celestial (O. Frohn). The
example frames belong to their networks and are used under their licences (credits on each card). If ASCAL is useful
in your work, please cite the paper.</p>`,

    "footer.html": `<b>ASCAL</b> is the calibration software of the <a href="https://lumaria.allandestars.com" target="_blank" rel="noopener">Lumaria</a> light-pollution monitoring network (Allande Stars). Method: ${PAPER.authors}, <a class="paper-link" href="${PAPER.doi}" target="_blank" rel="noopener"><i>${PAPER.title}</i></a>, ${PAPER.journal}.`,
  },

  es: {
    "meta.title": "ASCAL · calibración astrométrica de frames all-sky",
    "nav.calibrate": "Calibrar",
    "nav.about": "Acerca de ASCAL",
    "nav.paper": "Artículo",
    "nav.code": "Código",
    "lang.label": "Idioma",

    "landing.kicker": "ASCAL",
    "landing.title": "Calibración astrométrica de frames all-sky",
    "landing.lead":
      "Dale a ASCAL una imagen nocturna de una cámara all-sky de ojo de pez. Encuentra las estrellas, las identifica sin calibración previa, máscara ni pasos manuales, y ajusta la correspondencia entre cada píxel y el cielo: centro óptico, focal, distorsión de la lente e inclinación de la cámara.",
    "landing.enter": "Entrar",
    "landing.f1":
      "<b>Basta un frame.</b> Solo necesita el lugar y la hora de la exposición, y los lee del fichero cuando están.",
    "landing.f2": "<b>En tu navegador.</b> La calibración se hace en tu ordenador: tus imágenes nunca se suben.",
    "landing.f3":
      "<b>Lista para usar.</b> Descarga los parámetros ajustados en JSON y aplícalos a cada frame con el paquete de Python de código abierto.",
    "landing.paper": "Artículo de referencia",
    "landing.read": "Leer el artículo",

    "app.title": "Calibra tus frames",
    "app.lead":
      "Arrastra uno o varios frames nocturnos. ASCAL lee la hora y el lugar de cada fichero (cabecera FITS, etiquetas EXIF y GPS) y empieza en cuanto conoce ambos; si faltan, te los pide.",
    "drop.title": "Arrastra aquí los frames",
    "drop.sub": "o haz clic para elegir ficheros",
    "drop.formats": "JPEG, PNG, TIFF, FITS (también .fz), RAW de cámara · procesado en este navegador",
    privacy: "<b>Sin subidas.</b> Todo se ejecuta en este navegador: tus imágenes nunca salen de tu ordenador.",
    "examples.title": "Prueba con un ejemplo",
    "examples.sub": "Se descarga un frame real y se calibra en directo en tu navegador.",
    "examples.credit": "Datos",
    "examples.from": "convertido de {f}",
    "footer.credits":
      "Posiciones estelares de Hipparcos (ESA 1997); figuras de las constelaciones de d3-celestial (O. Frohn).",

    "queue.title": "Frames",
    "queue.together": "Calibrar juntos",
    "queue.togetherHint":
      "Ajusta un único modelo a todos los frames con hora y lugar: deben ser de la misma cámara, sin moverla. Útil cuando cada frame tiene pocas estrellas.",
    "queue.clear": "Vaciar la lista",
    "queue.group": "Juntos: {n} frames",
    "st.reading": "Leyendo el fichero…",
    "st.ready": "Listo",
    "st.queued": "En espera",
    "st.running": "Calibrando… {s} s",
    "st.done": "{n} estrellas · mediana {m} px",
    "st.failed": "No calibrado",
    "st.needs": "Falta la hora o el lugar",
    "st.cancelled": "Cancelado",
    "st.groupDone": "{n} estrellas en total",
    "dtp.now": "Ahora (UTC)",
    "dtp.done": "Hecho",
    "meta.time": "Hora",
    "meta.site": "Lugar",
    "meta.missing": "no encontrado",
    "meta.local": "reloj de la cámara, zona horaria desconocida",
    "src.fits": "cabecera FITS",
    "src.exif": "EXIF",
    "src.gps": "GPS",
    "src.filename": "nombre del fichero",
    "src.example": "ejemplo",
    "src.user": "introducido por ti",
    "act.view": "Ver",
    "act.edit": "Editar",
    "act.remove": "Quitar",
    "act.cancel": "Cancelar",
    "act.retry": "Reintentar",
    "act.log": "Registro",

    "needs.title": "Hora y lugar de {name}",
    "needs.lead":
      "No se han podido leer de forma fiable del fichero. Indica el inicio de la exposición y dónde está la cámara.",
    "needs.found": "Encontrado {t} ({src}). Compruébalo y elige su zona horaria.",
    "f.utc": "Inicio de la exposición",
    "f.tz": "Zona horaria de esta hora",
    "f.exposure": "Exposición (s)",
    "f.optional": "opcional",
    "f.lat": "Latitud (° N)",
    "f.lon": "Longitud (° E)",
    "f.elev": "Altitud (m)",
    "f.geo": "Usar mi ubicación actual",
    "f.applyAll": "Usar este lugar (y esta zona horaria para los relojes de cámara) en los demás frames",
    "f.submit": "Calibrar",
    "f.later": "Ahora no",
    "adv.title": "Opciones avanzadas (todos los frames)",
    "adv.maxtime": "Tiempo de búsqueda (s)",
    "adv.maxtimeTip": "Tiempo permitido para buscar la calibración, sin contar la detección de estrellas",
    "adv.parity": "Paridad de la imagen",
    "adv.auto": "automática",
    "adv.direct": "directa",
    "adv.mirror": "especular",
    "adv.kernel": "Núcleo de detección",
    "adv.kernelTip": "FWHM del núcleo de detección de estrellas: auto, o de 1,5 a 15 píxeles",

    "err.fill": "Rellena la hora, la latitud y la longitud.",
    "err.time": "Escribe la hora como AAAA-MM-DD hh:mm:ss.",
    "err.elev": "La altitud debe estar entre {a} y {b} m.",
    "err.latlon": "La latitud debe estar entre ±90° y la longitud entre ±180°.",
    "err.kernel": 'El núcleo de detección debe ser "auto" o estar entre {a} y {b} px.',
    "err.maxtime": "El tiempo de búsqueda debe estar entre 10 y {b} s.",
    "err.size": "El fichero ocupa más de {b} MB.",
    "err.memory": "Esta imagen necesita unos {g} GB de memoria, más de lo que puede usar una pestaña del navegador.",
    "err.memoryAsk":
      "Esta imagen necesita unos {g} GB de memoria y este dispositivo indica {d} GB. La pestaña podría quedarse sin memoria. ¿Continuar?",
    "err.geo": "No se ha podido leer tu ubicación.",
    "err.nogeo": "La geolocalización no está disponible en este navegador.",
    "err.together": "Para calibrar juntos hacen falta al menos dos frames con hora y el mismo lugar (a menos de 1 km).",
    "err.example": "No se ha podido descargar el ejemplo.",
    "fail.calibration": "No se ha podido calibrar la imagen",
    "fail.input": "No se ha podido leer el fichero",
    "fail.internal": "Error",
    "fail.tips":
      "<li>Comprueba la hora (UTC, no la local) y las coordenadas (longitud positiva hacia el este).</li><li>El frame debe ser una imagen nocturna despejada de casi todo el cielo, con estrellas hasta magnitud 4–5.</li><li>Para imágenes especulares prueba la opción de paridad; para estrellas borrosas o hinchadas, un núcleo de detección más ancho (p. ej. 6 px).</li><li>Las imágenes muy grandes o con pocas estrellas pueden necesitar más tiempo de búsqueda.</li>",

    "res.sub": "{t} UTC (mitad de la exposición) · {lat}°, {lon}° · {n} estrellas, mediana {m} px",
    "res.local":
      "Estos resultados solo existen en esta pestaña: descarga lo que necesites con los botones de Exportar.",
    "res.joint":
      "Calibrado junto con {n} frames ({p} estrellas en total); esta vista muestra las estrellas de este frame.",
    "v.layers": "Capas",
    "v.image": "Imagen",
    "v.bright": "Brillo",
    "v.contrast": "Contraste",
    "v.arrows": "Flechas de residuo ×",
    "v.export": "Exportar",
    "v.png": "Imagen con capas (PNG)",
    "v.cal": "Parámetros de calibración (JSON)",
    "v.all": "Todos los resultados (JSON)",
    "v.csv": "Estrellas emparejadas (CSV)",
    "v.panel": "Figura resumen (PNG)",
    "v.drawing": "Dibujando…",
    "v.move": "Pasa el ratón por la imagen",
    "v.outside": "fuera de la imagen",
    "v.hint": "Rueda o pellizco para ampliar · arrastra para mover · doble clic para acercar",
    "v.zin": "Acercar",
    "v.zout": "Alejar",
    "v.zfit": "Ajustar",
    "v.z1": "1 píxel de imagen = 1 píxel de pantalla",
    "v.rejected": "rechazada por el ajuste robusto",
    "v.notmatched": "posición del catálogo, sin emparejar",
    "v.residual": "residuo",
    "v.zenith": "cénit",
    "v.centre": "centro óptico",
    "L.image": "Imagen",
    "L.pairs": "Estrellas emparejadas",
    "L.vectors": "Flechas de residuo",
    "L.detections": "Todas las detecciones",
    "L.catalog": "Estrellas del catálogo",
    "L.names": "Nombres de estrellas",
    "L.grid": "Rejilla alt/az",
    "L.cardinal": "Puntos cardinales",
    "L.constellations": "Constelaciones",
    "L.constnames": "Nombres de constelaciones",
    "L.markers": "Cénit y centro óptico",

    "k.stars": "estrellas emparejadas",
    "k.median": "residuo mediano ({a}′)",
    "k.rms": "residuo rms",
    "k.within": "estrellas a menos de 1 px",
    "k.tilt": "inclinación de la cámara",
    "k.time": "tiempo de proceso",
    "t.model": "Modelo de cámara",
    "t.quality": "Calidad del ajuste",
    "t.frame": "Frame y proceso",
    "r.centre": "Centro óptico (x, y)",
    "r.centreNote": "px",
    "r.centreMirror": "px, en el frame sin reflejar",
    "r.f": "Focal f",
    "r.fNote": "px/rad ({a} px/°)",
    "r.psi": "Rotación de la imagen ψ",
    "r.psiNote": "°, acimut de la dirección «arriba» de la imagen",
    "r.tau": "Inclinación τx, τy",
    "r.tilt": "Inclinación total",
    "r.tiltNote": "° entre el eje óptico y el cénit",
    "r.dec": "Descentrado p₁, p₂",
    "r.notFitted": "no ajustado",
    "r.mirror": "Imagen especular",
    "r.yes": "sí",
    "r.no": "no",
    "r.zenith": "Cénit en el píxel",
    "r.horizon": "Radio del horizonte",
    "r.horizonNote": "px desde el centro óptico",
    "r.scale": "Escala de placa",
    "r.scaleNote": "′ por px, en el eje / en el horizonte",
    "r.matched": "Estrellas emparejadas",
    "r.matchedNote": "de {a} pares candidatos, {b} detecciones",
    "r.median": "Residuo mediano",
    "r.medianNote": "px = {a}″ en el eje",
    "r.rms": "Residuo RMS",
    "r.p90": "Percentil 90",
    "r.within": "A menos de 1 px",
    "r.band": "Altura {a}°",
    "r.bandNote": "{a} estrellas, p90 {b} px",
    "r.image": "Imagen",
    "r.mid": "Mitad de la exposición",
    "r.midNote": "UTC, exposición {a} s",
    "r.site": "Lugar",
    "r.detections": "Detecciones",
    "r.detNote": "FWHM de las estrellas {a} px, núcleo {b} px",
    "r.disc": "Disco del cielo",
    "r.hyp": "Hipótesis aceptada",
    "r.hypNote": "paridad {a}, prior {b}{c}",
    "r.hypDet": ", detección repetida con un núcleo {a}×",
    "r.margin": "Margen de la pose",
    "r.marginNote": "mejor pose frente a la siguiente",
    "r.smooth": "Suavizado previo",
    "r.smoothNote": "las estrellas submuestreadas se suavizan",
    "r.tiles": "Teselas",
    "r.tilesNote": "detección en paralelo por encima de 16 Mpx",
    "r.time": "Tiempo",
    "r.timeNote": "{a} s de detección + {b} s de calibración",
    "r.refraction": "Refracción",
    "r.applied": "aplicada",
    "r.refractionNote": "Saemundsson (1986), presión según la altitud",
    "r.frames": "Frames calibrados juntos",
    "disc.sky_disc": "disco del cielo detectado",
    "disc.circumscribed": "círculo circunscrito al sensor",
    "disc.inscribed": "círculo inscrito en el sensor",
    "disc.hough": "círculo de Hough",
    "prior.equisolid": "tipo equisólido",
    "prior.stereographic": "tipo estereográfico",
    "prior.equidistant": "equidistante",
    "par.direct": "directa",
    "par.mirror": "especular",

    "c.diag": "Diagnóstico",
    "c.diagNote":
      "Todas las gráficas son interactivas: pasa el ratón para ver detalles, arrastra un recuadro o usa la rueda para ampliar, y haz clic en una estrella para centrarla en la imagen.",
    "c.log": "Registro de la calibración",
    "c.nolib": "No se ha podido cargar la librería de gráficas.",
    "c.proj": "Proyección: altura frente a radio",
    "c.projNote":
      "Altura en el sistema de la cámara (sin inclinación) frente a la distancia al centro óptico, para el modelo ajustado, las proyecciones ideales de ojo de pez con la misma focal y las estrellas emparejadas.",
    "c.projX": "distancia al centro óptico (px)",
    "c.projY": "altura en el sistema de la cámara (°)",
    "c.resAlt": "Residuo frente a altura",
    "c.resAltNote":
      "Distancia entre la posición detectada y la predicha de cada estrella. Las alturas más bajas están limitadas por las detecciones (extinción, escala de placa pequeña, borde del campo).",
    "c.alt": "altura (°)",
    "c.res": "residuo (px)",
    "c.vec": "Vectores de residuo en el sensor",
    "c.vecNote":
      "Cada flecha va de la posición predicha a la detectada, ampliada ×{k} y coloreada según el residuo. Un patrón sistemático indicaría un término que falta en el modelo.",
    "c.hist": "Distribución de residuos",
    "c.histNote":
      "Histograma de los residuos de las estrellas emparejadas (intervalos de {a} px); la línea discontinua es la mediana.",
    "c.stars": "estrellas",
    "c.comp": "Componentes del residuo",
    "c.compNote":
      "Δx y Δy de cada estrella emparejada (detectada menos predicha). El círculo marca 1 px. Una nube desplazada indicaría un error de hora o de posición.",
    "c.mag": "Residuo frente a magnitud",
    "c.magNote": "Las estrellas brillantes suelen estar saturadas y las débiles son ruidosas; ambas cosas se ven aquí.",
    "c.magX": "magnitud Hipparcos",
    "c.scale": "Escala de placa",
    "c.scaleNote":
      "Minutos de arco por píxel a lo largo del radio y en perpendicular, del cénit de la cámara a su horizonte.",
    "c.scaleX": "distancia cenital en el sistema de la cámara (°)",
    "c.scaleY": "minutos de arco por píxel",
    "c.bands": "Residuos por banda de altura",
    "c.bandsNote":
      "Mediana y percentil 90 del residuo en cada banda de altura; el número de estrellas aparece al pasar el ratón.",
    "c.bandsX": "banda de altura (°)",
    "s.matched": "estrellas emparejadas",
    "s.matched2": "emparejadas",
    "s.rejected": "rechazadas",
    "s.model": "modelo",
    "s.bandMedian": "mediana por banda",
    "s.radial": "radial",
    "s.tangential": "tangencial",

    "about.title": "Acerca de ASCAL",
    "about.html": `
<p><b>ASCAL</b> es un software de código abierto que obtiene la <b>calibración astrométrica de una cámara all-sky</b>
— la correspondencia entre cada píxel de sus imágenes y una dirección del cielo (altura y acimut) — a partir de un
solo frame nocturno, el lugar y la hora. Se desarrolló para la red de vigilancia de la contaminación lumínica
<a href="https://lumaria.allandestars.com" target="_blank" rel="noopener">Lumaria</a> y funciona con la mayoría de
cámaras de ojo de pez que ven todo el cielo, desde una Raspberry Pi hasta CCD científicas. El método y su validación
en 23 sistemas se describen en el <a href="${PAPER.doi}" target="_blank" rel="noopener">artículo</a>.</p>

<h2>Cómo funciona</h2>
<ol class="steps">
  <li><b>Detecta las estrellas</b> dentro del disco iluminado de la lente, tras quitar el fondo del cielo.</li>
  <li><b>Encuentra la pose a ciegas:</b> gira, desplaza y escala el catálogo Hipparcos tal como se ve desde tu lugar a
    esa hora hasta que sus estrellas caen sobre las detecciones, sin máscara, estimación inicial ni pasos manuales.</li>
  <li><b>Ajusta el modelo de cámara</b> con una asociación de estrellas progresiva y robusta: una rotación 3-D del eje
    óptico (la cámara no tiene que estar nivelada), una función de ojo de pez de Kannala–Brandt, el centro óptico y la
    rotación de la imagen; ocho parámetros.</li>
  <li><b>Comprueba el resultado</b> con un criterio de calidad y, si no lo pasa, prueba la siguiente hipótesis (otro
    disco, imagen especular, otro tipo de lente, un núcleo de detección más ancho).</li>
</ol>
<p>En un buen frame el residuo mediano es de 0,3–1 píxel. Las nubes, una Luna brillante, el rocío en la cúpula o los
árboles que tapan gran parte del cielo pueden hacer que falle.</p>

<h2>Cómo usarlo</h2>
<ol class="steps">
  <li><b>Calibra</b> en esta página uno o varios frames despejados de tu cámara. Si cada frame tiene pocas estrellas,
    calibra juntos varios frames de la misma noche.</li>
  <li><b>Compruébalo</b> con las capas del visor (estrellas emparejadas, rejilla alt/az, constelaciones) y las
    gráficas de residuos. La calibración sigue siendo válida mientras la cámara no se mueva: calibra un frame de otra
    noche y compara.</li>
  <li><b>Descarga los parámetros</b> con <i>Exportar → Parámetros de calibración (JSON)</i>. Cualquiera puede
    descargarlos; el fichero contiene los ocho parámetros, el tamaño de la imagen y cómo se obtuvieron.</li>
  <li><b>Úsalos en tu software</b> con el paquete de Python, para convertir entre píxeles y cielo en cada frame de la
    cámara:</li>
</ol>
${CODE(`git clone https://github.com/GonzalezFJR/ascal.git
cd ascal
pip install .`)}
${CODE(`from ascal import CameraModel

model = CameraModel.load("calibration.json")
alt, az = model.unproject(x, y)    # píxel -> altura, acimut (grados)
x, y = model.project(alt, az)      # cielo -> píxel (NaN bajo el horizonte de la cámara)`)}
<p>Desde la línea de órdenes: <code>ascal project calibration.json --x 2010 --y 1530</code> convierte un punto, y
<code>ascal check calibration.json nuevo_frame.jpg --lat 43.26 --lon -6.60 --report check/</code> evalúa la
calibración en un frame nuevo y dibuja las estrellas encima. Para recalibrar tras mover la cámara, vuelve a ejecutar
<code>ascal calibrate</code>, o pasa el modelo anterior como punto de partida
(<code>calibrate(frames, site, initial=model)</code>). Todo está documentado en el
<a href="https://github.com/GonzalezFJR/ascal" target="_blank" rel="noopener">repositorio</a>.</p>

<h2>Créditos</h2>
<p>Posiciones estelares del catálogo Hipparcos (ESA 1997); figuras de las constelaciones de d3-celestial (O. Frohn).
Los frames de ejemplo pertenecen a sus redes y se usan según sus licencias (créditos en cada tarjeta). Si ASCAL te
resulta útil en tu trabajo, cita el artículo.</p>`,

    "footer.html": `<b>ASCAL</b> es el software de calibración de la red de vigilancia de la contaminación lumínica <a href="https://lumaria.allandestars.com" target="_blank" rel="noopener">Lumaria</a> (Allande Stars). Método: ${PAPER.authors}, <a class="paper-link" href="${PAPER.doi}" target="_blank" rel="noopener"><i>${PAPER.title}</i></a>, ${PAPER.journal}.`,
  },
};

let LANG = "en";
export const lang = () => LANG;

export function t(key, vars) {
  let s = I18N[LANG][key] ?? I18N.en[key] ?? key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);
  return s;
}

/** Translate the static texts under `root`. */
export function applyI18n(root = document) {
  root.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll("[data-i18n-html]").forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  root.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
    el.setAttribute("aria-label", el.title);
  });
  root.querySelectorAll("[data-i18n-ph]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPh);
  });
}

export function setLang(l) {
  LANG = I18N[l] ? l : "en";
  try {
    localStorage.setItem("ascal-lang", LANG);
  } catch (_) {
    /* private mode */
  }
  document.documentElement.lang = LANG;
  document.title = t("meta.title");
  applyI18n();
}

export function initialLang() {
  try {
    return localStorage.getItem("ascal-lang") || "en";
  } catch (_) {
    return "en";
  }
}
