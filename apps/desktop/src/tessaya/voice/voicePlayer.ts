// @effect-diagnostics globalTimers:off globalDate:off nodeBuiltinImport:off -- audio callbacks run outside the Effect runtime
/**
 * Baton's speech out of a hidden page, so playback is one code path everywhere and there is no
 * process per sentence. Samples are scheduled as they arrive, a little ahead so a slow chunk does
 * not click, and the pill's level is read from the same samples at the moment they sound. The page
 * goes after a short idle, so it never keeps the app alive.
 */
import * as NodePath from "node:path";

import * as Electron from "electron";

import type { SoundAnchor } from "@t3tools/tessaya-shared/speechEffects";
import { createVisemeTrack } from "@t3tools/tessaya-shared/visemes";
import { pcmLevel } from "@t3tools/tessaya-shared/voiceLevel";

import { findWanted } from "./audioDeviceSelection.ts";
import {
  FRAME_MS,
  heardAtMs,
  pcmShape,
  speechFrames,
  wavFormat,
  type AudioClock,
  type VoicePlayer,
  type VoiceShape,
} from "./voiceSpeaker.ts";

const IDLE_CLOSE_MS = 30_000;
const HEADER_BYTES = 256;
/** Each frame's level goes out this far ahead of its sound: her jaw takes about this long to open on it. */
const MOUTH_LEAD_MS = FRAME_MS;

const PLAYER_DOCUMENT = `<!doctype html><meta charset="utf-8"><script>
let ctx=null,gain=null,vol=1,next=0,rate=24000,live=[],done=null;const LEAD=.12;
window.setVolume=(v)=>{vol=v;if(gain)gain.gain.value=v;};
window.open_=async(r)=>{ctx??=new AudioContext();if(!gain){gain=ctx.createGain();gain.gain.value=vol;gain.connect(ctx.destination);}if(ctx.state==='suspended')await ctx.resume();rate=r;next=ctx.currentTime+LEAD;live=[];done=null;};
window.push=(b64)=>{const bin=atob(b64),n=bin.length>>1,buf=ctx.createBuffer(1,n,rate),o=buf.getChannelData(0);
 for(let i=0;i<n;i++){const v=(bin.charCodeAt(i*2)|bin.charCodeAt(i*2+1)<<8)<<16>>16;o[i]=v/32768;}
 const s=ctx.createBufferSource();s.buffer=buf;s.connect(gain);if(next<ctx.currentTime+.02)next=ctx.currentTime+.02;
 s.start(next);const at=next;next+=buf.duration;live.push(s);s.onended=()=>{live=live.filter(x=>x!==s);if(!live.length&&done)done();};
 const t=ctx.getOutputTimestamp();return{at,currentTime:ctx.currentTime,contextTime:t.contextTime||0,performanceTime:t.performanceTime||0,timeOrigin:performance.timeOrigin,now:performance.now(),latency:ctx.outputLatency||ctx.baseLatency||0};};
window.finish=()=>new Promise(r=>{if(!live.length)return r();done=r;});
window.halt=()=>{for(const s of live){try{s.onended=null;s.stop();}catch{}}live=[];done&&done();if(ctx&&ctx.state==='suspended')ctx.resume();};
window.hold=(on)=>ctx&&(on?ctx.suspend():ctx.resume());
let ear=null;
window.mics_=async()=>(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput').map(d=>({deviceId:d.deviceId,label:d.label}));
window.ear_=async(id)=>{if(ear)return;
 const stream=await navigator.mediaDevices.getUserMedia({audio:{...(id?{deviceId:{exact:id}}:{}),echoCancellation:true,noiseSuppression:true,autoGainControl:false,channelCount:1}});
 const c=new AudioContext({sampleRate:16000}),src=c.createMediaStreamSource(stream),p=c.createScriptProcessor(512,1,1);
 p.onaudioprocess=(e)=>{const f=e.inputBuffer.getChannelData(0),o=new Int16Array(f.length);for(let i=0;i<f.length;i++)o[i]=Math.max(-1,Math.min(1,f[i]))*32767;earIpc.frame(o);};
 src.connect(p);p.connect(c.destination);ear={stream,c};};
window.earOff_=()=>{if(!ear)return;for(const t of ear.stream.getTracks())t.stop();ear.c.close();ear=null;};
</script>`;

