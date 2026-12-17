// Sanitizer bypass regressions (2.15.3). Each payload got through the old
// deny-list sanitizer or one of the serializers.
import './dom-setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeHtml, sanitizeNode } from '../lib/utils/sanitize.js';
import { htmlToMarkdown, markdownToHtml, domToJson, jsonToHtml } from '../lib/serialize.js';
import { calculatePopupPosition } from '../lib/utils/popup-helper.js';
import Editor from '../lib/core/editor.js';
import TextSize from '../lib/formats/text-size.js';

const YT = 'https://www.youtube.com/embed/abc';

test('iframe srcdoc never survives, even on a trusted embed', () => {
  const out = sanitizeHtml(`<iframe src="${YT}" srcdoc="<script>evil()</script>">x</iframe>`);
  assert.match(out, /youtube\.com\/embed\/abc/);
  assert.doesNotMatch(out, /srcdoc|evil/);
});

test('sanitizeNode applies the same iframe rules', () => {
  const div = document.createElement('div');
  div.innerHTML = `<iframe src="https://evil.com"></iframe><iframe src="${YT}" srcdoc="evil"></iframe>`;
  sanitizeNode(div);
  assert.doesNotMatch(div.innerHTML, /evil/);
  assert.match(div.innerHTML, /youtube/);
});

test('SVG script, style, animation and foreignObject are removed', () => {
  for (const p of [
    '<svg><script>evil()</script></svg>',
    '<svg><style>*{display:none}</style></svg>',
    '<svg><a><animate attributeName="href" values="javascript:evil()"/><text>x</text></a></svg>',
    '<svg><a><set attributeName="href" to="javascript:evil()"/></a></svg>',
    '<svg><foreignObject><iframe srcdoc="evil"></iframe></foreignObject></svg>',
    '<svg><use href="data:image/svg+xml,evil"/></svg>',
    '<math><mtext><style>evil</style></mtext></math>',
  ]) assert.doesNotMatch(sanitizeHtml(p), /evil|<script|<style|animate|<set|foreignObject|<use|<math/i, p);
});

test('plain SVG icons are kept (mention/menu icons)', () => {
  const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h8"></path><circle cx="9" cy="6" r="1.3"></circle></svg>';
  assert.equal(sanitizeHtml(icon), icon);
});

test('template, form and DOM-clobbering forms are removed', () => {
  assert.doesNotMatch(sanitizeHtml('<template><img src=x onerror="evil()"></template>'), /template|evil/);
  for (const n of ['tagName', 'attributes', 'remove', 'parentNode', 'localName']) {
    const out = sanitizeHtml(`<p>a</p><form onclick="evil()"><input name="${n}"></form>`);
    assert.equal(out, '<p>a</p>', n);
  }
});

test('unknown elements are unwrapped and unknown attributes dropped', () => {
  assert.equal(sanitizeHtml('<p>a<o:p>b</o:p><x-foo onx="1">c</x-foo></p>'), '<p>abc</p>');
  assert.equal(sanitizeHtml('<a href="/x" ping="https://evil" formaction="y">l</a>'), '<a href="/x">l</a>');
  assert.equal(sanitizeHtml('<p>a<!-- c -->b</p>'), '<p>ab</p>');
});

test('markup the editor itself produces round-trips unchanged', () => {
  for (const h of [
    '<p style="text-align: center;" dir="rtl">x</p>',
    '<font size="5" color="#ff0000" face="Arial">x</font>',
    '<ul class="checklist"><li data-checked="true">x</li></ul>',
    '<ol class="roman" start="3" type="i"><li value="3">x</li></ol>',
    '<span class="mention" data-id="1" data-trigger="@" data-token="t" contenteditable="false">@a</span>',
    '<a class="yjd-file-chip" contenteditable="false" href="https://a.b/f.pdf" target="_blank" rel="noopener noreferrer" data-name="f.pdf" data-size="1 KB">f</a>',
    '<img class="inserted-image" src="data:image/png;base64,AA==" alt="a" width="10" height="5" contenteditable="false">',
    `<iframe class="inserted-video youtube-video" src="${YT}" width="560" height="315" frameborder="0" allowfullscreen="" contenteditable="false"></iframe>`,
    '<video class="inserted-video" src="https://a.b/c.mp4" controls="" contenteditable="false"></video>',
    '<table class="rich-editor-table"><tbody><tr><td colspan="2" rowspan="1" style="width: 10px;">x</td></tr></tbody></table>',
    '<details open=""><summary>q</summary>a</details>',
    '<mark class="yjd-comment" data-comment-id="c1">x</mark>',
    '<span class="yjd-ai-mark" data-ai="1">x</span>',
    '<pre><code class="language-js" data-lang="js">x</code></pre>',
    '<h2 id="sec">x</h2><hr><blockquote>q</blockquote><p><sub>a</sub><sup>b</sup><s>c</s><u>d</u><br></p>',
  ]) assert.equal(sanitizeHtml(h), h);
});

