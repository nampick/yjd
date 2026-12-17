/**
 * Sanitize utilities - dependency-free XSS protection helpers.
 *
 * These functions provide a defense-in-depth layer for the few places where
 * the editor turns user-supplied strings into live DOM (links, images, video,
 * HTML import, code view). They are intentionally conservative: anything that
 * is not provably safe is rejected.
 */

// URL schemes that are safe to use as navigable links / resource sources.
const SAFE_URL_SCHEMES = ['http:', 'https:', 'mailto:', 'tel:', 'ftp:'];

// Trusted iframe embed prefixes (used by the video feature).
const TRUSTED_IFRAME_PREFIXES = [
  'https://www.youtube.com/embed/',
  'https://www.youtube-nocookie.com/embed/',
  'https://player.vimeo.com/video/'
];

// Inline-style values that can execute script or exfiltrate via CSS: legacy IE
// expression()/behavior/-moz-binding, javascript:/vbscript: URLs, @import, and
// url(javascript:|vbscript:|data:). Matched case-insensitively; control chars
// are stripped before testing so tab/newline smuggling (e.g. "java\tscript:")
// cannot slip a scheme past this check.
const DANGEROUS_STYLE = /expression\s*\(|(?:javascript|vbscript)\s*:|-moz-binding|behavior\s*:|@import|url\s*\(\s*['"]?\s*(?:javascript|vbscript|data)\s*:/i;

/**
 * Determine whether a URL is safe to assign to href/src.
 *
 * Relative URLs, anchors and path-only references (no scheme) are considered
 * safe. URLs with an explicit scheme are only allowed if the scheme is in the
 * whitelist. `javascript:`, `vbscript:`, `data:text/html`, etc. are rejected.
 *
 * @param {string} url - URL to validate
 * @param {object} [options]
 * @param {boolean} [options.allowDataImage] - allow `data:image/*` (except SVG)
 * @param {boolean} [options.allowDataAV] - allow `data:video/*` and `data:audio/*`
 *   (inert media, no script execution — used for uploaded clips)
 * @param {boolean} [options.allowDataFile] - allow `data:` of inert FILE types
 *   (pdf, zip, plain text, office docs …) for embedded file attachments, while
 *   still blocking script-capable document types (text/html, xhtml, svg, xml)
 * @returns {boolean}
 */
// Data mediatypes that can execute script or be interpreted as a document when
// navigated to — never allowed, even under allowDataFile.
const SCRIPTABLE_DATA_TYPES = new Set([
  'text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml',
]);

export function isSafeUrl(url, { allowDataImage = false, allowDataAV = false, allowDataFile = false } = {}) {
  if (typeof url !== 'string') return false;

  const trimmed = url.trim();
  if (trimmed === '') return false;

  // Strip control/whitespace characters that are commonly used to smuggle
  // schemes past naive validators (e.g. "java\tscript:alert(1)").
  const stripped = trimmed.replace(/[\u0000-\u0020\u007F-\u009F]/g, '');

  // Detect a leading scheme. If there is none it is a relative URL → safe.
  const schemeMatch = stripped.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!schemeMatch) {
    return true;
  }

  const scheme = schemeMatch[1].toLowerCase() + ':';

  if (scheme === 'data:') {
    // Raster image data URIs only. SVG can carry script, so it is denied.
    if (allowDataImage && /^data:image\//i.test(stripped) && !/^data:image\/svg/i.test(stripped)) {
      return true;
    }
    // Audio/video data URIs are inert media (no script execution).
    if (allowDataAV && /^data:(video|audio)\//i.test(stripped)) {
      return true;
    }
    // Embedded file attachments: allow an inert file type, but never a
    // script-capable document type (and never an empty/ambiguous mediatype).
    if (allowDataFile) {
      const m = stripped.match(/^data:([^;,]*)/i);
      const mediatype = (m && m[1] || '').toLowerCase();
      return mediatype !== '' && !SCRIPTABLE_DATA_TYPES.has(mediatype);
    }
    return false;
  }

  return SAFE_URL_SCHEMES.includes(scheme);
}

/**
 * Return the URL if it is safe, otherwise an empty string.
 * @param {string} url
 * @param {object} [options] - same options as isSafeUrl
 * @returns {string}
 */
export function sanitizeUrl(url, options) {
  return isSafeUrl(url, options) ? url.trim() : '';
}

/* ------------------------------ allowlists ------------------------------ */
// Allowlists, not deny-lists: markup nobody thought of (a new element, `srcdoc`,
// SVG animation, …) is inert by default instead of a bypass.

const set = (s) => new Set(s.split(' '));

// Removed together with their content. `script`/`style`/`title` also match the
// SVG elements of that name. Everything else unknown is unwrapped (text kept).
const DROP = 'script,style,title,object,embed,applet,link,meta,base,form,input,button,textarea,select,' +
  'option,noscript,template,math,xmp,noembed,noframes,plaintext,frameset,frame,foreignObject';
const DROP_TAGS = new Set(DROP.toLowerCase().split(','));

const HTML_TAGS = set('a abbr address article aside audio b bdi bdo big blockquote br caption center cite code ' +
  'col colgroup dd del details dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i ' +
  'iframe img ins kbd label li main mark nav ol p picture pre q rp rt ruby s samp section small source span ' +
  'strike strong sub summary sup table tbody td tfoot th thead time tr track tt u ul var video wbr');

// Static drawing only (icons): no links, references, animation or HTML islands.
const SVG_TAGS = set('svg g path circle ellipse rect line polyline polygon text tspan defs ' +
  'lineargradient radialgradient stop clippath mask');

const HTML_ATTRS = set('class id style title dir lang role tabindex contenteditable draggable hidden spellcheck ' +
  'translate align valign width height name target rel download hreflang type alt srcset sizes loading decoding ' +
  'referrerpolicy crossorigin controls controlslist autoplay loop muted playsinline preload media kind label ' +
  'srclang default frameborder allow allowfullscreen sandbox border cellpadding cellspacing bgcolor summary ' +
  'colspan rowspan scope headers abbr span start reversed value color face size datetime open noshade');

const SVG_ATTRS = set('class id style role width height xmlns viewbox preserveaspectratio d points x y x1 y1 x2 y2 ' +
  'cx cy r rx ry dx dy fx fy transform opacity color offset pathlength gradientunits gradienttransform ' +
  'text-anchor vector-effect');

const URL_ATTRS = set('href src poster cite');

/** @returns {'keep'|'drop'|'unwrap'} what to do with an element of this name. */
export function tagPolicy(tag) {
  const t = String(tag).toLowerCase();
  if (DROP_TAGS.has(t)) return 'drop';
  return HTML_TAGS.has(t) || SVG_TAGS.has(t) ? 'keep' : 'unwrap';
}

/** Iframes are only allowed when pointing at a trusted embed host. */
export function isTrustedEmbed(src) {
  return TRUSTED_IFRAME_PREFIXES.some((prefix) => String(src || '').startsWith(prefix));
}

/** Whether attribute `name="value"` may stay on an element named `tag`. */
export function isSafeAttr(tag, name, value) {
  const t = String(tag).toLowerCase();
  const n = String(name).toLowerCase();
  if (/^(data|aria)-[\w.:-]+$/.test(n)) return true;
  if (SVG_TAGS.has(t)) {
    if (!SVG_ATTRS.has(n) && !/^(fill|stroke|stop|clip|font)(-[a-z]+)*$/.test(n)) return false;
  } else if (URL_ATTRS.has(n)) {
    return isSafeUrl(value, {
      allowDataImage: t === 'img' || n === 'poster',
      allowDataAV: t === 'video' || t === 'audio' || t === 'source',
    });
  } else if (!HTML_ATTRS.has(n)) return false;
  // Inline styles that can execute script or smuggle a scheme.
  return n !== 'style' || !DANGEROUS_STYLE.test(String(value).replace(/[\u0000-\u001F]/g, ''));
}

/**
 * Parse HTML into a detached, INERT <body>: scripts don't run, handlers don't
 * fire and nothing loads. Never use `liveDiv.innerHTML = untrusted` to inspect
 * markup — `<img onerror>` fires there even when the div is not in the page.
 * @param {string} html
 * @returns {HTMLElement}
 */
export function parseInert(html) {
  return new DOMParser().parseFromString(String(html || ''), 'text/html').body;
}

/**
 * Sanitize an already-parsed DOM subtree in place.
 * Use when content is built via the DOM rather than from an HTML string.
 * @param {Element} root
 */
export function sanitizeNode(root) {
  if (!root) return;
  // Forms go first, via the root's own remove(): a form's properties can be
  // shadowed by its inputs (`<input name="remove">`), so never read them.
  const { remove } = root;
  root.querySelectorAll(DROP).forEach((el) => remove.call(el));

  const comments = root.ownerDocument.createTreeWalker(root, 128 /* SHOW_COMMENT */);
  const stale = [];
  while (comments.nextNode()) stale.push(comments.currentNode);
  stale.forEach((c) => c.remove());

  root.querySelectorAll('*').forEach((el) => {
    const tag = el.localName;
    const svg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    if (svg ? !SVG_TAGS.has(tag.toLowerCase()) : !HTML_TAGS.has(tag)) {
      if (svg) el.remove();
      else el.replaceWith(...el.childNodes);
      return;
    }
    if (tag === 'iframe') {
      if (!isTrustedEmbed(el.getAttribute('src'))) { el.remove(); return; }
      el.textContent = '';
    }
    for (const { name, value } of [...el.attributes]) {
      if (!isSafeAttr(tag, name, value)) el.removeAttribute(name);
    }
  });
}

/**
 * Sanitize an HTML string and return safe HTML.
 * @param {string} html - untrusted HTML
 * @returns {string} sanitized HTML
 */
export function sanitizeHtml(html) {
  if (typeof html !== 'string' || html === '') return '';
  const body = parseInert(html);
  sanitizeNode(body);
  return body.innerHTML;
}

export default { isSafeUrl, sanitizeUrl, sanitizeHtml, sanitizeNode };
