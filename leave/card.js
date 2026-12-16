const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');
const { CONFIG: WELCOME } = require('../welcome'); // نفس خط ومكان الدايرة، بدون تعديل

const root = path.join(__dirname, '..');
const CONFIG = {
  background: path.join(root, 'assets', 'leave-background.jpg'),
  overlay: path.join(root, 'assets', 'leave-overlay.png'),
  avatar: WELCOME.avatar,
  nameFont: { family: WELCOME.fontName, file: WELCOME.fontFile },
  countFont: { family: 'DejaVu Sans Bold', file: path.join(root, 'fonts', 'DejaVuSans-Bold.ttf') },
  name: { x: 1288, y: 1233, width: 920, height: 122 },
  count: { x: 1288, y: 1337, width: 440, height: 46, gap: 70 },
  color: '#ffffff',
  shadow: '#8a2f55',
  outputWidth: 1600,
};

const escapeMarkup = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };
const PAD = 24;

async function renderText(text, font, box, color) {
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${color}">${escapeMarkup(text)}</span>`,
      font: font.family,
      fontfile: font.file,
      width: box.width,
      height: box.height,
      rgba: true,
    },
  }).png().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

// نص أبيض بظل وردي، متمركز على (cx, cy)
async function textLayers(text, font, box, cx, cy) {
  const main = await renderText(text, font, box, CONFIG.color);
  const dark = await renderText(text, font, box, CONFIG.shadow);
  const glow = await sharp(dark.data)
    .extend({ top: PAD, bottom: PAD, left: PAD, right: PAD, background: TRANSPARENT })
    .blur(6)
    .png()
    .toBuffer();
  const left = Math.round(cx - main.width / 2);
  const top = Math.round(cy - main.height / 2);
  const shadow = { input: glow, left: left - PAD, top: top - PAD + 3 };
  return [shadow, shadow, { input: main.data, left, top }];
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

async function createLeaveCard({ avatar, name, memberCount }) {
  for (const { file } of [CONFIG.nameFont, CONFIG.countFont]) {
    if (!fs.existsSync(file)) throw new Error(`ملف الخط مش موجود: ${file}`);
  }
  const clean = String(name).trim().slice(0, 32) || 'Member';
  const count = String(Math.max(0, Math.trunc(memberCount)));
  const { x, y, radius } = CONFIG.avatar;
  const c = CONFIG.count;
  const offset = c.width / 2 + c.gap / 2;

  // العربي والإنجليزي كل واحد لوحده عشان ترتيب الأرقام ما يتلخبطش
  const layers = [
    { input: await circleAvatar(avatar), left: x - radius, top: y - radius },
    { input: CONFIG.overlay, left: 0, top: 0 },
    ...(await textLayers(clean, CONFIG.nameFont, CONFIG.name, CONFIG.name.x, CONFIG.name.y)),
    ...(await textLayers(`Members: ${count}`, CONFIG.countFont, c, c.x - offset, c.y)),
    ...(await textLayers('•', CONFIG.countFont, { width: 20, height: 14 }, c.x, c.y)),
    ...(await textLayers(`عدد الأعضاء: ${count}`, CONFIG.countFont, c, c.x + offset, c.y)),
  ];

  const full = await sharp(CONFIG.background).composite(layers).png().toBuffer();
  return sharp(full).resize(CONFIG.outputWidth).jpeg({ quality: 92 }).toBuffer();
}

module.exports = { createLeaveCard, CONFIG };
