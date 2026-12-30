const fs = require("node:fs");
const { setTimeout: sleep } = require("node:timers/promises");
const { RealtimeVoiceManager, REALTIME_PROFILE_ID } = require("../src/realtime-voice");

async function voiceRoute(file, testCase, route) {
  if (fs.statSync(file).size > 320000) throw Error("Audio exceeds 10 seconds");
  const pcm = fs.readFileSync(file);
  if (!pcm.length || pcm.length % 2 || pcm.subarray(0, 4).toString() === "RIFF") {
    throw Error("Expected raw PCM16LE");
  }
  const profile = {
    url: "wss://api.stepfun.com/step_plan/v1/realtime", model: "stepaudio-3-realtime",
    protocol: "openai_realtime", apiKeyEnv: "AIRPILOT_STEP_PLAN_KEY",
  };
  const tasks = [];
  let audio = 0;
  const manager = new RealtimeVoiceManager({
    getConfig: () => ({ profiles: { [REALTIME_PROFILE_ID]: profile } }),
    setStatus() {}, displayHeard() {},
    sendRenderer(msg) { if (msg.type === "audio") audio++; },
    launchTask(task) { tasks.push(task); return { token: tasks.length }; },
  });
  const start = performance.now();
  try {
    manager.start();
    while (manager.active && !manager.ready && performance.now() - start < 12000) await sleep(50);
    if (!manager.ready) return { pass: false, error: true, kind: "connect" };
    const input = Buffer.concat([Buffer.alloc(9600), pcm, Buffer.alloc(48000)]);
    for (let i = 0; manager.active && i < input.length; i += 1280) {
      manager.pushAudio(input.subarray(i, i + 1280));
      await sleep(40);
    }
    while (manager.active && !tasks.length && performance.now() - start < 26000) await sleep(80);
    await sleep(1500);
  } finally {
    manager.stop();
  }
  const meta = { dispatches: tasks.length, audioChunks: audio, voiceMs: Math.round(performance.now() - start) };
  if (tasks.length !== 1) return { ...meta, pass: false };
  const [id, , expected] = testCase;
  const result = await route([id, tasks[0], expected]);
  return { ...meta, ...result, pass: audio > 0 && result.pass };
}

module.exports = { voiceRoute };
