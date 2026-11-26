import type { LoggerService } from '@camera.ui/sdk';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export async function run(logger: LoggerService, action: string, call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch (error) {
    logger.warn(`Could not ${action}: ${error.message}`);
    throw error;
  }
}
