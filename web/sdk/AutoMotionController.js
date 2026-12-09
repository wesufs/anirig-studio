/**
 * AutoMotionController — Universal automatic animation, Physics3, AIUEO lip-sync,
 * and ARKit 52 face-tracking controller for ANY .anirig character.
 */
import { Physics3Solver, evalBezierPath1D } from "./Physics3.js";

const EXPRESSIONS = {
  normal:    { eyeL: 1.0, eyeR: 1.0, brow: 0.0,   mouthMode: "closed",    mouthOpen: 0.0,  blush: 0.14 },
  happy:     { eyeL: 0.0, eyeR: 0.0, brow: 0.35,  mouthMode: "open",      mouthOpen: 0.72, blush: 0.32 },
  battle:    { eyeL: 0.88, eyeR: 0.88, brow: -0.65, mouthMode: "pout",    mouthOpen: 0.0,  blush: 0.05 },
  blush:     { eyeL: 0.92, eyeR: 0.92, brow: 0.2,  mouthMode: "closed",   mouthOpen: 0.0,  blush: 0.85 },
  wink:      { eyeL: 1.0, eyeR: 0.0, brow: 0.25,  mouthMode: "open",      mouthOpen: 0.55, blush: 0.28 },
  pout:      { eyeL: 0.86, eyeR: 0.86, brow: -0.45, mouthMode: "pout",    mouthOpen: 0.0,  blush: 0.40 },
  surprised: { eyeL: 1.0, eyeR: 1.0, brow: 0.85,  mouthMode: "surprised", mouthOpen: 0.85, blush: 0.15 },
  sleepy:    { eyeL: 0.28, eyeR: 0.28, brow: -0.2, mouthMode: "closed",   mouthOpen: 0.0,  blush: 0.20 },
};

// AIUEO 5-vowel shape profiles (height scale, width scale, mouth mode)
const VOWEL_SHAPES = {
  A: { open: 0.95, scaleX: 1.05, scaleY: 1.18, mode: "open" },
  I: { open: 0.42, scaleX: 1.28, scaleY: 0.58, mode: "open" },
  U: { open: 0.48, scaleX: 0.62, scaleY: 0.72, mode: "surprised" },
  E: { open: 0.68, scaleX: 1.18, scaleY: 0.85, mode: "open" },
  O: { open: 0.82, scaleX: 0.76, scaleY: 1.08, mode: "surprised" },
};

// Universal Arm FK Poses (degrees: positive shoulder raises arm outward/up, positive elbow bends forearm upward)
const ARM_POSES = {
  relaxed: { lSh: 0,   lEl: 0,   rSh: 0,   rEl: 0,   wave: false },
  wave:    { lSh: 82,  lEl: 46,  rSh: 8,   rEl: 10,  wave: true  },
  guard:   { lSh: 48,  lEl: 92,  rSh: 58,  rEl: 96,  wave: false },
  cheer:   { lSh: 102, lEl: 24,  rSh: 102, rEl: 24,  wave: false },
  hip:     { lSh: 26,  lEl: -32, rSh: 26,  rEl: -32, wave: false },
};

export class AutoMotionController {
  constructor(engine) {
    this.engine = engine;
    this.time = 0;
    this.autoLife = true;
    this.physicsEnabled = true;

    this.params = {
      headX: 0, headY: 0, headZ: 0,
      bodyX: 0, bodyY: 0, bodyZ: 0,
      gazeX: 0, gazeY: 0,
      eyeL: 1, eyeR: 1,
      brow: 0,
      mouthOpen: 0,
      mouthScaleX: 1.0,
      mouthScaleY: 1.0,
      mouthMode: "closed",
      vowel: null,
      blush: 0.14,
      breathing: 0.45,
      hairSway: 0.75,
      wind: 0.0,
      armLShoulder: 0,
      armLElbow: 0,
      armRShoulder: 0,
      armRElbow: 0,
    };

    this.targetLook = { x: 0, y: 0 };
    this.targetArms = { lSh: 0, lEl: 0, rSh: 0, rEl: 0, wave: false };
    this.armPose = "relaxed";
    this.danceMode = false;
    this.expression = "normal";
    this.forcedVowel = null;
    this.trackingFrame = null;
    this.activeClip = null;
    this.blinkTimer = 2.4;
    this.blinkPhase = 0;

    this.physics3 = new Physics3Solver();
  }

