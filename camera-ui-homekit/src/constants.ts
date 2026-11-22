import { MDNSAdvertiser } from './hap.js';

export const baseAdvertiser: string[] = [
  `${MDNSAdvertiser.CIAO} (recommended)`,
  `${MDNSAdvertiser.AVAHI} (recommended, Linux only)`,
  `${MDNSAdvertiser.BONJOUR} (deprecated)`,
  `${MDNSAdvertiser.RESOLVED} (experimental)`,
];

export function advertiserOf(label: string): MDNSAdvertiser {
  return label.split(' (')[0] as MDNSAdvertiser;
}

export const videoPayloadType = 99;
export const audioPayloadType = 110;
export const secureVideoMaxRemoteSessions = 16;
