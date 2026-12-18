import { subscribe, unsubscribe } from 'node:diagnostics_channel';

const VIEW_CHANNELS = ['HAP-NodeJS:Camera:Controller', 'HAP-NodeJS:Camera:WebRTC', 'HAP-NodeJS:Camera:WebRTC:engine'];

export function onCameraDebug(accessoryUUID: string, print: (sentence: string) => void): Disposable {
  const listener = (message: unknown) => {
    const event = message as { accessoryUUID?: string; sentence: string };
    if (event.accessoryUUID === accessoryUUID) print(event.sentence);
  };
  for (const name of VIEW_CHANNELS) subscribe(name, listener);
  return {
    [Symbol.dispose]: () => {
      for (const name of VIEW_CHANNELS) unsubscribe(name, listener);
    },
  };
}
