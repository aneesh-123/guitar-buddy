// Forwards raw mic samples with the audio clock frame they started at, so clicks and notes share one timeline.
class QualityTap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage({ frame: currentFrame, data: ch.slice(0) });
    return true;
  }
}
registerProcessor('quality-tap', QualityTap);