  setLookAt(nx, ny) {
    this.targetLook.x = Math.max(-1, Math.min(1, nx));
    this.targetLook.y = Math.max(-1, Math.min(1, ny));
  }

  setExpression(name) {
    if (!EXPRESSIONS[name]) return;
    this.expression = name;
    this.forcedVowel = null;
  }

  setVowel(vowel) {
    this.forcedVowel = vowel && VOWEL_SHAPES[vowel] ? vowel : null;
  }

  setArmPose(poseName) {
    const p = ARM_POSES[poseName];
    if (!p) return;
    this.armPose = poseName;
    this.targetArms = { ...p };
  }

  setArmAngles(lSh, lEl, rSh, rEl) {
    this.armPose = "custom";
    this.targetArms = { lSh, lEl, rSh, rEl, wave: false };
  }

  setDanceMode(enabled) {
    this.danceMode = !!enabled;
  }

  applyTrackingFrame(frame) {
    this.trackingFrame = frame;
  }

  play(clipName) {
    const durations = {
      nod: 1.1,
      head_tilt: 1.6,
      talk: 2.8,
      attack: 0.95,
      hit: 0.75,
      victory: 2.0,
      wind: 3.0,
      bounce: 0.85,
    };
    this.activeClip = {
      name: clipName,
      t: 0,
      duration: durations[clipName] || 1.2,
    };
  }

  _toEngineSpace(normPt) {
    const aspect = this.engine.aspect;
    return [
      (normPt[0] * 2.0 - 1.0) * aspect,
      1.0 - normPt[1] * 2.0,
    ];
  }

