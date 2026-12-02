// The build: the assembled page script behaves exactly like the modules it
// is made from, and each environment's manifest asks for exactly the agreed
// permissions.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle, manifestFor, pageScript, ENVIRONMENTS, identity, devTimingFor, configFor } from '../tools/build.js';
import { HEARTBEAT_MS, IDLE_MS, CHECK_FLOOR_MS } from '../src/panel/presence.js';
import { PANEL_FLOOR_MS, SIGN_FLOOR_MS, HEARTBEAT_FLOOR_MS } from '../src/background/account.js';
import { extensionId, readKeys } from '../tools/make-key.js';
import { detect } from '../src/detect.js';
import { zip } from '../tools/zip.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('the assembled page script', () => {
  const assembled = vm.runInNewContext(bundle(path.join(ROOT, 'src/detect.js'), { expose: true }), {});

  test('the assembled detector gives the same result as src/detect.js', () => {
    const samples = [
      'AS "Latvenergo" (reģ. nr. 40003032949) un SIA „Rimi Latvia”, "Swedbank" AS, Luminor Bank AS Latvijas filiāle.',
      'SIA Lux Express Latvia SIA "Ventspils nafta" LV40003053029 akciju sabiedrības «Latvenergo» ZS "Ozoli"',
      fs.readFileSync(path.join(ROOT, 'test-browser/fixtures/article.html'), 'utf8'),
    ];
    for (const text of samples) assert.deepEqual(JSON.parse(JSON.stringify(assembled.detect(text))), JSON.parse(JSON.stringify(detect(text))));
  });

  test('the page script assembles, has no module syntax left, and names its sources', () => {
    const code = bundle(path.join(ROOT, 'src/page/main.js'));
    assert.doesNotThrow(() => new vm.Script(code));
    assert.ok(!/^\s*(import|export)\b/m.test(code));
    for (const file of ['src/detect.js', 'src/page/text.js', 'src/page/content.js', 'src/shared/card-view.js']) assert.ok(code.includes(`// ---- ${file} ----`), file);
  });

  test('each environment’s page script carries that environment’s addresses', () => {
    for (const [environment, env] of Object.entries(ENVIRONMENTS)) {
      const code = pageScript(environment);
      assert.ok(code.includes(`const SITE_BASE = '${env.site}';`), environment);
      assert.ok(code.includes(`const API_BASE = '${env.api}';`), environment);
      assert.ok(code.includes(`const ENVIRONMENT = '${environment}';`), environment);
    }
  });

  test('every line of src/detect.js is in the page script unchanged, except export keywords', () => {
    const code = bundle(path.join(ROOT, 'src/page/main.js'));
    const lines = new Set(code.split('\n'));
    for (const line of fs.readFileSync(path.join(ROOT, 'src/detect.js'), 'utf8').split('\n')) {
      assert.ok(lines.has(line.replace(/^export /, '')), line);
    }
  });
});

describe('manifest', () => {
  for (const environment of Object.keys(ENVIRONMENTS)) {
    test(`${environment}: exactly the agreed permissions and one API host`, () => {
      const m = manifestFor(environment, '1.0.0');
      assert.deepEqual(m.permissions, ['activeTab', 'scripting', 'sidePanel', 'contextMenus', 'storage', 'identity']);
      assert.deepEqual(m.host_permissions, [`${ENVIRONMENTS[environment].api}/*`]);
      assert.equal(m.optional_permissions, undefined);
      assert.deepEqual(m.optional_host_permissions, ['https://*/*'], 'own automatic sites, asked per site');
      assert.equal(m.web_accessible_resources, undefined);
      assert.equal(m.externally_connectable, undefined);
      assert.deepEqual(m.content_scripts.map((c) => c.matches), [['https://db.lv/*', 'https://www.db.lv/*', 'https://vestnesis.lv/*', 'https://www.vestnesis.lv/*', 'https://www.delfi.lv/bizness/*']]);
      assert.equal(m.content_scripts[0].all_frames, false, 'top frame only');
      assert.ok(m.content_security_policy.extension_pages.includes(`connect-src 'self' ${ENVIRONMENTS[environment].api};`));
      assert.ok(!/unsafe|http:\/\/(?!localhost)/.test(m.content_security_policy.extension_pages));
      assert.equal(m.version, '1.0.0');
    });
  }

  test('dev and staging carry a key, so their id is stable; production has none (the store assigns it)', () => {
    const keys = readKeys();
    assert.equal(manifestFor('production', '1').key, undefined);
    for (const environment of ['dev', 'staging']) {
      const m = manifestFor(environment, '1');
      assert.equal(m.key, keys[environment].key);
      assert.equal(extensionId(m.key), keys[environment].id);
      assert.match(keys[environment].id, /^[a-p]{32}$/);
      assert.deepEqual(identity(environment), { id: keys[environment].id, redirect: `https://${keys[environment].id}.chromiumapp.org/oauth` });
    }
    assert.notEqual(keys.dev.id, keys.staging.id);
    assert.deepEqual(identity('production'), { id: null, redirect: null });
    assert.deepEqual(Object.keys(keys).sort(), ['dev', 'staging'], 'no private key or production key in the repository file');
    assert.ok(!JSON.stringify(keys).includes('PRIVATE'));
  });

  test('the id rule gives what Chrome gave: a throwaway key, loaded in Chrome for Testing 158 as ccjmomckcimlcdfpmlcknkeahbjadblh', () => {
    const key = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAzbMFW7lBEyEeepSxJgCb5HqOGGHtwSK7ntvWZ08gS4h9NgMzJ3RJR4juZy4KOSqAjyBpMr7L+NPtihoqcV+zY5L5klY/b3JWXbys8QVUh+XyrfDJiU74HwOHdpi8x74R1dPRGf+ys14o1XAHJCuJ/4JqgqRVBBQ93HFWis2X/qWjtVy4m6KsITrotaZlTfyTPAsJV2HXpvf26P3zy6RfriZQN5qwd3qu8QIaAkFzrjsrYs3Ccy5DBRpiiY14/UTgeDZZ2fV20n0OEn02rM0q5aX3eMM+lQs5JkOHo2SVmAUzvrlU6mlRn6WNp6Sfyy0KF5eGqnW84QeQP9wwCYH8pwIDAQAB';
    assert.equal(extensionId(key), 'ccjmomckcimlcdfpmlcknkeahbjadblh');
  });

  test('the production build is named from the messages; the others say what they are', () => {
    assert.equal(manifestFor('production', '1').name, '__MSG_extName__');
    assert.equal(manifestFor('staging', '1').name, 'FTM (staging)');
    assert.equal(manifestFor('dev', '1').name, 'FTM (local)');
  });
});

