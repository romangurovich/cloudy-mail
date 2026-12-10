// Draws the site's clouds the way stamp engravers do: parallel lines that swell where the light falls.
// One SVG, one colour, used as a CSS mask so each theme picks its own ink.

/** Puffs per cloud, in cloud units: [x, height above the flat base, radius, how far forward]. */
const CUMULUS = [
  [36, 34, 40, 0], [92, 74, 54, 0], [160, 128, 62, 0], [246, 166, 74, 0], [336, 146, 64, 0], [404, 96, 58, 0], [470, 62, 46, 0], [526, 28, 34, 0],
  [126, 60, 58, 34], [204, 92, 62, 40], [296, 92, 66, 44], [374, 52, 54, 38],
  [62, 14, 34, 60], [160, 22, 46, 70], [250, 30, 54, 78], [340, 18, 46, 72], [436, 20, 42, 62], [496, 8, 28, 50],
];
const SMALL = [[0, 12, 24, 0], [36, 36, 34, 0], [86, 58, 40, 0], [138, 40, 34, 0], [178, 14, 26, 0], [60, 12, 30, 26], [112, 16, 34, 30], [150, 6, 22, 24]];
const STRATUS = [[0, 2, 14, 0], [34, 10, 20, 0], [78, 18, 24, 0], [124, 24, 26, 0], [172, 16, 24, 0], [214, 10, 20, 0], [252, 2, 16, 0], [100, 2, 20, 12], [150, 2, 22, 14]];

/** How brightly a point is lit (0 = open sky, 1 = full sun), and how far its line bulges. */
function light(clouds, x, y) {
  let best = null;
  for (const c of clouds) {
    if (y > c.base || y < c.base - 320 * c.scale) continue;
    for (const [px, py, pr, pf] of c.puffs) {
      const r = pr * c.scale;
      const dx = (x - (c.x + px * c.scale)) / r;
      const dy = (y - (c.base - py * c.scale)) / r;
      const d = dx * dx + dy * dy;
      if (d >= 1) continue;
      const z = Math.sqrt(1 - d);
      const depth = z * r + pf * c.scale + (c.front || 0);
      if (!best || depth > best.depth) best = { depth, dx, dy, z, c, r };
    }
  }
  if (!best) return [0, 0];
  // Sun from the upper left; the flat base of the cloud stays in shade.
  const sun = Math.max(0, -0.52 * best.dx - 0.74 * best.dy + 0.34 * best.z);
  const shade = Math.min(1, (best.c.base - y) / (120 * best.c.scale));
  return [0.13 + 0.87 * Math.min(1, sun * 1.12) * (0.5 + 0.5 * shade), best.z * best.r * 0.07];
}

export function sky({ width, height, gap = 7, step = 5, clouds, hair = 0.5 }) {
  const n = (v) => String(Math.round(v * 10) / 10);
  const paths = [];
  for (let y = gap / 2; y < height; y += gap) {
    const top = [];
    const bottom = [];
    for (let x = 0; x <= width; x += step) {
      const [l, bulge] = light(clouds, x, y);
      const half = (hair + l * (gap * 0.92 - hair)) / 2;
      top.push([x, y - bulge - half]);
      bottom.push([x, y - bulge + half]);
    }
    const slim = (pts) => pts.filter((p, i) => !i || i === pts.length - 1 || Math.abs(pts[i - 1][1] + pts[i + 1][1] - 2 * p[1]) > 0.05 || Math.abs(p[1] - pts[i - 1][1]) > 0.05 || Math.abs(p[1] - pts[i + 1][1]) > 0.05);
    const pts = [...slim(top), ...slim(bottom).reverse()];
    paths.push(`M${pts.map(([x, py]) => `${n(x)} ${n(py)}`).join('L')}Z`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMaxYMax slice"><path d="${paths.join('')}"/></svg>\n`;
}

/** The wide sky behind the landing page's headline. Clouds keep to the right, clear of the text. */
export const heroSky = () =>
  sky({
    width: 1680,
    height: 760,
    clouds: [
      { x: 1030, base: 440, scale: 1.16, puffs: CUMULUS },
      { x: 1372, base: 566, scale: 0.9, puffs: CUMULUS, front: 400 },
      { x: 1010, base: 600, scale: 0.95, puffs: STRATUS },
      { x: -60, base: 690, scale: 0.8, puffs: CUMULUS },
    ],
  });

/** A single cloud, for the stamps. */
export const stampSky = () =>
  sky({ width: 320, height: 260, gap: 7, step: 4, hair: 0.8, clouds: [{ x: 50, base: 196, scale: 1.24, puffs: SMALL }] });
