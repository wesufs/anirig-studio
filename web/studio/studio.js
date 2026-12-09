import { AniRigEngine } from "../sdk/AniRigEngine.js";
import { AutoMotionController } from "../sdk/AutoMotionController.js";

const canvas = document.getElementById("glCanvas");
const engine = new AniRigEngine(canvas);
const controller = new AutoMotionController(engine);
window.__ANIRIG__ = { engine, controller };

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
  ["attack", "Attack", true],
  ["hit", "Hit Recoil", true],
  ["victory", "Victory", false],
  ["talk", "Talk", false],
  ["nod", "Nod", false],
  ["head_tilt", "Head Tilt", false],
  ["wind", "Wind Gust", false],
  ["bounce", "Bounce", false],
];

const codePreview = document.getElementById("codePreview");
function showCode(jsLine, csLine) {
  codePreview.textContent = `// Web SDK\n${jsLine}\n\n// Unity C#\n${csLine}`;
}

// Build Expression buttons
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

// Build Motion buttons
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

// Toolbar toggles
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

document.getElementById("btnReset").onclick = () => {
  engine.camera = { zoom: 1.0, panX: 0.0, panY: 0.0 };
  controller.setLookAt(0, 0);
  controller.setExpression("normal");
};

// Sliders
document.getElementById("slBreath").oninput = (e) => (controller.params.breathing = parseFloat(e.target.value));
document.getElementById("slHair").oninput = (e) => (controller.params.hairSway = parseFloat(e.target.value));
document.getElementById("slWind").oninput = (e) => (controller.params.wind = parseFloat(e.target.value));

// Pointer interactions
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
  if (k === "m") btnMesh.click();
  if (k === "e") btnSplit.click();
  if (k === "r") document.getElementById("btnReset").click();
});

// Character loader & layer list
async function loadSelectedCharacter(manifestUrl) {
  const manifest = await engine.loadCharacter(manifestUrl);
  const layerList = document.getElementById("layerList");
  const visibleLayers = manifest.layers.filter((l) => !l.hideInList);
  document.getElementById("layerCount").textContent = String(manifest.layers.length);
  layerList.innerHTML = "";
  visibleLayers.slice().reverse().forEach((layer) => {
    const row = document.createElement("label");
    row.className = "layer-item";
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
    row.append(cb, span);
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
