const { commandGroups } = require('./help/commands');

const globalCommands = commandGroups.flatMap((group) => group.commands);
const names = new Set();
for (const command of globalCommands) {
  if (names.has(command.name)) throw new Error(`Duplicate global slash command: ${command.name}`);
  names.add(command.name);
}

module.exports = { globalCommands };