  update(dt) {
    const clampedDt = Math.min(dt, 0.05);
    this.time += clampedDt;
    const expr = EXPRESSIONS[this.expression] || EXPRESSIONS.normal;
    const tr = this.trackingFrame;

    // 1. Base pose (ARKit 52 live face tracking OR pointer look-at)
    let headX = tr && tr.hasFace ? tr.headX : this.targetLook.x * 22.0;
    let headY = tr && tr.hasFace ? tr.headY : this.targetLook.y * 16.0;
    let headZ = tr && tr.hasFace ? tr.headZ : -this.targetLook.x * 6.5;
    let bodyX = headX * 0.34;
    let bodyY = 0;
    let bodyZ = headZ * 0.35;
    let gazeX = tr && tr.hasFace ? tr.gazeX : this.targetLook.x;
    let gazeY = tr && tr.hasFace ? tr.gazeY : this.targetLook.y;
    let eyeL = tr && tr.hasFace ? tr.eyeL : expr.eyeL;
    let eyeR = tr && tr.hasFace ? tr.eyeR : expr.eyeR;
    let brow = tr && tr.hasFace ? tr.brow : expr.brow;
    let mouthOpen = expr.mouthOpen;
    let mouthMode = expr.mouthMode;
    let mouthScaleX = 1.0;
    let mouthScaleY = 1.0;
    let activeVowel = null;
    let windBoost = 0;
    let hopImpulse = 0;

    // Base arm FK targets (with gentle idle breathing sway & optional wave oscillation)
    let armLSh = this.targetArms.lSh;
    let armLEl = this.targetArms.lEl;
    let armRSh = this.targetArms.rSh;
    let armREl = this.targetArms.rEl;
    if (this.targetArms.wave) {
      armLEl += Math.sin(this.time * 7.2) * 18.0;
      armLSh += Math.sin(this.time * 3.6) * 5.0;
    }

    // Live ARKit 52 / Mic AIUEO mouth
    if (tr && (tr.hasFace || tr.micLevel > 0.05)) {
      if (tr.mouthVowel && VOWEL_SHAPES[tr.mouthVowel]) {
        const vs = VOWEL_SHAPES[tr.mouthVowel];
        activeVowel = tr.mouthVowel;
        mouthMode = vs.mode;
        mouthOpen = Math.max(tr.mouthOpen, 0.25);
        mouthScaleX = vs.scaleX;
        mouthScaleY = vs.scaleY * (0.45 + mouthOpen * 0.65);
      } else {
        mouthMode = "closed";
        mouthOpen = 0;
      }
    }

    // Forced AIUEO vowel test button
    if (this.forcedVowel && VOWEL_SHAPES[this.forcedVowel]) {
      const vs = VOWEL_SHAPES[this.forcedVowel];
      activeVowel = this.forcedVowel;
      mouthMode = vs.mode;
      mouthOpen = vs.open;
      mouthScaleX = vs.scaleX;
      mouthScaleY = vs.scaleY;
    }

    // 2. Autonomous idle life (breathing, natural blink when not face-tracked)
    if (this.autoLife) {
      const breath = Math.sin(this.time * 2.1) * this.params.breathing;
      bodyY += breath * 0.018;
      headY += breath * 1.4;
      armLSh += breath * 2.8;
      armRSh += breath * 2.8;
      if (!(tr && tr.hasFace)) {
        headZ += Math.sin(this.time * 0.95) * 1.6;
        headX += Math.sin(this.time * 0.62) * 2.0;

        this.blinkTimer -= clampedDt;
        if (this.blinkTimer <= 0) {
          this.blinkPhase += clampedDt * 8.5;
          const b = Math.sin(Math.min(this.blinkPhase, Math.PI));
          eyeL *= 1.0 - b;
          eyeR *= 1.0 - b;
          if (this.blinkPhase >= Math.PI) {
            this.blinkPhase = 0;
            this.blinkTimer = 2.4 + Math.random() * 2.6;
          }
        }
      }
    }

    // 2.5 Zero Two Dance (rhythmic hip sway + torso counter-tilt + double-beat bounce + elastic hair whip)
    let hipSwayX = 0;
    let hipTiltDeg = 0;
    let hipBounceY = 0;
    let danceArmGrooveL = 0;
    let danceArmGrooveR = 0;
    const isDancing = this.danceMode || (this.activeClip && this.activeClip.name === "dance");
    if (isDancing) {
      const phi = this.time * 6.25; // ~120 BPM Zero Two sway beat
      const sway = Math.sin(phi);
      const bounce = Math.abs(Math.sin(phi));
      const bounce2 = Math.cos(phi * 2.0);

      hipSwayX = sway * 0.105;
      hipTiltDeg = sway * 11.5;
      hipBounceY = -bounce * 0.028;

      bodyZ += -sway * 9.5;
      bodyX += -sway * 10.5;
      bodyY += -bounce * 0.036;

      headZ += sway * 10.5;
      headX += sway * 8.5;
      headY += -bounce2 * 5.5;

      danceArmGrooveL = sway * 3.8 + bounce * 2.2;
      danceArmGrooveR = -sway * 3.8 + bounce * 2.2;

      windBoost += -Math.cos(phi) * 1.15;

      if (this.expression === "normal" && !this.forcedVowel && !(tr && (tr.hasFace || tr.micLevel > 0.05))) {
        mouthMode = "open";
        mouthOpen = 0.45 + 0.35 * bounce;
        brow = 0.25 + 0.15 * bounce;
      }
    }

    // 3. Universal Game Action Clips
    if (this.activeClip) {
      this.activeClip.t += clampedDt;
      const p = Math.min(1, this.activeClip.t / this.activeClip.duration);
      const env = Math.sin(p * Math.PI);
      switch (this.activeClip.name) {
        case "dance":
          break;
        case "nod":
          headY -= Math.sin(p * Math.PI * 2.0) * 18.0 * env;
          break;
        case "head_tilt":
          headZ += Math.sin(p * Math.PI) * 18.0;
          headX += Math.sin(p * Math.PI) * 8.0;
          break;
        case "talk": {
          const vowels = ["A", "I", "U", "E", "O"];
          const vKey = vowels[Math.floor(this.time * 7.5) % vowels.length];
          const vs = VOWEL_SHAPES[vKey];
          const syllable = Math.abs(Math.sin(this.time * 13.5)) * (0.45 + 0.55 * Math.sin(this.time * 5.2));
          activeVowel = vKey;
          mouthMode = vs.mode;
          mouthOpen = Math.max(0.12, Math.min(1.0, syllable * env * 1.4));
          mouthScaleX = vs.scaleX;
          mouthScaleY = vs.scaleY * (0.45 + mouthOpen * 0.65);
          headY += Math.sin(this.time * 6.0) * 3.5 * env;
          break;
        }
        case "attack": {
          const lunge = p < 0.35 ? -Math.sin((p / 0.35) * Math.PI) * 0.5 : Math.sin(((p - 0.35) / 0.65) * Math.PI);
          bodyX += lunge * 16.0;
          bodyZ -= lunge * 11.0;
          headX += lunge * 20.0;
          headY -= lunge * 10.0;
          hopImpulse = lunge * 0.055;
          brow = -0.8;
          mouthMode = "open";
          mouthOpen = p > 0.3 && p < 0.78 ? 0.9 : 0.0;
          windBoost = Math.abs(lunge) * 1.4;
          armRSh += lunge * 68.0;
          armREl += Math.max(0, lunge) * 48.0;
          armLSh += Math.abs(lunge) * 26.0;
          armLEl += Math.abs(lunge) * 58.0;
          break;
        }
        case "hit": {
          const recoil = Math.sin(p * Math.PI);
          const shake = Math.sin(p * Math.PI * 8.0) * (1.0 - p);
          bodyX -= recoil * 14.0 - shake * 6.0;
          bodyZ += recoil * 12.0;
          headX -= recoil * 18.0;
          headY += recoil * 14.0;
          eyeL = 0.0;
          eyeR = 0.0;
          brow = -0.5;
          mouthMode = "surprised";
          mouthOpen = recoil;
          armLSh += recoil * 42.0;
          armRSh += recoil * 42.0;
          armLEl -= recoil * 14.0;
          armREl -= recoil * 14.0;
          break;
        }
        case "victory": {
          const bounce = Math.abs(Math.sin(p * Math.PI * 3.0)) * env;
          hopImpulse = bounce * 0.07;
          headZ += Math.sin(p * Math.PI * 3.0) * 10.0 * env;
          eyeL = 0.0;
          eyeR = 0.0;
          brow = 0.5;
          mouthMode = "open";
          mouthOpen = 0.75 * env;
          armLSh += env * 96.0 + bounce * 10.0;
          armRSh += env * 96.0 + bounce * 10.0;
          armLEl += env * 22.0;
          armREl += env * 22.0;
          break;
        }
        case "wind":
          windBoost = Math.sin(p * Math.PI) * 1.8;
          headX += Math.sin(p * Math.PI) * 6.0;
          break;
        case "bounce":
          hopImpulse = Math.sin(p * Math.PI) * 0.08;
          headY += Math.sin(p * Math.PI) * 6.0;
          armLSh += Math.sin(p * Math.PI) * 22.0;
          armRSh += Math.sin(p * Math.PI) * 22.0;
          break;
      }
      if (this.activeClip.t >= this.activeClip.duration) {
        this.activeClip = null;
      }
    }

    // Smoothly blend parameters
    const lerp = (a, b, k) => a + (b - a) * Math.min(1, clampedDt * k);
    this.params.headX = lerp(this.params.headX, headX, 12);
    this.params.headY = lerp(this.params.headY, headY, 12);
    this.params.headZ = lerp(this.params.headZ, headZ, 12);
    this.params.bodyX = lerp(this.params.bodyX, bodyX, 9);
    this.params.bodyY = lerp(this.params.bodyY, bodyY, 10);
    this.params.bodyZ = lerp(this.params.bodyZ, bodyZ, 9);
    this.params.gazeX = lerp(this.params.gazeX, gazeX, 16);
    this.params.gazeY = lerp(this.params.gazeY, gazeY, 16);
    this.params.eyeL = lerp(this.params.eyeL, eyeL, 24);
    this.params.eyeR = lerp(this.params.eyeR, eyeR, 24);
    this.params.brow = lerp(this.params.brow, brow, 14);
    this.params.mouthOpen = lerp(this.params.mouthOpen, mouthOpen, 20);
    this.params.mouthScaleX = lerp(this.params.mouthScaleX, mouthScaleX, 16);
    this.params.mouthScaleY = lerp(this.params.mouthScaleY, mouthScaleY, 16);
    this.params.mouthMode = mouthMode;
    this.params.vowel = activeVowel;
    this.params.blush = lerp(this.params.blush, expr.blush, 8);
    this.params.armLShoulder = lerp(this.params.armLShoulder, armLSh, 11);
    this.params.armLElbow = lerp(this.params.armLElbow, armLEl, 13);
    this.params.armRShoulder = lerp(this.params.armRShoulder, armRSh, 11);
    this.params.armRElbow = lerp(this.params.armRElbow, armREl, 13);
    this.params.hipSwayX = lerp(this.params.hipSwayX || 0, hipSwayX, 14);
    this.params.hipTiltDeg = lerp(this.params.hipTiltDeg || 0, hipTiltDeg, 14);
    this.params.hipBounceY = lerp(this.params.hipBounceY || 0, hipBounceY, 16);
    this.params.danceArmGrooveL = lerp(this.params.danceArmGrooveL || 0, danceArmGrooveL, 12);
    this.params.danceArmGrooveR = lerp(this.params.danceArmGrooveR || 0, danceArmGrooveR, 12);

    // 4. Physics3 Coupled Multi-Pendulum Solver
    const totalWind = this.params.wind + windBoost + Math.sin(this.time * 1.9) * 0.12;
    const phys = this.physicsEnabled
      ? this.physics3.step(
          {
            headX: this.params.headX,
            headY: this.params.headY,
            headZ: this.params.headZ,
            gazeX: this.params.gazeX,
            gazeY: this.params.gazeY,
            eyeOpen: 0.5 * (this.params.eyeL + this.params.eyeR),
            hairSway: this.params.hairSway,
            wind: totalWind,
            hopImpulse,
          },
          clampedDt
        )
      : {
          hairFrontRoot: 0, hairFrontTip: 0,
          hairBackRoot: 0, hairBackTip: 0,
          accRoot: 0, accTip: 0,
          eyeJellyX: 0, eyeJellyY: 0,
          lashWiggle: 0, hopY: 0,
        };

    this._deformAll(phys);
    this.engine.render(this.params.blush);
  }

