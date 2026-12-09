import { runInPlugins } from './plugins.js';

const cmd = process.env.MODE === 'production' ? 'npm run bundle --if-present' : 'npm run bundle:dev --if-present';

runInPlugins([cmd], { env: { ...process.env, MODE: 'development' }, failOnError: false });