test('serializers parse inertly — no live-document elements are created', () => {
  const real = document.createElement.bind(document);
  let live = 0;
  document.createElement = (...a) => { live++; return real(...a); };
  try {
    assert.equal(htmlToMarkdown('<p><b>a</b></p><img src="x.png" alt="i">'), '**a**\n\n![i](x.png)\n');
    assert.equal(domToJson('<p>a</p>').content[0].tag, 'p');
  } finally { document.createElement = real; }
  assert.equal(live, 0, 'a live <div>.innerHTML would run onerror handlers');
});

test('htmlToMarkdown scheme-checks embeds', () => {
  assert.doesNotMatch(htmlToMarkdown('<iframe src="javascript:evil()//youtube.com/embed/"></iframe>'), /javascript/);
});

test('entity-encoded schemes cannot pass the URL check', () => {
  const href = (h) => new DOMParser().parseFromString(h, 'text/html').querySelector('a').getAttribute('href');
  const p = '&#106;avascript:evil()';
  assert.equal(href(jsonToHtml([{ tag: 'a', attrs: { href: p } }])), p);
  assert.equal(href(markdownToHtml('[x](&#106;avascript:evil)')), '&#106;avascript:evil');
  assert.match(markdownToHtml('[x](https://a.b/?a=1&b=2)'), /\?a=1&amp;b=2"/);
});

test('jsonToHtml only emits allowed tags and attributes', () => {
  const j = (n) => jsonToHtml([n]);
  assert.equal(j({ tag: 'script', content: [{ text: 'evil()' }] }), '');
  assert.equal(j({ tag: 'img src=x onerror=evil()' }), '');
  assert.equal(j({ tag: 'p', attrs: { 'x onclick': 'evil()', class: 'k' }, content: [{ text: 'a' }] }), '<p class="k">a</p>');
  assert.equal(j({ tag: 'iframe', attrs: { src: 'https://evil.com' } }), '');
  assert.equal(j({ tag: 'iframe', attrs: { src: YT, srcdoc: 'evil' } }), `<iframe src="${YT}"></iframe>`);
  const html = '<ul class="checklist"><li data-checked="true">a &amp; <b>b</b></li></ul>';
  assert.equal(jsonToHtml(domToJson(html)), html);
});

test('portaled popovers anchor to their trigger, not the viewport edge', () => {
  document.body.innerHTML = '<div id="pe"></div>';
  const ed = new Editor('#pe', { popup: 'fixed', modules: [], formats: [] });
  Editor.currentInstance = ed;
  const anchor = document.createElement('button');
  const popup = document.createElement('div');
  document.body.append(anchor, popup);
  anchor.getBoundingClientRect = () => ({ left: 500, top: 100, width: 60, height: 30, right: 560, bottom: 130 });
  const pos = calculatePopupPosition(anchor, popup, { offsetY: 5 });
  ed.destroy();
  assert.deepEqual([pos.left, pos.top], [500, 135]);
});

test('TextSize resolves a CSS size from its static context', () => {
  // Threw "this.normalizeCssSizeToExecSize is not a function" out of setContent()
  // whenever the caret landed in an element with a resolvable font size.
  assert.equal(TextSize.normalizeCssSizeToExecSize('20px'), '5');
});
