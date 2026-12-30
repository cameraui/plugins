import type { JsonSchema } from '@camera.ui/sdk';
import type { Device } from '@mega-yfue/eufy-sdk';

export interface S4Frame {
  width: number;
  height: number;
  codec: string;
  at: number;
}

function choices(device: Device) {
  return device.properties?.find((p) => p.name === 'streamingQuality')?.enumValues ?? {};
}

export function s4Quality(device: Device, view: number, current: () => Device, frame: () => S4Frame | undefined): JsonSchema[] {
  if (view !== 0 || !device.sn.startsWith('T8172')) return [];
  const fields: JsonSchema[] = [
    {
      type: 'string',
      key: 's4LiveStatus',
      title: 'S4 live source and device readings',
      description: 'Latest device state and encoded stream dimensions. Null means unreported.',
      readonly: true,
      store: false,
      onGet: async () => {
        const d = current();
        const camera = d.camera?.();
        const ptz = d.ptz?.();
        return JSON.stringify({
          views: camera?.views?.() ?? null,
          live: camera?.streamingQuality ?? null,
          recording: camera?.recordingQuality ?? null,
          options: choices(d),
          tracking: ptz?.motionTracking ?? null,
          step: ptz?.rotationSpeed ?? null,
          frame: frame() ?? null,
        });
      },
    },
  ];
  const labels = choices(device);
  const keys = Object.keys(labels).filter((key) => /^\d+$/.test(key));
  if (keys.length && device.camera?.()?.setStreamingQuality) {
    fields.push({
      type: 'string',
      key: 's4LiveQuality',
      title: 'S4 live-view quality',
      description: 'Choices reported by this camera. Does not change onboard recording quality.',
      store: false,
      enum: keys,
      enumLabels: labels,
      onGet: async () => String(current().camera?.()?.streamingQuality ?? ''),
      onSet: async (key: string) => {
        const d = current();
        const camera = d.camera?.();
        if (!camera?.setStreamingQuality || !keys.includes(key) || !Object.hasOwn(choices(d), key) || choices(d)[Number(key)] !== labels[Number(key)]) {
          throw new Error('Live quality is unavailable on this device');
        }
        await camera.setStreamingQuality(Number(key));
      },
    });
  }
  return fields;
}
