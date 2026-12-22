# BalaghCasa

![BalaghCasa logo](web/public/logo-option-1-fr-light.svg)

**Live site:** [https://balaghcasa.vercel.app](https://balaghcasa.vercel.app) · **Public sign-up is open on the live site.**

BalaghCasa is a French and Arabic civic reporting app for urban issues in Casablanca. Residents can place a report on the map, choose a category, optionally attach a photo, and follow its progress. Staff can review reports in a dashboard.

The option 1 logo is used in the app header, favicon, PWA icons, Apple touch icon, and social preview image. Page title and descriptions follow the selected French or Arabic interface language.

> **Independent project:** BalaghCasa is an independent, unofficial project. It is not a service of the Commune of Casablanca or any other public authority. A report submitted here is not an official complaint.

## Stack

- **Web:** React, Vite, React Leaflet, Leaflet, and react-i18next with Arabic RTL support.
- **PWA:** `vite-plugin-pwa` and Workbox cache the app shell and selected reference data.
- **Offline reports:** Dexie and IndexedDB store queued report details and photo blobs, without access tokens or passwords.
- **API:** Express routes in `server/`, served locally by `server/dev.js` and through Vercel adapters in `api/`.
- **Database:** Neon Postgres with PostGIS.
- **Photos:** Signed Cloudinary uploads.
- **Tests:** Node's built-in test runner; integration tests use a guarded Neon development branch.

## Architecture

```text
Browser / installed PWA
  web/src (React UI, French/Arabic i18n, Leaflet map)
      | same-origin /api requests
      +--> Vercel API adapters in api/ --> Express route modules in server/
      |                                      |
      |                                      +--> Neon Postgres + PostGIS
      +--> Cloudinary signed photo upload
      +--> Dexie / IndexedDB outbox when sending is unavailable
```

The React app owns the map, report flow, authentication UI, dashboard, and a citizen's report history. Express validates authenticated writes and reads. SQL schema changes live in `db/migrations/`; the arrondissement seed is loaded from `gis/arrondissements.geojson`. The public map API omits user identity and hides unapproved photos.

## Roles and report workflow

- **Citizen:** registers or signs in, creates reports, and views their own reports. Public registration creates only the `citizen` role; the client cannot choose a privileged role.
- **Agent:** reviews and updates reports in the assigned arrondissement.
- **Admin:** has staff dashboard access across arrondissements and can manage the workflow without an arrondissement assignment.

Reports start as `new`. Staff can move them to `acknowledged`, `rejected`, or `duplicate`; `rejected` and `duplicate` are terminal. An acknowledged report can move to `in_progress`, then `resolved`. A resolved report can be reopened to `acknowledged` by its owner with a note. Notes are required when staff reject or mark a report as a duplicate.

## Spatial logic

- Report coordinates are WGS84 points (longitude and latitude).
- The API uses PostGIS `ST_Covers(arrondissements.geom, point)` to assign a report to an arrondissement. Points on polygon boundaries count as covered; points outside all loaded polygons are rejected.
- Nearby duplicate suggestions use geography `ST_DWithin` with a **30 metre** radius, restricted to the same category and open statuses (`new`, `acknowledged`, `in_progress`). This is an advisory warning and can be overridden.
- `reports.client_uuid` has a database unique constraint. Retries with the same UUID resolve to the existing report for its owner, avoiding duplicates after a lost response.
- Offline location checks use cached arrondissement polygons, including polygon holes. The server repeats `ST_Covers` when a queued report syncs.

## Offline queue

The app saves a report and processed JPEG photo blob to Dexie before attempting to send it. Retries preserve `client_uuid` and reuse a successful photo upload URL. The app retries when the connection returns or when reopened online; the queue also has a manual **Envoyer** action.

The stored account hint contains only the user ID and email. A queued report is sent only when its saved owner ID matches the currently signed-in user. An expired session leaves it queued and asks the user to sign in. Server rejections stay in the queue with a reason and can be deleted.

## Local setup

Use a **Neon development branch** for local work. The runtime loads `.env.local` first, then `.env`; use `.env` as the normal local file and avoid keeping a conflicting `.env.local`. `.env.example` lists variable names without values. Copy it to `.env` and fill it locally; never commit the populated file.

Required values are `DATABASE_URL`, `JWT_SECRET` (at least 32 characters), `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, and `ALLOW_SIGNUP`. `DATABASE_URL_UNPOOLED` can be used by the migration script. `NEON_BRANCH`, `NEON_BRANCH_ID`, and `DEV_NEON_BRANCH_ID` are used by development database checks.

1. Install root dependencies:

   ```sh
   npm install
   ```

2. Install web dependencies:

   ```sh
   cd web
   npm install
   cd ..
   ```

3. Create and fill the local `.env` using `.env.example`. Point it only at the Neon development branch.

4. Apply the database migrations:

   ```sh
   npm run db:migrate
   ```

5. Load the 16 arrondissement boundaries from the checked-in GeoJSON seed:

   ```sh
   node db/seed/arrondissements.js
   ```

6. Load the report categories:

   ```sh
   npm run db:seed:categories
   ```

7. Create an administrator account. The script prompts for email and a hidden, confirmed password:

   ```sh
   npm run create-user -- --role admin
   ```

8. Start the local API in one terminal:

   ```sh
   npm run dev:api
   ```

9. Build and preview the web app in another terminal:

   ```sh
   cd web
   npm run build
   npm run preview -- --host 127.0.0.1 --port 4173
   ```

   Open [http://localhost:4173](http://localhost:4173). Vite preview proxies `/api` to the local API on port 3000. Load the app online once to cache the app shell and arrondissement/category data before testing offline reporting. Map tiles are not pre-downloaded.

10. Run tests from the project root:

    ```sh
    npm test
    ```

    The test command checks the configured Neon branch before integration tests run. Do not point it at production.

## Demo data

The dev-only demo generator creates 16 fake reports, one inside each arrondissement. Each is marked `is_demo=true` and has a description beginning `DÉMO — Donnée fictive pour présentation`; categories and statuses vary. It uses a dedicated fake citizen account with a random, undisclosed password hash.

Run after setup, with the Neon dev environment configured:

```sh
npm run demo-data
npm run demo-data -- --verify
npm run demo-data:delete
```

The first command creates records, the second verifies them, and the last removes only this generator's marked reports and its unused demo account. The script refuses production connections.

## Deployment

Vercel builds the `web/` app and publishes `web/dist`; `vercel.json` defines the build, output, and API rewrites. Configure environment variables in Vercel's protected project settings. Do not put secret values in this repository. To deploy manually:

```sh
vercel deploy --prod
```

The demo-data script is for the Neon dev branch only and must never be run against production.

## Data credits

The map tiles come from [OpenStreetMap](https://www.openstreetmap.org/copyright), and the map displays the required “© OpenStreetMap contributors” attribution.

The arrondissement boundary seed is also sourced from **OpenStreetMap**. `gis/fetch.js` queries Overpass for relations tagged `network="Arrondissements de la Commune de Casablanca / Maroc"`, converts the returned OSM data to GeoJSON, and writes `gis/arrondissements.geojson`. OpenStreetMap data is available under the [Open Database License (ODbL)](https://www.openstreetmap.org/copyright); attribution is to OpenStreetMap contributors.

## Screenshots

Screenshots captured from the local app with the Neon dev DÉMO dataset:

- [French map with report form open](docs/screenshots/report-form-fr.png)
- [Arabic RTL map](docs/screenshots/map-ar.png)
- [Staff dashboard with heatmap](docs/screenshots/dashboard-heatmap.png)
- [Offline report queue](docs/screenshots/offline-queue.png)
- [French header logo and map](docs/screenshots/branding-fr.png)
- [Arabic header logo and map](docs/screenshots/branding-ar.png)
