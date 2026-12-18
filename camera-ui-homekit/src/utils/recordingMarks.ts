import { ControllerStorage, HAPStorage, RecordingProvisioning } from '../hap.js';

import type { MacAddress } from '../hap.js';

interface StoredControllers {
  accessories?: Record<string, { type: string; controllerData?: { data?: { cmafSessionNumber?: string; eventSequenceNumber?: string } } }[]>;
}

export async function carryOverRecordingMarks(username: MacAddress, accessoryUUID: string): Promise<void> {
  if (RecordingProvisioning.load(username, accessoryUUID)) {
    return;
  }

  const stored = HAPStorage.records().getItem(ControllerStorage.persistKey(username)) as StoredControllers | undefined;
  const state = stored?.accessories?.[accessoryUUID]?.find((entry) => entry.type === 'secure-video')?.controllerData?.data;
  if (!state?.cmafSessionNumber || state.cmafSessionNumber === '0') {
    return;
  }

  await RecordingProvisioning.saveMarks(username, accessoryUUID, {
    clipMark: BigInt(state.cmafSessionNumber),
    sequenceMark: state.eventSequenceNumber ? BigInt(state.eventSequenceNumber) : undefined,
  });
}
