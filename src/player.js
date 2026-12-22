"use strict";

const $ = id => document.getElementById(id);
const audio = $("audio");
const seek = $("seek");
const styleInput = $("style");
const lengthInput = $("duration");
const seedInput = $("seed");
const volumeInput = $("volume");
const volumeKnob = $("volume-knob");
const formatNumber = value => Number(value).toLocaleString("en-US");
const laneNames = [
  ["kick", "Kick"], ["snare", "Snare"], ["hat", "Hi-hat"],
  ["bass", "Bass"], ["lead", "Melody"], ["fx", "FX"],
];
const lanes = new Map();
const stepLabels = Array.from({length: 16}, (_, index) => {
  const label = document.createElement("span");
  label.textContent = index + 1;
  $("step-labels").append(label);
  return label;
});
for (const [kind, name] of laneNames) {
  const label = document.createElement("span");
  label.className = "lane-label";
  label.dataset.kind = kind;
  label.textContent = name;
  const track = document.createElement("div");
  track.className = "track";
  track.dataset.kind = kind;
  if (kind === "bass" || kind === "lead") track.classList.add("pitched");
  const row = document.createElement("div");
  row.className = "lane";
  row.append(label, track);
  $("roll").insertBefore(row, $("roll-overlay"));
  lanes.set(kind, {label, track});
}
for (const [id, name] of Music.STYLES) styleInput.add(new Option(name, id));
$("limits").textContent = "Song length " + lengthInput.min + "–" + lengthInput.max
  + " seconds · Seed " + formatNumber(seedInput.min) + "–" + formatNumber(seedInput.max);

let model, audioUrl;
let take;
let seconds = lengthInput.valueAsNumber;
let renderVersion = 0;
let sequence;
let playheadFrame;
let outputContext, outputGain;
let volumeDrag;

function updateVolume() {
  const value = volumeInput.valueAsNumber;
  volumeKnob.style.setProperty("--knob-angle", (-135 + 2.7 * value) + "deg");
  volumeInput.setAttribute("aria-valuetext", value + " percent");
  $("volume-value").textContent = value + "%";
  if (outputGain) outputGain.gain.setTargetAtTime(value / 100, outputContext.currentTime, 0.015);
  else audio.volume = value / 100;
}

volumeInput.addEventListener("input", updateVolume);
volumeInput.addEventListener("pointerdown", event => {
  if (event.button !== 0 || volumeDrag) return;
  event.preventDefault();
  volumeInput.focus({preventScroll: true});
  volumeInput.setPointerCapture(event.pointerId);
  volumeDrag = {id: event.pointerId, x: event.clientX, y: event.clientY, value: volumeInput.valueAsNumber};
});
volumeInput.addEventListener("pointermove", event => {
  if (volumeDrag?.id !== event.pointerId) return;
  const travel = event.clientX - volumeDrag.x + volumeDrag.y - event.clientY;
  volumeInput.value = Math.max(0, Math.min(100, Math.round(volumeDrag.value + travel)));
  updateVolume();
});
volumeInput.addEventListener("lostpointercapture", () => { volumeDrag = undefined; });

function unlockVolume() {
  // A GainNode also controls volume on iOS, where the media element may leave volume to the device.
  if (!outputGain && typeof AudioContext === "function") {
    let context;
    try {
      context = new AudioContext();
      const gain = context.createGain();
      gain.gain.value = volumeInput.valueAsNumber / 100;
      context.createMediaElementSource(audio).connect(gain).connect(context.destination);
      audio.volume = 1;
      outputContext = context;
      outputGain = gain;
    } catch {
      context?.close().catch(() => {});
      updateVolume();
    }
  }
  return outputContext?.state === "running" ? undefined : outputContext?.resume();
}