  _deformAll(phys) {
    const m = this.engine.manifest;
    if (!m) return;

    const neck = this._toEngineSpace(m.anchors.neck);
    const headC = this._toEngineSpace(m.anchors.headCenter);
    const waist = this._toEngineSpace(m.anchors.waist);
    const eyeL = this._toEngineSpace(m.anchors.eyeL);
    const eyeR = this._toEngineSpace(m.anchors.eyeR);
    const mouthC = this._toEngineSpace(m.anchors.mouth);
    const shL = m.anchors.shoulderL ? this._toEngineSpace(m.anchors.shoulderL) : null;
    const elL = m.anchors.elbowL ? this._toEngineSpace(m.anchors.elbowL) : null;
    const shR = m.anchors.shoulderR ? this._toEngineSpace(m.anchors.shoulderR) : null;
    const elR = m.anchors.elbowR ? this._toEngineSpace(m.anchors.elbowR) : null;

    const smoothstep = (edge0, edge1, val) => {
      const t = Math.max(0, Math.min(1, (val - edge0) / (edge1 - edge0)));
      return t * t * (3 - 2 * t);
    };

    const applyArmFK = (x, y, shoulder, elbow, shoulderDeg, elbowDeg, sign) => {
      // 1. Rotate around shoulder joint (positive shoulderDeg raises arm outward/up)
      const sRad = (shoulderDeg * sign * Math.PI) / 180.0;
      const cosS = Math.cos(sRad);
      const sinS = Math.sin(sRad);
      const dx1 = x - shoulder[0];
      const dy1 = y - shoulder[1];
      let ax = shoulder[0] + dx1 * cosS - dy1 * sinS;
      let ay = shoulder[1] + dx1 * sinS + dy1 * cosS;

      // 2. Smooth 2-bone elbow bend for forearm & hand vertices below elbow
      if (elbow && Math.abs(elbowDeg) > 0.01) {
        const wElbow = smoothstep(elbow[1] + 0.08, elbow[1] - 0.11, y);
        if (wElbow > 0.001) {
          const ex0 = elbow[0] - shoulder[0];
          const ey0 = elbow[1] - shoulder[1];
          const ex = shoulder[0] + ex0 * cosS - ey0 * sinS;
          const ey = shoulder[1] + ex0 * sinS + ey0 * cosS;
          const eRad = (elbowDeg * sign * wElbow * Math.PI) / 180.0;
          const cosE = Math.cos(eRad);
          const sinE = Math.sin(eRad);
          const dx2 = ax - ex;
          const dy2 = ay - ey;
          ax = ex + dx2 * cosE - dy2 * sinE;
          ay = ey + dx2 * sinE + dy2 * cosE;
        }
      }
      return applyBodyTransform(ax, ay);
    };

    const yaw = this.params.headX / 30.0;
    const pitch = this.params.headY / 30.0;
    const rollRad = (this.params.headZ * Math.PI) / 180.0;
    const cosR = Math.cos(rollRad);
    const sinR = Math.sin(rollRad);

    const bodyRoll = (this.params.bodyZ * Math.PI) / 180.0;
    const cosB = Math.cos(bodyRoll);
    const sinB = Math.sin(bodyRoll);
    const bodyShiftX = this.params.bodyX * 0.0022;
    const bodyShiftY = this.params.bodyY + phys.hopY;

    const hipX = this.params.hipSwayX || 0;
    const hipRad = ((this.params.hipTiltDeg || 0) * Math.PI) / 180.0;
    const cosH = Math.cos(hipRad);
    const sinH = Math.sin(hipRad);
    const hipY = this.params.hipBounceY || 0;
    const isRaisedArmRig = m.armStyle === "raised_dance";

    const applyHipsTransform = (x, y) => {
      const dx = x - waist[0];
      const dy = y - waist[1];
      const hipW = Math.max(0.25, Math.min(1.0, (y - (waist[1] - 0.65)) / 0.65));
      const rx = dx * cosH - dy * sinH;
      const ry = dx * sinH + dy * cosH;
      return [
        waist[0] + rx + hipX * hipW,
        waist[1] + ry + (bodyShiftY * 0.55 + hipY) * hipW,
      ];
    };

    const applyBodyTransform = (x, y) => {
      const dx = x - waist[0];
      const dy = y - waist[1];
      const w = Math.max(0, Math.min(1, (y - waist[1] + 0.65) / 1.3));
      const waistFollow = (1.0 - w * 0.62) * hipX;
      const rx = waist[0] + dx * cosB - dy * sinB + bodyShiftX * w + waistFollow;
      const ry = waist[1] + dx * sinB + dy * cosB + bodyShiftY * w + hipY * 0.5;
      return [rx, ry];
    };

    const applyHeadTransform = (x, y, depthMul = 1.0) => {
      const [bx, by] = applyBodyTransform(x, y);
      const dx = bx - neck[0];
      const dy = by - neck[1];
      const rx = neck[0] + dx * cosR - dy * sinR + yaw * 0.048 * depthMul;
      const ry = neck[1] + dx * sinR + dy * cosR + pitch * 0.036 * depthMul;
      return [rx, ry];
    };

    for (const [id, part] of this.engine.parts) {
      const rest = part.restPos;
      const cur = part.curPos;
      const n = rest.length;

      if (id === "eye_left_closed") {
        part.alpha = this.params.eyeL < 0.25 ? 1.0 : 0.0;
      } else if (id === "eye_right_closed") {
        part.alpha = this.params.eyeR < 0.25 ? 1.0 : 0.0;
      } else if (id.startsWith("eye_left_")) {
        part.alpha = this.params.eyeL >= 0.25 ? 1.0 : 0.0;
      } else if (id.startsWith("eye_right_")) {
        part.alpha = this.params.eyeR >= 0.25 ? 1.0 : 0.0;
      } else if (id.startsWith("mouth_")) {
        const want =
          this.params.mouthMode === "open" || (this.params.mouthMode !== "surprised" && this.params.mouthOpen > 0.25)
            ? "mouth_open"
            : `mouth_${this.params.mouthMode}`;
        part.alpha = id === want ? 1.0 : 0.0;
      } else {
        part.alpha = 1.0;
      }

      for (let i = 0; i < n; i += 2) {
        const x = rest[i];
        const y = rest[i + 1];
        let nx = x, ny = y;

        if (id === "hips_skirt") {
          [nx, ny] = applyHipsTransform(x, y);
        } else if (id === "body") {
          [nx, ny] = applyBodyTransform(x, y);
        } else if (id === "arm_left" && shL) {
          if (isRaisedArmRig) {
            const groove = (this.params.danceArmGrooveL || 0) + this.params.armLShoulder * 0.14;
            const gRad = (groove * Math.PI) / 180.0;
            const cg = Math.cos(gRad), sg = Math.sin(gRad);
            const dx = x - shL[0], dy = y - shL[1];
            [nx, ny] = applyBodyTransform(shL[0] + dx * cg - dy * sg, shL[1] + dx * sg + dy * cg);
          } else {
            [nx, ny] = applyArmFK(x, y, shL, elL, this.params.armLShoulder, this.params.armLElbow, 1);
          }
        } else if (id === "arm_right" && shR) {
          if (isRaisedArmRig) {
            const groove = (this.params.danceArmGrooveR || 0) - this.params.armRShoulder * 0.14;
            const gRad = (groove * Math.PI) / 180.0;
            const cg = Math.cos(gRad), sg = Math.sin(gRad);
            const dx = x - shR[0], dy = y - shR[1];
            [nx, ny] = applyBodyTransform(shR[0] + dx * cg - dy * sg, shR[1] + dx * sg + dy * cg);
          } else {
            [nx, ny] = applyArmFK(x, y, shR, elR, this.params.armRShoulder, this.params.armRElbow, -1);
          }
        } else if (id === "accessory_back") {
          [nx, ny] = applyBodyTransform(x, y);
          const u = Math.max(0, Math.min(1, (waist[1] - y + 0.5) / 1.1));
          nx += evalBezierPath1D(u, 0, phys.accRoot * 0.5, phys.accRoot, phys.accTip) * 0.7;
        } else if (id === "back_hair") {
          [nx, ny] = applyHeadTransform(x, y, 0.55);
          const u = Math.max(0, Math.min(1, (headC[1] + 0.15 - y) / 1.15));
          // Cascading 2-stage Physics3 Bézier wave from root to tips
          nx += evalBezierPath1D(u, 0, phys.hairBackRoot * 0.45, phys.hairBackRoot * 0.95, phys.hairBackTip * 1.35) * 0.52;
        } else if (id === "front_hair") {
          [nx, ny] = applyHeadTransform(x, y, 1.18);
          const u = Math.max(0, Math.min(1, (headC[1] + 0.30 - y) / 0.85));
          nx += evalBezierPath1D(u, 0, phys.hairFrontRoot * 0.4, phys.hairFrontRoot * 0.9, phys.hairFrontTip * 1.25) * 0.42;
        } else if (id === "eye_left_iris" || id === "eye_right_iris") {
          const isL = id === "eye_left_iris";
          const ec = isL ? eyeL : eyeR;
          const open = isL ? this.params.eyeL : this.params.eyeR;
          // 2D Eye-Jelly elastic squash & jiggle
          const jx = Math.max(-0.006, Math.min(0.006, phys.eyeJellyX * 0.08));
          const jy = Math.max(-0.006, Math.min(0.006, phys.eyeJellyY * 0.08));
          const squashX = 1.0 - jy * 14.0;
          const squashY = Math.max(0.15, open) * (1.0 + jy * 14.0);
          const gx = this.params.gazeX * 0.022 + jx;
          const gy = this.params.gazeY * 0.016 + jy;
          const sx = ec[0] + (x - ec[0]) * squashX;
          const sy = ec[1] + (y - ec[1]) * squashY;
          [nx, ny] = applyHeadTransform(sx + gx, sy + gy, 1.08);
        } else if (id === "eye_left_sclera" || id === "eye_right_sclera") {
          const isL = id === "eye_left_sclera";
          const ec = isL ? eyeL : eyeR;
          const open = isL ? this.params.eyeL : this.params.eyeR;
          const sy = ec[1] + (y - ec[1]) * Math.max(0.08, open);
          [nx, ny] = applyHeadTransform(x, sy, 1.06);
        } else if (id === "eye_left_lash" || id === "eye_right_lash" || id === "eye_left_lid" || id === "eye_right_lid") {
          const isL = id.startsWith("eye_left_");
          const ec = isL ? eyeL : eyeR;
          const open = isL ? this.params.eyeL : this.params.eyeR;
          const drop = (isL ? m.anchors.eyeLLashDrop : m.anchors.eyeRLashDrop) * (1.0 - open);
          const outerWiggle = id.endsWith("_lash") ? Math.abs(x - ec[0]) * phys.lashWiggle * 0.25 : 0;
          [nx, ny] = applyHeadTransform(x, y - drop + outerWiggle, 1.09);
        } else if (id === "brow_left" || id === "brow_right") {
          const bOffset = this.params.brow * 0.022;
          [nx, ny] = applyHeadTransform(x, y + bOffset, 1.12);
        } else if (id === "mouth_open" || id === "mouth_surprised") {
          const sy = 0.35 + this.params.mouthOpen * 0.85 * this.params.mouthScaleY;
          const sx = this.params.mouthScaleX;
          const mx = mouthC[0] + (x - mouthC[0]) * sx;
          const my = mouthC[1] + (y - mouthC[1]) * sy;
          [nx, ny] = applyHeadTransform(mx, my, 1.10);
        } else {
          [nx, ny] = applyHeadTransform(x, y, 1.0);
        }

        cur[i] = nx;
        cur[i + 1] = ny;
      }
    }
  }
}
