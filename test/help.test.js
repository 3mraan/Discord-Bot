const test = require('node:test');
const assert = require('node:assert/strict');
const { command, commandGroups } = require('../help/commands');
const { createHelpEmbed, createHelpHandlers } = require('../help');

test('تعريف /help وقائمة الأوامر تغطي الأنظمة المسجلة ضمن فئات', () => {
  assert.equal(command.toJSON().name, 'help');
  assert.match(command.toJSON().description, /الأوامر/);
  assert.ok(commandGroups.length >= 6);

  const names = commandGroups.flatMap((group) => group.commands.map((definition) => definition.toJSON().name));
  assert.equal(new Set(names).size, names.length, 'يجب ألا يظهر الأمر أكثر من مرة');
  assert.equal(names.length, 36, 'تشمل القائمة جميع الأوامر الحالية بما فيها /sync');
  assert.ok(names.includes('welcome'));
  assert.ok(names.includes('sync'));
  assert.ok(names.includes('tickets'));
  assert.ok(names.includes('warn'));
  assert.ok(names.includes('معلومات'));
  assert.ok(names.includes('إدارة'));
});

test('بطاقة المساعدة تتبع حدود Discord وتعرض عناوين الفئات والأوامر', () => {
  const embed = createHelpEmbed().toJSON();
  assert.equal(embed.fields.length, commandGroups.length);
  assert.ok(embed.fields.every((field) => field.name && field.value.length <= 1024));
  assert.ok(embed.fields.some((field) => field.value.includes('`/welcome`')));
  assert.ok(embed.fields.some((field) => field.value.includes('`/help`')));
  const totalText = embed.title.length + embed.description.length + embed.footer.text.length
    + embed.fields.reduce((total, field) => total + field.name.length + field.value.length, 0);
  assert.ok(totalText <= 6000, `تجاوز محتوى Embed حد Discord: ${totalText}`);
});

test('معالج /help يرد ببطاقة خاصة ويتجاهل الأوامر الأخرى', async () => {
  const { onInteraction } = createHelpHandlers();
  let payload;
  const helpInteraction = {
    isChatInputCommand: () => true,
    commandName: 'help',
    reply: async (value) => { payload = value; },
  };
  assert.equal(await onInteraction(helpInteraction), true);
  assert.equal(payload.embeds.length, 1);
  assert.ok(payload.flags);

  assert.equal(await onInteraction({
    isChatInputCommand: () => true,
    commandName: 'welcome',
    reply: async () => assert.fail('لا ينبغي الرد على أمر آخر'),
  }), false);
});
