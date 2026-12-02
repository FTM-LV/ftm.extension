// Generated fixture pages: a 500,000-character page and a page that keeps
// adding content.

const COMPANIES = ['AS "Latvenergo"', 'SIA „Rimi Latvia”', '"Swedbank" AS', 'SIA Lux Express Latvia', 'AS „Citadele banka”', '40003032949', 'ZS "Ozoli"'];
const WORDS = 'uzņēmums pārskats gadā peļņa tirgus investīcijas klienti apgrozījums attīstība ražošana eksports darbinieki valde akcionāri nodokļi pieaugums samazinājums projekts līgums'.split(' ');

function paragraph(seed, withCompany) {
  let s = seed;
  const next = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s;
  };
  const words = [];
  for (let i = 0; i < 40; i++) words.push(WORDS[next() % WORDS.length]);
  if (withCompany) words.splice(next() % 30, 0, COMPANIES[next() % COMPANIES.length]);
  const text = words.join(' ');
  return text[0].toUpperCase() + text.slice(1) + '.';
}

/**
 * About 500,000 characters of text in paragraphs, lists and tables, with a
 * company in every fifth paragraph. `dense`: every word in its own element,
 * nested two deep, as on pages built by components (some 150,000 elements).
 */
export function bigPage(target = 500000, dense = false) {
  const parts = [];
  let length = 0;
  let i = 0;
  while (length < target) {
    const p = paragraph(i + 1, i % 5 === 0);
    if (dense) {
      parts.push(`<div class="row"><p>${p.split(' ').map((w) => `<span><span>${w}</span> </span>`).join('')}</p></div>`);
      length += p.length + 1;
      i++;
      continue;
    }
    const html = i % 50 === 25 ? `<table><tr><td>${p}</td><td><b>${i}</b></td></tr></table>` : i % 20 === 10 ? `<ul><li>${p}</li></ul>` : `<p>${i % 7 === 3 ? p.replace(' ', ' <a href="#">') + '</a>' : p}</p>`;
    parts.push(html);
    length += p.length + 1;
    i++;
  }
  return `<!doctype html><html lang="lv"><head><meta charset="utf-8"><title>Garš raksts</title>
<style>body{font:16px/1.6 Georgia,serif;max-width:760px;margin:0 auto;padding:24px}</style></head>
<body><h1>Ļoti garš pārskats</h1>${parts.join('\n')}</body></html>`;
}

/**
 * A page that appends a paragraph every `interval` ms (300) for `duration` ms
 * (8000; 0 = forever); every third paragraph names a company.
 */
export function dynamicPage(params = new URLSearchParams()) {
  const interval = Number(params.get('interval') || 300);
  const duration = Number(params.get('duration') ?? 8000);
  return `<!doctype html><html lang="lv"><head><meta charset="utf-8"><title>Tiešraide</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:24px}</style></head>
<body><h1>Tiešraide</h1><div id="feed"><p>Sākums: AS "Latvenergo" paziņoja rezultātus.</p></div>
<script>
const names = ['SIA „Rimi Latvia”', '"Swedbank" AS', 'AS „Citadele banka”', 'SIA "BITE Latvija"', '"MAXIMA Latvija" SIA', 'Izdevniecība "Dienas bizness" SIA', 'SIA "Imperos"'];
let n = 0;
const started = Date.now();
window.__added = 0;
const timer = setInterval(() => {
  n++;
  const p = document.createElement('p');
  p.textContent = 'Ziņa ' + n + (n % 3 === 0 ? ': ' + names[(n / 3 - 1) % names.length] + ' komentē tirgu.' : ': bez uzņēmumiem.');
  document.getElementById('feed').append(p);
  window.__added = n;
  if (${duration} > 0 && Date.now() - started > ${duration}) { clearInterval(timer); window.__done = Date.now(); }
}, ${interval});
</script></body></html>`;
}
