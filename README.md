# Mi plan 2027

App instalable (PWA) con React, TypeScript, Vite y Supabase.

## Requisitos

Node 24.15 o posterior de la serie 24.

## Puesta en marcha

1. `npm install`
2. Copia `.env.example` como `.env.local` y completa los valores.
3. `npm run dev`

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run dev` | Servidor de desarrollo |
| `npm run build` | Compila en `dist/` (incluye `404.html` para GitHub Pages) |
| `npm run preview` | Sirve la compilación |
| `npm run typecheck` | Revisa los tipos |
| `npm test` | Todas las pruebas |
| `npm run test:app` | Pruebas de la app (jsdom) |
| `npm run test:db` | Pruebas de la base de datos (PGlite) |
| `npm run icons` | Regenera los iconos de `public/` |

## Publicar en GitHub Pages

El flujo `.github/workflows/deploy.yml` comprueba, compila y publica con cada cambio en `main`, o a mano desde la pestaña Actions.

1. En el repositorio, Settings > Pages > Source: **GitHub Actions**.
2. En Settings > Secrets and variables > Actions > **Variables** puedes crear `VITE_SUPABASE_URL` y `VITE_SUPABASE_PUBLISHABLE_KEY` para usar otro proyecto de Supabase; si faltan, valen las del flujo. Son públicas. La compilación solo acepta una dirección `https` y una clave `sb_publishable_`; nunca uses la secreta ni `service_role`.
3. En Supabase, Authentication > URL Configuration, pon la dirección publicada (`https://<usuario>.github.io/<repositorio>/`) como Site URL y en Redirect URLs.

La ruta base sale del nombre del repositorio (`BASE_PATH`). En local es `/`.

## Instalar en Android

1. Abre la dirección publicada en Chrome.
2. Menú (tres puntos) > **Instalar aplicación** o **Añadir a pantalla de inicio**.
3. Ábrela desde el icono. Cuando haya una versión nueva, la app lo avisa.
