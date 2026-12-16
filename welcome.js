const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');

// إحداثيات التصميم (على المقاس الأصلي 2576x1449)
const CONFIG = {
  avatar: { x: 1288, y: 535, radius: 301 },
  name: { x: 1288, y: 1215, maxWidth: 900, maxHeight: 190, color: '#ffffff', shadow: '#8a2f55' },
  outputWidth: 1600,
  fontFile: process.env.FONT_FILE || path.join(__dirname, 'fonts', 'GreatVibes-Regular.ttf'),
  fontName: process.env.FONT_NAME || 'Great Vibes',
};

const asset = (file) => path.join(__dirname, 'assets', file);

const escapeMarkup = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function renderText(text, color) {
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${color}">${escapeMarkup(text)}</span>`,
      font: CONFIG.fontName,
      fontfile: CONFIG.fontFile,
      width: CONFIG.name.maxWidth,
      height: CONFIG.name.maxHeight,
      rgba: true,
    },
  }).png().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function circleAvatar(avatar) {
  const size = CONFIG.avatar.radius * 2;
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`
  );
  return sharp(avatar)
    .resize(size, size, { fit: 'cover' })
    .flatten({ background: '#f6c9d8' })
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer();
}

async function createWelcomeCard({ avatar, name }) {
  if (!fs.existsSync(CONFIG.fontFile)) {
    throw new Error(`ملف الخط مش موجود: ${CONFIG.fontFile}`);
  }
  const clean = name.trim().slice(0, 32) || 'New Member';
  const text = await renderText(clean, CONFIG.name.color);
  const shadow = await renderText(clean, CONFIG.name.shadow);

  const left = Math.round(CONFIG.name.x - text.width / 2);
  const top = Math.round(CONFIG.name.y - text.height / 2);
  const pad = 30;
  const glow = await sharp(shadow.data)
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .blur(7)
    .png()
    .toBuffer();

  const { x, y, radius } = CONFIG.avatar;
  const full = await sharp(asset('background.jpg'))
    .composite([
      { input: await circleAvatar(avatar), left: x - radius, top: y - radius },
      { input: asset('overlay.png'), left: 0, top: 0 }, // الورد والنجوم فوق الصورة
      { input: glow, left: left - pad, top: top - pad + 4 },
      { input: glow, left: left - pad, top: top - pad + 4 },
      { input: text.data, left, top },
    ])
    .png()
    .toBuffer();

  return sharp(full).resize(CONFIG.outputWidth).jpeg({ quality: 92 }).toBuffer();
}

module.exports = { createWelcomeCard, CONFIG };
