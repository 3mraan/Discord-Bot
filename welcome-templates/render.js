// محرك رسم واحد يعتمد بالكامل على إعدادات القالب المحدد
const sharp = require('sharp');
const { resolve } = require('./registry');

const OUTPUT_WIDTH = 1600;
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const ARABIC = /\p{Script=Arabic}/u;
const FALLBACK_NAME = 'New Member';

const escapeMarkup = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const segmenter = new Intl.Segmenter();
const graphemes = (s) => Array.from(segmenter.segment(s), (x) => x.segment);

// يشيل الإيموجي ومحارف التحكم (بتظهر مربعات) ويحوّل الحروف المزخرفة لعادية
function cleanName(name) {
  const text = String(name ?? '').normalize('NFKC')
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u{FE0F}\u{20E3}\u{E0000}-\u{E007F}]/gu, '')
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF]/gu, ' ')
    .replace(/\s+/g, ' ').trim();
  const chars = graphemes(text);
  const short = chars.length > 32 ? `${chars.slice(0, 31).join('').trim()}…` : text;
  return short.replace(/^\u200D+|\u200D+$/g, '').trim() || FALLBACK_NAME;
}

async function textImage(text, font, size, color) {
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${color}">${escapeMarkup(text)}</span>`,
      font: `${font.family} ${font.weight} ${size}`,
      fontfile: resolve(font.file),
      dpi: 72,
      rgba: true,
    },
  }).png().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

// يصغّر الخط تدريجياً لحد ما الاسم يدخل المساحة، وبعد الحد الأدنى يقص الاسم بـ …
async function fitText(name, font, box, pad) {
  const maxW = box.width - pad * 2;
  const maxH = box.height - pad * 2;
  const fits = (img) => img.width <= maxW && img.height <= maxH;
  let size = font.size;
  let text = name;
  let image = await textImage(text, font.face, size, font.color);
  while (!fits(image) && size > font.minSize) {
    const ratio = Math.min(maxW / image.width, maxH / image.height);
    size = Math.max(font.minSize, Math.min(size - 1, Math.floor(size * ratio)));
    image = await textImage(text, font.face, size, font.color);
  }
  const chars = graphemes(name);
  while (!fits(image) && chars.length > 1) {
    chars.pop();
    text = `${chars.join('').trim()}…`;
    image = await textImage(text, font.face, size, font.color);
  }
  if (!fits(image)) {
    const data = await sharp(image.data).resize(maxW, maxH, { fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
    image = { data: data.data, width: data.info.width, height: data.info.height };
  }
  return { ...image, text, size };
}

const canvas = (width, height) => sharp({ create: { width, height, channels: 4, background: CLEAR } });

// طبقة الاسم: ظل/توهج ثم حد خارجي ثم النص
async function nameLayer(name, template) {
  const { font, effects, username: box } = template;
  const face = ARABIC.test(name) ? font.arabic : font.latin;
  const stroke = effects.stroke?.width || 0;
  const shadow = effects.shadow;
  const margin = stroke + (shadow ? Math.ceil(shadow.blur * 2 + Math.max(Math.abs(shadow.dx), Math.abs(shadow.dy))) : 0) + 2;
  const main = await fitText(name, { ...font, face }, box, stroke + 2);
  const width = main.width + margin * 2;
  const height = main.height + margin * 2;
  const paint = async (color, spread, dx = 0, dy = 0) => {
    const glyphs = await textImage(main.text, face, main.size, color);
    const img = await sharp(glyphs.data).resize(main.width, main.height, { fit: 'fill' }).png().toBuffer();
    const offsets = [[0, 0]];
    for (let i = 0; spread && i < 24; i += 1) {
      const angle = (i / 24) * Math.PI * 2;
      offsets.push([Math.round(Math.cos(angle) * spread), Math.round(Math.sin(angle) * spread)]);
    }
    return canvas(width, height)
      .composite(offsets.map(([ox, oy]) => ({ input: img, left: margin + dx + ox, top: margin + dy + oy })))
      .png().toBuffer();
  };

  const layers = [];
  if (shadow) {
    let glow = await paint(shadow.color, stroke, shadow.dx, shadow.dy);
    if (shadow.blur >= 0.3) glow = await sharp(glow).blur(shadow.blur).png().toBuffer();
    layers.push({ input: glow }, { input: glow });
  }
  if (stroke) layers.push({ input: await paint(effects.stroke.color, stroke) });
  layers.push({ input: main.data, left: margin, top: margin });
  let data = await canvas(width, height).composite(layers).png().toBuffer();
  if (box.rotate) data = await sharp(data).rotate(box.rotate, { background: CLEAR }).png().toBuffer();
  const meta = await sharp(data).metadata();

  const inner = { width: main.width, height: main.height };
  const centerX = box.align === 'left' ? box.x + stroke + 2 + inner.width / 2
    : box.align === 'right' ? box.x + box.width - stroke - 2 - inner.width / 2
      : box.x + box.width / 2;
  return {
    input: data,
    left: Math.round(centerX - meta.width / 2),
    top: Math.round(box.y + box.height / 2 - meta.height / 2),
    fitted: { text: main.text, size: main.size, width: main.width, height: main.height, family: face.family },
  };
}

async function avatarLayer(avatar, spec) {
  const { width, height, centerX, centerY } = spec;
  const shape = spec.shape === 'polygon'
    ? `<polygon points="${spec.points.map(([x, y]) => `${x * width},${y * height}`).join(' ')}" fill="#fff"/>`
    : `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}" fill="#fff"/>`;
  const mask = Buffer.from(`<svg width="${width}" height="${height}">${shape}</svg>`);
  const square = await sharp(avatar).resize(width, height, { fit: 'cover' })
    .flatten({ background: spec.background }).png().toBuffer();
  const input = await sharp(square).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  return { input, left: Math.round(centerX - width / 2), top: Math.round(centerY - height / 2) };
}

// يضع طبقة داخل حدود الصورة حتى لو الظل خرج عنها
async function clip(layer, width, height) {
  const meta = await sharp(layer.input).metadata();
  const x = Math.max(0, -layer.left);
  const y = Math.max(0, -layer.top);
  const w = Math.min(meta.width - x, width - Math.max(0, layer.left));
  const h = Math.min(meta.height - y, height - Math.max(0, layer.top));
  const input = await sharp(layer.input).extract({ left: x, top: y, width: w, height: h }).png().toBuffer();
  return { input, left: Math.max(0, layer.left), top: Math.max(0, layer.top) };
}

async function renderCard(template, { avatar, name }) {
  const text = await nameLayer(cleanName(name), template);
  const full = await sharp(resolve(template.image))
    .composite([await avatarLayer(avatar, template.avatar), await clip(text, template.width, template.height)])
    .png().toBuffer();
  return sharp(full).resize({ width: Math.min(OUTPUT_WIDTH, template.width) }).jpeg({ quality: 92 }).toBuffer();
}

module.exports = { renderCard, nameLayer, avatarLayer, cleanName };
