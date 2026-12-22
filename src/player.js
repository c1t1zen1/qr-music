"use strict";

const $ = id => document.getElementById(id);
const audio = $("audio");
const seek = $("seek");
const styleInput = $("style");
const lengthInput = $("duration");
const seedInput = $("seed");
const download = $("download");
const formatNumber = value => Number(value).toLocaleString("en-US");
const trackGroups = [
  ["drums", "Drums", [["kick", "Kick"], ["snare", "Snare"], ["hat", "Hi-hat"]]],
  ["bass", "Bass", [["bass", "Bass"]]],
  ["lead", "Melody", [["lead", "Melody"]]],
  ["fx", "FX", [["fx", "FX"]]],
];
const trackLevels = new Map(trackGroups.map(([id]) => [id, 1]));
const lanes = new Map();
const stepLabels = Array.from({length: 16}, (_, index) => {
  const label = document.createElement("span");
  label.textContent = index + 1;
  $("step-labels").append(label);
  return label;
});
for (const [id, title, rows] of trackGroups) {
  const group = document.createElement("div");
  group.className = "lane-group";
  group.dataset.track = id;
  const labels = document.createElement("div");
  const tracks = document.createElement("div");
  labels.setAttribute("aria-hidden", "true");
  tracks.setAttribute("aria-hidden", "true");
  if (rows.length > 1) labels.className = tracks.className = "lane-stack";
  for (const [kind, name] of rows) {
    const label = document.createElement("span");
    label.className = "lane-label";
    label.dataset.kind = kind;
    label.textContent = name;
    const track = document.createElement("div");
    track.className = "track";
    track.dataset.kind = kind;
    if (kind === "bass" || kind === "lead") track.classList.add("pitched");
    labels.append(label);
    tracks.append(track);
    lanes.set(kind, {label, track});
  }
  const knob = createKnob(title + " volume", value => changeTrackLevel(id, value));
  group.append(labels, knob, tracks);
  $("roll").insertBefore(group, $("roll-overlay"));
}
for (const [id, name] of Music.STYLES) styleInput.add(new Option(name, id));
$("limits").textContent = "Song length " + lengthInput.min + "–" + lengthInput.max
  + " seconds · Seed " + formatNumber(seedInput.min) + "–" + formatNumber(seedInput.max);

let model, audioUrl, downloadUrl;
let take, stems, takeName, takeSeed;
let seconds = lengthInput.valueAsNumber;
let renderVersion = 0;
let sequence;
let playheadFrame;
let outputContext, outputGain;
let droneVolume = 1;
let startRequest = 0;
$("texture-volume").append(createKnob("Playback volume", value => {
  droneVolume = value;
  if (outputGain) setGain(outputGain, value);
  else audio.volume = value;
}));

function createKnob(name, setLevel) {
  const knob = $("volume-control").content.firstElementChild.cloneNode(true);
  const input = knob.querySelector("input");
  const display = knob.querySelector(".volume-value");
  let drag;
  input.setAttribute("aria-label", name);
  const update = () => {
    const value = input.valueAsNumber;
    knob.style.setProperty("--knob-angle", (-135 + 2.7 * value) + "deg");
    input.setAttribute("aria-valuetext", value + " percent");
    display.textContent = value + "%";
    setLevel(value / 100);
  };
  input.addEventListener("input", update);
  input.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    input.focus({preventScroll: true});
    input.setPointerCapture(event.pointerId);
    drag = {id: event.pointerId, x: event.clientX, y: event.clientY, value: input.valueAsNumber};
  });
  input.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const travel = event.clientX - drag.x + drag.y - event.clientY;
    input.value = Math.max(0, Math.min(100, Math.round(drag.value + travel)));
    update();
  });
  input.addEventListener("lostpointercapture", () => { drag = undefined; });
  return knob;
}

function setGain(node, level) {
  const now = outputContext.currentTime;
  node.gain.cancelAndHoldAtTime?.(now);
  node.gain.setTargetAtTime(level, now, 0.015);
}

function changeTrackLevel(name, value) {
  trackLevels.set(name, value);
  const channel = stems?.channels.get(name);
  if (channel) setGain(channel.gain, value * stems.mix.gain);
}

function context() {
  outputContext ??= new AudioContext();
  return outputContext;
}

