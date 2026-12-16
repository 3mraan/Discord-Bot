const path = require('node:path');
const { randomInt } = require('node:crypto');
const sharp = require('sharp');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // من غير 0 O 1 I
const FONT = path.join(__dirname, '..', 'fonts', 'DejaVuSans-Bold.ttf');
const LENGTH = 5;

const randomCode = () => Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

async function renderCaptcha(code) {
  const chars = await Promise.all([...code].map(async (ch, i) => {
    const glyph = await sharp({
      text: { text: `<span foreground="#5a1836">${ch}</span>`, font: 'DejaVu Sans Bold', fontfile: FONT, height: 60, width: 60, rgba: true },
    }).png().toBuffer();
    const input = await sharp(glyph).rotate(randomInt(-22, 23), { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    return { input, left: 22 + i * 72 + randomInt(0, 8), top: randomInt(8, 28) };
  }));
  const line = () => `<line x1="${randomInt(400)}" y1="${randomInt(120)}" x2="${randomInt(400)}" y2="${randomInt(120)}" stroke="#c2557f" stroke-width="2" opacity="0.6"/>`;
  const dot = () => `<circle cx="${randomInt(400)}" cy="${randomInt(120)}" r="2" fill="#8a2f55" opacity="0.5"/>`;
  const noise = Buffer.from(`<svg width="400" height="120">${Array.from({ length: 7 }, line).join('')}${Array.from({ length: 80 }, dot).join('')}</svg>`);
  return sharp({ create: { width: 400, height: 120, channels: 4, background: '#fde4ee' } })
    .composite([...chars, { input: noise }])
    .png()
    .toBuffer();
}

module.exports = { randomCode, renderCaptcha };
