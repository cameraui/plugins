import type { Device } from '@mega-yfue/eufy-sdk';
import type { JsonSchema } from '@camera.ui/sdk';

export function hardwareFields(current: () => Device, logger: { log: (message: string) => void }): JsonSchema[] {
  const status = () => {
    const device = current();
    const motor = device.ptz?.();
    const light = device.light?.();
    return {
      tracking: motor?.motionTracking ?? null,
      step: motor?.rotationSpeed ?? null,
      canTrack: typeof motor?.setMotionTracking === 'function',
      canSpeed: typeof motor?.setRotationSpeed === 'function',
      canLight: typeof light?.on === 'function' && typeof light?.off === 'function',
      master: light?.spotlightEnabled ?? null,
      canMaster: typeof light?.setEnabled === 'function',
      canSiren: typeof device.siren?.()?.trigger === 'function',
      canStopSiren: typeof device.siren?.()?.stop === 'function',
      lit: light?.isOn ?? null,
      brightness: light?.brightness ?? null,
    };
  };
  return [
    {
      type: 'string',
      key: 's4HardwareStatus',
      title: 'S4 device controls',
      description: 'Reported capabilities and settings.',
      readonly: true,
      store: false,
      onGet: async () => JSON.stringify(status()),
    },
    {
      type: 'submit',
      key: 's4Hardware',
      title: 'S4 hardware controls',
      description: 'Dispatch supported device commands.',
      onClick: async (payload: unknown) => {
        const device = current();
        if (!payload || typeof payload !== 'object' || !('action' in payload)) throw Error('Missing action');
        const a = payload.action;
        const motor = device.ptz?.();
        const light = device.light?.();
        const started = performance.now();
        let completed = false;
        try {
          if (a === 'nativeOn' || a === 'nativeOff') {
            if (!motor?.setMotionTracking) throw Error('Native tracking unsupported');
            await motor.setMotionTracking(a === 'nativeOn');
          } else if (a === 'fast' || a === 'medium' || a === 'slow') {
            if (!motor?.setRotationSpeed) throw Error('Motor speed unsupported');
            await motor.setRotationSpeed(a === 'fast' ? 5 : a === 'medium' ? 3 : 1);
          } else if (a === 'lampEnable' || a === 'lampDisable') {
            if (!light?.setEnabled) throw Error('Spotlight master unavailable');
            await light.setEnabled(a === 'lampEnable');
          } else throw Error('Unknown action');
          completed = true;
          return { toast: { type: 'success', message: 'Device command dispatched' } };
        } finally {
          if (typeof a === 'string' && ['nativeOn', 'nativeOff', 'fast', 'medium', 'slow', 'lampEnable', 'lampDisable'].includes(a))
            logger.log('S4 control timing: ' + a + ' ' + Math.round(performance.now() - started) + 'ms ' + (completed ? 'dispatched' : 'failed'));
        }
      },
    },
  ];
}