function unlockDrone() {
  // Route through a GainNode so phone browsers use the same volume control.
  if (!outputGain && typeof AudioContext === "function") {
    try {
      const engine = context();
      const gain = engine.createGain();
      gain.gain.value = droneVolume;
      engine.createMediaElementSource(audio).connect(gain).connect(engine.destination);
      audio.volume = 1;
      outputGain = gain;
    } catch {
      audio.volume = droneVolume;
    }
  }
  return outputGain && outputContext.state !== "running" ? outputContext.resume() : undefined;
}

function playing() {
  return stems ? stems.channels.size > 0 : !audio.paused && !audio.ended;
}

function position() {
  if (!stems) return audio.currentTime || 0;
  if (!playing()) return stems.offset;
  return Math.min(stems.mix.seconds, stems.offset + Math.max(0, outputContext.currentTime - stems.start));
}

function stopChannels() {
  const channels = stems.channels;
  stems.channels = new Map();
  for (const {source, gain} of channels.values()) {
    source.onended = null;
    source.stop();
    source.disconnect();
    gain.disconnect();
  }
}

function stopPlayback() {
  startRequest++;
  if (stems && playing()) {
    stems.offset = position();
    stopChannels();
  } else if (!stems) audio.pause();
}

function startChannels() {
  const {mix, offset} = stems;
  const engine = context();
  const start = engine.currentTime + 0.020;
  const channels = new Map();
  stems.start = start;
  for (const [name, {buffer}] of mix.tracks) {
    const source = engine.createBufferSource();
    source.buffer = buffer;
    const gain = engine.createGain();
    gain.gain.value = trackLevels.get(name) * mix.gain;
    source.connect(gain).connect(engine.destination);
    channels.set(name, {source, gain});
  }
  stems.channels = channels;
  const first = channels.values().next().value.source;
  first.onended = () => {
    if (stems?.channels !== channels) return;
    stems.offset = mix.seconds;
    stopChannels();
    refreshTransport();
  };
  for (const {source} of channels.values()) source.start(start, offset);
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
  const at = Math.min(width - 1, position() / seconds * width);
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
  const drumCells = new Map();
  for (const {track} of lanes.values()) track.replaceChildren();
  for (const {event, carry} of sequence.bars[bar]) {
    const {track} = lanes.get(event.type);
    const register = sequence.registers.get(event.type);
    const drum = Music.isDrum(event.type);
    const cellKey = event.type + ":" + event.step;
    if (drum && drumCells.has(cellKey)) {
      drumCells.get(cellKey).events.push(event);
      continue;
    }
    const exactStep = (event.at - start) / take.stepDuration;
    const step = carry ? 0 : drum ? event.step : Math.min(event.step + 0.96, Math.max(event.step, exactStep));
    const left = step * 100 / 16;
    const note = document.createElement("span");
    note.className = drum ? "note drum-step" : "note";
    note.dataset.kind = event.type;
    note.dataset.step = String(event.step + 1);
    note.style.left = left + "%";
    let markWidth = 2.5;
    if (register) {
      const row = register.high - event.note;
      note.dataset.pitch = String(event.note);
      note.style.top = (row + 0.10) * (100 / register.rows) + "%";
      note.style.height = Math.max(3.5, 82 / register.rows) + "%";
      const end = (event.at + event.length - start) * 100 / sequence.barLength;
      markWidth = Math.max(1, end - left);
      note.title = pitchName(event.note) + (carry ? " held from the previous bar" : " · step " + (event.step + 1));
    } else {
      note.title = "Step " + (event.step + 1);
      if (!drum) {
        note.style.top = "25%";
        note.style.height = "52%";
      }
    }
    if (!drum) note.style.width = Math.min(100 - left, markWidth) + "%";
    track.append(note);
    const cell = {events: [event], note};
    if (drum) drumCells.set(cellKey, cell);
    sequence.notes.push(cell);
  }
  const label = "Bar " + (bar + 1) + " of " + sequence.bars.length;
  $("sequence-bar").textContent = label;
  $("roll-description").textContent = label + ". Dark gray kick, snare, and hi-hat steps, green bass, "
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
  for (const {events, note} of sequence.notes) {
    note.classList.toggle("active", events.some(event => {
      const length = event.note === undefined ? Math.min(event.length, take.stepDuration * 0.75) : event.length;
      return at >= event.at && at < event.at + length;
    }));
  }
}

function advancePlayhead() {
  if (!playing() || !sequence) return;
  updateTime();
  playheadFrame = requestAnimationFrame(advancePlayhead);
}

function updateTime() {
  const time = position();
  const elapsed = Math.floor(time);
  $("time").textContent = Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2, "0");
  if (!seek.disabled) seek.value = time;
  if (sequence) drawSequence(time);
  if (take && !take.profile) drawTexture();
}

