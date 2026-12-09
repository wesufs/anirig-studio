/**
 * Physics3 & Bézier Deformation Primitives for AniRig Studio
 *
 * Implements commercial-grade Live2D math without any closed SDK:
 * 1. 4x4 Cubic Bézier Warp Deformer (Bernstein surface FFD)
 * 2. 1D Cubic Bézier Path Deformer (eyelids, lashes, brows, AIUEO lips)
 * 3. Live2D Physics3 Coupled Multi-Stage Pendulum Chain (cascading hair/ribbon/skirt waves)
 * 4. One-Euro Adaptive Low-Pass Filter (jitter-free zero-lag ARKit 52 tracking)
 */

function bernstein3(t) {
  const s = 1 - t;
  const s2 = s * s;
  const t2 = t * t;
  return [s2 * s, 3 * s2 * t, 3 * s * t2, t2 * t];
}

/**
 * Evaluate a 4x4 Cubic Bézier Warp Deformer (16 control-point deltas) at (u, v) in [0, 1]^2.
 */
export function evalCubicWarpDelta(u, v, gridDx, gridDy) {
  const bu = bernstein3(u);
  const bv = bernstein3(v);
  let dx = 0;
  let dy = 0;
  for (let j = 0; j < 4; j++) {
    const wj = bv[j];
    const row = j * 4;
    for (let i = 0; i < 4; i++) {
      const w = wj * bu[i];
      dx += w * gridDx[row + i];
      dy += w * gridDy[row + i];
    }
  }
  return [dx, dy];
}

/**
 * Evaluate a 1D Cubic Bézier curve displacement along u in [0, 1].
 */
export function evalBezierPath1D(u, p0, p1, p2, p3) {
  const [b0, b1, b2, b3] = bernstein3(u);
  return b0 * p0 + b1 * p1 + b2 * p2 + b3 * p3;
}

/**
 * One-Euro Adaptive Low-Pass Filter (Casiez et al., CHI 2012).
 * Heavy smoothing when still (zero jitter), high cutoff when moving fast (zero lag).
 */
export class OneEuroFilter {
  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  _alpha(cutoff, dt) {
    const tau = 1.0 / (2.0 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / Math.max(dt, 1e-4));
  }

