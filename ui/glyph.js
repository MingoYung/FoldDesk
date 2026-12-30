// Both offline views embed the same local symbols. Only code-defined IDs are used.
const ns = 'http://www.w3.org/2000/svg';
export function glyph(name, cls = '', size = 18) {
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', ('fd-icon ' + cls).trim());
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#fd-i-' + name);
  svg.append(use);
  return svg;
}
