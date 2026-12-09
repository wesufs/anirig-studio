/**
 * AniRigEngine — Zero-dependency WebGL2 Deformable Mesh Renderer for .anirig bundles.
 * Supports hardware stencil eye clipping, procedural blush, wireframe overlay, and 2.5D layer split.
 */

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
uniform vec2 uScale;
uniform vec2 uOffset;
out vec2 vUv;
void main() {
  vUv = aUv;
  vec2 p = aPos * uScale + uOffset;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uAlpha;
uniform float uBlush;
uniform vec2 uBlushL;
uniform vec2 uBlushR;
uniform vec2 uBlushRad;
out vec4 outColor;
void main() {
  vec4 c = texture(uTex, vUv);
  if (c.a < 0.01) discard;
  if (uBlush > 0.001) {
    vec2 dL = (vUv - uBlushL) / uBlushRad;
    vec2 dR = (vUv - uBlushR) / uBlushRad;
    float b = exp(-dot(dL, dL) * 1.9) + exp(-dot(dR, dR) * 1.9);
    vec3 blushCol = vec3(0.98, 0.42, 0.50);
    c.rgb = mix(c.rgb, blushCol, clamp(b * uBlush * 0.55, 0.0, 0.6));
  }
  outColor = vec4(c.rgb, c.a * uAlpha);
}`;

const WIRE_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec4 uColor;
out vec4 outColor;
void main() {
  float a = texture(uTex, vUv).a;
  if (a < 0.12) discard;
  outColor = uColor;
}`;

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(s));
  }
  return s;
}

function linkProgram(gl, vsSrc, fsSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, compileShader(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p));
  }
  return p;
}

function buildGridMesh(cols, rows, bbox, aspect) {
  const [x0, y0, x1, y1] = bbox;
  const count = (cols + 1) * (rows + 1);
  const restPos = new Float32Array(count * 2);
  const uv = new Float32Array(count * 2);
  let k = 0;
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    const ny = y0 + (y1 - y0) * v;
    const cy = 1.0 - ny * 2.0; // NDC Y (+1 top, -1 bottom)
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const nx = x0 + (x1 - x0) * u;
      const cx = (nx * 2.0 - 1.0) * aspect;
      restPos[k] = cx;
      restPos[k + 1] = cy;
      uv[k] = u;
      uv[k + 1] = v;
      k += 2;
    }
  }
  const triIdx = [];
  const wireIdx = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + (cols + 1);
      const e = d + 1;
      triIdx.push(a, d, b, b, d, e);
      wireIdx.push(a, b, a, d, b, d);
    }
  }
  return {
    restPos,
    uv,
    triIdx: new Uint16Array(triIdx),
    wireIdx: new Uint16Array(wireIdx),
    vertCount: count,
  };
}

