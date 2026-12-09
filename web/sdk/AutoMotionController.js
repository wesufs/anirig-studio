/**
 * AutoMotionController — Universal automatic animation & physics controller for ANY .anirig character.
 * Drop any character.json into your game and call:
 *   controller.play("attack" | "hit" | "victory" | "talk" | "nod" | "head_tilt" | "wind" | "bounce")
 *   controller.setExpression("normal" | "happy" | "battle" | "blush" | "wink" | "pout" | "surprised" | "sleepy")
 *   controller.setLookAt(nx, ny)  // -1..+1
 */

class Spring1D {
  constructor(stiffness = 140, damping = 12) {
    this.k = stiffness;
    this.d = damping;
    this.x = 0;
    this.v = 0;
  }
  step(target, dt) {
    const f = (target - this.x) * this.k - this.v * this.d;
    this.v += f * dt;
    this.x += this.v * dt;
    return this.x;
  }
}

const EXPRESSIONS = {
  normal:    { eyeL: 1.0, eyeR: 1.0, brow: 0.0,  mouthMode: "closed", mouthOpen: 0.0, blush: 0.14 },
  happy:     { eyeL: 0.0, eyeR: 0.0, brow: 0.35, mouthMode: "open",   mouthOpen: 0.7, blush: 0.32 },
  battle:    { eyeL: 0.88, eyeR: 0.88, brow: -0.65, mouthMode: "pout", mouthOpen: 0.0, blush: 0.05 },
  blush:     { eyeL: 0.92, eyeR: 0.92, brow: 0.2, mouthMode: "closed", mouthOpen: 0.0, blush: 0.85 },
  wink:      { eyeL: 1.0, eyeR: 0.0, brow: 0.25, mouthMode: "open",   mouthOpen: 0.55, blush: 0.28 },
  pout:      { eyeL: 0.86, eyeR: 0.86, brow: -0.45, mouthMode: "pout", mouthOpen: 0.0, blush: 0.40 },
  surprised: { eyeL: 1.0, eyeR: 1.0, brow: 0.85, mouthMode: "surprised", mouthOpen: 0.85, blush: 0.15 },
  sleepy:    { eyeL: 0.28, eyeR: 0.28, brow: -0.2, mouthMode: "closed", mouthOpen: 0.0, blush: 0.20 },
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
      mouthMode: "closed",
      blush: 0.14,
      breathing: 0.45,
      hairSway: 0.75,
      wind: 0.0,
    };

    this.targetLook = { x: 0, y: 0 };
    this.expression = "normal";
    this.activeClip = null;
    this.blinkTimer = 2.4;
    this.blinkPhase = 0;

    this.hairFrontSpring = new Spring1D(120, 10);
    this.hairBackSpring = new Spring1D(85, 8);
    this.hopSpring = new Spring1D(180, 12);
    this.accSpring = new Spring1D(95, 7);
  }

  setLookAt(nx, ny) {
    this.targetLook.x = Math.max(-1, Math.min(1, nx));
    this.targetLook.y = Math.max(-1, Math.min(1, ny));
  }

  setExpression(name) {
    if (!EXPRESSIONS[name]) return;
    this.expression = name;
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

    // 1. Autonomous idle life (breathing, natural blink, subtle gaze drift)
    let headX = this.targetLook.x * 22.0;
    let headY = this.targetLook.y * 16.0;
    let headZ = -this.targetLook.x * 6.5;
    let bodyX = this.targetLook.x * 7.5;
    let bodyY = 0;
    let bodyZ = -this.targetLook.x * 3.0;
    let gazeX = this.targetLook.x;
    let gazeY = this.targetLook.y;
    let eyeL = expr.eyeL;
    let eyeR = expr.eyeR;
    let brow = expr.brow;
    let mouthOpen = expr.mouthOpen;
    let mouthMode = expr.mouthMode;
    let windBoost = 0;
    let hopImpulse = 0;

    if (this.autoLife) {
      const breath = Math.sin(this.time * 2.1) * this.params.breathing;
      bodyY += breath * 0.018;
      headY += breath * 1.4;
      headZ += Math.sin(this.time * 0.95) * 1.6;
      headX += Math.sin(this.time * 0.62) * 2.0;

      // Natural blink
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

    // 2. Universal Game Action Clips (work identically on ANY character!)
    if (this.activeClip) {
      this.activeClip.t += clampedDt;
      const p = Math.min(1, this.activeClip.t / this.activeClip.duration);
      const env = Math.sin(p * Math.PI);
      switch (this.activeClip.name) {
        case "nod":
          headY -= Math.sin(p * Math.PI * 2.0) * 18.0 * env;
          break;
        case "head_tilt":
          headZ += Math.sin(p * Math.PI) * 18.0;
          headX += Math.sin(p * Math.PI) * 8.0;
          break;
        case "talk": {
          const syllable = Math.abs(Math.sin(this.time * 13.5)) * (0.45 + 0.55 * Math.sin(this.time * 5.2));
          mouthMode = "open";
          mouthOpen = Math.max(0.1, Math.min(1.0, syllable * env * 1.4));
          headY += Math.sin(this.time * 6.0) * 3.5 * env;
          break;
        }
        case "attack": {
          // Wind-up back, lunge forward + battle brow + battle cry!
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
          break;
        }
        case "hit": {
          // Recoil backwards + recoil shake + closed wince eyes!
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
          break;
        }
        case "wind":
          windBoost = Math.sin(p * Math.PI) * 1.8;
          headX += Math.sin(p * Math.PI) * 6.0;
          break;
        case "bounce":
          hopImpulse = Math.sin(p * Math.PI) * 0.08;
          headY += Math.sin(p * Math.PI) * 6.0;
          break;
      }
      if (this.activeClip.t >= this.activeClip.duration) {
        this.activeClip = null;
      }
    }

    // Smoothly blend parameters
    const lerp = (a, b, k) => a + (b - a) * Math.min(1, clampedDt * k);
    this.params.headX = lerp(this.params.headX, headX, 10);
    this.params.headY = lerp(this.params.headY, headY, 10);
    this.params.headZ = lerp(this.params.headZ, headZ, 10);
    this.params.bodyX = lerp(this.params.bodyX, bodyX, 8);
    this.params.bodyY = lerp(this.params.bodyY, bodyY, 10);
    this.params.bodyZ = lerp(this.params.bodyZ, bodyZ, 8);
    this.params.gazeX = lerp(this.params.gazeX, gazeX, 14);
    this.params.gazeY = lerp(this.params.gazeY, gazeY, 14);
    this.params.eyeL = lerp(this.params.eyeL, eyeL, 22);
    this.params.eyeR = lerp(this.params.eyeR, eyeR, 22);
    this.params.brow = lerp(this.params.brow, brow, 12);
    this.params.mouthOpen = lerp(this.params.mouthOpen, mouthOpen, 18);
    this.params.mouthMode = mouthMode;
    this.params.blush = lerp(this.params.blush, expr.blush, 8);

    // 3. Secondary spring-damper physics (hair, hop, back accessories)
    const totalWind = this.params.wind + windBoost + Math.sin(this.time * 1.9) * 0.12;
    const hairTarget = (-this.params.headZ * 0.0045 - this.params.headX * 0.0018 + totalWind * 0.032) * this.params.hairSway;
    const hairFront = this.physicsEnabled ? this.hairFrontSpring.step(hairTarget, clampedDt) : 0;
    const hairBack = this.physicsEnabled ? this.hairBackSpring.step(hairTarget * 1.45, clampedDt) : 0;
    const hopY = this.physicsEnabled ? this.hopSpring.step(hopImpulse, clampedDt) : 0;
    const accSway = this.physicsEnabled ? this.accSpring.step(hairTarget * 1.8, clampedDt) : 0;

    this._deformAll(hairFront, hairBack, hopY, accSway);
    this.engine.render(this.params.blush);
  }

  _deformAll(hairFront, hairBack, hopY, accSway) {
    const m = this.engine.manifest;
    if (!m) return;

    const neck = this._toEngineSpace(m.anchors.neck);
    const headC = this._toEngineSpace(m.anchors.headCenter);
    const waist = this._toEngineSpace(m.anchors.waist);
    const eyeL = this._toEngineSpace(m.anchors.eyeL);
    const eyeR = this._toEngineSpace(m.anchors.eyeR);
    const mouthC = this._toEngineSpace(m.anchors.mouth);

    const yaw = this.params.headX / 30.0;
    const pitch = this.params.headY / 30.0;
    const rollRad = (this.params.headZ * Math.PI) / 180.0;
    const cosR = Math.cos(rollRad);
    const sinR = Math.sin(rollRad);

    const bodyRoll = (this.params.bodyZ * Math.PI) / 180.0;
    const cosB = Math.cos(bodyRoll);
    const sinB = Math.sin(bodyRoll);
    const bodyShiftX = this.params.bodyX * 0.0022;
    const bodyShiftY = this.params.bodyY + hopY;

    const applyBodyTransform = (x, y) => {
      const dx = x - waist[0];
      const dy = y - waist[1];
      const w = Math.max(0, Math.min(1, (y - waist[1] + 0.65) / 1.3));
      const rx = waist[0] + dx * cosB - dy * sinB + bodyShiftX * w;
      const ry = waist[1] + dx * sinB + dy * cosB + bodyShiftY * w;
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

      // Visibility & alpha rules for blink & mouth states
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
          this.params.mouthMode === "open" || this.params.mouthOpen > 0.25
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

        if (id === "body") {
          [nx, ny] = applyBodyTransform(x, y);
        } else if (id === "accessory_back") {
          [nx, ny] = applyBodyTransform(x, y);
          const swayW = Math.max(0, (waist[1] - y + 0.5));
          nx += accSway * swayW;
        } else if (id === "back_hair") {
          [nx, ny] = applyHeadTransform(x, y, 0.55);
          const drop = Math.max(0, headC[1] - y);
          nx += hairBack * drop * 1.45;
        } else if (id === "front_hair") {
          [nx, ny] = applyHeadTransform(x, y, 1.18);
          const drop = Math.max(0, headC[1] + 0.22 - y);
          nx += hairFront * drop * 1.35;
        } else if (id === "eye_left_iris" || id === "eye_right_iris") {
          const isL = id === "eye_left_iris";
          const ec = isL ? eyeL : eyeR;
          const open = isL ? this.params.eyeL : this.params.eyeR;
          const gx = this.params.gazeX * 0.022;
          const gy = this.params.gazeY * 0.016;
          const sy = ec[1] + (y - ec[1]) * Math.max(0.15, open);
          [nx, ny] = applyHeadTransform(x + gx, sy + gy, 1.08);
        } else if (id === "eye_left_sclera" || id === "eye_right_sclera") {
          const isL = id === "eye_left_sclera";
          const ec = isL ? eyeL : eyeR;
          const open = isL ? this.params.eyeL : this.params.eyeR;
          const sy = ec[1] + (y - ec[1]) * Math.max(0.08, open);
          [nx, ny] = applyHeadTransform(x, sy, 1.06);
        } else if (id === "eye_left_lash" || id === "eye_right_lash" || id === "eye_left_lid" || id === "eye_right_lid") {
          const isL = id.startsWith("eye_left_");
          const open = isL ? this.params.eyeL : this.params.eyeR;
          const drop = (isL ? m.anchors.eyeLLashDrop : m.anchors.eyeRLashDrop) * (1.0 - open);
          [nx, ny] = applyHeadTransform(x, y - drop, 1.09);
        } else if (id === "brow_left" || id === "brow_right") {
          const bOffset = this.params.brow * 0.022;
          [nx, ny] = applyHeadTransform(x, y + bOffset, 1.12);
        } else if (id === "mouth_open") {
          const scale = 0.35 + this.params.mouthOpen * 0.85;
          const my = mouthC[1] + (y - mouthC[1]) * scale;
          [nx, ny] = applyHeadTransform(x, my, 1.10);
        } else {
          [nx, ny] = applyHeadTransform(x, y, 1.0);
        }

        cur[i] = nx;
        cur[i + 1] = ny;
      }
    }
  }
}
