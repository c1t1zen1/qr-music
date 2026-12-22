"use strict";

const Music = (() => {
  // Rhythmic IDs match the original profiles in QRE1. Drone styles use its
  // texture network and keep existing printed codes compatible.
  const BREAKCORE = 1, CHIPTUNE = 2, BYTEBEAT = 3, DEEP_DUB = 4, TEXTURE = 7, AMBIENT = 8;
  const STYLES = new Map([
    [BREAKCORE, "Breakcore"], [AMBIENT, "Ambient"], [CHIPTUNE, "Chiptune"],
    [DEEP_DUB, "Deep Dub"], [BYTEBEAT, "Bytebeat"], [TEXTURE, "Texture"],
  ]);
  const PROFILE_COUNT = 7;
  const MODE_BYTES = 37;
  const MODEL_BYTES = 10 + TextureMusic.MODEL_BYTES + PROFILE_COUNT * MODE_BYTES;
  const PARAMETERS = TextureMusic.PARAMETERS;
  const CONTROL_SECONDS = TextureMusic.CONTROL_SECONDS;
  const SR = 44100;
  const {sin, exp, floor, tanh, abs, min, max, PI} = Math;
  const TAU = 2 * PI;
  const midi = note => 440 * 2 ** ((note - 69) / 12);
  const clamp = (v, lower, upper) => Math.max(lower, Math.min(upper, v));

  function random(seed) {
    let state = (seed >>> 0) || 1;
    return () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    };
  }

  function checksum(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function loadModel(bytes) {
    if (bytes.length === TextureMusic.MODEL_BYTES) return {texture: TextureMusic.loadModel(bytes)};
    if (bytes.length !== MODEL_BYTES || String.fromCharCode(...bytes.subarray(0, 4)) !== "QRE1") {
      throw new Error("Scan the updated QR Music code to load the sound model.");
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    if (checksum(bytes.subarray(0, -4)) !== view.getUint32(bytes.length - 4, true)) {
      throw new Error("The QR model checksum failed. Scan the full-size QR again.");
    }
    const textureSize = view.getUint16(4, true);
    if (textureSize !== TextureMusic.MODEL_BYTES) throw new Error("Unsupported texture model.");
    const texture = TextureMusic.loadModel(bytes.subarray(6, 6 + textureSize));
    let offset = 6 + textureSize;
    const modes = Array.from({length: PROFILE_COUNT}, () => {
      const bpm = bytes[offset++];
      let nibble = 0;
      const read = length => Float32Array.from({length}, () => {
        const byte = bytes[offset + (nibble >> 1)];
        return ((nibble++ % 2 ? byte : byte >> 4) & 15) / 15;
      });
      const accent = [read(16), read(16), read(16)];
      const profile = {bpm, accent, density: read(3), texture: read(10), variation: read(10)};
      offset += MODE_BYTES - 1;
      return profile;
    });
    return {texture, modes};
  }

  function phrasePlan(style, seed, profile) {
    const rng = random(Math.imul(seed ^ 0x1abe51, 0x9e3779b9));
    const choose = values => values[floor(rng() * values.length)];
    const scale = {
      [BREAKCORE]: [0, 2, 3, 5, 7, 8, 10],
      [CHIPTUNE]: [0, 2, 4, 5, 7, 9, 11],
      [BYTEBEAT]: [0, 2, 3, 5, 7, 9, 10],
      [DEEP_DUB]: [0, 3, 5, 7, 10],
    }[style];
    const semitones = degree => {
      const octave = floor(degree / scale.length);
      return 12 * octave + scale[degree - octave * scale.length];
    };
    const roots = {[BREAKCORE]: 46, [CHIPTUNE]: 53, [BYTEBEAT]: 48, [DEEP_DUB]: 41};
    const root = roots[style] + choose([-3, -2, 0, 2, 3, 5]);
    const subdominant = scale.indexOf(5);
    const fifth = scale.indexOf(7);
    const sixth = scale.length - 2;
    const progression = style === DEEP_DUB ?
      choose([[0, 0, subdominant, 0], [0, sixth, 0, fifth], [0, subdominant, sixth, 0]]) :
      choose([[0, sixth, subdominant, fifth], [0, subdominant, sixth, 0],
        [0, fifth, sixth, subdominant], [0, 2, subdominant, sixth]]);

    function motif(answer) {
      const extent = style === DEEP_DUB ? 3 : 4 + Math.round(4 * profile.variation[4]);
      let degree = answer ? choose([0, 2, fifth]) : choose([-1, 0, 1, 2]);
      return Array.from({length: 8}, (_, position) => {
        if (position > 0) {
          const small = [-2, -1, -1, 0, 1, 1, 2];
          const jump = style === DEEP_DUB ? [-2, 2] : [-4, -3, 3, 4];
          degree = clamp(degree + choose(rng() < 0.20 + profile.variation[4] * 0.38 ? jump : small),
            -extent, extent);
        }
        // Both phrases land cleanly, but the route to the cadence changes with the seed.
        return position === 7 ? choose(answer ? [0, 2, fifth] : [-1, 0, 1]) : degree;
      });
    }

    const main = motif(false);
    const response = motif(true);
    return {root, progression, semitones, scaleLength: scale.length, main, response, rotation: floor(rng() * 8)};
  }

  function compose(model, style, seed, seconds) {
    const textureStyle = {
      [BREAKCORE]: 0, [CHIPTUNE]: 1, [BYTEBEAT]: 2, [DEEP_DUB]: 0, [TEXTURE]: 1, [AMBIENT]: 2,
    };
    const controls = TextureMusic.compose(model.texture, textureStyle[style], seed, seconds);
    if (style === AMBIENT) {
      // Ease the learned descriptors over several seconds for softer changes in color and space.
      for (let i = 1; i < controls.length; i++) {
        for (let j = 0; j < controls[i].length; j++) {
          controls[i][j] = controls[i - 1][j] + 0.18 * (controls[i][j] - controls[i - 1][j]);
        }
      }
      return {controls, score: [], profile: null};
    }
    if (!model.modes || style === TEXTURE) return {controls, score: [], profile: null};

    const rng = random(seed ^ 0x31ef8bb);
    const garnish = random(seed ^ 0x3c62521);
    const profile = model.modes[style];
    const stepDuration = 15 / profile.bpm;
    const steps = Math.ceil(seconds / stepDuration);
    const score = [];
    const melody = phrasePlan(style, seed, profile);
    const gates = {
      [BREAKCORE]: [0, 4, 7, 10, 13, 15],
      [CHIPTUNE]: [0, 2, 4, 6, 7, 8, 11, 12, 14],
      [BYTEBEAT]: [0, 1, 4, 5, 8, 10, 12, 13, 15],
      [DEEP_DUB]: [2, 7, 10, 14],
    }[style];
    const bassGates = {
      [BREAKCORE]: [0, 6, 10, 14], [CHIPTUNE]: [0, 4, 8, 12],
      [BYTEBEAT]: [0, 3, 8, 11, 14], [DEEP_DUB]: [0, 5, 11, 14],
    }[style];
    const breakK = [[0, 3, 10], [0, 6, 11, 14], [0, 7, 10], [0, 3, 9, 12, 14]];
    const breakS = [[4, 8, 12], [4, 9, 12, 15], [2, 4, 8, 12], [4, 11, 12, 15]];
    const swing = [0, 0.045, 0.025, 0.01, 0.17][style];
    const human = [0, 0.055, 0.01, 0.015, 0.15][style];
    const leadLength = [0, 1.86, 1.60, 1.32, 2.80][style] * stepDuration;

    for (let tick = 0; tick < steps; tick++) {
      const bar = floor(tick / 16), step = tick % 16;
      const section = floor(bar / 4) % 4;
      const group = (bar + section) % 4;
      const [low, mid, high] = profile.accent.map(list => list[step]);
      const pocket = section === 2 && bar % 4 === 0 && step >= 7 && step <= 13;
      const fill = bar % 4 === 3 && step >= 12;
      const t = Math.max(0, (tick + (step % 2) * swing + (rng() - 0.5) * human) * stepDuration);
      const velocity = (0.67 + rng() * 0.38) * (0.83 + 0.32 * mid);
      const hit = (type, length, gain = velocity, variant = 0, at = t) => {
        if (at < seconds - 0.08) score.push({type, at, gain, variant, length, bar, step});
      };
      const noteOn = (type, note, length, gain, variant = group, at = t) => {
        if (at < seconds) score.push({type, at, note, gain, variant, length, bar, step});
      };

      if (bar % 4 === 2 && step === 7 || fill && step === 14) {
        hit("fx", stepDuration * 2.4, 0.53 + 0.24 * garnish(), style === BYTEBEAT ? 2 : 0);
      }
      if (step === 15 && bar % 4 === 1 && garnish() < 0.72) {
        hit("fx", stepDuration * 1.7, 0.5, 1);
      }
      if (pocket) continue;

      if (style === BREAKCORE) {
        if (breakK[group].includes(step) || low > 0.47 && rng() < low * 0.32) hit("kick", 0.29);
        if (breakS[group].includes(step) || rng() < mid * 0.24) {
          hit("snare", section > 1 ? 0.14 : 0.23, step % 4 ? velocity * 0.51 : velocity, section);
        }
        if (step % 2 === 0 || rng() < 0.57 + high * 0.25) {
          hit("hat", step % 4 === 2 ? 0.13 : 0.072, velocity * (step % 4 ? 0.58 : 0.89));
        }
        if (fill && rng() < 0.75) {
          hit("snare", 0.14, 0.48 + mid * 0.24, 2, t + stepDuration / 2);
          if (step === 15) hit("snare", 0.14, 0.42, 3, t + stepDuration * 0.76);
        }
      } else if (style === DEEP_DUB) {
        if (step === 0 || step === 10 || step === 14 && group % 2 === 1) hit("kick", 0.32, velocity * 0.85);
        if (step === 8 || step === 12 && fill) hit("snare", 0.24, velocity * 0.64, 1);
        if ([3, 5, 9, 15].includes(step) && rng() < 0.62 + high) hit("hat", 0.11, velocity * 0.36);
      } else {
        if (step === 0 || step === 8 || style === BYTEBEAT && step === 14) hit("kick", 0.24, velocity * 0.77);
        if (step === 4 || step === 12 || style === BYTEBEAT && mid > 0.45 && rng() < 0.35) {
          hit("snare", 0.16, velocity * 0.70);
        }
        if (step % 4 === 2 || rng() < high * 0.29) hit("hat", 0.082, velocity * 0.47);
        if (fill && step === 15) hit("hat", 0.07, velocity * 0.34, 1, t + stepDuration * 0.55);
      }

      const chordDegree = melody.progression[floor(bar / 2) % 4];
      const bassRoot = chordDegree > 3 ? chordDegree - melody.scaleLength : chordDegree;
      if (bassGates.includes(step)) {
        const pickup = step === 14 || step === 12 && style === CHIPTUNE && bar % 2 === 1;
        const bassNote = melody.root - 12 + melody.semitones(bassRoot) + (pickup ? 7 : 0);
        const length = stepDuration * (style === DEEP_DUB ? 4.35 : pickup ? 1.6 : 2.95);
        noteOn("bass", bassNote < 25 ? bassNote + 12 : bassNote, length, velocity);
      }

      const motif = bar % 4 >= 2 ? melody.response : melody.main;
      const noteIndex = (floor(step / 2) + melody.rotation + (section === 1 ? group : 0)) % motif.length;
      const lead = gates.includes(step) && rng() < (style === CHIPTUNE ? 0.94 :
        0.49 + mid * 0.42 + profile.density[1] * 0.16);
      if (lead || fill && style === BYTEBEAT && rng() < 0.6) {
        const octave = section === 3 && style === CHIPTUNE ? 24 : style === BREAKCORE || style === CHIPTUNE ? 12 : 0;
        const degree = bassRoot + motif[noteIndex];
        const pitch = offset => clamp(melody.root + melody.semitones(degree + offset) + octave, 36, 88);
        noteOn("lead", pitch(0), leadLength + 0.11, velocity);
        if (style === CHIPTUNE && (step === 6 || step === 14) ||
            style === BYTEBEAT && fill && step % 2 === 1 ||
            style === BREAKCORE && section % 2 && step === 10 && garnish() < 0.8) {
          noteOn("lead", pitch(2), stepDuration * 0.92, velocity * 0.48, group + 1, t + stepDuration * 0.54);
        }
      }
      if (style === DEEP_DUB && (step === 3 || step === 11 || step === 15 && fill)) {
        // Short offbeat chords leave room for the sub bass and dub delay.
        for (const interval of [0, 2, 4]) {
          const pitch = melody.root + 12 + melody.semitones(bassRoot + interval);
          noteOn("lead", pitch, stepDuration * 1.30, velocity * 0.31, 4);
        }
      }
    }
    return {controls, score: score.sort((a, b) => a.at - b.at), profile, stepDuration};
  }

  function renderAmbient(controls, seconds, seed) {
    const rng = random(seed ^ 0x6d429bd1);
    const frames = Math.ceil((seconds + 8) * SR);
    const left = new Float32Array(frames), right = new Float32Array(frames);
    const send = new Float32Array(frames);
    const progressions = [
      [[36, 55, 59, 62, 64], [33, 55, 57, 59, 64], [41, 53, 57, 60, 64], [43, 55, 57, 60, 62]],
      [[38, 57, 60, 64, 65], [34, 55, 57, 62, 65], [41, 55, 57, 60, 64], [36, 55, 60, 62, 64]],
      [[41, 57, 60, 64, 67], [36, 55, 59, 62, 64], [38, 57, 60, 64, 65], [34, 53, 57, 60, 62]],
    ];
    const transpose = [-2, 0, 2, 3, 5][floor(rng() * 5)];
    const chords = progressions[floor(rng() * progressions.length)];
    const stepLength = 9.4 + rng() * 2.5;
    const controlsAt = at => controls[Math.min(controls.length - 1, floor(at / CONTROL_SECONDS))];
    const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);

    function swell(note, at, hold, pan, level, isKey) {
      if (at >= seconds - 2.4) return;
      const tone = controlsAt(at);
      const attack = (isKey ? 1.8 : 3.4) + rng() * (isKey ? 1.3 : 1.8);
      const decay = isKey ? 4.8 : 5.5;
      const sustain = isKey ? 0.72 : 0.84;
      const release = isKey ? 5.2 : 6.4;
      const gate = Math.min(seconds - at, hold);
      const rise = 1 / attack, fall = 1 / decay, releaseRate = 1 / release;
      const envelope = t => ease(t * rise) * (1 - (1 - sustain) * ease((t - attack) * fall));
      const releaseLevel = envelope(gate);
      const start = Math.round(at * SR);
      const count = Math.min(frames - start, Math.ceil((gate + release) * SR));
      const omega = TAU * midi(note + transpose);
      const phaseOffset = rng() * TAU;
      const spread = 0.0005 + rng() * 0.0018;
      const l = Math.sqrt((1 - pan) * 0.5), r = Math.sqrt((1 + pan) * 0.5);
      const brightness = 0.15 + tone[5] * 0.24;
      const room = 0.58 + tone[8] * 0.22;
      const air = 0.12 + tone[3] * 0.10;
      const gain = level * (isKey ? 0.82 + 0.25 * tone[6] : 1);
      for (let i = 0; i < count; i++) {
        const t = i / SR;
        const phase = omega * t;
        const amplitude = t < gate ? envelope(t) : releaseLevel * (1 - ease((t - gate) * releaseRate));
        const drift = sin(phaseOffset + t * (isKey ? 1.78 : 0.54));
        // Tine harmonics follow the slow envelope too, with no separate hammer transient.
        const wave = isKey
          ? 0.86 * sin(phase + brightness * sin(phase * 2.007))
            + 0.12 * sin(phase * 2.001) + 0.048 * sin(phase * 4.003)
          : 0.56 * sin(phase + 0.11 * drift)
            + 0.34 * sin(phase * (1 + spread) + phaseOffset) + air * sin(phase * 1.999);
        const value = wave * gain * amplitude;
        left[start + i] += l * value * (1 + 0.11 * drift);
        right[start + i] += r * value * (1 - 0.11 * drift);
        send[start + i] += value * room;
      }
    }

    for (let at = 0, phrase = 0; at < seconds - 3.4; at += stepLength, phrase++) {
      const chord = chords[phrase % chords.length];
      chord.forEach((note, i) => {
        swell(note, at + i * 0.16, stepLength + 0.75, (i - 2) * 0.25, i === 0 ? 0.17 : 0.088, false);
      });
      const answer = phrase % 2 ? [3, 1, 4] : [2, 4, 3];
      answer.forEach((degree, i) => {
        const octave = i === 2 && rng() > 0.72 ? 12 : 0;
        swell(chord[degree] + octave, at + 0.9 + i * (stepLength * 0.23) + rng() * 0.62,
          5.1 + rng() * 1.45, (i - 1) * 0.32, 0.25 - i * 0.036, true);
      });
    }

    // A damped four-line feedback network builds a wide, long reverb tail.
    const tank = [0.0893, 0.1277, 0.1733, 0.2111].map(time => ({
      buffer: new Float32Array(Math.round(time * SR)), position: 0, damped: 0,
      feedback: 10 ** (-3 * time / 6.8),
    }));
    const preDelay = Math.round(0.046 * SR);
    const fadeFrames = 1.4 * SR;
    const spread = [0.50, -0.47, 0.37, -0.39];
    let peak = 0;
    for (let i = 0; i < frames; i++) {
      const input = i >= preDelay ? send[i - preDelay] : 0;
      let sum = 0;
      for (let j = 0; j < tank.length; j++) {
        const line = tank[j];
        line.damped += 0.23 * (line.buffer[line.position] - line.damped);
        sum += line.damped;
      }
      for (let j = 0; j < tank.length; j++) {
        const line = tank[j];
        line.buffer[line.position] = input * spread[j] + (0.5 * sum - line.damped) * line.feedback;
        line.position++;
        if (line.position === line.buffer.length) line.position = 0;
      }
      const wetL = 0.72 * tank[0].damped - 0.51 * tank[2].damped + 0.31 * tank[1].damped;
      const wetR = 0.72 * tank[3].damped - 0.51 * tank[1].damped + 0.31 * tank[2].damped;
      const fade = i < frames - fadeFrames ? 1 : ease((frames - i) / fadeFrames);
      left[i] = (0.63 * left[i] + 1.28 * wetL) * fade;
      right[i] = (0.63 * right[i] + 1.28 * wetR) * fade;
      const localPeak = abs(left[i]) > abs(right[i]) ? abs(left[i]) : abs(right[i]);
      if (localPeak > peak) peak = localPeak;
    }
    return encodeWave(left, right, Math.min(1.08, 0.78 / Math.max(peak, 0.001)));
  }

  function render(plan, style, seconds, seed) {
    if (style === AMBIENT) return renderAmbient(plan.controls, seconds, seed);
    if (!plan.profile) {
      const rng = random(Math.imul(seed, 0x9e3779b9));
      return TextureMusic.render(plan.controls, 1, seconds, seed, [-4, -2, 0, 2, 4][floor(rng() * 5)]);
    }
    const mix = renderRhythm(plan, style, seconds, seed);
    const [{left, right}] = mix.tracks.values();
    return encodeWave(left, right, mix.gain);
  }

  function isDrum(type) {
    return type === "kick" || type === "snare" || type === "hat";
  }

  function renderRhythm(plan, style, seconds, seed, allocateBuffer) {
    const profile = plan.profile;
    const rng = random(seed ^ 0xae137);
    const frames = Math.ceil((seconds + 2.4) * SR);
    const names = allocateBuffer ? ["drums", "bass", "lead", "fx"] : ["mix"];
    const tracks = new Map(names.map(name => {
      const buffer = allocateBuffer?.(frames, SR);
      const left = buffer ? buffer.getChannelData(0) : new Float32Array(frames);
      const right = buffer ? buffer.getChannelData(1) : new Float32Array(frames);
      return [name, {buffer, left, right, aux: new Float32Array(frames), averageL: 0, averageR: 0}];
    }));
    const slot = plan.stepDuration;
    const level = profile.texture;
    const dub = style === DEEP_DUB;
    const chip = style === CHIPTUNE;
    const byte = style === BYTEBEAT;

    function voice(event, pan, send, wave, ramp = 0.003) {
      const name = !allocateBuffer ? "mix" : isDrum(event.type) ? "drums" : event.type;
      const {left, right, aux} = tracks.get(name);
      const start = Math.round(event.at * SR);
      const length = Math.min(Math.round(event.length * SR), frames - start);
      const l = Math.sqrt((1 - pan) * 0.5), r = Math.sqrt((1 + pan) * 0.5);
      for (let i = 0; i < length; i++) {
        const t = i / SR;
        const edge = Math.min(1, t / ramp, (length - i) / 180);
        const value = wave(t, i) * edge * event.gain;
        left[start + i] += l * value;
        right[start + i] += r * value;
        aux[start + i] += send * value;
      }
    }

    function coloredNoise(frequency, q) {
      const omega = TAU * frequency / SR;
      const alpha = sin(omega) / (2 * q);
      const gain = alpha / (1 + alpha), a1 = -2 * Math.cos(omega) / (1 + alpha);
      const a2 = (1 - alpha) / (1 + alpha);
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      return () => {
        const x = rng() * 2 - 1;
        const y = gain * (x - x2) - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        return y;
      };
    }

    for (const event of plan.score) {
      const {type, note, length, bar, step, variant} = event;
      const curve = plan.controls[Math.min(plan.controls.length - 1, floor(event.at / CONTROL_SECONDS))];
      const edge = clamp(0.34 + 1.28 * curve[3] + profile.variation[3] * 0.7, 0.35, 1.2);
      const pan = (rng() - 0.5) * (style === BREAKCORE ? 0.33 : 0.63);
      if (type === "kick") {
        voice(event, 0, 0.025, t => {
          const phase = TAU * ((dub ? 45 : 54) * t + 3.5 * (1 - exp(-57 * t)));
          const snap = sin(phase * 2.7) * exp(-155 * t);
          return 0.75 * tanh(1.45 * sin(phase)) * exp(-(dub ? 12 : 16) * t) + 0.15 * snap;
        }, 0.0011);
      } else if (type === "snare") {
        const brittle = coloredNoise(2480 + 420 * variant, 0.58);
        const body = coloredNoise(540 + 180 * variant, 0.85);
        voice(event, pan, dub ? 0.42 : 0.14, t => {
          const filament = sin(TAU * (173 * t + 0.82 * (1 - exp(-90 * t))));
          const wires = 0.69 * brittle() + 0.42 * body();
          return 0.51 * wires * exp(-(variant > 1 ? 36 : 21) * t) +
            0.29 * filament * exp(-38 * t) + 0.037 * (2 * rng() - 1) * exp(-150 * t);
        }, 0.001);
      } else if (type === "hat") {
        const band = coloredNoise(5360 + 2940 * edge + 310 * (step % 4), 0.88);
        voice(event, pan * 2, 0.24, t =>
          (band() + 0.14 * sin(TAU * 5423 * t)) * 0.24 * exp(-(step % 4 === 2 ? 43 : 72) * t), 0.001);
      } else if (type === "fx") {
        const frequency = (dub ? 420 : 890) + rng() * 1270;
        const band = coloredNoise(frequency, 1.1 + curve[5] * 1.6);
        voice(event, pan * 2.4, dub ? 0.64 : 0.38, (t, i) => {
          const progress = t / length;
          const envelope = variant === 0 ? progress ** 1.5 : (1 - progress) ** 2;
          const phase = TAU * (frequency * t + (variant === 0 ? 480 : -640) * t * t);
          const tone = chip ? Math.sign(sin(phase)) * 0.08 : sin(phase) * 0.08;
          const fragments = variant === 2 && (i >> 8) % 5 > 2 ? 0.16 : 1;
          return 0.5 * fragments * (0.24 * band() + tone) * envelope;
        }, 0.005);
      } else if (type === "bass") {
        const frequency = midi(note);
        const decay = dub ? 2.8 : 4.1;
        voice(event, 0, dub ? 0.15 : 0.08, t => {
          const phase = TAU * frequency * t;
          const primary = sin(phase + (0.22 + edge * 0.23) * exp(-11 * t) * sin(phase * 2));
          const octave = sin(phase * 2.002);
          const body = tanh(primary * (chip ? 2.25 : 1.2) + 0.28 * octave);
          const duck = step % 4 === 0 ? 0.6 + 0.4 * (1 - exp(-27 * t)) : 1;
          return (0.31 * body + 0.10 * octave) * duck * exp(-decay * t);
        }, 0.009);
      } else {
        const frequency = midi(note);
        const wobble = rng() * TAU;
        const stepped = Math.ceil((9 - 4 * edge) * 3);
        const duty = [0.24, 0.36, 0.175, 0.45][variant % 4];
        const mask = [63, 43, 55, 93][variant % 4];
        const decay = dub ? (variant === 4 ? 15 : 6.8) : chip ? 6.7 : byte ? 8.8 : 7.6;
        const gain = dub ? 0.23 : chip ? 0.29 : byte ? 0.36 : 0.25;
        const echo = dub ? 0.76 : chip ? 0.19 : byte ? 0.22 : 0.32;
        voice(event, pan, echo, (t, i) => {
          const phase = TAU * frequency * t;
          let signal;
          if (chip) {
            const cycle = (t * frequency) % 1;
            const pulse = cycle < duty ? 1 - duty : -duty;
            signal = 0.73 * pulse + 0.22 * (1 - 4 * Math.abs(cycle - 0.5)) + 0.15 * sin(phase * 1.997);
          } else if (byte) {
            const held = floor(i / stepped) * stepped / SR;
            const tick = floor(held * 10400 * (frequency / 261.63));
            const shift = 6 + ((bar + variant) % 3);
            const a = (tick * (3 + ((tick >> shift) & 7)) ^ (tick >> 3)) & mask;
            const b = ((tick >> 2) | ((tick * 3) >> (5 + (step % 2)))) & 31;
            signal = 0.49 * (a / mask - 0.5) + 0.37 * (b / 31 - 0.5) + 0.31 * sin(phase);
          } else {
            const ratio = dub ? 1.005 : 1.997;
            const index = (0.5 + edge * (dub ? 0.40 : 1.26)) * exp(-7 * t);
            signal = 0.76 * sin(phase + index * sin(phase * ratio + wobble))
              + 0.19 * sin(phase * 2.002) * exp(-6 * t);
          }
          return signal * gain * exp(-decay * t);
        }, dub ? 0.009 : 0.004);
      }
    }

    const delayA = Math.round(slot * (byte ? 2 : 3) * SR);
    const delayB = Math.round(slot * (dub ? 6.02 : chip ? 4 : 5) * SR);
    const feedback = (dub ? 0.54 : 0.21) + level[8] * 0.035;
    const damp = 0.14 + level[3] * 0.15;
    const room = dub ? 0.64 : 0.37;
    const channels = [...tracks.values()];
    for (const track of channels) {
      const {left, right, aux} = track;
      let carry = 0;
      for (let i = 0; i < frames; i++) {
        const a = i >= delayA ? aux[i - delayA] : 0;
        const b = i >= delayB ? aux[i - delayB] : 0;
        carry += damp * (a + 0.44 * b - carry);
        aux[i] += feedback * carry;
        left[i] += carry * room + 0.12 * b;
        right[i] += carry * room + 0.22 * a - 0.09 * b;
      }
      delete track.aux;
    }

    // Apply the full mix's saturation to each stem at the same point in time.
    // Once printed into the stems, moving one track fader keeps the others steady.
    const fadeIn = 0.032 * SR, fadeOut = 0.78 * SR;
    let energy = 0, peak = 0, subsetPeak = 0;
    for (let i = 0; i < frames; i++) {
      let sumL = 0, sumR = 0;
      for (const track of channels) {
        sumL += track.left[i];
        sumR += track.right[i];
      }
      const curveL = abs(sumL) > 1e-8 ? tanh(sumL * 1.04) / sumL : 1.04;
      const curveR = abs(sumR) > 1e-8 ? tanh(sumR * 1.04) / sumR : 1.04;
      const fade = min(i / fadeIn, (frames - i) / fadeOut, 1);
      let mixedL = 0, mixedR = 0, absoluteL = 0, absoluteR = 0;
      for (const track of channels) {
        const l = track.left[i] * curveL, r = track.right[i] * curveR;
        track.averageL += (l - track.averageL) * 0.0023;
        track.averageR += (r - track.averageR) * 0.0023;
        const dryL = (l - track.averageL) * fade, dryR = (r - track.averageR) * fade;
        track.left[i] = dryL;
        track.right[i] = dryR;
        mixedL += dryL;
        mixedR += dryR;
        absoluteL += abs(dryL);
        absoluteR += abs(dryR);
      }
      peak = max(peak, abs(mixedL), abs(mixedR));
      subsetPeak = max(subsetPeak, (absoluteL + abs(mixedL)) * 0.5, (absoluteR + abs(mixedR)) * 0.5);
      energy += (mixedL ** 2 + mixedR ** 2) * 0.5;
    }
    const gain = Math.min(2.4, 0.154 / Math.max(0.001, Math.sqrt(energy / frames)),
      0.90 / Math.max(0.001, peak), 0.98 / Math.max(0.001, subsetPeak));
    return {tracks, gain, frames, seconds: frames / SR};
  }

  function exportMix(mix, levels) {
    const left = new Float32Array(mix.frames), right = new Float32Array(mix.frames);
    for (const [name, track] of mix.tracks) {
      const level = levels.get(name);
      if (!level) continue;
      for (let i = 0; i < mix.frames; i++) {
        left[i] += track.left[i] * level;
        right[i] += track.right[i] * level;
      }
    }
    return encodeWave(left, right, mix.gain);
  }

  function encodeWave(left, right, gain) {
    const wave = new DataView(new ArrayBuffer(44 + left.length * 4));
    const tag = (offset, value) => [...value].forEach((character, i) => wave.setUint8(offset + i, character.charCodeAt(0)));
    tag(0, "RIFF"); wave.setUint32(4, wave.byteLength - 8, true);
    tag(8, "WAVEfmt "); wave.setUint32(16, 16, true);
    wave.setUint16(20, 1, true); wave.setUint16(22, 2, true);
    wave.setUint32(24, SR, true); wave.setUint32(28, SR * 4, true);
    wave.setUint16(32, 4, true); wave.setUint16(34, 16, true);
    tag(36, "data"); wave.setUint32(40, left.length * 4, true);
    for (let i = 0; i < left.length; i++) {
      wave.setInt16(44 + i * 4, left[i] * 32767 * gain, true);
      wave.setInt16(46 + i * 4, right[i] * 32767 * gain, true);
    }
    return new Uint8Array(wave.buffer);
  }

  function tagWave(wav, info, level) {
    const encoder = new TextEncoder();
    const tags = Object.entries(info).map(([id, text]) => {
      const bytes = encoder.encode(text);
      const size = bytes.length + 1;
      return {id, bytes, size, paddedSize: size + (size % 2)};
    });
    const listSize = 4 + tags.reduce((sum, tag) => sum + 8 + tag.paddedSize, 0);
    const output = new Uint8Array(wav.length + 8 + listSize);
    output.set(wav);
    const view = new DataView(output.buffer);
    view.setUint32(4, output.length - 8, true);
    if (level !== 1) {
      const end = 44 + view.getUint32(40, true);
      for (let offset = 44; offset < end; offset += 2) {
        view.setInt16(offset, Math.round(view.getInt16(offset, true) * level), true);
      }
    }
    output.set(encoder.encode("LIST"), wav.length);
    view.setUint32(wav.length + 4, listSize, true);
    output.set(encoder.encode("INFO"), wav.length + 8);
    let offset = wav.length + 12;
    for (const {id, bytes, size, paddedSize} of tags) {
      output.set(encoder.encode(id), offset);
      view.setUint32(offset + 4, size, true);
      output.set(bytes, offset + 8);
      offset += 8 + paddedSize;
    }
    return output;
  }

  return {loadModel, compose, render, renderRhythm, exportMix, tagWave, isDrum, STYLES, TEXTURE, AMBIENT,
    PARAMETERS, MODEL_BYTES, CONTROL_SECONDS,
    LEGACY_BYTES: TextureMusic.MODEL_BYTES};
})();

if (typeof module === "object" && module.exports) module.exports = Music;
