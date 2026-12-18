export function getPayloadType(message: Buffer): number {
  return message.readUInt8(1) & 0x7f;
}

export function isRtpMessagePayloadType(payloadType: number): boolean {
  return payloadType > 90 || payloadType === 0;
}

export function getSsrc(message: Buffer): number | null {
  try {
    const payloadType = getPayloadType(message),
      isRtp = isRtpMessagePayloadType(payloadType);
    return message.readUInt32BE(isRtp ? 8 : 4);
  } catch {
    return null;
  }
}

const H264_NAL_IDR = 5;
const H264_NAL_SPS = 7;
const H264_NAL_STAP_A = 24;
const H264_NAL_FU_A = 28;

export function startsH264Keyframe(payload: Buffer): boolean {
  const type = payload[0] & 0x1f;
  if (type === H264_NAL_STAP_A) {
    for (let offset = 1; offset + 3 <= payload.length; offset += 2 + payload.readUInt16BE(offset)) {
      if (isH264KeyNal(payload[offset + 2] & 0x1f)) {
        return true;
      }
    }
    return false;
  }
  if (type === H264_NAL_FU_A) {
    return payload.length > 1 && (payload[1] & 0x80) !== 0 && isH264KeyNal(payload[1] & 0x1f);
  }
  return isH264KeyNal(type);
}

function isH264KeyNal(type: number): boolean {
  return type === H264_NAL_IDR || type === H264_NAL_SPS;
}
