const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const WIDTH = 1000;
const HEIGHT = 320;
const GREAT_VIBES = path.join(__dirname, '..', 'fonts', 'GreatVibes-Regular.ttf');
const escapeXml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]);
const cleanColor = (value, fallback) => /^#[0-9a-fA-F]{6}$/.test(value || '') ? value : fallback;

async function buildRankCard({ avatar, name, level, xp, progress, progressXp, neededXp, config = {} }) {
  if (!Buffer.isBuffer(avatar) || !avatar.length) throw new TypeError('Avatar image is required');
  const primary = cleanColor(config.primary, '#8B5CF6');
  const secondary = cleanColor(config.secondary, '#22D3EE');
  const fontName = config.font === 'greatvibes' ? 'greatvibes' : 'dejavu';
  const greatFont = fontName === 'greatvibes' ? fs.readFileSync(GREAT_VIBES).toString('base64') : '';
  const displayName = String(name || 'Member').slice(0, 64);
  const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
  const avatarCircle = await sharp(avatar).rotate().resize(184, 184, { fit: 'cover' }).png().toBuffer();
  const mask = Buffer.from('<svg width="184" height="184"><circle cx="92" cy="92" r="91" fill="#fff"/></svg>');
  const roundedAvatar = await sharp(avatarCircle).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  let background;
  const backgroundFile = config.backgroundFile
    ? (path.isAbsolute(config.backgroundFile) ? config.backgroundFile : path.resolve(__dirname, '..', config.backgroundFile)) : null;
  if (backgroundFile && fs.existsSync(backgroundFile)) {
    background = await sharp(backgroundFile).rotate().resize(WIDTH, HEIGHT, { fit: 'cover' }).png().toBuffer();
  } else {
    background = Buffer.from(`<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${primary}"/><stop offset="1" stop-color="${secondary}"/></linearGradient><radialGradient id="glow"><stop stop-color="#fff" stop-opacity=".30"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="850" cy="30" r="300" fill="url(#glow)"/></svg>`);
  }
  const safeName = escapeXml(displayName);
  const nameFont = fontName === 'greatvibes' ? 'RankName, DejaVu Sans, sans-serif' : 'DejaVu Sans, sans-serif';
  const greatVibesFontFace = greatFont ? `<style>@font-face{font-family:RankName;src:url(data:font/ttf;base64,${greatFont}) format('truetype')}</style>` : '';
  const overlay = Buffer.from(`<svg width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    ${greatVibesFontFace}
    <defs><linearGradient id="shade" x1="0" x2="1"><stop stop-color="#0b1020" stop-opacity=".78"/><stop offset="1" stop-color="#0b1020" stop-opacity=".44"/></linearGradient></defs>
    <rect width="1000" height="320" rx="28" fill="url(#shade)"/>
    <circle cx="142" cy="160" r="101" fill="none" stroke="${primary}" stroke-width="8"/>
    <text x="290" y="89" fill="#fff" font-family="${nameFont}" font-size="38">${safeName}</text>
    <text x="292" y="142" fill="#e6eaf4" font-family="DejaVu Sans, sans-serif" font-size="22">المستوى</text>
    <text x="390" y="146" fill="#fff" font-family="DejaVu Sans, sans-serif" font-size="34">${Math.max(0, Math.floor(level))}</text>
    <text x="560" y="142" fill="#e6eaf4" font-family="DejaVu Sans, sans-serif" font-size="22">XP</text>
    <text x="610" y="146" fill="#fff" font-family="DejaVu Sans, sans-serif" font-size="26">${Math.max(0, Math.floor(xp)).toLocaleString('en-US')}</text>
    <rect x="290" y="187" width="640" height="26" rx="13" fill="#ffffff" fill-opacity=".23"/>
    <rect x="290" y="187" width="${Math.round(640 * pct / 100)}" height="26" rx="13" fill="${secondary}"/>
    <text x="290" y="252" fill="#fff" font-family="DejaVu Sans, sans-serif" font-size="18">${Math.max(0, Math.floor(progressXp)).toLocaleString('en-US')} / ${Math.max(1, Math.floor(neededXp)).toLocaleString('en-US')} XP</text>
    <text x="930" y="252" text-anchor="end" fill="#fff" font-family="DejaVu Sans, sans-serif" font-size="18">${pct}%</text>
  </svg>`);
  return sharp(background)
    .composite([{ input: overlay }, { input: roundedAvatar, left: 50, top: 68 }])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

module.exports = { buildRankCard, WIDTH, HEIGHT };
