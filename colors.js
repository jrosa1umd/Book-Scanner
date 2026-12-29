// ---------- Colors ----------
// The app takes on the colors of the book's cover. Every theme keeps its text easy to read, whatever the cover looks like.
export const HOME_THEME = { ground: '#edeaf3', ink: '#20122b', ribbon: '#e3f04b' };
export const PLAIN_THEME = { ground: '#2c2338', ink: '#f6f3fb', ribbon: '#e3f04b' }; // black-and-white covers, or ones that can't be read
const toHex = rgb => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
const fromHex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l), f = n => { const k = (n + h / 30) % 12; return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
  return toHex([f(0), f(8), f(4)]);
}
function toHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, l = (hi + lo) / 2;
  const h = !d ? 0 : hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
}
export function contrast(a, b) {
  const lum = x => { const [r, g, c] = fromHex(x).map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * c; };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + .05) / (y + .05);
}
// pixels: red, green, blue, alpha for each point, as a canvas gives them.
export function themeFrom(pixels) {
  const bins = Array.from({ length: 24 }, () => ({ w: 0, s: 0, l: 0 })), count = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const [h, s, l] = toHsl(pixels[i], pixels[i + 1], pixels[i + 2]), w = s * (1 - Math.abs(2 * l - 1)), b = bins[Math.floor(h / 15) % 24];
    b.w += w; b.s += s * w; b.l += l * w;
  }
  const order = bins.map((b, i) => ({ ...b, hue: i * 15 + 7.5 })).sort((a, b) => b.w - a.w), top = order[0];
  if (!count || top.w / count < .02) return PLAIN_THEME;
  const apart = h => Math.min(Math.abs(h - top.hue), 360 - Math.abs(h - top.hue));
  const second = order.find(b => b.w > top.w * .12 && apart(b.hue) >= 50)?.hue;
  const sat = top.s / top.w, dark = top.l / top.w < .56;
  const ink = dark ? '#f6f3fb' : hsl(top.hue, .6, .12);
  let l = dark ? .3 : .84, ground = hsl(top.hue, Math.min(.7, Math.max(.35, sat)), l);
  while (contrast(ground, ink) < 8 && l > .05 && l < .97) ground = hsl(top.hue, Math.min(.7, Math.max(.35, sat)), l += dark ? -.01 : .01);
  if (second == null) return { ground, ink, ribbon: apart(68) < 50 ? '#f7a8cb' : HOME_THEME.ribbon }; // a one-color cover
  let r = .62, ribbon = hsl(second, .8, r);
  while (contrast(ribbon, HOME_THEME.ink) < 7 && r < .95) ribbon = hsl(second, .8, r += .01);
  return { ground, ink, ribbon };
}
export const themeFromHex = hex => /^#[\da-f]{6}$/i.test(hex || '') ? themeFrom([...fromHex(hex), 255]) : PLAIN_THEME;
