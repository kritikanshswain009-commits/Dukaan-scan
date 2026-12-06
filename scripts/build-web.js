// Copies the web app into www/, which Capacitor packages into the Android app.
// There is no bundler: the app is plain files, so "building" is just copying.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'www');
const include = ['index.html', 'styles.css', 'manifest.webmanifest', 'icon.svg', 'src'];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const name of include) {
  fs.cpSync(path.join(root, name), path.join(out, name), { recursive: true });
}
console.log('Copied ' + include.join(', ') + ' to www/');
