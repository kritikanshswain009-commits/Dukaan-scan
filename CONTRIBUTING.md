# Contributing to DukaanScan

Thanks for helping small shopkeepers. Contributions of any size are welcome, including
typo fixes, translations and bug reports from real shop use.

## Setup

No install step. You only need Node 18+.

```bash
npm start     # dev server on http://localhost:8080
npm test      # runs the unit tests
```

## Ground rules

- **No frameworks, no build step, no runtime dependencies.** The app should stay a folder anyone can host anywhere and understand in an afternoon.
- **Business rules go in `src/store.js`** and need a test in `tests/store.test.js`. Keep the UI in `src/app.js` thin.
- **Never put user text into `innerHTML`.** Use the `h()` helper, which inserts text safely. Product names and customer names are user input.
- **Mobile first.** Test on a ~390 px wide screen. Tap targets should be at least 44 px.
- If you change a cached file, bump `CACHE` in `sw.js`.
- Money is rupees with 2 decimals. Quantities allow 3 decimals (kg).

## Pull requests

1. Fork, create a branch, make a focused change.
2. Add or update tests. Run `npm test`.
3. Describe what shopkeepers can now do, or what bug is fixed.

## Reporting bugs

Please include the browser and phone model, what you did, and what you expected.
Never attach a real backup file that has customer names or phone numbers.
