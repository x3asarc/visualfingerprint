/* global chrome */

const button = document.getElementById('copy');

button.addEventListener('click', async (event) => {
  const format = event.shiftKey ? 'json' : 'yaml';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab');

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: captureVisualFeel,
      args: [{ format }],
    });

    const text = typeof result === 'string' ? result : '';
    if (!text) throw new Error('Capture returned empty result');

    await navigator.clipboard.writeText(text);
  } catch (err) {
    alert(err?.message || String(err));
  }
});

/**
 * Injected into the page.
 * Must be self-contained (no closure dependencies from extension context).
 */
function captureVisualFeel({ format }) {
  const MAX_CHARS = 8000;

  // ----------------------------
  // Utilities
  // ----------------------------

  const nowIso = () => new Date().toISOString();

  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

  const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

  const safeLower = (s) => (typeof s === 'string' ? s.toLowerCase() : '');

  const trimText = (s, n) => {
    if (s == null) return null;
    const t = String(s).replace(/\s+/g, ' ').trim();
    if (!t) return null;
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  };

  const isUnsupportedUrl = (href) => {
    const h = safeLower(href);
    if (!h || h === 'about:blank') return true;
    return (
      h.startsWith('chrome:') ||
      h.startsWith('edge:') ||
      h.startsWith('brave:') ||
      h.startsWith('opera:') ||
      h.startsWith('file:') ||
      h.startsWith('blob:') ||
      h.startsWith('data:')
    );
  };

  const isPdfLike = () => {
    try {
      if (document.contentType === 'application/pdf') return true;
    } catch (_) {
      // ignore
    }
    const h = safeLower(location.href);
    return h.endsWith('.pdf') || h.includes('.pdf?') || h.includes('.pdf#');
  };

  function serialize(formatName, obj) {
    if (formatName === 'json') {
      return JSON.stringify(obj, null, 2);
    }
    return toYaml(obj);
  }

  function toYaml(value) {
    // Minimal YAML serializer for maps/arrays/scalars.
    // Output targets readability; not a full YAML spec implementation.

    const isPlainKey = (k) => /^[a-zA-Z0-9_\-]+$/.test(k);

    const quote = (s) => {
      const str = String(s);
      // Use JSON string escaping, but keep YAML compatible.
      return JSON.stringify(str);
    };

    const scalar = (v) => {
      if (v === null) return 'null';
      if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'null';
      if (typeof v === 'boolean') return v ? 'true' : 'false';
      if (typeof v === 'string') {
        // keep bare strings very rare; always quote to avoid YAML edge cases
        return quote(v);
      }
      return quote(String(v));
    };

    const indentLines = (lines, n) => {
      const pad = ' '.repeat(n);
      return lines
        .split('\n')
        .map((l) => (l ? pad + l : l))
        .join('\n');
    };

    const render = (v, indent) => {
      if (Array.isArray(v)) {
        if (v.length === 0) return '[]';
        return v
          .map((item) => {
            if (isObject(item) || Array.isArray(item)) {
              return `- ${render(item, indent + 2).replace(/^\s+/, '')}`;
            }
            return `- ${scalar(item)}`;
          })
          .join('\n');
      }

      if (isObject(v)) {
        const keys = Object.keys(v);
        if (keys.length === 0) return '{}';
        return keys
          .map((k) => {
            const key = isPlainKey(k) ? k : quote(k);
            const val = v[k];
            if (isObject(val) || Array.isArray(val)) {
              const block = render(val, indent + 2);
              return `${key}:\n${indentLines(block, 2)}`;
            }
            return `${key}: ${scalar(val)}`;
          })
          .join('\n');
      }

      return scalar(v);
    };

    return render(value, 0) + '\n';
  }

  // ----------------------------
  // Color parsing / conversion
  // ----------------------------

  const round255 = (n) => clamp(Math.round(n), 0, 255);

  function toHexByte(n) {
    const s = round255(n).toString(16);
    return s.length === 1 ? '0' + s : s;
  }

  function rgbaToHex(r, g, b, a) {
    const rr = toHexByte(r);
    const gg = toHexByte(g);
    const bb = toHexByte(b);
    if (a == null || a >= 1) return `#${rr}${gg}${bb}`;
    const aa = toHexByte(a * 255);
    return `#${rr}${gg}${bb}${aa}`;
  }

  function hslToRgb(h, s, l) {
    // h: [0..360), s/l: [0..1]
    const C = (1 - Math.abs(2 * l - 1)) * s;
    const Hp = ((h % 360) + 360) % 360;
    const X = C * (1 - Math.abs(((Hp / 60) % 2) - 1));
    let r1 = 0,
      g1 = 0,
      b1 = 0;
    if (Hp < 60) [r1, g1, b1] = [C, X, 0];
    else if (Hp < 120) [r1, g1, b1] = [X, C, 0];
    else if (Hp < 180) [r1, g1, b1] = [0, C, X];
    else if (Hp < 240) [r1, g1, b1] = [0, X, C];
    else if (Hp < 300) [r1, g1, b1] = [X, 0, C];
    else [r1, g1, b1] = [C, 0, X];
    const m = l - C / 2;
    return [round255((r1 + m) * 255), round255((g1 + m) * 255), round255((b1 + m) * 255)];
  }

  function parseCssColorToHex(input) {
    if (!input) return null;
    const s = String(input).trim();
    if (!s || s === 'transparent') return null;

    // Already hex
    if (/^#[0-9a-fA-F]{3,8}$/.test(s)) {
      const hex = s.toLowerCase();
      if (hex.length === 4) {
        // #rgb
        const r = hex[1],
          g = hex[2],
          b = hex[3];
        return `#${r}${r}${g}${g}${b}${b}`;
      }
      if (hex.length === 5) {
        // #rgba
        const r = hex[1],
          g = hex[2],
          b = hex[3],
          a = hex[4];
        return `#${r}${r}${g}${g}${b}${b}${a}${a}`;
      }
      if (hex.length === 7 || hex.length === 9) return hex;
      return null;
    }

    // rgb / rgba
    const rgbMatch = s.match(/^rgba?\(([^)]+)\)$/i);
    if (rgbMatch) {
      const parts = rgbMatch[1]
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length < 3) return null;
      const parseChan = (v) => {
        if (v.endsWith('%')) return (parseFloat(v) / 100) * 255;
        return parseFloat(v);
      };
      const r = parseChan(parts[0]);
      const g = parseChan(parts[1]);
      const b = parseChan(parts[2]);
      const a = parts.length >= 4 ? parseFloat(parts[3]) : 1;
      return rgbaToHex(r, g, b, a);
    }

    // hsl / hsla
    const hslMatch = s.match(/^hsla?\(([^)]+)\)$/i);
    if (hslMatch) {
      const parts = hslMatch[1]
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length < 3) return null;
      const h = parseFloat(parts[0]);
      const sPct = parseFloat(parts[1]);
      const lPct = parseFloat(parts[2]);
      const a = parts.length >= 4 ? parseFloat(parts[3]) : 1;
      const [r, g, b] = hslToRgb(h, sPct / 100, lPct / 100);
      return rgbaToHex(r, g, b, a);
    }

    // named colors: let browser resolve
    try {
      const tmp = document.createElement('span');
      tmp.style.color = s;
      document.documentElement.appendChild(tmp);
      const cs = getComputedStyle(tmp).color;
      tmp.remove();
      if (cs && cs !== s) return parseCssColorToHex(cs);
    } catch (_) {
      // ignore
    }

    return null;
  }

  function luminanceFromHex(hex) {
    const h = hex.replace('#', '').toLowerCase();
    if (h.length !== 6 && h.length !== 8) return 255;
    const r = parseInt(h.slice(0, 2), 16) / 255;
    const g = parseInt(h.slice(2, 4), 16) / 255;
    const b = parseInt(h.slice(4, 6), 16) / 255;
    // relative luminance approximation
    return 0.2126 * r * 255 + 0.7152 * g * 255 + 0.0722 * b * 255;
  }

  function hexToRgb(hex) {
    const h = hex.replace('#', '').toLowerCase();
    if (h.length !== 6 && h.length !== 8) return null;
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }

  function rgbToHue({ r, g, b }) {
    const rr = r / 255,
      gg = g / 255,
      bb = b / 255;
    const max = Math.max(rr, gg, bb);
    const min = Math.min(rr, gg, bb);
    const d = max - min;
    if (d === 0) return 0;
    let h;
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
    return h;
  }

  // ----------------------------
  // Element visibility + traversal
  // ----------------------------

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT']);

  function isVisibleElement(el) {
    if (!(el instanceof Element)) return false;
    if (SKIP_TAGS.has(el.tagName)) return false;
    if (el.id === 'portal' || el.id === 'modal' || el.id === 'tooltip') return false;
    const cs = getComputedStyle(el);
    if (!cs) return false;
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    // offsetWidth/Height can throw in some contexts; guard.
    try {
      if (el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
    } catch (_) {
      return false;
    }
    return true;
  }

  function isMeaningfulText(el) {
    const t = el?.innerText;
    if (!t) return false;
    return t.replace(/\s+/g, ' ').trim().length > 0;
  }

  function shouldSkip(el) {
    if (!(el instanceof Element)) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.tagName === 'SVG') {
      // keep <svg> itself; skip its internals by not traversing children when SVG
      return false;
    }
    if (el.closest('svg') && el.tagName !== 'SVG') return true;

    if (el.id === 'portal' || el.id === 'modal' || el.id === 'tooltip') return true;

    const role = el.getAttribute('role');
    if (role === 'presentation' && !isMeaningfulText(el)) return true;

    return !isVisibleElement(el);
  }

  function getCssPath(el) {
    const segments = [];
    let cur = el;
    while (cur && cur instanceof Element && segments.length < 4) {
      if (cur.tagName === 'HTML') break;
      const tag = cur.tagName.toLowerCase();
      const id = cur.id ? `#${cur.id}` : '';

      // Include at most one *utility* class. Avoid framework-internal classes like __variable_*.
      let cls = '';
      if (cur.className) {
        const utilities = filterUtilityClasses(cur.className);
        if (utilities.length) cls = `.${utilities[0]}`;
      }

      segments.unshift(`${tag}${id}${cls}`);
      if (cur.tagName === 'BODY') break;
      cur = cur.parentElement;
    }
    return segments.join(' > ');
  }

  // ----------------------------
  // Class filtering (utility-only)
  // ----------------------------

  const ALLOW_PREFIXES = [
    'bg-',
    'text-',
    'p-',
    'px-',
    'py-',
    'pt-',
    'pr-',
    'pb-',
    'pl-',
    'm-',
    'mx-',
    'my-',
    'mt-',
    'mr-',
    'mb-',
    'ml-',
    'gap-',
    'items-',
    'justify-',
    'self-',
    'col-span-',
    'row-span-',
    'overflow-',
    'z-',
    'top-',
    'left-',
    'right-',
    'bottom-',
  ];

  const ALLOW_EXACT = new Set([
    'flex',
    'inline-flex',
    'flex-col',
    'flex-row',
    'flex-wrap',
    'grid',
    'sticky',
    'fixed',
    'hidden',
    'w-full',
    'h-full',
    'rounded',
    'shadow',
  ]);

  function isShadowClass(c) {
    return /^shadow(-(sm|md|lg|xl))?$/.test(c);
  }

  function isRoundedClass(c) {
    return /^rounded(-.+)?$/.test(c);
  }

  function denyClass(c) {
    return (
      c.startsWith('transition') ||
      c.startsWith('duration-') ||
      c.startsWith('hover:') ||
      c.startsWith('group') ||
      c.startsWith('focus:') ||
      c.startsWith('animate') ||
      c.includes('__variable_') ||
      c.startsWith('cursor-') ||
      (c.startsWith('opacity-') && c !== 'opacity-0' && c !== 'opacity-100') ||
      c.startsWith('translate-') ||
      c.startsWith('scale-') ||
      c.startsWith('rotate-') ||
      c.startsWith('aria-')
    );
  }

  function filterUtilityClasses(className) {
    if (!className) return [];
    const out = [];
    for (const raw of String(className).split(/\s+/g)) {
      const c = raw.trim();
      if (!c) continue;
      if (denyClass(c)) continue;
      if (ALLOW_EXACT.has(c) || isShadowClass(c) || isRoundedClass(c)) {
        out.push(c);
        continue;
      }
      if (ALLOW_PREFIXES.some((p) => c.startsWith(p))) {
        out.push(c);
        continue;
      }
    }
    // de-dupe, stable
    return Array.from(new Set(out));
  }

  // ----------------------------
  // Role heuristics
  // ----------------------------

  function hasClassLike(el, needles) {
    const cls = safeLower(el.className);
    return needles.some((n) => cls.includes(n));
  }

  function roleForElement(el, cs) {
    const tag = el.tagName.toLowerCase();
    const cls = safeLower(el.className);
    const ariaRole = safeLower(el.getAttribute('role'));

    if (tag === 'main') return 'main';
    if (tag === 'footer') return 'footer';

    if (tag === 'svg' || cls.includes('icon') || el.getAttribute('aria-hidden') === 'true') return 'icon';

    if (tag === 'img' || tag === 'picture') return 'image';

    if (tag === 'aside' || cls.includes('sidebar')) return 'sidebar';

    if (cls.includes('modal') || ariaRole === 'dialog' || cls.includes('drawer')) return 'overlay';

    if (tag === 'button' || ariaRole === 'button' || cls.includes('btn') || cls.includes('cta')) return 'action';

    if (/^h[1-6]$/.test(tag)) return `heading_${tag.slice(1)}`;

    if (tag === 'input' || tag === 'textarea' || tag === 'select') return 'input';

    const isStickyHeader =
      (tag === 'header' || tag === 'nav' || cls.includes('nav')) && cs.position === 'sticky' && cs.top === '0px';
    if (isStickyHeader) return 'navbar';

    if (tag === 'nav' || (tag === 'header' && (cls.includes('nav') || ariaRole === 'navigation'))) return 'navbar';

    if (cls.includes('hero') || cls.includes('banner')) return 'hero';

    if (tag === 'ul' || tag === 'ol' || cls.includes('list')) return 'list';

    if (cls.includes('card') || cls.includes('panel') || tag === 'article' || cls.includes('tile')) return 'card';

    const t = trimText(el.innerText, 50);
    if (t && (tag === 'p' || tag === 'span' || tag === 'div' || tag === 'section')) return 'text_block';

    return 'container';
  }

  // ----------------------------
  // Defaults + style diff
  // ----------------------------

  const DEFAULT_STYLE_CACHE = new Map();

  function getDefaultStyleForTag(tagName) {
    const key = tagName.toLowerCase();
    if (DEFAULT_STYLE_CACHE.has(key)) return DEFAULT_STYLE_CACHE.get(key);

    const el = document.createElement(key);
    el.textContent = 'x';
    el.style.position = 'absolute';
    el.style.left = '-99999px';
    el.style.top = '-99999px';
    el.style.visibility = 'hidden';
    // Append to DOM so computed styles are accurate
    document.body.appendChild(el);
    const cs = getComputedStyle(el);

    const defaults = {
      backgroundColor: cs.backgroundColor,
      color: cs.color,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      paddingTop: cs.paddingTop,
      paddingRight: cs.paddingRight,
      paddingBottom: cs.paddingBottom,
      paddingLeft: cs.paddingLeft,
      marginTop: cs.marginTop,
      marginRight: cs.marginRight,
      marginBottom: cs.marginBottom,
      marginLeft: cs.marginLeft,
      borderRadius: cs.borderRadius,
      boxShadow: cs.boxShadow,
      display: cs.display,
      flexDirection: cs.flexDirection,
      gap: cs.gap,
      justifyContent: cs.justifyContent,
      alignItems: cs.alignItems,
      borderTopWidth: cs.borderTopWidth,
      borderTopStyle: cs.borderTopStyle,
      borderTopColor: cs.borderTopColor,
      height: cs.height,
      minHeight: cs.minHeight,
      maxWidth: cs.maxWidth,
    };

    el.remove();

    DEFAULT_STYLE_CACHE.set(key, defaults);
    return defaults;
  }

  function pxToRemIfPossible(v) {
    if (typeof v !== 'string') return v;
    const m = v.trim().match(/^(-?\d+(?:\.\d+)?)px$/);
    if (!m) return v;
    const num = parseFloat(m[1]);
    const rem = num / 16;
    // Keep 3 decimals max
    const rounded = Math.round(rem * 1000) / 1000;
    return `${rounded}rem`;
  }

  function normalizeSizeValue(v) {
    if (typeof v !== 'string') return v;
    const root = getComputedStyle(document.documentElement).fontSize;
    if (root === '16px') {
      return pxToRemIfPossible(v);
    }
    return v;
  }

  function normalizeColorValue(v) {
    const hex = parseCssColorToHex(v);
    return hex || v;
  }

  function normalizeShadowValue(v) {
    // Convert embedded colors to hex when possible (best-effort)
    if (!v || v === 'none') return v;
    let out = String(v);

    // replace rgba()/rgb()/hsl()/hsla() instances
    out = out.replace(/rgba?\([^\)]+\)/gi, (m) => parseCssColorToHex(m) || m);
    out = out.replace(/hsla?\([^\)]+\)/gi, (m) => parseCssColorToHex(m) || m);

    return out;
  }

  function styleDiffForNode(el, parentEl, role) {
    const cs = getComputedStyle(el);
    const parentCs = parentEl ? getComputedStyle(parentEl) : null;
    const defaults = getDefaultStyleForTag(el.tagName);

    const isContainerRole = ['container', 'main', 'navbar', 'sidebar', 'footer', 'hero'].includes(role);

    const props = {
      bg: ['backgroundColor', normalizeColorValue],
      color: ['color', normalizeColorValue],
      font_size: ['fontSize', normalizeSizeValue],
      font_weight: ['fontWeight', (v) => String(v)],
      padding: [
        'paddingTop',
        (v) => {
          const t = cs.paddingTop,
            r = cs.paddingRight,
            b = cs.paddingBottom,
            l = cs.paddingLeft;
          const s = `${t} ${r} ${b} ${l}`;
          return s;
        },
      ],
      margin: [
        'marginTop',
        () => {
          const t = cs.marginTop,
            r = cs.marginRight,
            b = cs.marginBottom,
            l = cs.marginLeft;
          return `${t} ${r} ${b} ${l}`;
        },
      ],
      border_radius: ['borderRadius', normalizeSizeValue],
      box_shadow: ['boxShadow', normalizeShadowValue],
      display: ['display', (v) => v],
      flex_direction: ['flexDirection', (v) => v],
      gap: ['gap', normalizeSizeValue],
      justify_content: ['justifyContent', (v) => v],
      align_items: ['alignItems', (v) => v],
      min_height: ['minHeight', normalizeSizeValue],
      max_width: ['maxWidth', normalizeSizeValue],
    };

    const out = {};

    for (const [key, [cssProp, norm]] of Object.entries(props)) {
      let val;
      if (key === 'padding') val = `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`;
      else if (key === 'margin') val = `${cs.marginTop} ${cs.marginRight} ${cs.marginBottom} ${cs.marginLeft}`;
      else val = cs[cssProp];

      // Normalize
      if (key === 'bg' || key === 'color') val = normalizeColorValue(val);
      else if (key === 'box_shadow') val = normalizeShadowValue(val);
      else val = norm(val);

      // Parent compare
      let parentVal = null;
      if (parentCs) {
        if (key === 'padding') parentVal = `${parentCs.paddingTop} ${parentCs.paddingRight} ${parentCs.paddingBottom} ${parentCs.paddingLeft}`;
        else if (key === 'margin') parentVal = `${parentCs.marginTop} ${parentCs.marginRight} ${parentCs.marginBottom} ${parentCs.marginLeft}`;
        else parentVal = parentCs[cssProp];

        if (key === 'bg' || key === 'color') parentVal = normalizeColorValue(parentVal);
        else if (key === 'box_shadow') parentVal = normalizeShadowValue(parentVal);
        else parentVal = norm(parentVal);
      }

      // Default compare (tag defaults)
      let defVal = defaults[cssProp];
      if (key === 'padding') defVal = `${defaults.paddingTop} ${defaults.paddingRight} ${defaults.paddingBottom} ${defaults.paddingLeft}`;
      else if (key === 'margin') defVal = `${defaults.marginTop} ${defaults.marginRight} ${defaults.marginBottom} ${defaults.marginLeft}`;

      if (key === 'bg' || key === 'color') defVal = normalizeColorValue(defVal);
      else if (key === 'box_shadow') defVal = normalizeShadowValue(defVal);
      else defVal = norm(defVal);

      const differsFromParent = parentCs ? val !== parentVal : true;
      const differsFromDefault = val !== defVal;

      // Enforced defaults removal
      if (key === 'font_size' && (val === '16px' || val === '1rem')) continue;
      if (key === 'font_weight' && val === '400') continue;
      if (key === 'padding' && val === '0px 0px 0px 0px') continue;
      if (key === 'margin' && val === '0px 0px 0px 0px') continue;
      if (key === 'border_radius' && (val === '0px' || val === '0rem')) continue;
      if (key === 'box_shadow' && val === 'none') continue;

      if (differsFromParent && differsFromDefault) {
        out[key] = val;
      }
    }

    // Border shorthand: only if width>0 and not none.
    const bw = cs.borderTopWidth;
    const bs = cs.borderTopStyle;
    const bc = normalizeColorValue(cs.borderTopColor);
    const defBw = defaults.borderTopWidth;
    const defBs = defaults.borderTopStyle;
    const defBc = normalizeColorValue(defaults.borderTopColor);
    const parentBw = parentCs ? parentCs.borderTopWidth : null;
    const parentBs = parentCs ? parentCs.borderTopStyle : null;
    const parentBc = parentCs ? normalizeColorValue(parentCs.borderTopColor) : null;

    const hasBorder = bw !== '0px' && bs !== 'none';
    if (hasBorder && (bw !== defBw || bs !== defBs || bc !== defBc)) {
      if (!parentCs || bw !== parentBw || bs !== parentBs || bc !== parentBc) {
        out.border = `${bw} ${bs} ${bc}`;
      }
    }

    // Height: only for container-ish roles
    if (isContainerRole) {
      const h = normalizeSizeValue(cs.height);
      const defH = normalizeSizeValue(defaults.height);
      const parentH = parentCs ? normalizeSizeValue(parentCs.height) : null;
      if (h && h !== defH && (!parentCs || h !== parentH)) {
        out.height = h;
      }
    }

    return Object.keys(out).length ? out : undefined;
  }

  // ----------------------------
  // design_tokens collection
  // ----------------------------

  function collectVisibleElements() {
    const all = Array.from(document.querySelectorAll('body *'));
    const visible = [];
    for (const el of all) {
      if (isVisibleElement(el)) visible.push(el);
    }
    return visible;
  }

  function extractShadowColors(boxShadow) {
    if (!boxShadow || boxShadow === 'none') return [];
    const s = String(boxShadow);
    const colors = [];
    const rgbMatches = s.match(/rgba?\([^\)]+\)/gi) || [];
    const hslMatches = s.match(/hsla?\([^\)]+\)/gi) || [];
    for (const m of [...rgbMatches, ...hslMatches]) {
      const hex = parseCssColorToHex(m);
      if (hex) colors.push(hex);
    }
    return colors;
  }

  function extractSpacingPxIntegers(cs) {
    const vals = [
      cs.paddingTop,
      cs.paddingRight,
      cs.paddingBottom,
      cs.paddingLeft,
      cs.marginTop,
      cs.marginRight,
      cs.marginBottom,
      cs.marginLeft,
      cs.gap,
      cs.rowGap,
      cs.columnGap,
    ];
    const out = [];
    for (const v of vals) {
      const m = String(v).match(/^(-?\d+)px$/);
      if (m) out.push(`${parseInt(m[1], 10)}px`);
    }
    return out;
  }

  function shortenShadow(sh) {
    const s = normalizeShadowValue(sh);
    if (!s || s === 'none') return null;
    // keep at most 80 chars
    return s.length > 80 ? s.slice(0, 79) + '…' : s;
  }

  function reduceFontFamily(stack) {
    if (!stack) return 'sans-serif';
    const first = String(stack).split(',')[0].trim().replace(/^['"]|['"]$/g, '');
    if (!first) return 'sans-serif';
    return `${first}, sans-serif`;
  }

  function pickTopColorsByFrequency(freqMap) {
    const entries = Array.from(freqMap.entries()).sort((a, b) => b[1] - a[1]);
    return entries.map(([hex]) => hex);
  }

  function computePalette(visibleEls) {
    const bgFreq = new Map();
    const textFreq = new Map();
    const borderFreq = new Map();
    const allColors = new Map();

    const isTransparentHex = (hex) => {
      if (!hex) return true;
      const h = hex.toLowerCase();
      return h.length === 9 && h.endsWith('00');
    };

    const addFreq = (map, hex) => {
      if (!hex) return;
      map.set(hex, (map.get(hex) || 0) + 1);
      allColors.set(hex, (allColors.get(hex) || 0) + 1);
    };

    const effectiveBackgroundHex = (el) => {
      let cur = el;
      for (let i = 0; i < 6 && cur; i++) {
        const cs = getComputedStyle(cur);
        const bg = parseCssColorToHex(cs.backgroundColor);
        if (bg && !isTransparentHex(bg)) return bg;
        cur = cur.parentElement;
      }
      // fall back to body/html
      const bodyBg = parseCssColorToHex(getComputedStyle(document.body).backgroundColor);
      if (bodyBg && !isTransparentHex(bodyBg)) return bodyBg;
      const htmlBg = parseCssColorToHex(getComputedStyle(document.documentElement).backgroundColor);
      if (htmlBg && !isTransparentHex(htmlBg)) return htmlBg;
      return '#ffffff';
    };

    for (const el of visibleEls) {
      const cs = getComputedStyle(el);
      const bg = effectiveBackgroundHex(el);
      const fg = parseCssColorToHex(cs.color);
      addFreq(bgFreq, bg);
      addFreq(textFreq, fg);

      const bcs = [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor]
        .map(parseCssColorToHex)
        .filter(Boolean);
      for (const bc of bcs) addFreq(borderFreq, bc);

      const shadowColors = extractShadowColors(cs.boxShadow);
      for (const sc of shadowColors) addFreq(allColors, sc);
    }

    const bgTop = pickTopColorsByFrequency(bgFreq);
    const borderTop = pickTopColorsByFrequency(borderFreq);

    const bg_primary = bgTop.find((c) => !isTransparentHex(c)) || '#ffffff';
    const bg_secondary = bgTop.find((c) => c !== bg_primary && !isTransparentHex(c)) || bg_primary;

    const textCandidates = pickTopColorsByFrequency(textFreq).filter((c) => !isTransparentHex(c));
    const isDarkBg = luminanceFromHex(bg_primary) < 128;

    const sortByLuminance = (arr, dir) =>
      arr
        .slice()
        .sort((a, b) => (dir === 'asc' ? luminanceFromHex(a) - luminanceFromHex(b) : luminanceFromHex(b) - luminanceFromHex(a)));

    const lumSorted = sortByLuminance(textCandidates.slice(0, 10), isDarkBg ? 'desc' : 'asc');
    const text_primary = lumSorted[0] || (isDarkBg ? '#ffffff' : '#09090b');
    const text_muted = lumSorted.find((c) => c !== text_primary) || text_primary;

    const border_subtle = borderTop.find((c) => !isTransparentHex(c)) || bg_secondary;

    // Accent heuristic: prefer saturated non-neutral colors.
    const saturation = (hex) => {
      const rgb = hexToRgb(hex);
      if (!rgb) return 0;
      const r = rgb.r / 255,
        g = rgb.g / 255,
        b = rgb.b / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const l = (max + min) / 2;
      const d = max - min;
      if (d === 0) return 0;
      return d / (1 - Math.abs(2 * l - 1));
    };

    const sortedAll = pickTopColorsByFrequency(allColors)
      .filter((c) => !isTransparentHex(c))
      .filter((c) => ![bg_primary, bg_secondary, text_primary, text_muted, border_subtle].includes(c));

    const accent =
      sortedAll
        .slice(0, 30)
        .sort((a, b) => saturation(b) - saturation(a))[0] ||
      sortedAll[0] ||
      text_primary;

    return {
      palette: {
        accent,
        bg_primary,
        bg_secondary,
        border_subtle,
        text_muted,
        text_primary,
      },
      _unique_color_count: allColors.size,
    };
  }

  function computeTypography(visibleEls) {
    const familyFreq = new Map();
    const sizeFreq = new Map();
    const weights = new Set();

    for (const el of visibleEls) {
      const cs = getComputedStyle(el);
      const fam = reduceFontFamily(cs.fontFamily);
      familyFreq.set(fam, (familyFreq.get(fam) || 0) + 1);
      const sz = cs.fontSize;
      sizeFreq.set(sz, (sizeFreq.get(sz) || 0) + 1);
      if (cs.fontWeight) weights.add(String(cs.fontWeight));
    }

    const font_family = Array.from(familyFreq.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'sans-serif';

    const bodySize =
      Array.from(sizeFreq.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || getComputedStyle(document.body).fontSize;

    // Prefer actual tag-based sizes when present.
    const h1El = document.querySelector('h1');
    const h1Size = h1El && isVisibleElement(h1El) ? getComputedStyle(h1El).fontSize : null;

    // hero: element with class hero/banner or the largest heading size
    const heroEl = document.querySelector('[class*="hero"], [class*="banner"]');
    const heroSize = heroEl && isVisibleElement(heroEl) ? getComputedStyle(heroEl).fontSize : null;

    const uniqueSizesAsc = Array.from(sizeFreq.keys()).sort((a, b) => parseFloat(a) - parseFloat(b));
    const smallest = uniqueSizesAsc[0] || bodySize;

    const small = uniqueSizesAsc.find((s) => parseFloat(s) < parseFloat(bodySize)) || bodySize;
    const caption = uniqueSizesAsc.find((s) => parseFloat(s) <= parseFloat(bodySize) - 3) || smallest;

    const largest = uniqueSizesAsc[uniqueSizesAsc.length - 1] || bodySize;

    const scale = {
      body: normalizeSizeValue(bodySize),
      caption: normalizeSizeValue(caption),
      h1: normalizeSizeValue(h1Size || largest),
      hero: normalizeSizeValue(heroSize || largest),
      small: normalizeSizeValue(small),
    };

    return {
      typography: {
        font_family,
        scale,
        weights: Array.from(weights).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)),
      },
    };
  }

  function computeSpacing(visibleEls) {
    const vals = new Set();
    const counts = [];

    for (const el of visibleEls) {
      const cs = getComputedStyle(el);
      const v = extractSpacingPxIntegers(cs);
      for (const p of v) vals.add(p);
    }

    // For design tokens, treat negative margins and tiny 1–2px tweaks as page-specific noise.
    // Keep only 0px and values >= 4px.
    const scale = Array.from(vals)
      .map((s) => ({ s, n: parseInt(s, 10) }))
      .filter((x) => Number.isFinite(x.n))
      .filter((x) => x.n === 0 || x.n >= 4)
      .sort((a, b) => a.n - b.n)
      .map((x) => `${x.n}px`);

    for (const s of scale) {
      const n = Math.abs(parseInt(s, 10));
      // Ignore tiny values (1px/2px) and negatives for base-unit inference.
      if (n >= 4) counts.push(n);
    }

    const multiplesOf = (base) => counts.filter((n) => n % base === 0).length;
    const m4 = multiplesOf(4);
    const m8 = multiplesOf(8);
    let base_unit = null;
    if (counts.length) {
      const ratio4 = m4 / counts.length;
      const ratio8 = m8 / counts.length;
      if (ratio8 >= 0.7) base_unit = '8px';
      else if (ratio4 >= 0.7) base_unit = '4px';
    }

    return {
      spacing: {
        base_unit,
        scale,
      },
    };
  }

  function computeRadius(visibleEls) {
    const rset = new Set();
    for (const el of visibleEls) {
      const cs = getComputedStyle(el);
      if (cs.borderRadius) rset.add(cs.borderRadius);
    }

    const parsed = Array.from(rset)
      .map((v) => {
        // take first token only
        const first = String(v).split(' ')[0];
        const m = first.match(/^(-?\d+(?:\.\d+)?)px$/);
        if (!m) return { raw: first, px: null };
        return { raw: `${parseFloat(m[1])}px`, px: parseFloat(m[1]) };
      })
      .filter((x) => x.raw);

    // Build semantic mapping from sorted unique px
    const pxVals = Array.from(new Set(parsed.filter((x) => x.px != null).map((x) => x.px))).sort((a, b) => a - b);

    const pickClosest = (target) => {
      if (!pxVals.length) return null;
      let best = pxVals[0];
      let bestD = Math.abs(best - target);
      for (const p of pxVals) {
        const d = Math.abs(p - target);
        if (d < bestD) {
          best = p;
          bestD = d;
        }
      }
      return `${best}px`;
    };

    const max = pxVals[pxVals.length - 1] ?? 0;
    const full = max >= 999 ? `${max}px` : '9999px';

    const radius = {
      full,
      lg: pickClosest(12) || pickClosest(16) || '12px',
      md: pickClosest(8) || '8px',
      none: '0px',
      sm: pickClosest(4) || '4px',
      xl: pickClosest(16) || pickClosest(20) || '16px',
    };

    // Remove duplicate labels (keep first occurrence)
    const seen = new Set();
    for (const k of Object.keys(radius)) {
      if (seen.has(radius[k])) delete radius[k];
      else seen.add(radius[k]);
    }

    // Ensure none exists
    radius.none = '0px';

    return { radius };
  }

  function computeShadows(visibleEls) {
    const freq = new Map();

    const parseShadowSegment = (seg) => {
      // Supports segments like:
      // "#e4e4e766 0px -1px 0px 0px inset" or "0px 1px 3px 0px #0000001a"
      const s = seg.trim();
      if (!s) return null;
      if (s === 'none') return null;

      const inset = /\binset\b/i.test(s);
      const px = s.match(/-?\d+(?:\.\d+)?px/g) || [];
      const nums = px.map((p) => parseFloat(p));
      // box-shadow numeric order: x y blur spread
      const x = nums[0] ?? 0;
      const y = nums[1] ?? 0;
      const blur = nums[2] ?? 0;
      const spread = nums[3] ?? 0;
      return { inset, x, y, blur, spread };
    };

    const isRealShadow = (shadow) => {
      if (!shadow) return false;
      const norm = normalizeShadowValue(shadow);

      // Split on commas (safe because we normalize colors away from rgb() commas).
      const segments = norm.split(/,\s*/g).map(parseShadowSegment).filter(Boolean);
      if (!segments.length) return false;

      // "Real" elevation shadow typically has blur > 0 OR y-offset != 0.
      // Exclude outline-like shadows such as 0 0 0 1px <color>.
      return segments.some((sg) => Math.abs(sg.y) > 0 || sg.blur > 0);
    };

    const uselessShadow = (s) => {
      const v = String(s);
      if (!v || v === 'none') return true;

      // ignore purely transparent zero shadows (common CSS reset)
      if (/^rgba?\([^\)]*0\s*\)\s*0px\s+0px\s+0px\s+0px/.test(v)) return true;

      const norm = normalizeShadowValue(v);
      if (/^#00000000\s+0px\s+0px\s+0px\s+0px(,\s*#00000000\s+0px\s+0px\s+0px\s+0px)+$/.test(norm)) return true;

      // Exclude outline-like shadows that don't communicate elevation.
      if (!isRealShadow(norm)) return true;

      return false;
    };

    for (const el of visibleEls) {
      const cs = getComputedStyle(el);
      const sh = cs.boxShadow;
      if (uselessShadow(sh)) continue;
      const norm = shortenShadow(sh);
      if (!norm) continue;
      freq.set(norm, (freq.get(norm) || 0) + 1);
    }

    const top = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([s]) => s);

    const shadows = {};
    if (top[0]) shadows.primary = top[0];
    if (top[1]) shadows.secondary = top[1];

    return Object.keys(shadows).length ? { shadows } : null;
  }

  function computeLayoutPatterns(visibleEls, palette) {
    let has_sticky_header = false;
    let uses_flex = false;
    let uses_grid = false;
    let centered_container = false;
    let has_card_layout = false;

    let cardCount = 0;

    for (const el of visibleEls) {
      const cs = getComputedStyle(el);

      if (!has_sticky_header && cs.position === 'sticky' && cs.top === '0px') {
        has_sticky_header = true;
      }

      if (!uses_flex && (cs.display === 'flex' || cs.display === 'inline-flex')) uses_flex = true;
      if (!uses_grid && cs.display.includes('grid') && cs.gridTemplateColumns && cs.gridTemplateColumns !== 'none') {
        uses_grid = true;
      }

      if (!centered_container) {
        const mw = cs.maxWidth;
        const ml = cs.marginLeft;
        const mr = cs.marginRight;
        if (mw && mw !== 'none' && ml === 'auto' && mr === 'auto') centered_container = true;
      }

      if (!has_card_layout) {
        const br = cs.borderRadius;
        const hasRadius = br && br !== '0px';
        const hasPad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.paddingTop) +
          parseFloat(cs.paddingBottom) > 0;
        const hasBorder = cs.borderTopWidth !== '0px' && cs.borderTopStyle !== 'none';
        const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';
        if ((hasBorder || hasShadow) && hasRadius && hasPad) {
          cardCount++;
          if (cardCount >= 3) has_card_layout = true;
        }
      }
    }

    // Sidebar heuristic: aside present or fixed-width sibling layout
    const hasAside = !!document.querySelector('aside');
    const hasSidebarClass = Array.from(document.querySelectorAll('body *')).some((e) => safeLower(e.className).includes('sidebar'));
    const has_sidebar = hasAside || hasSidebarClass;

    const dark_mode = luminanceFromHex(palette.bg_primary) < 128;

    return {
      layout_patterns: {
        centered_container,
        dark_mode,
        has_card_layout,
        has_sidebar,
        has_sticky_header,
        uses_flex,
        uses_grid,
      },
    };
  }

  // ----------------------------
  // Component tree
  // ----------------------------

  function buildComponentsTree(root, { maxDepth, maxNodes }) {
    let nodes = 0;

    function walk(el, depth, parentEl) {
      if (nodes >= maxNodes) return null;
      if (depth > maxDepth) return null;
      if (shouldSkip(el)) return null;

      const cs = getComputedStyle(el);
      const role = roleForElement(el, cs);

      // If svg: treat as icon and do not traverse internals
      const isSvg = el.tagName === 'SVG';

      const node = {
        role,
        path: getCssPath(el),
        classes: filterUtilityClasses(el.className),
      };

      const diff = styleDiffForNode(el, parentEl, role);
      if (diff) node.style_diff = diff;

      const text = role === 'container' || role === 'icon' ? null : trimText(el.innerText, 50);
      if (text) node.text = text;
      else if (role === 'text_block' || role.startsWith('heading_') || role === 'action') node.text = trimText(el.innerText, 50);
      else node.text = null;

      nodes++;

      if (!isSvg) {
        const children = [];
        for (const child of Array.from(el.children || [])) {
          const cn = walk(child, depth + 1, el);
          if (cn) children.push(cn);
          if (nodes >= maxNodes) break;
        }
        if (children.length) node.children = children;
      }

      return node;
    }

    const tree = walk(root, 0, null);
    return tree;
  }

  // ----------------------------
  // Post-processing
  // ----------------------------

  function inheritanceCollapse(node) {
    if (!node || !node.children?.length) return;

    // For each property in style_diff, remove if equals parent and equals >=80% siblings.
    const children = node.children;

    // Build sibling value histograms
    const hist = new Map();
    for (const ch of children) {
      const sd = ch.style_diff;
      if (!sd) continue;
      for (const [k, v] of Object.entries(sd)) {
        const key = `${k}::${v}`;
        hist.set(key, (hist.get(key) || 0) + 1);
      }
    }

    for (const ch of children) {
      if (!ch.style_diff || !node.style_diff) continue;
      for (const [k, v] of Object.entries(ch.style_diff)) {
        const parentV = node.style_diff?.[k];
        if (parentV == null) continue;
        if (v !== parentV) continue;

        const cnt = hist.get(`${k}::${v}`) || 0;
        if (cnt / children.length >= 0.8) {
          delete ch.style_diff[k];
        }
      }
      if (ch.style_diff && Object.keys(ch.style_diff).length === 0) delete ch.style_diff;
    }

    for (const ch of children) inheritanceCollapse(ch);
  }

  function computeMood({ visibleEls, palette, uniqueColorCount, componentsTree }) {
    const mood = [];

    // sharp: >60% elements have border-radius 0
    let sharpCount = 0;
    for (const el of visibleEls) {
      const br = getComputedStyle(el).borderRadius;
      const first = String(br).split(' ')[0];
      if (first === '0px' || first === '0') sharpCount++;
    }
    if (visibleEls.length && sharpCount / visibleEls.length > 0.6) mood.push('sharp');

    // airy: whitespace-to-content ratio (>0.6)
    // Approximate by summing element rect areas (clamped), without overlap accounting.
    const vpArea = Math.max(1, window.innerWidth * window.innerHeight);
    let sumArea = 0;
    for (const el of visibleEls.slice(0, 500)) {
      const r = el.getBoundingClientRect();
      const w = clamp(r.width, 0, window.innerWidth);
      const h = clamp(r.height, 0, window.innerHeight);
      sumArea += w * h;
    }
    const contentRatio = clamp(sumArea / vpArea, 0, 1);
    const whitespaceRatio = 1 - contentRatio;
    if (whitespaceRatio > 0.6) mood.push('airy');

    // dense: avg children-per-container > 5 (from captured tree)
    let containerNodes = 0;
    let containerChildren = 0;
    (function walk(n) {
      if (!n) return;
      if (n.role === 'container' && n.children?.length) {
        containerNodes++;
        containerChildren += n.children.length;
      }
      for (const ch of n.children || []) walk(ch);
    })(componentsTree);
    const avgChildren = containerNodes ? containerChildren / containerNodes : 0;
    if (avgChildren > 5) mood.push('dense');

    // high contrast
    const diff = Math.abs(luminanceFromHex(palette.bg_primary) - luminanceFromHex(palette.text_primary));
    if (diff > 10) mood.push('high_contrast');

    // minimal
    if (uniqueColorCount < 5) mood.push('minimal');

    // brutalist
    if (mood.includes('sharp') && mood.includes('high_contrast') && mood.includes('dense')) mood.push('brutalist');

    // warm/cool accent
    const rgb = hexToRgb(palette.accent);
    if (rgb) {
      const hue = rgbToHue(rgb);
      if ((hue >= 0 && hue <= 60) || (hue >= 300 && hue <= 360)) mood.push('warm');
      else if (hue >= 180 && hue <= 240) mood.push('cool');
    }

    return mood;
  }

  function dropDeepestNodes(tree, maxNodes) {
    // Rebuild with stricter node limit.
    return buildComponentsTree(document.body, { maxDepth: 4, maxNodes });
  }

  function shortenTextFields(tree, maxLen) {
    (function walk(n) {
      if (!n) return;
      if (typeof n.text === 'string') n.text = trimText(n.text, maxLen);
      for (const ch of n.children || []) walk(ch);
    })(tree);
  }

  function removeShadowTokens(tokens) {
    if (tokens?.shadows) delete tokens.shadows;
    // Also remove box_shadow in style_diff to save space
    (function walk(n) {
      if (!n) return;
      if (n.style_diff && n.style_diff.box_shadow) delete n.style_diff.box_shadow;
      if (n.style_diff && Object.keys(n.style_diff).length === 0) delete n.style_diff;
      for (const ch of n.children || []) walk(ch);
    })(tokens.__componentsTree);
  }

  // ----------------------------
  // Main
  // ----------------------------

  try {
    if (isUnsupportedUrl(location.href) || isPdfLike()) {
      const errObj = { error: 'Cannot snapshot this page type' };
      return serialize(format, errObj);
    }

    if (!document.body) {
      const errObj = { error: 'No visible content to fingerprint' };
      return serialize(format, errObj);
    }

    const visibleEls = collectVisibleElements();
    if (!visibleEls.length) {
      const errObj = { error: 'No visible content to fingerprint' };
      return serialize(format, errObj);
    }

    // Tokens
    const paletteRes = computePalette(visibleEls);
    const palette = paletteRes.palette;
    const uniqueColorCount = paletteRes._unique_color_count;

    const typographyRes = computeTypography(visibleEls);
    const spacingRes = computeSpacing(visibleEls);
    const radiusRes = computeRadius(visibleEls);
    const shadowsRes = computeShadows(visibleEls);
    const layoutRes = computeLayoutPatterns(visibleEls, palette);

    // design_tokens keys alphabetically within each sub-block
    const design_tokens = {
      layout_patterns: layoutRes.layout_patterns,
      palette: palette,
      radius: radiusRes.radius,
      spacing: spacingRes.spacing,
      typography: typographyRes.typography,
    };
    if (shadowsRes?.shadows && Object.keys(shadowsRes.shadows).length) {
      design_tokens.shadows = shadowsRes.shadows;
    }

    // Components
    let componentsTree = buildComponentsTree(document.body, { maxDepth: 4, maxNodes: 40 });
    if (!componentsTree) {
      const errObj = { error: 'No visible content to fingerprint' };
      return serialize(format, errObj);
    }

    inheritanceCollapse(componentsTree);

    // meta
    const meta = {
      captured_at: nowIso(),
      title: document.title || '',
      url: location.href,
      viewport: { height: window.innerHeight, width: window.innerWidth },
    };

    // Mood
    meta.mood = computeMood({ visibleEls, palette, uniqueColorCount, componentsTree });

    let payload = {
      meta,
      design_tokens,
      components: componentsTree,
    };

    // Truncation loop
    let text = serialize(format, payload);

    if (text.length > MAX_CHARS) {
      // a) prune nodes
      for (const lim of [30, 20, 15, 10]) {
        componentsTree = dropDeepestNodes(componentsTree, lim);
        inheritanceCollapse(componentsTree);
        payload.components = componentsTree;
        text = serialize(format, payload);
        if (text.length <= MAX_CHARS) break;
      }
    }

    if (text.length > MAX_CHARS) {
      // b) shorten text fields
      shortenTextFields(payload.components, 20);
      text = serialize(format, payload);
    }

    if (text.length > MAX_CHARS) {
      // c) drop shadows
      delete payload.design_tokens.shadows;
      // drop component box shadows too
      (function walk(n) {
        if (!n) return;
        if (n.style_diff && n.style_diff.box_shadow) delete n.style_diff.box_shadow;
        if (n.style_diff && Object.keys(n.style_diff).length === 0) delete n.style_diff;
        for (const ch of n.children || []) walk(ch);
      })(payload.components);
      text = serialize(format, payload);
    }

    // Hard final cut (should be rare)
    if (text.length > MAX_CHARS) {
      text = text.slice(0, MAX_CHARS - 1) + '…';
    }

    return text;
  } catch (e) {
    const errObj = { error: e?.message || String(e) };
    return serialize(format, errObj);
  }
}
