// مكتبة قوالب الترحيب: كل قالب له ملف إعدادات مستقل داخل config/
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CONFIG_DIR = path.join(__dirname, 'config');
const CATEGORIES = [
  { id: 'general', label: 'General', labelAr: 'عام' },
  { id: 'minecraft', label: 'Minecraft', labelAr: 'Minecraft' },
];
const DEFAULT_TEMPLATE_ID = 'gold-lines-center';

const resolve = (file) => path.join(ROOT, file);

function validate(t, file) {
  const fail = (why) => { throw new Error(`قالب غير صالح (${file}): ${why}`); };
  if (!/^[a-z0-9-]{1,60}$/.test(t.id || '')) fail('id');
  if (!CATEGORIES.some((c) => c.id === t.category)) fail('category');
  for (const f of [t.image, t.font?.latin?.file, t.font?.arabic?.file]) {
    if (!f || !fs.existsSync(resolve(f))) fail(`ملف مفقود: ${f}`);
  }
  const a = t.avatar;
  const u = t.username;
  const inside = (x, y, w, h) => [x, y, w, h].every(Number.isInteger)
    && w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= t.width && y + h <= t.height;
  if (!a || !inside(a.centerX - a.width / 2, a.centerY - a.height / 2, a.width, a.height)) fail('avatar');
  if (!u || !inside(u.x, u.y, u.width, u.height)) fail('username');
  if (!(t.font.size >= t.font.minSize && t.font.minSize > 0)) fail('font size');
  return t;
}

function loadTemplates(dir = CONFIG_DIR) {
  const list = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
    .map((f) => validate(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), f))
    .sort((a, b) => a.order - b.order);
  if (new Set(list.map((t) => t.id)).size !== list.length) throw new Error('معرّف قالب مكرر');
  return list;
}

const templates = loadTemplates();
const byId = new Map(templates.map((t) => [t.id, t]));
if (!byId.has(DEFAULT_TEMPLATE_ID)) throw new Error('القالب الافتراضي مفقود');

const findTemplate = (id) => byId.get(id) || null;
const getTemplate = (id) => byId.get(id) || byId.get(DEFAULT_TEMPLATE_ID);
const listTemplates = (category) => (category ? templates.filter((t) => t.category === category) : [...templates]);

module.exports = { CATEGORIES, DEFAULT_TEMPLATE_ID, findTemplate, getTemplate, listTemplates, loadTemplates, resolve };
