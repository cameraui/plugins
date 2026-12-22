import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { runInPlugins } from './plugins.js';

function runsHere(dir: string): boolean {
  const { os, cpu } = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')) as { os?: string[]; cpu?: string[] };
  return (!os?.length || os.includes(process.platform)) && (!cpu?.length || cpu.includes(process.arch));
}

// npm refuses to fix a plugin built for another platform, report only
runInPlugins((dir) => [runsHere(dir) ? 'npm audit fix --min-release-age=0' : 'npm audit'], { withRoot: true });
