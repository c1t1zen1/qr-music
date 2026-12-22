"use strict";

const Music = (() => {
  const CONTROL_SIZE = 10;
  const INPUTS = 23;
  const HIDDEN = 24;
  const STYLES = ["Low drift", "Resonant", "Diffuse"];
  const PARAMETERS = INPUTS * HIDDEN + HIDDEN + HIDDEN * CONTROL_SIZE + CONTROL_SIZE;
  const PROFILE_BYTES = 3 * CONTROL_SIZE + CONTROL_SIZE * (CONTROL_SIZE + 1) / 2;
  const MODEL_BYTES = 16 + PARAMETERS + STYLES.length * PROFILE_BYTES;
  const CONTROL_SECONDS = 0.36;
  const SAMPLE_RATE = 44100;
  const TABLE_SIZE = 4096;
  const SINE = Float32Array.from({length: TABLE_SIZE}, (_, i) => Math.sin(2 * Math.PI * i / TABLE_SIZE));

  const mix = (a, b, x) => a + (b - a) * x;
  const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
  const smooth = x => x * x * (3 - 2 * x);

  function sine(cycles) {
    const index = cycles * TABLE_SIZE;
    const step = Math.floor(index);
    return mix(SINE[step & (TABLE_SIZE - 1)], SINE[(step + 1) & (TABLE_SIZE - 1)], index - step);
  }

  function random(seed) {
    let state = (seed >>> 0) || 1;
    return () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    };
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function loadModel(bytes) {
    if (bytes.length !== MODEL_BYTES || String.fromCharCode(...bytes.subarray(0, 4)) !== "QRT1") {
      throw new Error("This link needs a QR Music texture model. Scan the texture QR.");
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    if (crc32(bytes.subarray(0, -4)) !== view.getUint32(bytes.length - 4, true)) {
      throw new Error("The model checksum failed. Rescan the full-size QR image.");
    }
    let cursor = 4;
    function layer(inputs, outputs) {
      const scale = view.getFloat32(cursor, true);
      cursor += 4;
      if (!Number.isFinite(scale) || scale <= 0 || scale >= 1) throw new Error("Invalid model scale.");
      const matrix = Float32Array.from({length: inputs * outputs}, () => scale * view.getInt8(cursor++));
      const bias = Float32Array.from({length: outputs}, () => scale * view.getInt8(cursor++));
      return {matrix, bias};
    }
    const input = layer(INPUTS, HIDDEN);
    const output = layer(HIDDEN, CONTROL_SIZE);
    const profiles = STYLES.map(() => {
      const read = () => Float32Array.from({length: CONTROL_SIZE}, () => view.getUint8(cursor++) / 255);
      const anchor = read(), low = read(), high = read();
      const noise = Array.from({length: CONTROL_SIZE}, (_, row) =>
        Float32Array.from({length: row + 1}, () => view.getInt8(cursor++) / 850));
      return {anchor, low, high, noise};
    });
    return {input, output, profiles};
  }

  function predict(model, current, previous, styleMix) {
    const result = Float32Array.from(model.output.bias);
    for (let j = 0; j < HIDDEN; j++) {
      let value = model.input.bias[j];
      for (let i = 0; i < CONTROL_SIZE; i++) {
        value += model.input.matrix[i * HIDDEN + j] * (2 * current[i] - 1);
        value += model.input.matrix[(i + CONTROL_SIZE) * HIDDEN + j] * (4 * (current[i] - previous[i]));
      }
      for (let i = 0; i < STYLES.length; i++) {
        value += model.input.matrix[(2 * CONTROL_SIZE + i) * HIDDEN + j] * styleMix[i];
      }
      const hidden = Math.tanh(value);
      for (let i = 0; i < CONTROL_SIZE; i++) result[i] += hidden * model.output.matrix[j * CONTROL_SIZE + i];
    }
    return result;
  }

  function compose(model, style, seed, seconds) {
    const rng = random(seed);
    const profile = model.profiles[style];
    const alternative = model.profiles[(style + 1 + Math.floor(rng() * 2)) % 3];
    const phases = Float32Array.from({length: CONTROL_SIZE}, rng);
    const initial = profile.anchor.map((value, i) =>
      mix(value, mix(profile.low[i], profile.high[i], rng()), 0.32));
    const plan = [initial];
    const count = Math.ceil(seconds / CONTROL_SECONDS) + 2;
    for (let k = 1; k < count; k++) {
      const previous = plan[k - 2] || initial;
      const current = plan[k - 1];
      const t = k * CONTROL_SECONDS;
      const excursion = 0.38 * (0.5 + 0.5 * sine(t / (seconds * 0.92) - 0.25));
      const weights = model.profiles.map(p => p === profile ? 1 - excursion : p === alternative ? excursion : 0);
      const delta = predict(model, current, previous, weights);
      const impetus = Float32Array.from({length: CONTROL_SIZE}, () =>
        (rng() + rng() + rng() + rng() - 2) * 1.732);
      plan.push(current.map((value, d) => {
        const noise = profile.noise[d].reduce((sum, q, i) => sum + q * impetus[i], 0);
        const anchor = mix(profile.anchor[d], alternative.anchor[d], excursion);
        const range = clamp(profile.high[d] - profile.low[d], 0.018, 0.66);
        const drift = 0.37 * range * sine(phases[d] + t / (11.4 + d * 2.15));
        const low = Math.min(profile.low[d], alternative.low[d]) - 0.09;
        const high = Math.max(profile.high[d], alternative.high[d]) + 0.09;
        return clamp(value + 0.115 * delta[d] + 0.33 * noise + 0.096 * (anchor + drift - value),
          Math.max(0, low), Math.min(1, high));
      }));
    }
    return plan;
  }

  function bandpass() {
    let z1 = 0, z2 = 0, a1 = 0, a2 = 0, gain = 0;
    return {
      set(frequency, q) {
        const phase = frequency / SAMPLE_RATE;
        const alpha = sine(phase) / (2 * q);
        gain = alpha / (1 + alpha);
        a1 = -2 * sine(phase + 0.25) / (1 + alpha);
        a2 = (1 - alpha) / (1 + alpha);
      },
      process(sample) {
        const out = gain * sample + z1;
        z1 = -a1 * out + z2;
        z2 = -gain * sample - a2 * out;
        return out;
      },
    };
  }

  function render(plan, style, seconds, seed, pitchShift = 0) {
    const rng = random(seed ^ 0x52bc47);
    const frames = Math.ceil((seconds + 2.4) * SAMPLE_RATE);
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    const history = new Float32Array(131072);
    const grainVoices = [];
    const filters = Array.from({length: 3}, bandpass);
    const chambers = [0.083, 0.137, 0.229, 0.331].map(delay => ({
      data: new Float32Array(Math.round(delay * SAMPLE_RATE)), pos: 0, filtered: 0
    }));
    const returns = new Float32Array(4);
    const ratios = [1.0, 1.006, 1.496, 2.017, 2.772, 3.712, 5.083];
    const weights = [0.74, 0.52, 0.37, 0.25, 0.16, 0.085, 0.047];
    const phases = Float64Array.from(ratios, rng);
    const drift = Float64Array.from(ratios, rng);
    const toneStep = new Float64Array(ratios.length);
    const toneGain = new Float64Array(ratios.length);
    const pans = [-0.24, 0.28, 0.13, -0.38, -0.53, 0.48, 0.25];
    const styleBases = [119, 185, 146].map(frequency => frequency * 2 ** (pitchShift / 12));
    let lowPhase = rng(), lowOther = rng(), wander = rng(), grainAt = SAMPLE_RATE * 1.45;
    let subStep = 0, level = 0, low = 0, body = 0, air = 0, frequency = 0;
    let tonal = 0, grain = 0, width = 0, tail = 0, motion = 0, hpL = 0, hpR = 0;
    const fields = new Float32Array(CONTROL_SIZE);

    for (let i = 0; i < frames; i++) {
      const t = i / SAMPLE_RATE;
      if (i % 64 === 0) {
        const control = Math.min(plan.length - 2, t / CONTROL_SECONDS);
        const index = Math.floor(control);
        const fraction = smooth(control - index);
        for (let j = 0; j < CONTROL_SIZE; j++) fields[j] = mix(plan[index][j], plan[index + 1][j], fraction);
        [level, low, body, air, frequency, tonal, grain, width, tail, motion] = fields;
        const base = styleBases[style] * 2 ** (frequency * 0.89 + 0.053 * sine(t / 11.1 + wander));
        subStep = (53 + 46 * frequency + 1.6 * sine(t / 17.7 + wander)) * 2 ** (pitchShift / 12) / SAMPLE_RATE;
        for (let j = 0; j < ratios.length; j++) {
          const wobble = 0.008 * sine(t / (8.1 + 2.3 * j) + drift[j]);
          toneStep[j] = base * ratios[j] * (1 + wobble * (0.45 + motion)) / SAMPLE_RATE;
          toneGain[j] = weights[j] * (0.52 + 0.54 * sine(t / (5.1 + 2.74 * j) + drift[j]) ** 2)
            * (j < 3 ? 1 : 0.43 + 0.74 * air + body * 0.13);
        }
        filters[0].set(210 + 360 * frequency + 100 * sine(t / 12.4 + wander), 3.1 + tonal * 3.5);
        filters[1].set(630 + 1490 * frequency + 260 * sine(t / 8.4 + wander + 0.32), 1.4 + tonal * 2.2);
        filters[2].set(1750 + 2770 * air + 410 * sine(t / 14.1 + wander + 0.5), 1.15);
      }

      const opening = smooth(clamp(t / 3.2, 0, 1));
      const closing = smooth(clamp((seconds - t) / 4.4, 0, 1));
      const shift = 0.70 + 0.30 * sine(0.24 + t / (seconds * 1.14) + wander) ** 2;
      const breath = opening * closing * shift * (0.28 + 0.72 * level);
      const sub = 0.24 * (0.26 + 0.54 * low) *
        (0.73 * sine(lowPhase) + 0.20 * sine(lowOther) + 0.12 * sine(lowPhase * 2 + 0.13 * sine(lowOther)));
      lowPhase += subStep;
      lowOther += subStep * 1.503;
      let l = sub, r = sub;
      const tilt = 0.34 + 0.57 * tonal;
      const toneLevel = (0.093 + 0.21 * body) * (0.61 + 0.45 * tonal);
      for (let j = 0; j < ratios.length; j++) {
        phases[j] += toneStep[j];
        const folded = sine(phases[j] + (0.035 + 0.14 * motion) *
          sine(phases[j] * 1.529 + drift[j]));
        const thin = sine(phases[j] * 2 + 0.085 * sine(phases[j]));
        const voiced = mix(thin * 0.73, folded, tilt) * toneGain[j] * toneLevel;
        l += voiced * (1 - pans[j] * (0.62 + 0.32 * width));
        r += voiced * (1 + pans[j] * (0.62 + 0.32 * width));
      }

      const white = 2 * rng() - 1;
      const bow = filters[0].process(white) * (0.26 + 0.20 * (1 - tonal));
      const filament = filters[1].process(white) * (0.16 + 0.18 * motion);
      const dust = filters[2].process(white) * (0.055 + 0.24 * air + 0.045 * grain);
      l += bow + filament * 0.58 + dust;
      r += bow + filament + dust * 0.55;
      history[i & (history.length - 1)] = (l + r) * 0.5 * breath;

      if (i >= grainAt && t < seconds - 3.5) {
        const duration = SAMPLE_RATE * (0.14 + rng() * (0.24 + 0.10 * tail));
        const rate = (rng() < 0.24 ? -1 : 1) * (0.73 + 0.65 * rng());
        const lookBack = SAMPLE_RATE * (0.32 + rng() * 1.5) + Math.max(0, rate - 1) * duration;
        grainVoices.push({
          at: i, read: i - lookBack, duration, rate,
          pan: (rng() - 0.5) * (1.2 + 0.5 * width),
          volume: 0.11 + grain * 0.31 + motion * 0.065,
        });
        grainAt = i + SAMPLE_RATE * (0.17 - 0.07 * grain +
          -Math.log(Math.max(0.001, rng())) * (0.79 - 0.47 * grain + 0.16 * tail));
      }

      l *= breath;
      r *= breath;
      for (let j = grainVoices.length - 1; j >= 0; j--) {
        const voice = grainVoices[j];
        const age = i - voice.at;
        if (age >= voice.duration) {
          grainVoices.splice(j, 1);
          continue;
        }
        const point = voice.read + age * voice.rate;
        if (point < 0) continue;
        const floor = Math.floor(point);
        const mask = history.length - 1;
        const sample = mix(history[floor & mask], history[(floor + 1) & mask], point - floor);
        const shape = sine(age / (2 * voice.duration)) ** 2;
        const wetGrain = sample * voice.volume * shape;
        l += wetGrain * (1 - voice.pan);
        r += wetGrain * (1 + voice.pan);
      }

      // A damped stereo feedback network supplies audible distance even when
      // the archive's source is mono. Learned envelope carry sets its depth.
      let sum = 0;
      const damping = 0.18 + 0.21 * air;
      for (let j = 0; j < chambers.length; j++) {
        const chamber = chambers[j];
        chamber.filtered += damping * (chamber.data[chamber.pos] - chamber.filtered);
        returns[j] = chamber.filtered;
        sum += chamber.filtered;
      }
      const feedback = 0.65 + tail * 0.21;
      for (let j = 0; j < chambers.length; j++) {
        const chamber = chambers[j];
        const input = (j % 2 === 0 ? l : r) * (j < 2 ? 0.28 : -0.22);
        chamber.data[chamber.pos] = input + feedback * (returns[j] - 0.5 * sum);
        chamber.pos = (chamber.pos + 1) % chamber.data.length;
      }

      const room = 0.41 + tail * 0.36 + width * 0.12;
      const outL = l * 0.82 + room * (returns[0] - returns[1] + returns[2]);
      const outR = r * 0.82 + room * (returns[2] - returns[3] + returns[1]);
      hpL += 0.0022 * (outL - hpL);
      hpR += 0.0022 * (outR - hpR);
      left[i] = outL - hpL;
      right[i] = outR - hpR;
    }

    let power = 0, peak = 0;
    for (let sample = 0; sample < frames; sample++) {
      power += (left[sample] ** 2 + right[sample] ** 2) * 0.5;
      peak = Math.max(peak, Math.abs(left[sample]), Math.abs(right[sample]));
    }
    const rms = Math.sqrt(power / frames);
    const gain = Math.min(1.40, 0.136 / Math.max(rms, 1e-6), 0.83 / Math.max(peak, 1e-6));
    const wave = new DataView(new ArrayBuffer(44 + frames * 4));
    const tag = (offset, text) => {
      for (let i = 0; i < text.length; i++) wave.setUint8(offset + i, text.charCodeAt(i));
    };
    tag(0, "RIFF");
    wave.setUint32(4, wave.byteLength - 8, true);
    tag(8, "WAVEfmt ");
    wave.setUint32(16, 16, true);
    wave.setUint16(20, 1, true);
    wave.setUint16(22, 2, true);
    wave.setUint32(24, SAMPLE_RATE, true);
    wave.setUint32(28, SAMPLE_RATE * 4, true);
    wave.setUint16(32, 4, true);
    wave.setUint16(34, 16, true);
    tag(36, "data");
    wave.setUint32(40, frames * 4, true);
    for (let i = 0; i < frames; i++) {
      const tailFade = clamp((frames - i) / (SAMPLE_RATE * 0.85), 0, 1);
      wave.setInt16(44 + i * 4, 32767 * gain * left[i] * tailFade, true);
      wave.setInt16(46 + i * 4, 32767 * gain * right[i] * tailFade, true);
    }
    return new Uint8Array(wave.buffer);
  }

  return {loadModel, compose, render, STYLES, PARAMETERS, MODEL_BYTES, CONTROL_SECONDS};
})();

if (typeof module === "object" && module.exports) module.exports = Music;
