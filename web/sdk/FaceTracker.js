/**
 * Local ARKit 52 Face Tracker + Microphone AIUEO Lip-Sync + Privacy Mode
 *
 * Runs 100% locally in the browser using MediaPipe FaceLandmarker (ARKit 52 blendshapes)
 * and Web Audio API. Raw webcam video never leaves the device, and Privacy Mode renders
 * only a dark neon facial wireframe preview.
 */
import { OneEuroFilter } from "./Physics3.js";

const MEDIAPIPE_ESM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";
const MEDIAPIPE_WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";
const FACE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

// Minimal landmark contours for Privacy Mode wireframe (face oval, eyes, brows, lips)
const PRIVACY_CONTOURS = [
  [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10],
  [33, 160, 158, 133, 153, 144, 33],
  [362, 385, 387, 263, 373, 380, 362],
  [70, 63, 105, 66, 107],
  [336, 296, 334, 293, 300],
  [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146, 61],
];

export class FaceTracker {
  constructor() {
    this.active = false;
    this.micActive = false;
    this.privacyMode = true;
    this.landmarker = null;
    this.stream = null;
    this.video = null;

    this.audioCtx = null;
    this.analyser = null;
    this.micStream = null;
    this.freqData = null;

    this.neutral = { yaw: 0, pitch: 0, roll: 0 };
    this.lastRawHead = { yaw: 0, pitch: 0, roll: 0 };

    this.filters = {
      headX: new OneEuroFilter(1.4, 0.05),
      headY: new OneEuroFilter(1.4, 0.05),
      headZ: new OneEuroFilter(1.2, 0.04),
      gazeX: new OneEuroFilter(1.8, 0.08),
      gazeY: new OneEuroFilter(1.8, 0.08),
      eyeL: new OneEuroFilter(2.4, 0.12),
      eyeR: new OneEuroFilter(2.4, 0.12),
      brow: new OneEuroFilter(1.6, 0.06),
      jaw: new OneEuroFilter(2.8, 0.14),
      smile: new OneEuroFilter(1.6, 0.06),
      funnel: new OneEuroFilter(2.0, 0.08),
    };

    this.latest = {
      hasFace: false,
      headX: 0, headY: 0, headZ: 0,
      gazeX: 0, gazeY: 0,
      eyeL: 1, eyeR: 1,
      brow: 0,
      mouthOpen: 0,
      mouthWidth: 0,
      mouthVowel: "closed",
      micLevel: 0,
      blendshapes: {},
    };
  }

  calibrate() {
    this.neutral = { ...this.lastRawHead };
  }

