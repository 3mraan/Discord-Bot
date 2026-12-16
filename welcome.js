const path = require('node:path');
const { getTemplate } = require('./welcome-templates/registry');
const { renderCard } = require('./welcome-templates/render');

// إعدادات بطاقة المغادرة المشتركة (مكان الدايرة وخط الاسم) — leave/card.js يعتمد عليها
const CONFIG = {
  avatar: { x: 1288, y: 535, radius: 301 },
  fontFile: process.env.FONT_FILE || path.join(__dirname, 'fonts', 'GreatVibes-Regular.ttf'),
  fontName: process.env.FONT_NAME || 'Great Vibes',
};

// بطاقة الترحيب: كل الإحداثيات والخطوط تأتي من ملف القالب المختار
async function createWelcomeCard({ avatar, name, templateId }) {
  return renderCard(getTemplate(templateId), { avatar, name });
}

module.exports = { createWelcomeCard, CONFIG };