async function modelBytes(hash) {
  const encoded = /^#t=([A-Za-z0-9_-]{1,2200})$/.exec(hash)?.[1];
  if (!encoded) {
    throw new Error(hash ? "Scan an updated QR Music code to load these sounds."
        : "Open the QR Music code with your iPhone Camera to load the model.");
  }
  if (typeof DecompressionStream !== "function") {
    throw new Error("Open this link in an up-to-date version of Safari or Chrome.");
  }
  const input = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")),
      ch => ch.charCodeAt(0));
  const reader = new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const bytes = new Uint8Array(Music.MODEL_BYTES);
  let offset = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      throw new Error("This link contains an unsupported model.");
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== bytes.length && offset !== Music.LEGACY_BYTES) {
    throw new Error("The model is incomplete. Scan the full-size QR again.");
  }
  return bytes.subarray(0, offset);
}

function drawShareQR(hash) {
  const canvas = $("model-qr");
  try {
    const qr = qrcode(0, "M");
    qr.addData(playerAddress + hash, "Byte");
    qr.make();
    const count = qr.getModuleCount(), size = 7, border = 4;
    canvas.width = canvas.height = (count + border * 2) * size;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#111";
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        if (qr.isDark(y, x)) ctx.fillRect((x + border) * size, (y + border) * size, size, size);
      }
    }
    canvas.hidden = false;
  } catch {
    canvas.hidden = true;
  }
}

