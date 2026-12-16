// صورة واحدة فيها كل قوالب الفئة مرقّمة
const sharp = require('sharp');
const { listTemplates, resolve } = require('./registry');

const W = 400;
const H = 225;
const COLS = 4;
const GAP = 10;
const cache = new Map();

async function build(category) {
  const items = listTemplates(category);
  if (!items.length) return null;
  const cols = Math.min(COLS, items.length);
  const rows = Math.ceil(items.length / cols);
  const layers = [];
  for (const [i, template] of items.entries()) {
    const left = GAP + (i % cols) * (W + GAP);
    const top = GAP + Math.floor(i / cols) * (H + GAP);
    layers.push({ input: await sharp(resolve(template.image)).resize(W, H).toBuffer(), left, top });
    const label = await sharp({
      text: {
        text: `<span foreground="#ffffff">${i + 1}</span>`,
        font: 'DejaVu Sans Bold 26', fontfile: resolve('fonts/DejaVuSans-Bold.ttf'), dpi: 72, rgba: true,
      },
    }).png().toBuffer({ resolveWithObject: true });
    const badge = Buffer.from('<svg width="48" height="40"><rect width="48" height="40" rx="10" fill="#000" fill-opacity=".75"/></svg>');
    layers.push({ input: badge, left: left + 8, top: top + 8 });
    layers.push({ input: label.data, left: left + 8 + Math.round((48 - label.info.width) / 2), top: top + 8 + Math.round((40 - label.info.height) / 2) });
  }
  return sharp({
    create: { width: GAP + cols * (W + GAP), height: GAP + rows * (H + GAP), channels: 3, background: '#1e1f22' },
  }).composite(layers).jpeg({ quality: 85 }).toBuffer();
}

function categoryOverview(category) {
  if (!cache.has(category)) {
    cache.set(category, build(category).catch((error) => { cache.delete(category); throw error; }));
  }
  return cache.get(category);
}

module.exports = { categoryOverview };
