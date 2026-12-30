import type { JsonSchema } from '@camera.ui/sdk';
import type { Device } from '@mega-yfue/eufy-sdk';

// Both controls apply to the physical camera. Present them once on the primary view.
// Never write a device setting when loading settings, adopting, or reconnecting.
export function trackingSettings(device: Device, view: number, current: () => Device): JsonSchema[] {
  if (view !== 0 || !device.sn.startsWith('T8172')) return [];
  const ptz = device.ptz?.();
  const fields: JsonSchema[] = [];
  if (ptz?.setMotionTracking) {
    fields.push({
      type: 'boolean',
      key: 'nativeMotionTracking',
      title: 'Eufy motion tracking',
      description: 'Let the camera track subjects itself. Turn off camera.ui autotrack on both views first to avoid competing moves.',
      store: false,
      onGet: async () => current().ptz?.()?.motionTracking,
      onSet: async (value: boolean) => {
        const motor = current().ptz?.();
        if (!motor?.setMotionTracking || typeof value !== 'boolean') throw new Error('Cannot set Eufy motion tracking');
        await motor.setMotionTracking(value);
      },
    });
  }
  if (ptz?.setRotationSpeed) {
    fields.push({
      type: 'string',
      key: 'nativeRotationSpeed',
      title: 'Eufy pan and tilt step speed',
      description: 'Speed of a motor step. This does not change camera.ui tracking sensitivity.',
      enum: ['1', '3', '5'],
      enumLabels: { 1: 'Slow', 3: 'Medium', 5: 'Fast' },
      store: false,
      onGet: async () => {
        const speed = current().ptz?.()?.rotationSpeed;
        return speed === undefined ? undefined : String(speed);
      },
      onSet: async (value: string) => {
        const motor = current().ptz?.();
        if (!motor?.setRotationSpeed || !['1', '3', '5'].includes(value)) throw new Error('Cannot set Eufy rotation speed');
        await motor.setRotationSpeed(Number(value));
      },
    });
  }
  return fields;
}
