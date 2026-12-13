import type { FingerprintProtection } from '../shared/types'

const CORES = [4, 6, 8, 12]
const MEMORY = [4, 8]

/** Stable, common-looking hardware values for a profile seed. */
export function hardwareFor(seed: number): { cores: number; memory: number } {
  const u = seed >>> 0
  return { cores: CORES[u % CORES.length], memory: MEMORY[(u >>> 4) % MEMORY.length] }
}

/**
 * Builds the script injected into every page, frame and worker before its own
 * scripts run. It adds small, per-profile deterministic noise to canvas,
 * WebGL and audio readback (similar to Brave's "farbling"), so different
 * profiles on the same machine do not share the same fingerprint, while a
 * profile stays consistent with itself across visits.
 */
export function buildFingerprintScript(fp: FingerprintProtection, seed: number): string {
  const hw = hardwareFor(seed)
  const cfg = JSON.stringify({ ...fp, seed: seed >>> 0, cores: hw.cores, memory: hw.memory })
  return `(() => {
  const C = ${cfg};
  if (globalThis.__mpbFp) return;
  Object.defineProperty(globalThis, '__mpbFp', { value: true, enumerable: false });

  // Deterministic hash: same seed + index -> same output.
  const hash = (i) => {
    let t = (C.seed ^ Math.imul(i + 0x9e3779b9, 0x85ebca6b)) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  // Flip the lowest bit of one channel in ~1 of 32 non-transparent pixels.
  const noisePixels = (data) => {
    for (let p = 0; p < data.length; p += 4) {
      const h = hash(p >> 2);
      if ((h & 31) !== 0 || data[p + 3] === 0) continue;
      const ch = (h >>> 5) % 3;
      data[p + ch] ^= 1;
    }
  };
  const wrap = (proto, name, make) => {
    if (!proto || typeof proto[name] !== 'function') return;
    const orig = proto[name];
    Object.defineProperty(proto, name, { value: make(orig), writable: true, configurable: true, enumerable: false });
  };

  if (C.canvas) {
    const Ctx2D = globalThis.CanvasRenderingContext2D || null;
    const OffCtx2D = globalThis.OffscreenCanvasRenderingContext2D || null;
    for (const P of [Ctx2D, OffCtx2D]) {
      if (!P) continue;
      wrap(P.prototype, 'getImageData', (orig) => function (...a) {
        const img = orig.apply(this, a);
        noisePixels(img.data);
        return img;
      });
    }
    // Export a noised copy so the visible canvas is never altered.
    const noisedCopy = (canvas) => {
      const w = canvas.width, h = canvas.height;
      if (!w || !h) return null;
      const copy = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : null;
      const ctx = copy && copy.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(canvas, 0, 0);
      const img = Ctx2D || OffCtx2D ? (OffCtx2D || Ctx2D).prototype.getImageData.call(ctx, 0, 0, w, h) : null;
      if (img) ctx.putImageData(img, 0, 0);
      return copy;
    };
    if (globalThis.HTMLCanvasElement) {
      const H = HTMLCanvasElement.prototype;
      wrap(H, 'toDataURL', (orig) => function (...a) {
        const copy = noisedCopy(this);
        if (!copy) return orig.apply(this, a);
        const c = document.createElement('canvas');
        c.width = this.width; c.height = this.height;
        c.getContext('2d').drawImage(copy, 0, 0);
        return orig.apply(c, a);
      });
      wrap(H, 'toBlob', (orig) => function (cb, ...a) {
        const copy = noisedCopy(this);
        if (!copy) return orig.call(this, cb, ...a);
        const c = document.createElement('canvas');
        c.width = this.width; c.height = this.height;
        c.getContext('2d').drawImage(copy, 0, 0);
        return orig.call(c, cb, ...a);
      });
    }
    if (globalThis.OffscreenCanvas) {
      wrap(OffscreenCanvas.prototype, 'convertToBlob', (orig) => function (...a) {
        const copy = noisedCopy(this);
        return orig.apply(copy || this, a);
      });
    }
  }

  if (C.webgl) {
    const UNMASKED_VENDOR = 0x9245, UNMASKED_RENDERER = 0x9246;
    for (const G of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
      if (!G) continue;
      wrap(G.prototype, 'getParameter', (orig) => function (p) {
        if (p === UNMASKED_VENDOR) return 'Google Inc.';
        if (p === UNMASKED_RENDERER) return 'ANGLE (Generic Renderer)';
        return orig.call(this, p);
      });
      wrap(G.prototype, 'readPixels', (orig) => function (...a) {
        const r = orig.apply(this, a);
        const out = a[6];
        if (out && out.length && out.BYTES_PER_ELEMENT === 1) noisePixels(out);
        return r;
      });
    }
  }

  if (C.audio && globalThis.AudioBuffer) {
    const done = new WeakSet();
    wrap(AudioBuffer.prototype, 'getChannelData', (orig) => function (ch) {
      const data = orig.call(this, ch);
      if (!done.has(data)) {
        done.add(data);
        for (let i = 0; i < data.length; i += 97) {
          const h = hash(i + ch * 7919);
          data[i] += ((h & 0xffff) / 0xffff - 0.5) * 1e-7;
        }
      }
      return data;
    });
    if (globalThis.AnalyserNode) {
      wrap(AnalyserNode.prototype, 'getFloatFrequencyData', (orig) => function (arr) {
        orig.call(this, arr);
        for (let i = 0; i < arr.length; i++) arr[i] += ((hash(i) & 0xff) / 0xff - 0.5) * 1e-4;
      });
    }
  }

  if (C.hardware) {
    const N = globalThis.Navigator || globalThis.WorkerNavigator;
    const proto = N && N.prototype;
    if (proto) {
      Object.defineProperty(proto, 'hardwareConcurrency', { get: () => C.cores, configurable: true, enumerable: true });
      if ('deviceMemory' in proto) Object.defineProperty(proto, 'deviceMemory', { get: () => C.memory, configurable: true, enumerable: true });
    }
  }
})();`
}