  async startFace(onStatus) {
    if (this.active) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Webcam não suportada neste navegador (use HTTPS ou localhost).");
    }
    onStatus?.("Carregando MediaPipe ARKit 52...");
    if (!this.landmarker) {
      const vision = await import(MEDIAPIPE_ESM);
      const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
      this.landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: "GPU" },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });
    }

    onStatus?.("Solicitando câmera local...");
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: false,
    });
    this.video = document.createElement("video");
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();

    Object.values(this.filters).forEach((f) => f.reset());
    this.active = true;
    onStatus?.("ARKit 52 ativo (100% local)");
  }

  stopFace() {
    this.active = false;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
    this.latest.hasFace = false;
  }

  async startMic() {
    if (this.micActive) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Microfone não suportado neste navegador.");
    }
    this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.audioCtx = new AudioCtx();
    const src = this.audioCtx.createMediaStreamSource(this.micStream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.65;
    src.connect(this.analyser);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
    this.micActive = true;
  }

  stopMic() {
    this.micActive = false;
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.latest.micLevel = 0;
  }

  _classifyVowelFromAudio() {
    if (!this.micActive || !this.analyser || !this.freqData) {
      return { level: 0, vowel: null };
    }
    this.analyser.getByteFrequencyData(this.freqData);
    let low = 0, mid = 0, high = 0;
    for (let i = 2; i < 14; i++) low += this.freqData[i];
    for (let i = 14; i < 42; i++) mid += this.freqData[i];
    for (let i = 42; i < 96; i++) high += this.freqData[i];
    low /= 12 * 255;
    mid /= 28 * 255;
    high /= 54 * 255;
    const energy = low * 0.45 + mid * 0.40 + high * 0.15;
    const level = Math.max(0, Math.min(1, (energy - 0.04) * 3.2));
    if (level < 0.08) return { level: 0, vowel: null };

    // Rough formant ratio heuristic for real-time anime AIUEO lip-sync
    let vowel = "A";
    if (high > mid * 1.15 && level < 0.6) vowel = "I";
    else if (low > mid * 1.35 && high < 0.14) vowel = "U";
    else if (mid > low * 1.1 && high > 0.15) vowel = "E";
    else if (low > 0.25 && mid > 0.18 && high < 0.18) vowel = "O";
    return { level, vowel };
  }

  _classifyVowelFromBlendshapes(jaw, smile, funnel) {
    if (jaw < 0.09) return "closed";
    if (funnel > 0.35 && jaw < 0.42) return "U";
    if (funnel > 0.28 && jaw >= 0.42) return "O";
    if (smile > 0.35 && jaw < 0.35) return "I";
    if (smile > 0.22 && jaw >= 0.35 && jaw < 0.6) return "E";
    return "A";
  }

  update(dt, previewCanvas = null) {
    const audio = this._classifyVowelFromAudio();
    this.latest.micLevel = audio.level;

    let landmarks = null;
    if (this.active && this.landmarker && this.video && this.video.readyState >= 2) {
      const nowMs = performance.now();
      const res = this.landmarker.detectForVideo(this.video, nowMs);
      if (res.faceLandmarks && res.faceLandmarks.length > 0) {
        landmarks = res.faceLandmarks[0];
        this.latest.hasFace = true;

        // 1. Head orientation from 4x4 facial transformation matrix
        if (res.facialTransformationMatrixes && res.facialTransformationMatrixes.length > 0) {
          const m = res.facialTransformationMatrixes[0].data;
          const sy = Math.sqrt(m[0] * m[0] + m[4] * m[4]);
          const pitch = Math.atan2(-m[8], sy) * (180 / Math.PI);
          const yaw = Math.atan2(m[9], m[10]) * (180 / Math.PI);
          const roll = Math.atan2(m[4], m[0]) * (180 / Math.PI);
          this.lastRawHead = { yaw, pitch, roll };

          const dx = Math.max(-30, Math.min(30, -(yaw - this.neutral.yaw) * 1.1));
          const dy = Math.max(-25, Math.min(25, (pitch - this.neutral.pitch) * 1.1));
          const dz = Math.max(-28, Math.min(28, -(roll - this.neutral.roll) * 1.0));
          this.latest.headX = this.filters.headX.filter(dx, dt);
          this.latest.headY = this.filters.headY.filter(dy, dt);
          this.latest.headZ = this.filters.headZ.filter(dz, dt);
        }

        // 2. ARKit 52 Blendshapes
        if (res.faceBlendshapes && res.faceBlendshapes.length > 0) {
          const bs = {};
          for (const c of res.faceBlendshapes[0].categories) {
            bs[c.categoryName] = c.score;
          }
          this.latest.blendshapes = bs;

          const blinkL = bs.eyeBlinkLeft ?? 0;
          const blinkR = bs.eyeBlinkRight ?? 0;
          this.latest.eyeL = this.filters.eyeL.filter(Math.max(0, Math.min(1, 1 - blinkL * 1.25)), dt);
          this.latest.eyeR = this.filters.eyeR.filter(Math.max(0, Math.min(1, 1 - blinkR * 1.25)), dt);

          const gx = ((bs.eyeLookOutLeft ?? 0) - (bs.eyeLookInLeft ?? 0) + (bs.eyeLookInRight ?? 0) - (bs.eyeLookOutRight ?? 0)) * 0.8;
          const gy = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0) - (bs.eyeLookDownLeft ?? 0) - (bs.eyeLookDownRight ?? 0)) * 0.7;
          this.latest.gazeX = this.filters.gazeX.filter(Math.max(-1, Math.min(1, gx)), dt);
          this.latest.gazeY = this.filters.gazeY.filter(Math.max(-1, Math.min(1, gy)), dt);

          const browUp = (bs.browInnerUp ?? 0) + 0.5 * ((bs.browOuterUpLeft ?? 0) + (bs.browOuterUpRight ?? 0));
          const browDown = 0.5 * ((bs.browDownLeft ?? 0) + (bs.browDownRight ?? 0));
          this.latest.brow = this.filters.brow.filter(Math.max(-1, Math.min(1, browUp - browDown * 1.3)), dt);

          const jaw = this.filters.jaw.filter(Math.min(1, (bs.jawOpen ?? 0) * 1.45), dt);
          const smile = this.filters.smile.filter(0.5 * ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)), dt);
          const funnel = this.filters.funnel.filter(Math.max(bs.mouthFunnel ?? 0, bs.mouthPucker ?? 0), dt);

          this.latest.mouthOpen = Math.max(jaw, audio.level);
          this.latest.mouthWidth = smile - funnel * 0.8;
          this.latest.mouthVowel =
            audio.level > jaw + 0.1 && audio.vowel
              ? audio.vowel
              : this._classifyVowelFromBlendshapes(this.latest.mouthOpen, smile, funnel);
        }
      } else {
        this.latest.hasFace = false;
      }
    } else if (this.micActive) {
      this.latest.mouthOpen = audio.level;
      this.latest.mouthVowel = audio.vowel || "closed";
    }

    if (previewCanvas) {
      this._drawPreview(previewCanvas, landmarks);
    }

    return this.latest;
  }

  _drawPreview(canvas, landmarks) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (this.active && this.video && !this.privacyMode) {
      ctx.save();
      ctx.scale(-1, 1);
      ctx.drawImage(this.video, -w, 0, w, h);
      ctx.restore();
    } else {
      // Privacy Mode dark grid backdrop
      ctx.fillStyle = "#080d18";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "rgba(78, 203, 255, 0.08)";
      ctx.lineWidth = 1;
      for (let x = 20; x < w; x += 20) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
      for (let y = 20; y < h; y += 20) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    }

    if (landmarks) {
      ctx.strokeStyle = "#4ecbff";
      ctx.lineWidth = 1.6;
      for (const path of PRIVACY_CONTOURS) {
        ctx.beginPath();
        path.forEach((idx, i) => {
          const pt = landmarks[idx];
          if (!pt) return;
          const px = (1 - pt.x) * w;
          const py = pt.y * h;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = "#8ea3c7";
      ctx.font = "11px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        this.active ? "Procurando rosto..." : "Modo Mic Lip-Sync ativo",
        w / 2,
        h / 2
      );
    }
  }
}
