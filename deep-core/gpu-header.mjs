import { prepareHeader } from "./sha256d.mjs";

// Convert a 76-byte serialized Bitcoin header prefix into WebGL uniform arrays.
// Words are big-endian as consumed by SHA-256; the nonce remains a uint32
// and is byte-swapped in the shader to reproduce Bitcoin's little-endian field.
export function prepareGpuHeader(prefix76) {
  const prepared=prepareHeader(prefix76);
  const tailWords=new Uint32Array(3);
  for(let i=0;i<3;i++) {
    const p=i*4;
    tailWords[i]=((prepared.tail[p]<<24)|(prepared.tail[p+1]<<16)|
      (prepared.tail[p+2]<<8)|prepared.tail[p+3])>>>0;
  }
  return {midstate:new Uint32Array(prepared.midstate),tailWords};
}
