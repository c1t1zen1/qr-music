"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const readSource = name => fs.readFileSync(path.join(root, "src", name), "utf8");
const textureEngine = readSource("texture-engine.js")
  .replace("const Music =", "const TextureMusic =")
  .split('if (typeof module === "object"')[0];
const context = {module: {exports: {}}};
vm.runInNewContext(textureEngine + "\n" + readSource("engine.js"), context);
const engine = context.module.exports;

const [, , output, chosenStyle = "Breakcore", chosenSeconds = "69", chosenSeed = "42"] = process.argv;
const style = [...engine.STYLES].find(([, name]) => name === chosenStyle)?.[0];
const seconds = Number(chosenSeconds);
const seed = Number(chosenSeed);
if (!output || style === undefined || !Number.isInteger(seconds) || seconds < 18 || seconds > 75 ||
    !Number.isInteger(seed) || seed < 1 || seed > 4294967295) {
  throw new Error("Usage: node tools/render-demo.js OUTPUT.wav [STYLE] [18–75 SECONDS] [1–4294967295 SEED]");
}

const model = engine.loadModel(fs.readFileSync(path.join(root, "model", "qr-music.bin")));
const plan = engine.compose(model, style, seed, seconds);
fs.writeFileSync(output, engine.render(plan, style, seconds, seed));
console.log(chosenStyle + " · " + seconds + " seconds · seed " + seed);