export class AniRigEngine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error("WebGL2 not supported in this browser");
    this.gl = gl;
    this.prog = linkProgram(gl, VERT_SRC, FRAG_SRC);
    this.wireProg = linkProgram(gl, VERT_SRC, WIRE_FRAG_SRC);
    this.parts = new Map();
    this.order = [];
    this.manifest = null;
    this.aspect = 0.75;
    this.camera = { zoom: 1.0, panX: 0.0, panY: 0.0 };
    this.showMesh = false;
    this.layerSplit = 0.0;
    this.animeBrowsOverBangs = true;
  }

  async loadCharacter(manifestUrl) {
    const res = await fetch(manifestUrl);
    if (!res.ok) throw new Error(`Failed to load manifest: ${manifestUrl}`);
    const manifest = await res.json();
    const baseUrl = manifestUrl.slice(0, manifestUrl.lastIndexOf("/") + 1);

    this.manifest = manifest;
    this.aspect = manifest.canvasW / manifest.canvasH;
    this.parts.clear();
    this.order = [];

    const gl = this.gl;
    await Promise.all(
      manifest.layers.map(async (layer) => {
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.crossOrigin = "anonymous";
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = baseUrl + layer.file;
        });
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);

        const mesh = buildGridMesh(layer.cols, layer.rows, layer.bbox, this.aspect);
        const curPos = new Float32Array(mesh.restPos);

        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        const posBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, curPos, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        const uvBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
        gl.bufferData(gl.ARRAY_BUFFER, mesh.uv, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

        const triBuf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triBuf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.triIdx, gl.STATIC_DRAW);

        const wireBuf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireBuf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.wireIdx, gl.STATIC_DRAW);
        gl.bindVertexArray(null);

        this.parts.set(layer.id, {
          ...layer,
          imageUrl: baseUrl + layer.file,
          tex,
          vao,
          posBuf,
          triBuf,
          wireBuf,
          restPos: mesh.restPos,
          curPos,
          triCount: mesh.triIdx.length,
          wireCount: mesh.wireIdx.length,
          visible: true,
          alpha: 1.0,
        });
      })
    );
    this.order = manifest.layers.map((l) => l.id);
    return manifest;
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.floor(this.canvas.clientWidth * dpr);
    const h = Math.floor(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  uploadPart(part) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, part.posBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.curPos);
  }

  render(blushAmount = 0.0) {
    if (!this.manifest) return;
    this.resize();
    const gl = this.gl;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const viewAspect = cw / Math.max(ch, 1);

    const scaleY = 0.94 * this.camera.zoom;
    const scaleX = scaleY / viewAspect;

    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const drawPart = (part, isMask = false, maskTest = false, alphaMul = 1.0) => {
      const effectiveAlpha = part ? part.alpha * alphaMul : 0;
      if (!part || !part.visible || effectiveAlpha <= 0.005) return;
      this.uploadPart(part);

      const splitOffsetX = this.layerSplit * part.explodeZ * 0.10;
      const splitOffsetY = this.layerSplit * part.explodeZ * 0.02;

      if (isMask) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0xff);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      } else if (maskTest) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0x00);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      } else {
        gl.disable(gl.STENCIL_TEST);
      }

      gl.useProgram(this.prog);
      gl.bindVertexArray(part.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.triBuf);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, part.tex);
      gl.uniform1i(gl.getUniformLocation(this.prog, "uTex"), 0);
      gl.uniform2f(gl.getUniformLocation(this.prog, "uScale"), scaleX, scaleY);
      gl.uniform2f(
        gl.getUniformLocation(this.prog, "uOffset"),
        this.camera.panX + splitOffsetX,
        this.camera.panY + splitOffsetY
      );
      gl.uniform1f(gl.getUniformLocation(this.prog, "uAlpha"), effectiveAlpha);

      const isFace = part.role === "face_base";
      gl.uniform1f(gl.getUniformLocation(this.prog, "uBlush"), isFace ? blushAmount : 0.0);
      if (isFace && this.manifest.blushUV) {
        const b = this.manifest.blushUV;
        gl.uniform2f(gl.getUniformLocation(this.prog, "uBlushL"), b.left[0], b.left[1]);
        gl.uniform2f(gl.getUniformLocation(this.prog, "uBlushR"), b.right[0], b.right[1]);
        gl.uniform2f(gl.getUniformLocation(this.prog, "uBlushRad"), b.radius[0], b.radius[1]);
      }

      gl.drawElements(gl.TRIANGLES, part.triCount, gl.UNSIGNED_SHORT, 0);

      if (this.showMesh) {
        gl.disable(gl.STENCIL_TEST);
        gl.useProgram(this.wireProg);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.wireBuf);
        gl.uniform1i(gl.getUniformLocation(this.wireProg, "uTex"), 0);
        gl.uniform2f(gl.getUniformLocation(this.wireProg, "uScale"), scaleX, scaleY);
        gl.uniform2f(
          gl.getUniformLocation(this.wireProg, "uOffset"),
          this.camera.panX + splitOffsetX,
          this.camera.panY + splitOffsetY
        );
        const wc = part.wireColor || [0.3, 0.9, 1.0, 0.45];
        gl.uniform4f(gl.getUniformLocation(this.wireProg, "uColor"), wc[0], wc[1], wc[2], wc[3]);
        gl.drawElements(gl.LINES, part.wireCount, gl.UNSIGNED_SHORT, 0);
      }
    };

    for (const id of this.order) {
      const part = this.parts.get(id);
      if (!part) continue;
      if (id === "eye_left_sclera" || id === "eye_right_sclera") {
        drawPart(part, true, false);
      } else if (id === "eye_left_iris" || id === "eye_right_iris") {
        drawPart(part, false, true);
      } else {
        drawPart(part, false, false);
      }
    }

    // Authentic anime pass: translucent eyebrows & upper eyelashes subtly shine through bangs
    if (this.animeBrowsOverBangs && this.layerSplit < 0.05) {
      for (const id of ["brow_left", "brow_right", "eye_left_lash", "eye_right_lash"]) {
        const part = this.parts.get(id);
        if (part) drawPart(part, false, false, id.startsWith("brow_") ? 0.30 : 0.22);
      }
    }

    gl.disable(gl.STENCIL_TEST);
    gl.bindVertexArray(null);
  }
}
