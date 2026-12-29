const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createBaseSvg(size: number, viewBox = '0 0 24 24', fill = 'none'): SVGSVGElement {
  return svgEl('svg', {
    width: String(size),
    height: String(size),
    viewBox,
    fill,
    stroke: fill === 'none' ? 'currentColor' : 'none',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  });
}

export function createGripIcon(): SVGSVGElement {
  const svg = svgEl('svg', {
    width: '10',
    height: '14',
    viewBox: '0 0 10 14',
    fill: 'currentColor',
    'aria-hidden': 'true',
  });
  const coords: Array<[number, number]> = [
    [3, 3],
    [7, 3],
    [3, 7],
    [7, 7],
    [3, 11],
    [7, 11],
  ];
  for (const [cx, cy] of coords) {
    svg.appendChild(svgEl('circle', { cx: String(cx), cy: String(cy), r: '1.1' }));
  }
  return svg;
}

export function createMicIcon(size = 14): SVGSVGElement {
  const svg = createBaseSvg(size);
  svg.append(
    svgEl('rect', { x: '9', y: '2', width: '6', height: '11', rx: '3' }),
    svgEl('path', { d: 'M5 10a7 7 0 0 0 14 0' }),
    svgEl('line', { x1: '12', y1: '17', x2: '12', y2: '21' }),
    svgEl('line', { x1: '9', y1: '21', x2: '15', y2: '21' })
  );
  return svg;
}

export function createSpeakerIcon(size = 14): SVGSVGElement {
  const svg = createBaseSvg(size);
  svg.append(
    svgEl('polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' }),
    svgEl('path', { d: 'M15.54 8.46a5 5 0 0 1 0 7.07' }),
    svgEl('path', { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' })
  );
  return svg;
}

export function createStopIcon(size = 12): SVGSVGElement {
  const svg = createBaseSvg(size, '0 0 16 16', 'currentColor');
  svg.appendChild(svgEl('rect', { x: '3', y: '3', width: '10', height: '10', rx: '2' }));
  return svg;
}

export function createGearIcon(size = 14): SVGSVGElement {
  const svg = createBaseSvg(size);
  svg.append(
    svgEl('circle', { cx: '12', cy: '12', r: '3' }),
    svgEl('path', {
      d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
    })
  );
  return svg;
}

export function createCloseIcon(size = 14): SVGSVGElement {
  const svg = createBaseSvg(size);
  svg.append(
    svgEl('line', { x1: '18', y1: '6', x2: '6', y2: '18' }),
    svgEl('line', { x1: '6', y1: '6', x2: '18', y2: '18' })
  );
  return svg;
}
