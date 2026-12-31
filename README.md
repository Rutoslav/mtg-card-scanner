# Magic card scanner

A phone web page: point the camera at a card to get its name, set and Cardmarket price.

- `site/` is the page. OCR runs on the phone (Tesseract.js); card data and images come from Scryfall.
- `scripts/build-prices.mjs` repackages Cardmarket's public daily price guide into `site/prices/`.
- `scripts/build-names.mjs` extracts French, German, Italian, Spanish and Portuguese card names from MTGJSON.
- `.github/workflows/deploy.yml` refreshes prices every morning and publishes to GitHub Pages.

Local preview: `node scripts/build-prices.mjs` and `node scripts/build-names.mjs`, then `node scripts/serve.mjs` and open http://localhost:4173.
Tests: `node --test test/*.test.mjs`.

Unofficial fan project, not affiliated with Wizards of the Coast, Cardmarket or Scryfall.
