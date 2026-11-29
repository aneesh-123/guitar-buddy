// Minimal WAV encode/decode (PCM 16/24/32-bit int, 32-bit float), mixed down to mono.
export function decodeWav(buf) {
  const dv = new DataView(buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
  const str = (o, n) => String.fromCharCode(...Array.from({ length: n }, (_, i) => dv.getUint8(o + i)));
  if (str(0, 4) !== 'RIFF' || str(8, 4) !== 'WAVE') throw new Error('not a WAV file');
  let o = 12, fmt = null, data = null, labels = null;
  while (o + 8 <= dv.byteLength) {
    const id = str(o, 4), size = dv.getUint32(o + 4, true);
    if (id === 'fmt ') fmt = { format: dv.getUint16(o + 8, true), channels: dv.getUint16(o + 10, true),
      sampleRate: dv.getUint32(o + 12, true), bits: dv.getUint16(o + 22, true) };
    if (id === 'data') data = { offset: o + 8, size: Math.min(size, dv.byteLength - o - 8) };
    if (id === 'gbLb') { try { labels = JSON.parse(new TextDecoder().decode(new Uint8Array(dv.buffer, o + 8, size))); } catch { /* ignore */ } }
    o += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('WAV missing fmt or data chunk');
  const { channels, bits, sampleRate } = fmt;
  const isFloat = fmt.format === 3 || (fmt.format === 0xfffe && bits === 32);
  const bps = bits / 8;
  const frames = Math.floor(data.size / (bps * channels));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const p = data.offset + (i * channels + c) * bps;
      let v;
      if (isFloat) v = dv.getFloat32(p, true);
      else if (bits === 16) v = dv.getInt16(p, true) / 32768;
      else if (bits === 24) v = ((dv.getUint8(p) | (dv.getUint8(p + 1) << 8) | (dv.getInt8(p + 2) << 16))) / 8388608;
      else if (bits === 32) v = dv.getInt32(p, true) / 2147483648;
      else if (bits === 8) v = (dv.getUint8(p) - 128) / 128;
      else throw new Error(`unsupported bit depth ${bits}`);
      sum += v;
    }
    out[i] = sum / channels;
  }
  return { sampleRate, samples: out, labels };
}

/** 16-bit mono WAV. `labels` (any JSON) is stored in an extra 'gbLb' chunk that players ignore. */
export function encodeWav(samples, sampleRate, labels = null) {
  const lab = labels ? new TextEncoder().encode(JSON.stringify(labels)) : null;
  const labLen = lab ? 8 + lab.length + (lab.length & 1) : 0;
  const buf = new ArrayBuffer(44 + samples.length * 2 + labLen);
  const dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + samples.length * 2 + labLen, true); w(8, 'WAVE');
  w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  if (lab) {
    const o = 44 + samples.length * 2;
    w(o, 'gbLb'); dv.setUint32(o + 4, lab.length, true);
    new Uint8Array(buf, o + 8, lab.length).set(lab);
  }
  return new Uint8Array(buf);
}
