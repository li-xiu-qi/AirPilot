// 麦克风为 16 kHz。跨块保留上一个采样点和相位，按 3:2 插值到 24 kHz。
function resample(pcm, state) {
  const out = Buffer.allocUnsafe(Math.ceil(pcm.length / 4 * 3) * 2);
  let pos = 0;
  for (let i = 0; i < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    const prev = state.prev ?? sample;
    while (state.phase < 3) {
      out.writeInt16LE(Math.round(prev + (sample - prev) * state.phase / 3), pos);
      pos += 2;
      state.phase += 2;
    }
    state.phase -= 3;
    state.prev = sample;
  }
  return out.subarray(0, pos);
}

// 播放器接收 24 kHz Float32LE。面壁原生输出该格式，无需转换。
function playbackFrame(delta) {
  if (typeof delta !== "string") return null;
  const pcm = Buffer.from(delta, "base64");
  if (!pcm.length || pcm.length % 2) return null;
  const out = Buffer.allocUnsafe(pcm.length * 2);
  for (let i = 0; i < pcm.length; i += 2) out.writeFloatLE(pcm.readInt16LE(i) / 32768, i * 2);
  return { audio: out.toString("base64"), durationSec: pcm.length / 48000 };
}

module.exports = { resample, playbackFrame };
