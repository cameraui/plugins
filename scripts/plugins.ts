import chalk from 'chalk';
import { execSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface RunOptions {
  env?: NodeJS.ProcessEnv;
  failOnError?: boolean;
  withRoot?: boolean;
}

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function discoverPlugins(): string[] {
  return readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('camera-ui-') && existsSync(resolve(ROOT, entry.name, 'package.json')))
    .map((entry) => entry.name)
    .sort();
}

export function runInPlugins(commands: string[] | ((dir: string) => string[]), { env, failOnError = true, withRoot = false }: RunOptions = {}): void {
  for (const plugin of withRoot ? ['.', ...discoverPlugins()] : discoverPlugins()) {
    const dir = resolve(ROOT, plugin);
    try {
      for (const cmd of typeof commands === 'function' ? commands(dir) : commands) {
        console.log(chalk.cyan('USER:', userInfo().username));
        console.log(chalk.cyan('DIR:', dir));
        console.log(chalk.cyan(`COMMAND: ${cmd}\r\n`));
        execSync(cmd, { stdio: 'inherit', cwd: dir, env });
      }
      console.log('\r\n', chalk.bgGreen(' SUCCESS '), chalk.green(`Command completed in ${dir}`));
    } catch (error) {
      if (failOnError) process.exitCode = 1;
      console.error('\r\n', chalk.bgRed.bold(' ERROR '), chalk.red(`Failed to run command in ${plugin}: ${error}`));
    } finally {
      console.log('\r\n----------------------------------------\r\n');
    }
  }

  console.log('All commands completed');
}