function drawTexture() {
  const plan = take.controls;
  if (plan.length === 0) return;
  const canvas = $("texture");
  const {width, height} = canvas;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#c8ccc3";
  for (let row = 1; row < 4; row++) {
    ctx.beginPath();
    ctx.moveTo(0, row * height / 4);
    ctx.lineTo(width, row * height / 4);
    ctx.stroke();
  }
  const traces = [[5, "#4b6256", 1], [6, "#935043", 1], [3, "#58788b", 1.7], [8, "#84723f", 1]];
  ctx.lineWidth = 2.3;
  const end = Math.min(plan.length, Math.ceil(seconds / Music.CONTROL_SECONDS));
  traces.forEach(([feature, color, gain]) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    plan.slice(0, end).forEach((row, i) => {
      const x = i / (end - 1) * (width - 1);
      const y = (height - 16) * (1 - Math.min(1, row[feature] * gain)) + 8;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  });
  const at = Math.min(width - 1, (audio.currentTime || 0) / seconds * width);
  ctx.strokeStyle = "#202820";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(at, 0);
  ctx.lineTo(at, height);
  ctx.stroke();
}

function pitchName(note) {
  const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  return names[note % 12] + (Math.floor(note / 12) - 1);
}

function showSequence(style) {
  $("texture-preview").hidden = Boolean(take.profile);
  $("sequencer").hidden = !take.profile;
  const volumeSlot = $(take.profile ? "sequence-volume" : "texture-volume");
  if (volumeKnob.parentElement !== volumeSlot) volumeSlot.append(volumeKnob);
  const ambient = style === Music.AMBIENT;
  $("texture-grain").textContent = ambient ? "Keys" : "Grain";
  $("texture-decay").textContent = ambient ? "Space" : "Decay";
  $("texture").setAttribute("aria-label", ambient ? "Ambient tone, keys, air, and space over time"
    : "Learned texture controls over time");
  if (sequence) stepLabels[sequence.step]?.classList.remove("active");
  sequence = undefined;
  if (!take.profile) return;

  const barLength = take.stepDuration * 16;
  const bars = Array.from({length: Math.ceil(seconds / barLength)}, () => []);
  const registers = new Map();
  for (const kind of ["bass", "lead"]) {
    const pitches = take.score.filter(event => event.type === kind).map(event => event.note);
    const low = pitches.length ? Math.min(...pitches) : 36;
    const high = pitches.length ? Math.max(...pitches) : 48;
    const range = document.createElement("small");
    range.textContent = low === high ? pitchName(low) : pitchName(low) + "–" + pitchName(high);
    const {label, track} = lanes.get(kind);
    label.replaceChildren(kind === "bass" ? "Bass" : "Melody", range);
    const rows = Math.max(5, high - low + 1);
    track.style.setProperty("--pitches", rows);
    registers.set(kind, {high, rows});
  }

  for (const event of take.score) {
    bars[event.bar]?.push({event, carry: false});
    // Held notes can cross a bar line. The next bar shows the remainder of
    // the same note, without a second onset mark.
    if (event.note !== undefined && event.at + event.length > (event.bar + 1) * barLength) {
      bars[event.bar + 1]?.push({event, carry: true});
    }
  }
  sequence = {bars, registers, barLength, bar: -1, step: -1, notes: []};
  $("sequence-tempo").textContent = take.profile.bpm + " BPM · 16 steps";
}

function drawBar(bar) {
  sequence.bar = bar;
  sequence.notes = [];
  const start = bar * sequence.barLength;
  for (const {track} of lanes.values()) track.replaceChildren();
  for (const {event, carry} of sequence.bars[bar]) {
    const {track} = lanes.get(event.type);
    const register = sequence.registers.get(event.type);
    const exactStep = (event.at - start) / take.stepDuration;
    // Keep human timing inside the written step. Ratchets still occupy
    // separate marks within that step, and glow at their actual audio time.
    const position = carry ? 0 : Math.min(event.step + 0.96, Math.max(event.step, exactStep));
    const left = position * 100 / 16;
    const note = document.createElement("span");
    note.className = "note";
    note.dataset.kind = event.type;
    note.dataset.step = String(event.step + 1);
    note.style.left = left + "%";
    let markWidth = event.type === "fx" ? 2.5 : 1.7;
    if (register) {
      const row = register.high - event.note;
      note.dataset.pitch = String(event.note);
      note.style.top = (row + 0.10) * (100 / register.rows) + "%";
      note.style.height = Math.max(3.5, 82 / register.rows) + "%";
      const end = (event.at + event.length - start) * 100 / sequence.barLength;
      markWidth = Math.max(1, end - left);
      note.title = pitchName(event.note) + (carry ? " held from the previous bar" : " · step " + (event.step + 1));
    } else {
      note.style.top = "25%";
      note.style.height = "52%";
      note.title = "Step " + (event.step + 1);
    }
    note.style.width = Math.min(100 - left, markWidth) + "%";
    track.append(note);
    sequence.notes.push({event, note});
  }
  const label = "Bar " + (bar + 1) + " of " + sequence.bars.length;
  $("sequence-bar").textContent = label;
  $("roll-description").textContent = label + ". Black kick, snare, and hi-hat ticks, green bass, "
    + "red melody, and purple sound effects. Marks show the notes and drum hits used to render this take.";
}

function drawSequence(at) {
  const position = Math.min(seconds - 0.0001, at);
  const bar = Math.floor(position / sequence.barLength);
  const progress = (position / sequence.barLength - bar) * 100;
  if (sequence.bar !== bar) drawBar(bar);
  const step = Math.min(15, Math.floor(progress * 16 / 100));
  if (step !== sequence.step) {
    stepLabels[sequence.step]?.classList.remove("active");
    stepLabels[step].classList.add("active");
    sequence.step = step;
    $("roll-step").style.left = step * 6.25 + "%";
  }
  $("roll-playhead").style.left = progress + "%";
  for (const {event, note} of sequence.notes) {
    const length = event.note === undefined ? Math.min(event.length, take.stepDuration * 0.75) : event.length;
    note.classList.toggle("active", at >= event.at && at < event.at + length);
  }
}

function advancePlayhead() {
  if (audio.paused || audio.ended || !sequence) return;
  drawSequence(audio.currentTime);
  playheadFrame = requestAnimationFrame(advancePlayhead);
}

function updateTime() {
  const position = audio.currentTime || 0;
  const elapsed = Math.floor(position);
  $("time").textContent = Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2, "0");
  if (!seek.disabled) seek.value = position;
  if (sequence && (audio.paused || audio.ended)) drawSequence(position);
  if (take && !take.profile) drawTexture();
}

function notify(message = "") {
  $("notice").hidden = !message;
  $("notice").textContent = message;
}