  filter(x, dt) {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    const safeDt = Math.max(dt, 1e-4);
    const dx = (x - this.xPrev) / safeDt;
    const aD = this._alpha(this.dCutoff, safeDt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const aX = this._alpha(cutoff, safeDt);
    const xHat = aX * x + (1 - aX) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

/**
 * Live2D Physics3 Coupled Multi-Stage Pendulum Chain.
 * Each child segment receives inertial acceleration from its parent segment.
 */
export class MultiPendulumChain {
  constructor(nodes) {
    this.configs = nodes;
    this.angles = new Float32Array(nodes.length);
    this.vels = new Float32Array(nodes.length);
    this.outputs = new Float32Array(nodes.length);
  }

  reset() {
    this.angles.fill(0);
    this.vels.fill(0);
    this.outputs.fill(0);
  }

  /**
   * Step the coupled pendulum chain with external horizontal impulse/target & wind.
   * Returns Float32Array of per-node displacements (index 0 = root, last = tip).
   */
  step(impulse, targetTilt, wind, dt) {
    const substeps = 2;
    const h = Math.min(dt, 0.05) / substeps;
    const n = this.configs.length;

    for (let s = 0; s < substeps; s++) {
      let parentAccel = impulse;
      let parentAngle = targetTilt;

      for (let i = 0; i < n; i++) {
        const cfg = this.configs[i];
        const invLen = 1.0 / Math.max(cfg.length, 0.25);
        const target = parentAngle + wind * 0.45 * cfg.length;
        const restoring = (target - this.angles[i]) * cfg.stiffness * invLen;
        const coupling = parentAccel * cfg.reaction * invLen;
        const damping = -this.vels[i] * cfg.damping;
        const accel = restoring + coupling + damping;

        this.vels[i] += accel * h;
        this.angles[i] += this.vels[i] * h;
        // Soft clamp for numerical stability
        if (this.angles[i] > 1.6) { this.angles[i] = 1.6; this.vels[i] *= 0.4; }
        if (this.angles[i] < -1.6) { this.angles[i] = -1.6; this.vels[i] *= 0.4; }

        parentAccel = accel * 0.65;
        parentAngle = this.angles[i];
      }
    }

    for (let i = 0; i < n; i++) {
      this.outputs[i] = this.angles[i] * this.configs[i].scale;
    }
    return this.outputs;
  }
}

/**
 * Full Physics3 Solver managing coupled chains for hair, accessories, 2D eye-jelly,
 * eyelash micro-wiggle, and body bounce.
 */
export class Physics3Solver {
  constructor() {
    this.hairFront = new MultiPendulumChain([
      { length: 0.78, reaction: 1.05, damping: 5.8, stiffness: 58, scale: 0.85 },
      { length: 1.05, reaction: 1.2,  damping: 4.8, stiffness: 46, scale: 1.15 },
    ]);
    this.hairBack = new MultiPendulumChain([
      { length: 1.15, reaction: 0.92, damping: 5.0, stiffness: 38, scale: 0.85 },
      { length: 1.45, reaction: 1.12, damping: 4.0, stiffness: 30, scale: 1.25 },
    ]);
    this.accessory = new MultiPendulumChain([
      { length: 1.1,  reaction: 1.15, damping: 3.8, stiffness: 34, scale: 0.90 },
      { length: 1.4,  reaction: 1.35, damping: 3.1, stiffness: 26, scale: 1.25 },
    ]);
    this.eyeJellyX = new MultiPendulumChain([
      { length: 0.55, reaction: 1.35, damping: 4.2, stiffness: 95, scale: 1.0 },
    ]);
    this.eyeJellyY = new MultiPendulumChain([
      { length: 0.55, reaction: 1.45, damping: 4.0, stiffness: 98, scale: 1.0 },
    ]);
    this.lashWiggle = new MultiPendulumChain([
      { length: 0.45, reaction: 1.5,  damping: 5.8, stiffness: 120, scale: 1.0 },
    ]);
    this.hop = new MultiPendulumChain([
      { length: 0.50, reaction: 1.4,  damping: 7.5, stiffness: 110, scale: 1.0 },
    ]);

    this.prev = {
      headX: 0, headY: 0, headZ: 0,
      gazeX: 0, gazeY: 0, eyeOpen: 1,
    };
  }

  reset() {
    this.hairFront.reset();
    this.hairBack.reset();
    this.accessory.reset();
    this.eyeJellyX.reset();
    this.eyeJellyY.reset();
    this.lashWiggle.reset();
    this.hop.reset();
  }

  step(state, dt) {
    const safeDt = Math.max(Math.min(dt, 0.05), 1e-3);
    const vHeadX = (state.headX - this.prev.headX) / safeDt;
    const vHeadZ = (state.headZ - this.prev.headZ) / safeDt;
    const vGazeX = (state.gazeX - this.prev.gazeX) / safeDt;
    const vGazeY = (state.gazeY - this.prev.gazeY) / safeDt;
    const vEye = (state.eyeOpen - this.prev.eyeOpen) / safeDt;

    this.prev.headX = state.headX;
    this.prev.headY = state.headY;
    this.prev.headZ = state.headZ;
    this.prev.gazeX = state.gazeX;
    this.prev.gazeY = state.gazeY;
    this.prev.eyeOpen = state.eyeOpen;

    const sway = state.hairSway ?? 0.75;
    const wind = (state.wind ?? 0) * 0.055 * sway;
    const tilt = (-state.headZ * 0.0042 - state.headX * 0.0014) * sway;
    const impulse = (-vHeadX * 0.0011 - vHeadZ * 0.0022) * sway;

    const front = this.hairFront.step(impulse, tilt, wind, safeDt);
    const back = this.hairBack.step(impulse * 1.25, tilt * 1.35, wind * 1.45, safeDt);
    const acc = this.accessory.step(impulse * 1.5, tilt * 1.5, wind * 1.7, safeDt);
    const jellyX = this.eyeJellyX.step(vGazeX * 0.015 + vHeadX * 0.0005, 0, 0, safeDt)[0];
    const jellyY = this.eyeJellyY.step(vGazeY * 0.015 + vEye * 0.022, 0, 0, safeDt)[0];
    const lash = this.lashWiggle.step(vEye * 0.032, 0, 0, safeDt)[0];
    const hopY = this.hop.step(0, state.hopImpulse || 0, 0, safeDt)[0];

    return {
      hairFrontRoot: front[0],
      hairFrontTip: front[1],
      hairBackRoot: back[0],
      hairBackTip: back[1],
      accRoot: acc[0],
      accTip: acc[1],
      eyeJellyX: jellyX,
      eyeJellyY: jellyY,
      lashWiggle: lash,
      hopY,
    };
  }
}
