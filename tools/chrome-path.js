// Where the test browser is. Branded Google Chrome ignores --load-extension,
// so the browser tests and tools use Chrome for Testing, downloaded with
//   npx @puppeteer/browsers install chrome@stable --path .local/browsers
// or any Chromium named in CHROME_PATH.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(ROOT, '.local/browsers/chrome');
  if (fs.existsSync(base)) {
    const versions = fs.readdirSync(base).sort().reverse();
    for (const version of versions) {
      for (const candidate of ['chrome-linux64/chrome', 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-win64/chrome.exe']) {
        const file = path.join(base, version, candidate);
        if (fs.existsSync(file)) return file;
      }
    }
  }
  throw new Error('No test browser. Run: npx @puppeteer/browsers install chrome@stable --path .local/browsers (or set CHROME_PATH to a Chromium).');
}