async function newTake() {
  if (!model || !lengthInput.reportValidity() || !seedInput.reportValidity()) return;
  const version = ++renderVersion;
  const style = Number(styleInput.value);
  const seed = seedInput.valueAsNumber;
  const duration = lengthInput.valueAsNumber;
  audio.pause();
  $("play").disabled = true;
  seek.disabled = true;
  $("take").textContent = "Rendering audio…";
  $("download").hidden = true;
  notify();
  await new Promise(resolve => setTimeout(resolve, 25));
  if (version !== renderVersion) return;
  const nextTake = Music.compose(model, style, seed, duration);
  const wav = Music.render(nextTake, style, duration, seed);
  take = nextTake;
  seconds = duration;
  showSequence(style);
  const url = URL.createObjectURL(new Blob([wav], {type: "audio/wav"}));
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = url;
  audio.src = url;
  seek.value = 0;
  $("play").disabled = false;
  $("download").href = url;
  const name = Music.STYLES.get(style);
  $("download").download = "qr-music-" + name.toLowerCase().replaceAll(" ", "-") + "-" + seed + ".wav";
  $("download").hidden = false;
  $("take").textContent = name + " · " + seconds + " seconds · Seed " + formatNumber(seed);
  updateTime();
}

$("play").addEventListener("click", async () => {
  if (audio.paused || audio.ended) {
    if (audio.ended) audio.currentTime = 0;
    try {
      const resumed = unlockVolume();
      await Promise.all([resumed, audio.play()]);
    } catch {
      audio.pause();
      notify("Tap Play again, or save this take as a WAV.");
    }
  } else {
    audio.pause();
  }
});
audio.addEventListener("loadedmetadata", () => {
  if (Number.isFinite(audio.duration)) {
    seek.max = audio.duration;
    seek.disabled = false;
    updateTime();
  }
});
audio.addEventListener("timeupdate", updateTime);
for (const name of ["play", "pause", "ended"]) {
  audio.addEventListener(name, () => {
    $("play").textContent = audio.paused || audio.ended ? "Play" : "Pause";
    cancelAnimationFrame(playheadFrame);
    if (name === "play") advancePlayhead();
    else updateTime();
  });
}
seek.addEventListener("input", () => { audio.currentTime = Number(seek.value); });
for (const id of ["style", "duration", "seed"]) $(id).addEventListener("change", newTake);
$("variation").addEventListener("click", () => {
  const seed = seedInput.valueAsNumber;
  const min = Number(seedInput.min);
  seedInput.value = seed >= min && seed < Number(seedInput.max) ? seed + 1 : min;
  newTake();
});

async function start() {
  const liveHash = location.hash;
  const hash = liveHash || previewHash;
  ++renderVersion;
  audio.pause();
  $("player").hidden = true;
  $("loading").hidden = false;
  $("loading").textContent = "Reading the sound model…";
  try {
    const bytes = await modelBytes(hash);
    if (location.hash !== liveHash) return;
    model = Music.loadModel(bytes);
    for (const option of styleInput.options) {
      const id = Number(option.value);
      option.disabled = !model.modes && id !== Music.TEXTURE && id !== Music.AMBIENT;
    }
    if (!model.modes) styleInput.value = Music.TEXTURE;
    const packedLabel = formatNumber(Math.floor(hash.slice(3).length * 3 / 4)) + " bytes";
    $("packed-size").textContent = packedLabel;
    $("model-status").textContent = "Model loaded · " + packedLabel + " compressed";
    $("parameters").textContent = model.modes ? Music.STYLES.size + " sound styles"
      : formatNumber(Music.PARAMETERS) + " neural weights";
    $("loading").hidden = true;
    $("player").hidden = false;
    drawShareQR(hash);
    await newTake();
  } catch (error) {
    if (location.hash !== liveHash) return;
    $("player").hidden = true;
    $("loading").hidden = false;
    $("loading").textContent = error instanceof DOMException
      ? "The QR model could not be read. Scan the full-size QR image again." : error.message;
  }
}

window.addEventListener("hashchange", start);
start();
