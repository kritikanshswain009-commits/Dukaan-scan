# DukaanScan

**Barcode billing, stock tracking and an Udhar (credit) ledger for small shopkeepers.**
Free, open source, works offline on any phone. No account, no server, no dependencies.

Big stores scan a barcode instead of remembering prices. DukaanScan lets a kirana or
vegetable shop do the same:

1. Type your products in once (price, stock, expiry date).
2. Generate **one barcode per product** (all tomatoes share one barcode, whatever the expiry) and print the labels.
3. Stick the labels on your items and **scan them with the phone camera** to build a bill.
4. Tap **Confirm as Paid**, **Add to Udhar** or **Cancel bill**. Stock goes down automatically.
5. Get a reminder when a product is **running low**.

## Download

**[Download the Android app (DukaanScan.apk)](https://github.com/kritikanshswain009-commits/dukaanscan/releases/latest/download/DukaanScan.apk)**

Open the file on your phone and allow "install unknown apps" when Android asks.
All versions are listed under [Releases](https://github.com/kritikanshswain009-commits/dukaanscan/releases).

## Features

| | |
|---|---|
| Products | Name, unit (kg, pc, litre...), price, stock, optional expiry date, optional custom barcode |
| Barcodes | Auto-generated Code 128 (works with phone cameras and USB/Bluetooth scanners). Print label sheets from the app |
| Existing packets | Already have a manufacturer barcode? Scan or type it when adding the product and use it as is |
| Expiry batches | Buying in bulk? Add it as a **batch**: one quantity, one expiry date for the whole lot, plus an optional note (invoice or supplier). Batches live under the same barcode and are sold **earliest expiry first** (FIFO). Expired and soon-to-expire batches are flagged |
| Billing | Scan or search, change quantities (decimals like 0.5 kg work), see the total |
| Finish a bill | **Confirm as Paid**, **Add to Udhar**, or **Cancel** (cancel leaves stock untouched) |
| Low-stock reminders | Per-product restock level. "You're running low on Tomato. We recommend you buy some." plus an optional phone notification |
| Udhar | Profile per person. Only **name** and **amount owed** are required; phone, address and "what they bought" are optional. Every bill added to Udhar is listed in their history. Record payments as they come |
| Backup | Download and restore all data as one JSON file |
| Offline | Installable PWA. Data is stored on the phone (`localStorage`) |

## Try it

You need Node 18+ only to run the tiny dev server and the tests. The app itself is plain HTML, CSS and JavaScript.

```bash
git clone https://github.com/<you>/dukaanscan.git
cd dukaanscan
npm start          # http://localhost:8080
npm test           # unit tests, no installs needed
```

Open **More, then Load sample data** to explore with a few products.

### Get the Android app (APK)

The app is packaged for Android with [Capacitor](https://capacitorjs.com). You do not need
Android Studio: GitHub builds the APK for you.

1. Push this repo to GitHub (branch `main`).
2. Open the **Actions** tab, then the latest **build-apk** run, then download **DukaanScan-apk**.
3. Unzip, copy `DukaanScan.apk` to your phone and open it (allow "install unknown apps" once).

To publish a release with the APK attached, push a tag: `git tag v0.2.0 && git push --tags`.

Building locally instead: install Node 18+, JDK 21 and Android Studio, then
`npm install && npm run build:web && npx cap add android && npx cap sync android && npx cap open android`.

In the app, scanning uses Google's ML Kit scanner (fast, works on any Android phone with Google Play services).
"Print labels" saves a label sheet and opens the share sheet: send it to a printer app, or open it in Chrome and choose Print.

### Or use it in a browser

Camera access requires HTTPS (or `localhost`). Host the folder on any static host
(GitHub Pages, Netlify, Cloudflare Pages) and open it in **Chrome on Android**, then "Add to Home screen".

### Scanning support

| Method | Works on |
|---|---|
| Android app (ML Kit scanner) | Android phones with Google Play services |
| Phone camera in the browser (`BarcodeDetector`) | Chrome / Edge on Android and desktop Chrome on some platforms |
| USB or Bluetooth barcode scanner | Everywhere. These act like a keyboard: click the code box and scan |
| Typing the code or the product name | Everywhere |

Safari on iPhone does not provide `BarcodeDetector` yet, and there is no iOS app. See "Good first issues" below.

## How it works

```
index.html, styles.css          app shell
src/code128.js                  Code 128 encoder + SVG renderer (Code Set B and C)
src/store.js                    all business logic: products, batches, billing, Udhar. No DOM
src/app.js                      the UI (plain DOM, no framework)
sw.js, manifest.webmanifest     offline + installable (browser use)
capacitor.config.json           Android packaging; .github/workflows/android.yml builds the APK
tests/                          node:test unit tests for the encoder and the store
```

The logic in `src/store.js` is deliberately separate from the UI, so every rule
(FIFO expiry, stock deduction only on a confirmed bill, Udhar balances) is covered by tests.

Design choices worth knowing:

- **One barcode per product, not per batch.** Expiry is tracked as batches behind the barcode, so labels never need re-printing when new stock arrives.
- **Stock only changes when a bill is confirmed.** Cancelling simply discards the cart.
- **Labels do not print prices by default.** Prices change, printed barcodes do not.
- **Overselling** (your count says 3 but a customer takes 5) asks for confirmation instead of blocking the sale.

## Good first issues

- Fallback barcode decoder for browsers without `BarcodeDetector` (for example a bundled ZXing/WASM build, loaded only when needed)
- Hindi, Marathi, Tamil and other language translations (all UI text is in `src/app.js`)
- Edit or void a past bill
- Sales reports: daily, weekly, best sellers
- CSV import of an existing product list
- Share an Udhar reminder through WhatsApp
- Optional cloud sync / multi-device
- GST invoice and printable bill
- Label sizes for common sticker sheets

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Data and privacy

Everything stays on the device. Nothing is sent anywhere. Clearing browser data erases it,
so use **More, then Download backup** regularly.

## License

[MIT](LICENSE)
