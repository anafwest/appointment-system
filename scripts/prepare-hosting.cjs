// Build only the explicitly allowed public asset. Never copy a data repository.
const fs = require('node:fs');
const path = require('node:path');
const output = path.resolve('hosting');
if (fs.existsSync(output) && fs.readdirSync(output).length) {
  throw new Error('hosting must be empty; refusing to overwrite or publish unknown files');
}
fs.mkdirSync(output, { recursive: true });
fs.copyFileSync('index.html', path.join(output, 'index.html'));
if (fs.readdirSync(output).join() !== 'index.html') throw new Error('Unexpected public file');
console.log('Hosting package: index.html only. No database or attachments copied.');
