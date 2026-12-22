/**
 * The call bridge's mixer (COMMS-DESIGN §4.3b): every 60 ms frame, each raw-PCM leg (an R1, a satellite phone) gets one
 * mix of everyone but itself. Quiet legs are gated so eight rooms' hiss doesn't add up, and the sum is limited so many
 * voices never clip. Pure: the bridge feeds frames in and sends each leg its mix.
 */

/** 60 ms at 16 kHz, the R1's publish size. */
export const FRAME_SAMPLES = 960;
/** A leg quieter than this (RMS, of full scale) is treated as silence. */
export const GATE_RMS = 0.006;
/** The mix is scaled down so its peak stays under this (of full scale). */
const CEILING = 0.89;
const FULL = 32767;

const rms = (frame: Int16Array): number => {
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / Math.max(1, frame.length)) / FULL;
};

/** Whether a frame carries speech-level audio, by the same gate the mix uses. */
export const isLoud = (frame: Int16Array): boolean => rms(frame) >= GATE_RMS;

/**
 * One frame's mix-minus for every leg. `frames` holds this frame from each leg that sent one (a leg with no frame sends
 * silence); `gains` per leg (1 by default). A leg's own audio is never in its mix.
 */
export const mixMinus = (
  frames: ReadonlyMap<string, Int16Array>,
  gains: ReadonlyMap<string, number> = new Map(),
  samples = FRAME_SAMPLES,
): Map<string, Int16Array> => {
  const live = [...frames].filter(([, f]) => isLoud(f));
  const total = new Float64Array(samples);
  for (const [leg, f] of live) {
    const g = gains.get(leg) ?? 1;
    for (let i = 0; i < samples; i++) total[i]! += (f[i] ?? 0) * g;
  }
  const out = new Map<string, Int16Array>();
  for (const leg of frames.keys()) {
    const own = live.find(([l]) => l === leg)?.[1];
    const g = gains.get(leg) ?? 1;
    const mix = new Float64Array(samples);
    let peak = 0;
    for (let i = 0; i < samples; i++) {
      const v = total[i]! - (own === undefined ? 0 : (own[i] ?? 0) * g);
      mix[i] = v;
      peak = Math.max(peak, Math.abs(v));
    }
    // One gain for the whole frame keeps the voices' shape; a hard clip would buzz.
    const scale = peak > CEILING * FULL ? (CEILING * FULL) / peak : 1;
    const pcm = new Int16Array(samples);
    for (let i = 0; i < samples; i++) pcm[i] = Math.round(mix[i]! * scale);
    out.set(leg, pcm);
  }
  return out;
};
