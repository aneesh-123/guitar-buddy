// YIN pitch estimator (de Cheveigné & Kawahara 2002), with the difference
// function computed through an FFT so it is cheap enough to run every 5 ms.
import { fft } from './fft.js';

export class Yin {
  /**
   * @param {object} o
   * @param {number} o.sampleRate
   * @param {number} o.frameSize   analysis window in samples (power of two)
   * @param {number} [o.minFreq]   lowest pitch searched (Hz)
   * @param {number} [o.maxFreq]   highest pitch searched (Hz)
   * @param {number} [o.threshold] CMNDF threshold (lower = stricter)
   */
  constructor({ sampleRate, frameSize, minFreq = 70, maxFreq = 1400, threshold = 0.15 }) {
    this.sr = sampleRate;
    this.F = frameSize;
    this.tauMax = Math.min(Math.ceil(sampleRate / minFreq), Math.floor(frameSize / 2));
    this.tauMin = Math.max(2, Math.floor(sampleRate / maxFreq));
    this.W = frameSize - this.tauMax;
    this.threshold = threshold;
    let n = 1;
    while (n < frameSize + this.W) n <<= 1;
    this.N = n;
    this.aRe = new Float64Array(n); this.aIm = new Float64Array(n);
    this.bRe = new Float64Array(n); this.bIm = new Float64Array(n);
    this.cum = new Float64Array(frameSize + 1);
    this.d = new Float64Array(this.tauMax + 2);
    this.dn = new Float64Array(this.tauMax + 2);
  }

  /**
   * @param {Float32Array|Float64Array} x frame of length frameSize
   * @returns {{freq:number, aperiodicity:number}} freq=0 when no pitch found
   */
  detect(x) {
    if (!this._cmndf(x)) return { freq: 0, aperiodicity: 1 };
    return this._pick();
  }

  /**
   * Like detect(), but only looks for a period near `f0` (within ±rangeCents).
   * Used once we already know roughly which note to expect, e.g. when a voice
   * is mixed in and the unconstrained search would lock onto the wrong thing.
   */
  detectNear(x, f0, rangeCents = 80, reuse = false) {
    // reuse=true: evaluate on the frame passed to the previous call (no recompute)
    if (!reuse && !this._cmndf(x)) return { freq: 0, aperiodicity: 1 };
    const { dn, d, tauMin, tauMax } = this;
    const lo = Math.max(tauMin, Math.floor(this.sr / (f0 * Math.pow(2, rangeCents / 1200))));
    const hi = Math.min(tauMax - 1, Math.ceil(this.sr / (f0 * Math.pow(2, -rangeCents / 1200))));
    if (hi <= lo) return { freq: 0, aperiodicity: 1 };
    let tau = lo;
    for (let t = lo; t <= hi; t++) if (dn[t] < dn[tau]) tau = t;
    if (tau === lo || tau === hi) {
      // edge of the range: not a real dip
      if (!(dn[tau] < dn[tau - 1] && dn[tau] <= dn[tau + 1])) return { freq: this.sr / tau, aperiodicity: Math.max(dn[tau], 0.5), noDip: true };
    }
    return { freq: this.sr / (tau + this._interp(tau)), aperiodicity: dn[tau] };
  }

  _interp(tau) {
    const d = this.d;
    if (tau <= 1 || tau >= this.tauMax) return 0;
    const y0 = d[tau - 1], y1 = d[tau], y2 = d[tau + 1];
    const den = y0 - 2 * y1 + y2;
    let shift = den > 0 ? (0.5 * (y0 - y2)) / den : 0;
    return Math.abs(shift) > 1 ? 0 : shift;
  }

  _cmndf(x) {
    const { F, W, N, tauMax, aRe, aIm, bRe, bIm, cum, d, dn } = this;
    aRe.fill(0); aIm.fill(0); bIm.fill(0);
    for (let i = 0; i < F; i++) bRe[i] = x[i];
    for (let i = F; i < N; i++) bRe[i] = 0;
    for (let i = 0; i < W; i++) aRe[i] = x[i];
    cum[0] = 0;
    for (let i = 0; i < F; i++) cum[i + 1] = cum[i] + x[i] * x[i];
    if (cum[F] < 1e-10) return false;

    fft(aRe, aIm); fft(bRe, bIm);
    // cross-correlation r(tau) = sum_j a[j] b[j+tau]  ->  IFFT(conj(A) * B)
    for (let k = 0; k < N; k++) {
      const re = aRe[k] * bRe[k] + aIm[k] * bIm[k];
      const im = aRe[k] * bIm[k] - aIm[k] * bRe[k];
      aRe[k] = re; aIm[k] = im;
    }
    fft(aRe, aIm, true);
    const e0 = cum[W];
    d[0] = 0; dn[0] = 1;
    let running = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      const r = aRe[tau] / N;
      const et = cum[tau + W] - cum[tau];
      d[tau] = Math.max(0, e0 + et - 2 * r);
      running += d[tau];
      dn[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }
    return true;
  }

  _pick() {
    const { dn, tauMin, tauMax } = this;
    let tau = -1;
    for (let t = tauMin; t < tauMax; t++) {
      if (dn[t] < this.threshold) {
        while (t + 1 < tauMax && dn[t + 1] < dn[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) {
      // No dip under the threshold (noisy or mixed with a voice). Take the first
      // local minimum that is nearly as deep as the deepest one: preferring the
      // shorter period avoids "octave too low" errors.
      let best = tauMin;
      for (let t = tauMin; t < tauMax; t++) if (dn[t] < dn[best]) best = t;
      tau = best;
      for (let t = tauMin + 1; t < best; t++) {
        if (dn[t] < dn[t - 1] && dn[t] <= dn[t + 1] && dn[t] < dn[best] + 0.08) { tau = t; break; }
      }
    }
    return { freq: this.sr / (tau + this._interp(tau)), aperiodicity: dn[tau] };
  }
}