function refreshTransport() {
  $("play").textContent = playing() ? "Pause" : "Play";
  cancelAnimationFrame(playheadFrame);
  updateTime();
  if (playing() && sequence) playheadFrame = requestAnimationFrame(advancePlayhead);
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
  stopPlayback();
  stems = undefined;
  sequence = undefined;
  take = undefined;
  cancelAnimationFrame(playheadFrame);
  if (audioUrl) {
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(audioUrl);
  }
  audioUrl = undefined;
  $("play").disabled = true;
  $("play").textContent = "Play";
  seek.disabled = true;
  $("take").textContent = "Rendering audio…";
  download.hidden = true;
  notify();
  await new Promise(resolve => setTimeout(resolve, 25));
  if (version !== renderVersion) return;
  try {
    const nextTake = Music.compose(model, style, seed, duration);
    if (nextTake.profile) {
      const mix = Music.renderRhythm(nextTake, style, duration, seed, (length, sampleRate) =>
        new AudioBuffer({numberOfChannels: 2, length, sampleRate}));
      stems = {mix, offset: 0, start: 0, channels: new Map()};
      seek.max = mix.seconds;
      seek.disabled = false;
    } else {
      nextTake.wav = Music.render(nextTake, style, duration, seed);
      audioUrl = URL.createObjectURL(new Blob([nextTake.wav], {type: "audio/wav"}));
      audio.src = audioUrl;
    }
    take = nextTake;
    seconds = duration;
    takeName = Music.STYLES.get(style);
    takeSeed = seed;
    showSequence(style);
    seek.value = 0;
    $("play").disabled = false;
    download.href = "#download";
    download.download = "qr-music-" + takeName.toLowerCase().replaceAll(" ", "-") + "-" + seed + ".wav";
    download.hidden = false;
    $("take").textContent = takeName + " · " + seconds + " seconds · Seed " + formatNumber(seed);
    refreshTransport();
  } catch {
    $("take").textContent = "";
    notify("This take could not be rendered. Try a shorter length or another style.");
  }
}

download.addEventListener("click", event => {
  try {
    const levels = stems ? trackGroups.map(([id, name]) => name + "=" + Math.round(trackLevels.get(id) * 100) + "%")
      : ["Volume=" + Math.round(droneVolume * 100) + "%"];
    const mix = stems ? Music.exportMix(stems.mix, trackLevels) : take.wav;
    const wav = Music.tagWave(mix, {
      INAM: "QR Music - " + takeName + " - Seed " + takeSeed,
      IART: "c1t1zen",
      ICOP: "c1t1zen - ikennedy.com/QRMusic",
      ICMT: levels.join("; "),
    }, stems ? 1 : droneVolume);
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = URL.createObjectURL(new Blob([wav], {type: "audio/wav"}));
    download.href = downloadUrl;
  } catch {
    event.preventDefault();
    notify("This mix could not be saved. Try again with a shorter take.");
  }
});

$("play").addEventListener("click", async () => {
  if (playing()) {
    stopPlayback();
    refreshTransport();
    return;
  }
  const request = ++startRequest;
  try {
    if (stems) {
      const engine = context();
      if (engine.state !== "running") await engine.resume();
      if (request !== startRequest) return;
      if (stems.offset >= stems.mix.seconds) stems.offset = 0;
      startChannels();
      refreshTransport();
    } else {
      if (audio.ended) audio.currentTime = 0;
      const resumed = unlockDrone();
      await Promise.all([resumed, audio.play()]);
    }
  } catch {
    if (request !== startRequest) return;
    stopPlayback();
    refreshTransport();
    notify("Tap Play again, or save this take as a WAV.");
  }
});
audio.addEventListener("loadedmetadata", () => {
  if (!stems && Number.isFinite(audio.duration)) {
    seek.max = audio.duration;
    seek.disabled = false;
    updateTime();
  }
});
audio.addEventListener("timeupdate", () => { if (!stems) updateTime(); });
for (const name of ["play", "pause", "ended"]) {
  audio.addEventListener(name, () => { if (!stems) refreshTransport(); });
}
seek.addEventListener("input", () => {
  const target = Number(seek.value);
  if (!stems) {
    audio.currentTime = target;
    return;
  }
  const resume = playing();
  if (resume) stopChannels();
  stems.offset = Math.min(stems.mix.seconds, target);
  if (resume && stems.offset < stems.mix.seconds) startChannels();
  refreshTransport();
});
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
  stopPlayback();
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
