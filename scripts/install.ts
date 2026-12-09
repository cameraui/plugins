import { runInPlugins } from './plugins.js';

const commands = ['npm run install-updates --if-present'];
if (process.argv.includes('--with-build')) commands.push('npm run build --if-present');

runInPlugins(commands);
