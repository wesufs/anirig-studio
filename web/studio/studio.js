import { AniRigEngine } from "../sdk/AniRigEngine.js";
import { AutoMotionController } from "../sdk/AutoMotionController.js";
import { FaceTracker } from "../sdk/FaceTracker.js";

const canvas = document.getElementById("glCanvas");
const engine = new AniRigEngine(canvas);
const controller = new AutoMotionController(engine);
const tracker = new FaceTracker();
window.__ANIRIG__ = { engine, controller, tracker };

const EXPR_LIST = [
  ["normal", "Normal"],
  ["happy", "Happy"],
  ["battle", "Battle"],
  ["blush", "Blush"],
  ["wink", "Wink"],
  ["pout", "Pout"],
  ["surprised", "Surprised"],
  ["sleepy", "Sleepy"],
];

const MOTION_LIST = [
  ["dance", "Zero Two Dance", false],
  ["attack", "Attack", true],
  ["hit", "Hit Recoil", true],
  ["victory", "Victory", false],
  ["talk", "Talk", false],
  ["nod", "Nod", false],
  ["head_tilt", "Head Tilt", false],
  ["wind", "Wind Gust", false],
  ["bounce", "Bounce", false],
];

const VOWEL_LIST = [
  [null, "Auto"],
  ["A", "A"],
  ["I", "I"],
  ["U", "U"],
  ["E", "E"],
  ["O", "O"],
];

const ARM_POSE_LIST = [
  ["relaxed", "Relaxado"],
  ["wave", "Acenar"],
  ["guard", "Guarda"],
  ["cheer", "Braços p/ cima"],
  ["hip", "Cintura"],
];

const codePreview = document.getElementById("codePreview");
function showCode(jsLine, csLine) {
  codePreview.textContent = `// Web SDK\n${jsLine}\n\n// Unity C#\n${csLine}`;
}

