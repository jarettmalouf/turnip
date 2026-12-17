# Turnip

Turn-by-turn navigation for your grocery list.

Pick (or arrive at) your store, build a list by typing, pasting a note, naming a dish, or loading a surprise preset, and Turnip plans one pass through the store. It then walks you stop by stop: aisle, left or right side as you walk, shelf (1–5), and bay.

- Standalone web app (PWA): add it to your home screen, works offline.
- Real West LA store locations with GPS arrival. Store interiors are simulated for now.
- Static site: `index.html`, `manifest.webmanifest`, `sw.js`, icons. Deployed on Vercel.

Live shelf data for Ralphs and Food 4 Less comes from the Kroger public API (set KROGER_CLIENT_ID and KROGER_CLIENT_SECRET in Vercel).
