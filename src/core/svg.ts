import { BURN_STRIDE, type Toolpath } from "./gcode.ts";

/** Draws the laser-on moves, darker for higher power. Units are mm. */
export function toolpathSvg({ burns, bounds, maxPower }: Toolpath): string {
  if (!bounds) return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>\n';
  const margin = 2;
  const n = (v: number) => String(Math.round(v * 1000) / 1000);
  const w = bounds.maxX - bounds.minX + 2 * margin;
  const h = bounds.maxY - bounds.minY + 2 * margin;

  const paths = new Map<number, string[]>();
  for (let i = 0; i < burns.length; i += BURN_STRIDE) {
    const [x1, y1, x2, y2, power] = burns.slice(i, i + BURN_STRIDE) as [number, number, number, number, number];
    const shade = Math.max(1, Math.ceil((power / maxPower) * 10)) / 10;
    let path = paths.get(shade);
    if (!path) paths.set(shade, (path = []));
    path.push(`M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}`);
  }
  const body = [...paths].map(([shade, d]) => `<path stroke-opacity="${shade}" d="${d.join("")}"/>`).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}mm" height="${n(h)}mm" ` +
    `viewBox="${n(bounds.minX - margin)} ${n(bounds.minY - margin)} ${n(w)} ${n(h)}">\n` +
    `<g fill="none" stroke="#124" stroke-width="0.1">\n${body}\n</g>\n</svg>\n`;
}
