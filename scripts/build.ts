import { runInPlugins } from './plugins.js';

runInPlugins(['npm run build --if-present'], { failOnError: false });