// AIUEO Vowel buttons
const vowelGrid = document.getElementById("vowelGrid");
VOWEL_LIST.forEach(([v, label]) => {
  const b = document.createElement("button");
  b.className = "btn" + (v === null ? " active" : "");
  b.textContent = label;
  b.onclick = () => {
    vowelGrid.querySelectorAll(".btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    controller.setVowel(v);
    showCode(
      v ? `rig.setVowel("${v}");` : `rig.setVowel(null);`,
      v ? `character.SetVowel("${v}");` : `character.SetVowel(null);`
    );
  };
  vowelGrid.appendChild(b);
});

// Arm Pose buttons
const armPoseGrid = document.getElementById("armPoseGrid");
const slArmLSh = document.getElementById("slArmLSh");
const slArmLEl = document.getElementById("slArmLEl");
const slArmRSh = document.getElementById("slArmRSh");
const slArmREl = document.getElementById("slArmREl");

function syncArmSliders() {
  slArmLSh.value = String(Math.round(controller.targetArms.lSh));
  slArmLEl.value = String(Math.round(controller.targetArms.lEl));
  slArmRSh.value = String(Math.round(controller.targetArms.rSh));
  slArmREl.value = String(Math.round(controller.targetArms.rEl));
}

ARM_POSE_LIST.forEach(([id, label]) => {
  const b = document.createElement("button");
  b.className = "btn" + (id === "relaxed" ? " active" : "");
  b.textContent = label;
  b.onclick = () => {
    armPoseGrid.querySelectorAll(".btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    controller.setArmPose(id);
    syncArmSliders();
    showCode(`rig.setArmPose("${id}");`, `character.SetArmPose("${id}");`);
  };
  armPoseGrid.appendChild(b);
});

function onArmSliderInput() {
  armPoseGrid.querySelectorAll(".btn").forEach((x) => x.classList.remove("active"));
  const lSh = parseFloat(slArmLSh.value);
  const lEl = parseFloat(slArmLEl.value);
  const rSh = parseFloat(slArmRSh.value);
  const rEl = parseFloat(slArmREl.value);
  controller.setArmAngles(lSh, lEl, rSh, rEl);
  showCode(`rig.setArmAngles(${lSh}, ${lEl}, ${rSh}, ${rEl});`, `character.SetArmAngles(${lSh}f, ${lEl}f, ${rSh}f, ${rEl}f);`);
}
[slArmLSh, slArmLEl, slArmRSh, slArmREl].forEach((sl) => (sl.oninput = onArmSliderInput));

// Expression buttons
const exprGrid = document.getElementById("exprGrid");
EXPR_LIST.forEach(([id, label]) => {
  const b = document.createElement("button");
  b.className = "btn" + (id === "normal" ? " active" : "");
  b.textContent = label;
  b.onclick = () => {
    exprGrid.querySelectorAll(".btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    controller.setExpression(id);
    const csEnum = label.replace(/\s+/g, "");
    showCode(`rig.setExpression("${id}");`, `character.SetExpression(AniRigExpression.${csEnum});`);
  };
  exprGrid.appendChild(b);
});

// Motion buttons
const motionGrid = document.getElementById("motionGrid");
MOTION_LIST.forEach(([id, label, isCombat]) => {
  const b = document.createElement("button");
  b.className = "btn" + (isCombat ? " combat" : "");
  b.textContent = label;
  b.onclick = () => {
    controller.play(id);
    const csEnum = id.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join("");
    showCode(`rig.play("${id}");`, `character.PlayMotion(AniRigMotion.${csEnum});`);
  };
  motionGrid.appendChild(b);
});

// Tracking Dock controls
const trackingDock = document.getElementById("trackingDock");
const trackPreview = document.getElementById("trackPreview");
const dockStatus = document.getElementById("dockStatus");
const mHead = document.getElementById("mHead");
const mEyes = document.getElementById("mEyes");
const mMouth = document.getElementById("mMouth");

function updateDockVisibility() {
  trackingDock.classList.toggle("hidden", !tracker.active && !tracker.micActive);
}

const btnFaceTrack = document.getElementById("btnFaceTrack");
btnFaceTrack.onclick = async () => {
  if (tracker.active) {
    tracker.stopFace();
    btnFaceTrack.classList.remove("active");
    if (!tracker.micActive) controller.applyTrackingFrame(null);
    updateDockVisibility();
    return;
  }
  try {
    btnFaceTrack.disabled = true;
    trackingDock.classList.remove("hidden");
    await tracker.startFace((s) => (dockStatus.textContent = s));
    btnFaceTrack.classList.add("active");
  } catch (err) {
    dockStatus.textContent = "Erro na câmera";
    alert("Face Tracking: " + err.message);
    updateDockVisibility();
  } finally {
    btnFaceTrack.disabled = false;
  }
};

const btnMicSync = document.getElementById("btnMicSync");
btnMicSync.onclick = async () => {
  if (tracker.micActive) {
    tracker.stopMic();
    btnMicSync.classList.remove("active");
    if (!tracker.active) controller.applyTrackingFrame(null);
    updateDockVisibility();
    return;
  }
  try {
    await tracker.startMic();
    btnMicSync.classList.add("active");
    dockStatus.textContent = tracker.active ? "ARKit 52 + Mic AIUEO" : "Mic Lip-Sync AIUEO";
    updateDockVisibility();
  } catch (err) {
    alert("Microfone: " + err.message);
  }
};

const btnPrivacy = document.getElementById("btnPrivacy");
btnPrivacy.onclick = () => {
  tracker.privacyMode = !tracker.privacyMode;
  btnPrivacy.classList.toggle("active", tracker.privacyMode);
};

document.getElementById("btnCalibrate").onclick = () => {
  tracker.calibrate();
};

const btnZeroTwoDance = document.getElementById("btnZeroTwoDance");
btnZeroTwoDance.onclick = () => {
  controller.setDanceMode(!controller.danceMode);
  btnZeroTwoDance.classList.toggle("active", controller.danceMode);
  showCode(
    `rig.setDanceMode(${controller.danceMode});`,
    `character.SetDanceMode(${controller.danceMode ? "true" : "false"});`
  );
};

// Standard toolbar toggles
const btnAutoLife = document.getElementById("btnAutoLife");
btnAutoLife.onclick = () => {
  controller.autoLife = !controller.autoLife;
  btnAutoLife.classList.toggle("active", controller.autoLife);
};

const btnPhysics = document.getElementById("btnPhysics");
btnPhysics.onclick = () => {
  controller.physicsEnabled = !controller.physicsEnabled;
  btnPhysics.classList.toggle("active", controller.physicsEnabled);
};

const btnAnimeBrows = document.getElementById("btnAnimeBrows");
btnAnimeBrows.onclick = () => {
  engine.animeBrowsOverBangs = !engine.animeBrowsOverBangs;
  btnAnimeBrows.classList.toggle("active", engine.animeBrowsOverBangs);
};

const btnMesh = document.getElementById("btnMesh");
btnMesh.onclick = () => {
  engine.showMesh = !engine.showMesh;
  btnMesh.classList.toggle("active", engine.showMesh);
};

let splitTarget = 0;
const btnSplit = document.getElementById("btnSplit");
btnSplit.onclick = () => {
  splitTarget = splitTarget > 0.5 ? 0 : 1;
  btnSplit.classList.toggle("active", splitTarget > 0.5);
};

document.getElementById("btnTheme").onclick = () => {
  document.body.classList.toggle("light");
};

document.getElementById("btnReset").onclick = () => {
  engine.camera = { zoom: 1.0, panX: 0.0, panY: 0.0 };
  controller.setLookAt(0, 0);
  controller.setExpression("normal");
  controller.setVowel(null);
  controller.setArmPose("relaxed");
  syncArmSliders();
  controller.physics3.reset();
};

// Sliders
document.getElementById("slBreath").oninput = (e) => (controller.params.breathing = parseFloat(e.target.value));
document.getElementById("slHair").oninput = (e) => (controller.params.hairSway = parseFloat(e.target.value));
document.getElementById("slWind").oninput = (e) => (controller.params.wind = parseFloat(e.target.value));

// Layer Zoom Lightbox (50% - 500%)
const lightbox = document.getElementById("lightbox");
const lbTitle = document.getElementById("lbTitle");
const lbMeta = document.getElementById("lbMeta");
const lbImg = document.getElementById("lbImg");
const lbZoom = document.getElementById("lbZoom");
const lbZoomVal = document.getElementById("lbZoomVal");
const lbViewport = document.getElementById("lbViewport");
const lbDownload = document.getElementById("lbDownload");

let lbScale = 1, lbPanX = 0, lbPanY = 0, lbDrag = false, lbLX = 0, lbLY = 0;

function updateLightboxTransform() {
  lbImg.style.transform = `translate(${lbPanX}px, ${lbPanY}px) scale(${lbScale})`;
  lbZoom.value = String(Math.round(lbScale * 100));
  lbZoomVal.textContent = `${Math.round(lbScale * 100)}%`;
}

function openLayerLightbox(layer) {
  const part = engine.parts.get(layer.id);
  if (!part) return;
  lbTitle.textContent = layer.label;
  lbMeta.textContent = `id: ${layer.id} · malha: ${layer.cols}×${layer.rows} · explodeZ: ${layer.explodeZ}`;
  lbImg.src = part.imageUrl;
  lbDownload.href = part.imageUrl;
  lbDownload.download = `${layer.id}.png`;
  lbScale = 1;
  lbPanX = 0;
  lbPanY = 0;
  updateLightboxTransform();
  lightbox.classList.remove("hidden");
}

function closeLightbox() {
  lightbox.classList.add("hidden");
}

lbZoom.oninput = () => {
  lbScale = parseInt(lbZoom.value, 10) / 100;
  updateLightboxTransform();
};
document.getElementById("lbChecker").onclick = () => {
  lbViewport.classList.toggle("checker-dark");
  lbViewport.classList.toggle("checker-light");
};
document.getElementById("lbClose").onclick = closeLightbox;
lightbox.addEventListener("click", (e) => {
  if (e.target === lightbox) closeLightbox();
});
lbViewport.addEventListener("wheel", (e) => {
  e.preventDefault();
  lbScale = Math.max(0.5, Math.min(5.0, lbScale * (e.deltaY > 0 ? 0.9 : 1.1)));
  updateLightboxTransform();
}, { passive: false });
lbViewport.addEventListener("pointerdown", (e) => {
  lbDrag = true;
  lbLX = e.clientX;
  lbLY = e.clientY;
});
window.addEventListener("pointermove", (e) => {
  if (!lbDrag) return;
  lbPanX += e.clientX - lbLX;
  lbPanY += e.clientY - lbLY;
  lbLX = e.clientX;
  lbLY = e.clientY;
  updateLightboxTransform();
});
window.addEventListener("pointerup", () => { lbDrag = false; });

// Canvas Pointer interactions
let dragging = false;
let panning = false;
let dragMoved = false;
let lastX = 0, lastY = 0;

canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("pointerdown", (e) => {
  dragMoved = false;
  lastX = e.clientX;
  lastY = e.clientY;
  if (e.button === 2) panning = true;
  else dragging = true;
});
window.addEventListener("pointermove", (e) => {
  if (lbDrag) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  if (Math.hypot(dx, dy) > 4) dragMoved = true;
  if (panning) {
    engine.camera.panX += (dx / canvas.clientWidth) * 2.0;
    engine.camera.panY -= (dy / canvas.clientHeight) * 2.0;
    lastX = e.clientX;
    lastY = e.clientY;
  } else if (dragging) {
    const rect = canvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    controller.setLookAt(nx, ny);
  }
});
window.addEventListener("pointerup", () => {
  if (dragging && !dragMoved) controller.play("bounce");
  dragging = false;
  panning = false;
});
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  engine.camera.zoom = Math.max(0.45, Math.min(2.6, engine.camera.zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
}, { passive: false });

window.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if (k === "escape" && !lightbox.classList.contains("hidden")) { closeLightbox(); return; }
  if (k === "m") btnMesh.click();
  if (k === "e") btnSplit.click();
  if (k === "r") document.getElementById("btnReset").click();
});

// Character loader & interactive layer inspector
async function loadSelectedCharacter(manifestUrl) {
  const manifest = await engine.loadCharacter(manifestUrl);
  const layerList = document.getElementById("layerList");
  const visibleLayers = manifest.layers.filter((l) => !l.hideInList);
  document.getElementById("layerCount").textContent = String(manifest.layers.length);
  const autoDance = manifest.armStyle === "raised_dance";
  controller.setDanceMode(autoDance);
  btnZeroTwoDance.classList.toggle("active", autoDance);
  layerList.innerHTML = "";
  visibleLayers.slice().reverse().forEach((layer) => {
    const row = document.createElement("div");
    row.className = "layer-item";

    const lbl = document.createElement("label");
    lbl.className = "layer-left";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.onchange = () => {
      const p = engine.parts.get(layer.id);
      if (p) p.visible = cb.checked;
      (layer.linkedIds || []).forEach((lid) => {
        const lp = engine.parts.get(lid);
        if (lp) lp.visible = cb.checked;
      });
    };
    const span = document.createElement("span");
    span.textContent = layer.label;
    lbl.append(cb, span);

    const zBtn = document.createElement("button");
    zBtn.className = "zoom-btn";
    zBtn.textContent = "Zoom";
    zBtn.title = "Inspecionar PNG transparente (50%-500%)";
    zBtn.onclick = () => openLayerLightbox(layer);

    row.append(lbl, zBtn);
    layerList.appendChild(row);
  });
}

async function init() {
  const res = await fetch("../../characters/registry.json");
  const reg = await res.json();
  const sel = document.getElementById("charSelect");
  reg.characters.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c.manifest;
    opt.textContent = c.name;
    sel.appendChild(opt);
  });
  sel.onchange = () => loadSelectedCharacter(sel.value);
  await loadSelectedCharacter(reg.characters[0].manifest);

  let last = performance.now();
  let frames = 0, fpsAcc = 0;
  const fpsBadge = document.getElementById("fpsBadge");

  function loop(now) {
    const dt = (now - last) / 1000;
    last = now;
    engine.layerSplit += (splitTarget - engine.layerSplit) * Math.min(1, dt * 8);

    if (tracker.active || tracker.micActive) {
      const frame = tracker.update(dt, trackPreview);
      controller.applyTrackingFrame(frame);
      mHead.textContent = `${Math.round(frame.headX)}°, ${Math.round(frame.headY)}°, ${Math.round(frame.headZ)}°`;
      mEyes.textContent = `${Math.round(frame.eyeL * 100)}% / ${Math.round(frame.eyeR * 100)}%`;
      mMouth.textContent = `${frame.mouthVowel || "-"} / ${Math.round(frame.micLevel * 100)}%`;
    }

    controller.update(dt);
    frames++;
    fpsAcc += dt;
    if (fpsAcc >= 0.5) {
      fpsBadge.textContent = `${Math.round(frames / fpsAcc)} FPS`;
      frames = 0;
      fpsAcc = 0;
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

init().catch((err) => {
  console.error(err);
  alert("Erro ao carregar AniRig Studio: " + err.message);
});