/**
 * Chromium restarts its audio service after a crash, but every AudioContext made before it stays silent. The
 * pages drop theirs so the next sound makes a new one.
 */
export const onAudioServiceGone = (listener: () => void): void => {
  Electron.app.on("child-process-gone", (_event, details) => {
    if (details.serviceName === "audio.mojom.AudioService" || details.name === "Audio Service") {
      listener();
    }
  });
};

export const createVoicePlayer = (
  onLevel: (level: number, shape?: VoiceShape) => void,
  volume: () => number = () => 1,
  /** What is about to sound (16-bit mono at `rate`) and when, for telling his voice from hers (echo guard). */
  onReference?: (pcm: Int16Array, rate: number, soundsAtMs: number) => void,
  /**
   * Asked once per sentence with its text and stage directions: where to report how far her voice has reached, or
   * null. `sounding` is a word starting; otherwise the pause before word `word` (where a direction's sound plays), or
   * the word count once the whole sentence has sounded.
   */
  wordSink?: (
    text: string,
    sounds: ReadonlyArray<SoundAnchor>,
  ) => ((word: number, sounding: boolean) => void) | null,
  /**
   * Talk-over on speakers: an echo-cancelled copy of the mic, opened beside her voice in this same page so Chromium's
   * canceller has her playback as its reference. `mic` is the mic to open (by name, null for the default), or
   * undefined when nobody wants it now; `frame` gets each 32 ms of it at 16 kHz.
   */
  ear?: {
    readonly mic: () => string | null | undefined;
    readonly frame: (pcm: Int16Array, atMs: number) => void;
  },
): VoicePlayer => {
  let ducked = false;
  let win: Electron.BrowserWindow | null = null;
  let ready: Promise<void> = Promise.resolve();
  let idle: ReturnType<typeof setTimeout> | null = null;
  let stamp = 0;

  let earOpen = false;
  const close = () => {
    if (win !== null && !win.isDestroyed()) win.destroy();
    win = null;
    earOpen = false;
  };
  // shortcut: the ear keeps the mic it opened until the page closes (30 s after she stops); a mic switched mid-reply is picked up then.
  const listenEar = async (target: Electron.BrowserWindow) => {
    const wanted = ear?.mic();
    if (wanted === undefined || earOpen) {
      if (wanted === undefined && earOpen) {
        earOpen = false;
        await target.webContents.executeJavaScript("window.earOff_()");
      }
      return;
    }
    earOpen = true;
    try {
      const mics: ReadonlyArray<{ deviceId: string; label: string }> =
        await target.webContents.executeJavaScript("window.mics_()");
      const id = wanted === null ? null : (findWanted(mics, wanted)?.deviceId ?? null);
      await target.webContents.executeJavaScript(`window.ear_(${JSON.stringify(id)})`);
    } catch {
      // No mic or no permission: talk-over waits for the next sentence, and the wake word still works.
      earOpen = false;
    }
  };
  const open = () => {
    if (idle !== null) clearTimeout(idle);
    idle = null;
    if (win !== null && !win.isDestroyed()) return win;
    const created = new Electron.BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      webPreferences: {
        autoplayPolicy: "no-user-gesture-required",
        backgroundThrottling: false,
        preload: NodePath.join(__dirname, "voicePlayerPreload.cjs"),
      },
    });
    created.webContents.ipc.on("tessaya-ear:frame", (_event, pcm: unknown) => {
      if (ArrayBuffer.isView(pcm) && pcm.byteLength % 2 === 0)
        ear?.frame(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2), Date.now());
    });
    win = created;
    ready = created.loadURL(`data:text/html,${encodeURIComponent(PLAYER_DOCUMENT)}`);
    return created;
  };

  onAudioServiceGone(() => {
    stamp += 1;
    close();
  });

  return {
    play: async (wav, text, sounds = []) => {
      const mine = ++stamp;
      const target = open();
      await ready;
      const run = (code: string): Promise<number> => target.webContents.executeJavaScript(code);
      let head = Buffer.alloc(0);
      let odd = Buffer.alloc(0);
      let opened = false;
      let rate = 24_000;
      let track: ReturnType<typeof createVisemeTrack> | null = null;
      let sent = 0;
      let bytes = 0;
      const onWord =
        text === undefined && sounds.length === 0 ? null : (wordSink?.(text ?? "", sounds) ?? null);
      let lastWord = -1;
      let paused = false;
      const pulses = new Set<ReturnType<typeof setTimeout>>();
      try {
        for await (const chunk of wav) {
          if (mine !== stamp || target.isDestroyed()) return true;
          let pcm = chunk;
          if (!opened) {
            head = Buffer.concat([head, chunk]);
            const format = wavFormat(head);
            if (format === null && head.length < HEADER_BYTES) continue;
            if (format === null) return false;
            await run(`window.open_(${format.rate})`);
            await run(`window.setVolume(${Math.min(1, Math.max(0.1, volume()))})`);
            if (ducked) await run("window.hold(true)");
            void listenEar(target).catch(() => undefined);
            rate = format.rate;
            opened = true;
            if (text !== undefined) track = createVisemeTrack(text, rate);
            pcm = head.subarray(format.start);
          }
          const joined = Buffer.concat([odd, pcm]);
          const even = joined.length & ~1;
          odd = joined.subarray(even);
          if (even === 0) continue;
          const samples = joined.subarray(0, even);
          bytes += even;
          const clock: AudioClock = await target.webContents.executeJavaScript(
            `window.push("${samples.toString("base64")}")`,
          );
          const heard = heardAtMs(clock);
          const pcm16 = new Int16Array(
            samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.length),
          );
          onReference?.(pcm16, rate, heard);
          track?.push(pcm16);
          // ms into the sentence this chunk starts at, on the track's clock
          const into = (sent / rate) * 1000 - heard;
          sent += pcm16.length;
          for (const frame of speechFrames(samples, rate, heard)) {
            const pulse = setTimeout(
              () => {
                pulses.delete(pulse);
                const viseme = track?.at(frame.atMs + into);
                onLevel(pcmLevel(frame.pcm), {
                  ...pcmShape(frame.pcm),
                  ...(viseme === undefined ? {} : { viseme }),
                });
                // A line that is only a sound has no words to align: it is all one pause.
                const word =
                  onWord === null
                    ? undefined
                    : track === null
                      ? null
                      : track.wordAt(frame.atMs + into);
                if (typeof word === "number" && word > lastWord) {
                  lastWord = word;
                  onWord?.(word, true);
                } else if (word === null && !paused) {
                  // A pause after a word: a direction before the next one is sounding in it now.
                  paused = true;
                  onWord?.(lastWord + 1, false);
                }
                if (typeof word === "number") paused = false;
              },
              frame.atMs - MOUTH_LEAD_MS - Date.now(),
            );
            pulses.add(pulse);
          }
        }
        track?.end();
        if (bytes === 0) return false;
        if (!target.isDestroyed()) await run("window.finish()");
        if (mine === stamp)
          onWord?.((text ?? "").split(/\s+/).filter((w) => w !== "").length, false);
        return true;
      } finally {
        for (const pulse of pulses) clearTimeout(pulse);
        onLevel(0);
        idle = setTimeout(close, IDLE_CLOSE_MS);
      }
    },
    // A pause, not a lower volume, as on the Tessel: nothing of hers is lost if it was not him, and the clean ear hears only him.
    duck: (on) => {
      ducked = on;
      if (win !== null && !win.isDestroyed()) {
        void win.webContents.executeJavaScript(`window.hold(${on})`).catch(() => undefined);
      }
    },
    stop: () => {
      ducked = false;
      stamp += 1;
      if (win !== null && !win.isDestroyed()) {
        void win.webContents.executeJavaScript("window.halt()").catch(() => undefined);
      }
    },
    dispose: close,
  };
};
