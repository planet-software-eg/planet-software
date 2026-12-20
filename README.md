# Planet Software — website + manager dashboard

Static site served by GitHub Pages from `main` (root). No build step.

- `index.html` — the Arabic (RTL) marketing site and the manager/client dashboard, all in one file.
- `old-dashboard/` — the earlier standalone dashboard, kept as a fallback.
- `logo.png`, `favicon.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `og-image.jpg`, `manifest.webmanifest` — assets.

## Backend

All data goes through one Supabase Edge Function in project `eblppqduhyotozadgewv`:

    https://eblppqduhyotozadgewv.supabase.co/functions/v1/planet-storage

Routes: `/storage/{list,get,set,delete}` (key/value in table `public.planet_software_storage`),
`/auth/{login,verify}`, `/track/{login,report}`, `/ai/sales-reply`, `/health`.
`API_BASE_URL` near the top of the page's script sets it. CORS is open (`*`), so the API itself is
public: anyone with the URL can read and write the stored keys. Changing the manager password in
Settings is what protects the dashboard screen, not the API.
