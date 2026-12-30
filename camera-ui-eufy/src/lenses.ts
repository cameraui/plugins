import type { Device } from '@mega-yfue/eufy-sdk';

// The sensor list can arrive after binding. An unknown list must not erase a known one.
export function updateViews(cache: Map<string, readonly number[]>, device: Device): boolean {
  const views = device.camera?.()?.views?.();
  if (!views?.length) return false;
  const previous = cache.get(device.sn) ?? [0];
  if (previous.length === views.length && views.every((v, i) => previous[i] === v)) return false;
  cache.set(device.sn, [...views]);
  return true;
}

export function ownsMotor(view: number, views: readonly number[] | undefined): boolean {
  if (!views?.length) return view === 0;
  return views.includes(view) && (views.length === 1 || view !== 0);
}