describe('the open panel’s timings', () => {
  /** A module's source, loaded as a module. */
  const load = (source) => import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const short = { heartbeatMs: 300, checkFloorMs: 0 };

  test('fixed: a 20-second heartbeat, stopped after 5 minutes; checks at once at most every 5 seconds; floors of 5, 15 and 30 seconds', () => {
    assert.deepEqual([HEARTBEAT_MS, IDLE_MS, CHECK_FLOOR_MS], [20000, 300000, 5000]);
    assert.deepEqual([SIGN_FLOOR_MS, HEARTBEAT_FLOOR_MS, PANEL_FLOOR_MS], [5000, 15000, 30000]);
  });

  test('production and staging: the tests’ shorter timings are left out of the build; whatever is stored, nothing is shortened', async () => {
    for (const environment of ['production', 'staging']) {
      const source = devTimingFor(environment);
      assert.ok(!/heartbeatMs|checkFloorMs|storage/.test(source), environment);
      const built = await load(source);
      assert.equal(built.devTiming('dev', short), null, environment);
      assert.equal(built.devTiming(environment, short), null, environment);
      assert.equal(built.DEV_TIMING_KEY, 'devTiming');
      assert.ok(configFor(environment).includes(`export const ENVIRONMENT = '${environment}';`), environment);
    }
  });

  test('dev: the shorter timings are read, only sane values, and only for the dev environment', async () => {
    const built = await load(devTimingFor('dev'));
    assert.deepEqual(built.devTiming('dev', short), short);
    assert.equal(built.devTiming('production', short), null);
    assert.equal(built.devTiming('staging', short), null);
    assert.equal(built.devTiming('dev', undefined), null);
    assert.equal(built.devTiming('dev', { heartbeatMs: 1, checkFloorMs: -5 }), null);
    assert.deepEqual(built.devTiming('dev', { heartbeatMs: '300', checkFloorMs: 250 }), { heartbeatMs: undefined, checkFloorMs: 250 });
    assert.ok(configFor('dev').includes("export const ENVIRONMENT = 'dev';"));
  });

  test('nothing in the extension writes the timings, and session storage, where the tests put them, stays closed to page scripts', () => {
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) files.push(full);
      }
    };
    walk(path.join(ROOT, 'src'));
    for (const file of files) {
      const code = fs.readFileSync(file, 'utf8');
      const rel = path.relative(ROOT, file);
      assert.ok(!/session\.setAccessLevel|storage\.session\.setAccessLevel/.test(code), `${rel} opens session storage`);
      assert.ok(!/\.set\(\s*\{\s*\[?\s*(DEV_TIMING_KEY|['"]?devTiming)/.test(code), `${rel} writes the timings`);
    }
    // Only the panel and the background read them, each only in the dev build.
    const readers = files.filter((f) => fs.readFileSync(f, 'utf8').includes('DEV_TIMING_KEY')).map((f) => path.relative(ROOT, f)).sort();
    assert.deepEqual(readers, ['src/background/background.js', 'src/panel/panel.js', 'src/shared/dev-timing.js']);
    for (const reader of ['src/background/background.js', 'src/panel/panel.js']) assert.match(fs.readFileSync(path.join(ROOT, reader), 'utf8'), /if \(ENVIRONMENT !== 'dev'\) return/, reader);
    // The page script does not include them at all.
    assert.ok(!pageScript('dev').includes('devTiming'));
  });
});

describe('zip', () => {
  test('the same files give the same bytes', () => {
    const files = [{ name: 'b.txt', data: Buffer.from('bbb') }, { name: 'a/ā.txt', data: Buffer.from('x'.repeat(1000)) }];
    const one = zip(files);
    const two = zip([...files].reverse());
    assert.deepEqual(one, two);
    assert.equal(one.readUInt32LE(0), 0x04034b50);
    assert.equal(one.readUInt32LE(one.length - 22), 0x06054b50);
  });
});
