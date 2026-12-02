// Tests for the measurement tools that do not need the local data in .local/.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseRobots, robotsAllows } from '../tools/measure/fetch.js';
import { htmlToText, decodeEntities, collapse } from '../tools/measure/html-text.js';
import { formerShortName } from '../tools/measure/register.js';
import { snippetAround } from '../tools/measure/scan.js';
import { BLOCK_SEPARATOR as B, LINE_SEPARATOR as L, detect } from '../src/detect.js';

describe('robots.txt', () => {
  const rules = parseRobots(`
User-agent: Googlebot
Disallow: /

User-agent: *
User-agent: OtherBot
Disallow: /search
Disallow: /*?print=
Allow: /search/help
Disallow: /private$

User-agent: Bingbot
Disallow: /news
`);
  test('only the * group applies', () => {
    assert.equal(robotsAllows(rules, '/news/1'), true);
    assert.equal(robotsAllows(rules, '/'), true);
  });
  test('longest match wins, Allow wins a tie, wildcards and $ work', () => {
    assert.equal(robotsAllows(rules, '/search?q=x'), false);
    assert.equal(robotsAllows(rules, '/search/help'), true);
    assert.equal(robotsAllows(rules, '/a?print=1'), false);
    assert.equal(robotsAllows(rules, '/private'), false);
    assert.equal(robotsAllows(rules, '/private/x'), true);
  });
  test('an empty Disallow allows everything', () => {
    assert.equal(robotsAllows(parseRobots('User-agent: *\nDisallow:\n'), '/x'), true);
  });
});

describe('text of saved HTML', () => {
  test('blocks, line breaks, inline elements', () => {
    const t = htmlToText('<p>SIA <b>"Rimi"</b> ziņo</p><p>AS<br>"X"</p><td>a</td><td>b</td>');
    assert.ok(t.includes('SIA "Rimi" ziņo'));
    assert.ok(t.includes(`AS${L}"X"`));
    assert.ok(t.includes(`a${B}b`));
    assert.deepEqual(detect(t).candidates.map((c) => c.name), ['Rimi']);
  });
  test('scripts, styles, form fields, comments and hidden elements are left out', () => {
    const t = htmlToText('<script>SIA "A1"</script><style>.x{}</style><textarea>SIA "B1"</textarea><!-- SIA "C1" --><div hidden>SIA "D1"</div><span aria-hidden="true">SIA "E1"</span><div style="display:none">SIA "F1"</div><p>ok</p>');
    assert.equal(collapse(t), 'ok');
  });
  test('the page chrome can be left out', () => {
    const html = '<header>SIA "Head"</header><main><p>SIA "Body"</p></main><footer><div>SIA "Foot"</div></footer>';
    assert.ok(htmlToText(html).includes('Foot'));
    assert.ok(!htmlToText(html, { skipChrome: true }).includes('Foot'));
    assert.ok(htmlToText(html, { skipChrome: true }).includes('Body'));
  });
  test('entities', () => {
    assert.equal(decodeEntities('SIA &quot;Rimi&quot; &bdquo;X&rdquo; &#8222;Y&#8221; &#x201E;Z&#x201D; &nbsp;&amp;'), 'SIA "Rimi" „X” „Y” „Z”  &');
    assert.equal(decodeEntities('&unknown; &#0; &#xD800;'), '&unknown; � �');
  });
});

describe('register helpers', () => {
  test('former names keep the name without the legal form', () => {
    assert.equal(formerShortName('SIA "Gulbītis VS"'), 'Gulbītis VS');
    assert.equal(formerShortName('Sabiedrība ar ierobežotu atbildību "Maskiner"'), 'Maskiner');
    assert.equal(formerShortName('Luminor Bank AS'), 'Luminor Bank');
    assert.equal(formerShortName('SIA SFIXER'), 'SFIXER');
    assert.equal(formerShortName('SIA "RSU klīnika "Anniņmuiža""'), 'RSU klīnika "Anniņmuiža"');
  });
  test('snippets are at most 200 characters and mark the hit', () => {
    const text = 'a '.repeat(300) + 'SIA "Rimi"' + ' b'.repeat(300);
    const start = text.indexOf('SIA');
    const s = snippetAround(text, start, start + 10);
    assert.ok(s.length <= 200, String(s.length));
    assert.ok(s.includes('[[SIA "Rimi"]]'));
  });
});
