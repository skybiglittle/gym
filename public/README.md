# Series – Registro de gimnasio

App web con usuario y contraseña, listado de ejercicios, registro de series, rutinas propias y rutinas sugeridas.

## Dónde va cada archivo

```
gym-log/
├── package.json        ← dependencias y comando de arranque
├── server.js           ← servidor y API
├── db.js               ← tablas y datos iniciales (ejercicios y rutinas)
├── .env.example        ← ejemplo de variables (solo para probar en tu PC)
├── .gitignore
└── public/
    ├── index.html      ← la página
    ├── style.css       ← el diseño
    ├── app.js          ← el funcionamiento de la página
    ├── sw.js           ← permite instalarla en el móvil
    ├── manifest.webmanifest  ← nombre e icono de la app instalada
    └── icons/          ← los iconos (4 imágenes PNG)
```

Respeta esa estructura tal cual: `index.html`, `style.css` y `app.js` van dentro de la carpeta `public`.

## Paso 1 · Base de datos en Neon

1. Entra en https://neon.tech y crea un proyecto (cualquier nombre).
2. En el panel pulsa **Connect** y copia la **Connection string**. Se parece a:
   `postgresql://usuario:clave@ep-xxxx.neon.tech/neondb?sslmode=require`
3. Guárdala, la necesitas en el paso 3. No hace falta crear tablas: la app las crea sola al arrancar.

## Paso 2 · Subir el código a GitHub

1. Crea un repositorio nuevo en https://github.com (puede ser privado).
2. Sube **el contenido** de la carpeta `gym-log` (puedes usar "Add file > Upload files" arrastrando los archivos y la carpeta `public`).
3. Comprueba que en la raíz del repositorio se ven `package.json` y `server.js`.

## Paso 3 · Publicar en Render

1. En https://render.com pulsa **New > Web Service** y conecta tu repositorio.
2. Rellena:
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance type:** Free
3. En **Environment Variables** añade:
   - `DATABASE_URL` → la cadena de Neon del paso 1
   - `JWT_SECRET` → una frase larga y aleatoria (32 caracteres o más)
   - `NODE_ENV` → `production`
4. Pulsa **Create Web Service**. Cuando termine, Render te da una dirección `https://….onrender.com`. Ábrela, crea tu cuenta y listo.

> En el plan gratuito, tras un rato sin uso el servicio se duerme y la primera visita puede tardar medio minuto en cargar. Es normal.

## Instalarla en el móvil (como una app)

Necesitas abrir la dirección `https://….onrender.com` desde el móvil.

- **Android (Chrome):** menú ⋮ → **Instalar aplicación** (o "Añadir a pantalla de inicio").
- **iPhone (Safari):** botón Compartir → **Añadir a pantalla de inicio**.

Se abrirá a pantalla completa con su icono. Sin conexión se abre, pero para guardar series hace falta internet.

## Contraseñas

La contraseña mínima es de 4 caracteres (sirve, por ejemplo, `1999`). Una contraseña así de corta se adivina con facilidad: úsala solo si no te importa que alguien pueda entrar.

## Probar en tu ordenador (opcional)

1. Instala Node.js (https://nodejs.org).
2. Copia `.env.example` como `.env` y pon tu cadena de Neon.
3. En la carpeta del proyecto: `npm install` y luego `npm start`.
4. Abre http://localhost:3000

## Cómo se usa

- **Ejercicios:** filtra por grupo, toca un ejercicio y apunta repeticiones y peso. Te muestra tus últimas sesiones.
- **Mis rutinas:** crea una rutina eligiendo ejercicios y poniendo series y repeticiones objetivo. Con **Editar** puedes cambiar el nombre, quitar o reordenar ejercicios y cambiar series y repeticiones.
- **Entrenar:** el botón **Entrenar** de una rutina te lleva ejercicio por ejercicio. Apuntas las series, pulsas "Guardar y siguiente" (o "Saltar") y al final ves un resumen con series y kilos movidos.
- **Descanso:** en cada serie, el botón ✓ marca la serie como hecha y arranca el temporizador. Elige 60 s, 90 s, 2 min o 3 min (se acuerda de tu elección). Al terminar suena un aviso y vibra el móvil. Mientras entrenas o descansas, la pantalla no se apaga.
- **Sugeridas:** copia Full body, Push, Pull, Pierna o Torso a tus rutinas con un clic.
- **Historial:** todo lo que has entrenado, por días.

## Cambiar ejercicios o rutinas sugeridas

Edita las listas `EXERCISES` y `SUGGESTED` al principio de `db.js`. Al reiniciar el servicio se añadirán los ejercicios nuevos y las rutinas que no existan.

## Historial y Mis récords

- **Mis récords**: una tarjeta por ejercicio con su 1RM estimado, la tendencia y el progreso. Buscador, filtro por grupo y orden. Cada tarjeta muestra el 1RM, el peso y el volumen máximos y una mini gráfica de tendencia. Al tocarla se abre el detalle con gráficas (evolución del 1RM, volumen por sesión, peso máximo según repeticiones), las repeticiones máximas por peso en barras y las cargas estimadas para 1, 2, 3, 5, 8 y 10 repeticiones.
- **1RM estimado** con la fórmula de Epley: `peso × (1 + repeticiones / 30)`. Solo cuentan series de 1 a 12 repeticiones con peso mayor que 0 (más allá de 12 la estimación no es fiable). Ver `EPLEY_SQL` y `epley()` en `server.js` / `public/app.js`.
- **Historial**: gráficas de actividad (calendario, volumen semanal, días de entreno, series por grupo), registros agrupados por día, buscador, filtro por grupo, "Solo récords" y paginación ("Ver registros anteriores").
- Endpoints: `GET /api/records`, `GET /api/history?limit&offset&q&group&pr=1` (devuelve `{ items, hasMore }`) y `GET /api/stats`.
