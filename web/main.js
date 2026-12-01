// Loads game.wasm with an EMPTY import object, so the game code cannot call
// anything in the browser, then draws what it describes: the scene with
// WebGL2 (instanced, one draw call per mesh; fields of copies as meshes near
// the camera and as impostors far from it), the HUD on a 2D canvas, and
// sound through an AudioWorklet. Protocol: see engine/src/lib.rs.

const canvas = document.getElementById('c');
const hudCanvas = document.getElementById('hud');
const fatal = document.getElementById('fatal');
const tickEl = document.getElementById('tick');
const die = (msg) => { fatal.textContent = msg; fatal.classList.add('on'); };

const gl = canvas.getContext('webgl2', { antialias: true });
if (!gl) throw die('This browser has no WebGL2, so the game cannot run here.');
const hud = hudCanvas.getContext('2d');

const bytes = await (await fetch('game.wasm')).arrayBuffer();
const { instance } = await WebAssembly.instantiate(bytes, {});
const x = instance.exports;
x.lg_init(1);

// ---------------------------------------------------------------- input

const KEYS = {
  KeyW: 1, ArrowUp: 1, KeyS: 2, ArrowDown: 2, KeyA: 4, ArrowLeft: 4, KeyD: 8, ArrowRight: 8,
  KeyE: 16, Enter: 16, ShiftLeft: 32, ShiftRight: 32, Space: 64,
};
const held = new Set();
let latch = 0; // a tap shorter than one tick still counts
addEventListener('keydown', (e) => {
  const bit = KEYS[e.code];
  if (!bit || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  held.add(e.code);
  latch |= bit;
  startAudio();
});
addEventListener('keyup', (e) => held.delete(e.code));
addEventListener('blur', () => held.clear());
const keys = () => {
  let b = latch;
  for (const k of held) b |= KEYS[k];
  latch = 0;
  return b;
};

// ---------------------------------------------------------------- sound

let audio = null;
async function startAudio() {
  if (audio) return;
  audio = 'starting'; // browsers only allow sound after a key press
  try {
    const ctx = new AudioContext({ sampleRate: 48000 });
    await ctx.audioWorklet.addModule('audio.js');
    const node = new AudioWorkletNode(ctx, 'lastgame-audio');
    node.connect(ctx.destination);
    audio = node;
  } catch {
    audio = 'off';
  }
}
function pumpAudio() {
  const n = x.lg_audio_len();
  if (n && audio instanceof AudioWorkletNode) {
    const chunk = new Float32Array(x.memory.buffer, x.lg_audio(), n).slice();
    if (chunk.some((v) => v !== 0)) audio.port.postMessage(chunk, [chunk.buffer]);
  }
  x.lg_audio_clear();
}

// ---------------------------------------------------------------- gl

const compile = (type, src) => {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw die(gl.getShaderInfoLog(s));
  return s;
};
const program = (vs, fs) => {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw die(gl.getProgramInfoLog(p));
  return p;
};
const uniforms = (p, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
const prog = gl.createProgram();
gl.attachShader(prog, compile(gl.VERTEX_SHADER, `#version 300 es
layout(location=0) in vec3 pos;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 color;
layout(location=3) in mat4 model;
uniform mat4 vp;
out vec3 vN, vC, vW;
void main() {
  vec4 w = model * vec4(pos, 1.0);
  vW = w.xyz; vN = mat3(model) * normal; vC = color;
  gl_Position = vp * w;
}`));
gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float;
in vec3 vN, vC, vW;
uniform vec3 eye, sunDir, sun, ambient, skyLight, sky;
uniform float fog;
out vec4 o;
void main() {
  vec3 n = normalize(vN);
  float lit = max(dot(n, normalize(sunDir)), 0.0);
  float up = 0.5 + 0.5 * n.y;
  vec3 c = vC * (ambient + skyLight * up + sun * lit);
  float f = 1.0 - exp(-pow(length(vW - eye) / max(fog, 1.0), 2.0));
  o = vec4(mix(c, sky, f), 1.0);
}`));
gl.linkProgram(prog);
if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw die(gl.getProgramInfoLog(prog));
gl.useProgram(prog);
const U = Object.fromEntries(['vp', 'eye', 'sunDir', 'sun', 'ambient', 'skyLight', 'sky', 'fog'].map((n) => [n, gl.getUniformLocation(prog, n)]));
gl.enable(gl.DEPTH_TEST);
gl.enable(gl.CULL_FACE);
const instances = gl.createBuffer();

const meshes = [];
function syncMeshes() {
  // Meshes are append-only. Views are made fresh because memory growth detaches old ones.
  for (let i = meshes.length, n = x.lg_mesh_count(); i < n; i++) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer(), ebo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(x.memory.buffer, x.lg_mesh_vertices(i), x.lg_mesh_vertices_len(i)), gl.STATIC_DRAW);
    for (let a = 0; a < 3; a++) {
      gl.enableVertexAttribArray(a);
      gl.vertexAttribPointer(a, 3, gl.FLOAT, false, 36, a * 12);
    }
    const count = x.lg_mesh_indices_len(i);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(x.memory.buffer, x.lg_mesh_indices(i), count), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    for (let c = 0; c < 4; c++) {
      gl.enableVertexAttribArray(3 + c);
      gl.vertexAttribDivisor(3 + c, 1);
    }
    meshes.push({ vao, count, vbo, ebo });
  }
  gl.bindVertexArray(null);
}

// ---------------------------------------------------------------- fields
//
// A field is many copies of one mesh that never move (World::add_field): a
// forest. Copies near the camera are drawn as the mesh. A copy far away is an
// impostor: the mesh was drawn once from GRID x GRID directions of the upper
// half sphere into an atlas (colour and normal), and the copy is BANDS strips
// that face the camera, each only as wide as the picture is at that height,
// showing the picture taken from nearest to where the camera is. Press I to
// see the strips.

const GRID = 8, TILE = 128, BANDS = 8;
const CELL = 48;          // copies are grouped by squares of this many metres, and a square is drawn as a whole
const NEAR = 70;          // squares closer than this are drawn as meshes
const NEAR_COPIES = 3000; // at most this many mesh copies a frame, whatever a field looks like
const ATLAS = GRID * TILE;

const bakeProg = program(`#version 300 es
layout(location=0) in vec3 pos;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 color;
uniform mat4 view;
out vec3 vN, vC;
void main() {
  vN = normal; vC = color;
  gl_Position = view * vec4(pos, 1.0);
}`, `#version 300 es
precision highp float;
in vec3 vN, vC;
layout(location=0) out vec4 oColor;
layout(location=1) out vec4 oNormal;
void main() {
  oColor = vec4(vC, 1.0);
  oNormal = vec4(normalize(vN) * 0.5 + 0.5, 1.0);
}`);
const bakeView = gl.getUniformLocation(bakeProg, 'view');

// The direction a cell of the atlas was baked from: the half sphere unfolded
// into a square, with the cells on its rim looking from the horizon exactly,
// where a camera on the ground is. The shader below does the same sum, so
// keep the two in step.
function bakedFrom(i, j) {
  const qx = (i / (GRID - 1)) * 2 - 1, qy = (j / (GRID - 1)) * 2 - 1;
  const hx = (qx + qy) / 2, hz = (qx - qy) / 2;
  const d = [hx, 1 - Math.abs(hx) - Math.abs(hz), hz];
  const l = Math.hypot(...d);
  return d.map((c) => c / l);
}

const impostorProg = program(`#version 300 es
layout(location=0) in vec3 corner; // x 0 left to 1 right, y 0 bottom to 1 top of the band, z the band
layout(location=3) in mat4 model;
uniform mat4 vp;
uniform vec3 eye;
uniform vec2 shape; // height of the mesh's middle, radius of the ball around it
uniform sampler2D strips;
out vec2 vUv, vTurn, vEdge;
out vec3 vW;
const float GRID = ${GRID}.0, BANDS = ${BANDS}.0;
void main() {
  float size = length(model[0].xyz);
  vec2 turn = vec2(model[0].x, -model[0].z) / size; // cos and sin of the copy's yaw
  vec3 middle = model[3].xyz + vec3(0.0, shape.x * size, 0.0);
  vec3 e = eye - middle;
  // Towards the eye as the mesh sees it, never from below.
  vec3 d = normalize(vec3(turn.x * e.x - turn.y * e.z, max(e.y, 0.0), turn.y * e.x + turn.x * e.z) + vec3(0.0, 1e-4, 0.0));
  vec2 o = d.xz / (abs(d.x) + d.y + abs(d.z));
  vec2 cell = clamp(floor((vec2(o.x + o.y, o.x - o.y) * 0.5 + 0.5) * (GRID - 1.0) + 0.5), 0.0, GRID - 1.0);
  // The picture in that cell, and the plane it was taken in.
  vec2 q = cell / (GRID - 1.0) * 2.0 - 1.0;
  vec2 h = vec2(q.x + q.y, q.x - q.y) * 0.5;
  vec3 from = normalize(vec3(h.x, 1.0 - abs(h.x) - abs(h.y), h.y));
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), from));
  vec3 up = cross(from, right);
  vec4 bounds = texelFetch(strips, ivec2(int(corner.z), int(cell.y * GRID + cell.x)), 0);
  vec2 t = vec2(mix(bounds.r, bounds.g, corner.x), (corner.z + corner.y) / BANDS);
  vec3 l = (right * (t.x * 2.0 - 1.0) + up * (t.y * 2.0 - 1.0)) * shape.y * size;
  vW = middle + vec3(turn.x * l.x + turn.y * l.z, l.y, -turn.y * l.x + turn.x * l.z);
  vUv = (cell + t) / GRID; vTurn = turn; vEdge = corner.xy;
  gl_Position = vp * vec4(vW, 1.0);
}`, `#version 300 es
precision highp float;
in vec2 vUv, vTurn, vEdge;
in vec3 vW;
uniform sampler2D colors, normals;
uniform vec3 eye, sunDir, sun, ambient, skyLight, sky;
uniform float fog, show;
out vec4 o;
void main() {
  vec4 a = texture(colors, vUv);
  if (show > 0.5) {
    // The strips themselves: their edges and the diagonal of each, and a dotting where a strip is air.
    vec2 w = fwidth(vEdge) * 1.5;
    if (vEdge.x < w.x || vEdge.x > 1.0 - w.x || vEdge.y < w.y || vEdge.y > 1.0 - w.y || abs(vEdge.x - vEdge.y) < length(w) * 0.5) { o = vec4(1.0, 0.85, 0.2, 1.0); return; }
    if (a.a < 0.4) {
      if (mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y), 3.0) > 0.5) discard;
      o = vec4(0.95, 0.3, 0.75, 1.0); return;
    }
  }
  if (a.a < 0.4) discard;
  // Texels at the rim are part air: dividing by how much is not air gives the colour of the rest.
  vec4 b = texture(normals, vUv);
  vec3 nl = b.rgb / max(b.a, 0.01) * 2.0 - 1.0;
  vec3 n = normalize(vec3(vTurn.x * nl.x + vTurn.y * nl.z, nl.y, -vTurn.y * nl.x + vTurn.x * nl.z));
  float lit = max(dot(n, normalize(sunDir)), 0.0);
  float up = 0.5 + 0.5 * n.y;
  vec3 c = a.rgb / a.a * (ambient + skyLight * up + sun * lit);
  float f = 1.0 - exp(-pow(length(vW - eye) / max(fog, 1.0), 2.0));
  o = vec4(mix(c, sky, f), 1.0);
}`);
const UI = uniforms(impostorProg, ['vp', 'eye', 'shape', 'strips', 'colors', 'normals', 'sunDir', 'sun', 'ambient', 'skyLight', 'sky', 'fog', 'show']);

// The strips of one copy: BANDS quads on top of each other.
const stripVbo = gl.createBuffer(), stripEbo = gl.createBuffer();
{
  const v = [], ix = [];
  for (let b = 0; b < BANDS; b++) {
    v.push(0, 0, b, 1, 0, b, 1, 1, b, 0, 1, b);
    ix.push(b * 4, b * 4 + 1, b * 4 + 2, b * 4, b * 4 + 2, b * 4 + 3);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, stripVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, stripEbo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ix), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
}

let showStrips = new URLSearchParams(location.search).has('strips');
addEventListener('keydown', (e) => { if (e.code === 'KeyI' && !e.repeat) showStrips = !showStrips; });

const atlasTexture = (unit) => {
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 5, gl.RGBA8, ATLAS, ATLAS); // down to 8 pixels a picture: smaller ones would run into each other
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
};

// Draws mesh `m` from every direction into two atlases, and measures the strips.
function bake(m, vertices) {
  // The ball the mesh fits in, around the middle of its height. A little wider, so pictures do not touch.
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < vertices.length; i += 9) { lo = Math.min(lo, vertices[i]); hi = Math.max(hi, vertices[i]); }
  const mid = (lo + hi) / 2;
  let radius = 0;
  for (let i = 0; i < vertices.length; i += 9) radius = Math.max(radius, Math.hypot(vertices[i], vertices[i + 1] - mid, vertices[i + 2]));
  radius = Math.max(radius, 1e-3) * 1.06;

  const colors = atlasTexture(0), normals = atlasTexture(1);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colors, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, normals, 0);
  const depth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, ATLAS, ATLAS);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  gl.viewport(0, 0, ATLAS, ATLAS);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo);
  for (let a = 0; a < 3; a++) {
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 3, gl.FLOAT, false, 36, a * 12);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ebo);
  gl.useProgram(bakeProg);
  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      // Looking at the middle from `d`, no perspective, the ball filling the picture.
      const d = bakedFrom(i, j);
      const rl = Math.hypot(d[2], d[0]), r = [d[2] / rl, 0, -d[0] / rl]; // up x d
      const u = [d[1] * r[2] - d[2] * r[1], d[2] * r[0] - d[0] * r[2], d[0] * r[1] - d[1] * r[0]]; // d x right
      const k = 1 / radius, c = [0, mid, 0], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      gl.uniformMatrix4fv(bakeView, false, [
        r[0] * k, u[0] * k, -d[0] * k, 0, r[1] * k, u[1] * k, -d[1] * k, 0, r[2] * k, u[2] * k, -d[2] * k, 0,
        -dot(r, c) * k, -dot(u, c) * k, dot(d, c) * k, 1,
      ]);
      gl.viewport(i * TILE, j * TILE, TILE, TILE);
      gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0);
    }
  }
  gl.bindVertexArray(null);
  gl.deleteVertexArray(vao);

  // Per picture and band: the leftmost and rightmost pixel that is not air, as a share of the picture's width.
  const px = new Uint8Array(ATLAS * ATLAS * 4);
  gl.readBuffer(gl.COLOR_ATTACHMENT0);
  gl.readPixels(0, 0, ATLAS, ATLAS, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const bounds = new Uint8Array(BANDS * GRID * GRID * 4), rows = TILE / BANDS;
  let filled = 0;
  for (let view = 0; view < GRID * GRID; view++) {
    const x0 = (view % GRID) * TILE, y0 = Math.floor(view / GRID) * TILE;
    for (let b = 0; b < BANDS; b++) {
      let left = TILE, right = -1;
      for (let y = y0 + b * rows; y < y0 + (b + 1) * rows; y++) {
        for (let xx = 0; xx < TILE; xx++) {
          if (px[(y * ATLAS + x0 + xx) * 4 + 3]) { left = Math.min(left, xx); right = Math.max(right, xx); }
        }
      }
      if (right < 0) continue; // nothing at this height: the strip has no width
      const o = (view * BANDS + b) * 4;
      bounds[o] = Math.max(0, Math.floor(((left - 1) / TILE) * 255));
      bounds[o + 1] = Math.min(255, Math.ceil(((right + 2) / TILE) * 255));
      filled += bounds[o + 1] - bounds[o];
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteRenderbuffer(depth);
  for (const [unit, t] of [[0, colors], [1, normals]]) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  const strips = gl.createTexture();
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, strips);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, BANDS, GRID * GRID, 0, gl.RGBA, gl.UNSIGNED_BYTE, bounds);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return { colors, normals, strips, mid, radius, air: 1 - filled / (255 * BANDS * GRID * GRID) };
}

const fields = [];
const baked = new Map(); // mesh index to its impostor
function syncFields() {
  for (let i = fields.length, n = x.lg_field_count(); i < n; i++) {
    const mesh = x.lg_field_mesh(i), m = meshes[mesh];
    if (!m) throw new Error(`field ${i} is of a mesh that does not exist`);
    if (!baked.has(mesh)) baked.set(mesh, bake(m, new Float32Array(x.memory.buffer, x.lg_mesh_vertices(mesh), x.lg_mesh_vertices_len(mesh))));
    const impostor = baked.get(mesh);
    const places = new Float32Array(x.memory.buffer, x.lg_field_places(i), x.lg_field_places_len(i));
    // Copies sorted by square, one matrix each (as Mat4::from_pos_yaw_scale), and where each square's copies are.
    const count = places.length / 5, order = [...Array(count).keys()];
    const kx = Int32Array.from(order, (k) => Math.floor(places[k * 5] / CELL)), kz = Int32Array.from(order, (k) => Math.floor(places[k * 5 + 2] / CELL));
    order.sort((a, b) => kx[a] - kx[b] || kz[a] - kz[b]);
    const data = new Float32Array(count * 16), cells = [];
    order.forEach((k, at) => {
      const [px, py, pz, yaw, size] = places.subarray(k * 5, k * 5 + 5), c = Math.cos(yaw) * size, s = Math.sin(yaw) * size;
      data.set([c, 0, -s, 0, 0, size, 0, 0, s, 0, c, 0, px, py, pz, 1], at * 16);
      const cx = kx[k], cz = kz[k], last = cells[cells.length - 1];
      const cell = last && last.cx === cx && last.cz === cz ? last : cells[cells.push({ cx, cz, first: at, count: 0, lo: Infinity, hi: -Infinity }) - 1];
      cell.count++;
      cell.lo = Math.min(cell.lo, py);
      cell.hi = Math.max(cell.hi, py + (impostor.mid + impostor.radius) * size);
    });
    for (const c of cells) {
      // The ball a square's copies fit in.
      c.at = [(c.cx + 0.5) * CELL, (c.lo + c.hi) / 2, (c.cz + 0.5) * CELL];
      c.reach = Math.hypot(CELL * Math.SQRT1_2 + impostor.radius * 2, (c.hi - c.lo) / 2);
    }
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, stripVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, stripEbo);
    for (let c = 0; c < 4; c++) {
      gl.enableVertexAttribArray(3 + c);
      gl.vertexAttribDivisor(3 + c, 1);
    }
    gl.bindVertexArray(null);
    fields.push({ mesh: m, impostor, buffer, vao, cells, count });
  }
}

// The six sides of what the camera sees, from its matrix: a point is inside when every sum is positive.
function sides(m) {
  const row = (i) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const [r0, r1, r2, r3] = [0, 1, 2, 3].map(row);
  return [[r0, 1], [r0, -1], [r1, 1], [r1, -1], [r2, 1], [r2, -1]].map(([r, s]) => {
    const p = r3.map((v, k) => v + s * r[k]), l = Math.hypot(p[0], p[1], p[2]) || 1;
    return p.map((v) => v / l);
  });
}

function drawFields(vp, eye, light) {
  if (!fields.length) return;
  const planes = sides(vp), far = Math.min(1000, light.fog * 2.7); // beyond that the fog has taken everything
  const near = [], rest = [];
  for (const f of fields) {
    for (const c of f.cells) {
      const d = Math.hypot(c.at[0] - eye[0], c.at[2] - eye[2]) - c.reach;
      if (d > far || planes.some((p) => p[0] * c.at[0] + p[1] * c.at[1] + p[2] * c.at[2] + p[3] < -c.reach)) continue;
      (d < NEAR && !showStrips ? near : rest).push({ f, c, d });
    }
  }
  near.sort((a, b) => a.d - b.d);
  let copies = 0;
  while (near.length && copies + near[0].c.count > NEAR_COPIES) rest.push(near.pop());
  const span = ({ f, c }) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, f.buffer);
    for (let k = 0; k < 4; k++) gl.vertexAttribPointer(3 + k, 4, gl.FLOAT, false, 64, c.first * 64 + k * 16);
    return c.count;
  };
  for (const n of near) {
    copies += n.c.count;
    gl.bindVertexArray(n.f.mesh.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, n.f.mesh.count, gl.UNSIGNED_INT, 0, span(n));
  }
  if (!rest.length) return;
  gl.useProgram(impostorProg);
  gl.disable(gl.CULL_FACE);
  gl.uniformMatrix4fv(UI.vp, false, vp);
  gl.uniform3fv(UI.eye, eye);
  for (const k of ['sunDir', 'sun', 'ambient', 'skyLight', 'sky']) gl.uniform3fv(UI[k], light[k]);
  gl.uniform1f(UI.fog, light.fog);
  gl.uniform1f(UI.show, showStrips ? 1 : 0);
  gl.uniform1i(UI.colors, 0);
  gl.uniform1i(UI.normals, 1);
  gl.uniform1i(UI.strips, 2);
  let bound = null;
  for (const r of rest) {
    const im = r.f.impostor;
    if (bound !== im) {
      [im.colors, im.normals, im.strips].forEach((t, unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); });
      gl.uniform2f(UI.shape, im.mid, im.radius);
      bound = im;
    }
    gl.bindVertexArray(r.f.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, BANDS * 6, gl.UNSIGNED_SHORT, 0, span(r));
  }
  gl.enable(gl.CULL_FACE);
  gl.useProgram(prog);
}

// Column-major matrices, same as the engine.
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}
function lookAt(e, t) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((c) => c / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = norm(sub(e, t)), xa = norm(cross([0, 1, 0], z)), y = cross(z, xa);
  return [xa[0], y[0], z[0], 0, xa[1], y[1], z[1], 0, xa[2], y[2], z[2], 0, -dot(xa, e), -dot(y, e), -dot(z, e), 1];
}
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}

const rgba = (r, g, b, a) => `rgba(${[r, g, b].map((v) => Math.round(Math.min(Math.max(v, 0), 1) * 255)).join(',')},${Math.min(Math.max(a, 0), 1)})`;

// O lifts the camera to a bird's view of where the player is, and back. Only the picture changes.
let overview = false, lift = 0;
addEventListener('keydown', (e) => { if (e.code === 'KeyO' && !e.repeat) overview = !overview; });

function render() {
  gl.useProgram(prog);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  for (const c of [canvas, hudCanvas]) if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }

  const f = new Float32Array(x.memory.buffer, x.lg_frame(), x.lg_frame_len());
  const eye = [f[0], f[1], f[2]];
  lift += ((overview ? 1 : 0) - lift) * 0.06;
  if (lift > 1e-3) {
    // Up and back along the way the camera looks, still looking at the same spot.
    const dx = f[3] - eye[0], dz = f[5] - eye[2], l = Math.hypot(dx, dz) || 1;
    eye[0] -= (dx / l) * 110 * lift; eye[1] += 95 * lift; eye[2] -= (dz / l) * 110 * lift;
  }
  let at = 7;
  const take = (n) => { const v = f.subarray(at, at + n); at += n; return v; };
  const light = { sunDir: take(3), sun: take(3), ambient: take(3), skyLight: take(3), sky: take(3), fog: take(1)[0] };
  for (const k of ['sunDir', 'sun', 'ambient', 'skyLight', 'sky']) gl.uniform3fv(U[k], light[k]);
  gl.uniform1f(U.fog, light.fog);
  const sky = light.sky;

  gl.viewport(0, 0, w, h);
  gl.clearColor(sky[0], sky[1], sky[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const vp = mul(perspective(f[6], w / h, 0.1, 1000), lookAt(eye, [f[3], f[4], f[5]]));
  gl.uniformMatrix4fv(U.vp, false, vp);
  gl.uniform3fv(U.eye, eye);

  // Group draws by mesh: one instanced draw call per mesh.
  const draws = take(1)[0];
  const groups = new Map();
  for (let i = 0; i < draws; i++) {
    const d = take(17);
    (groups.get(d[0]) ?? groups.set(d[0], []).get(d[0])).push(d.subarray(1));
  }
  const data = new Float32Array(draws * 16);
  let n = 0;
  const spans = [];
  for (const [mesh, list] of groups) {
    spans.push([mesh, n, list.length]);
    for (const m of list) data.set(m, (n++) * 16);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, instances);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
  for (const [mesh, first, count] of spans) {
    const m = meshes[mesh];
    gl.bindVertexArray(m.vao);
    for (let c = 0; c < 4; c++) gl.vertexAttribPointer(3 + c, 4, gl.FLOAT, false, 64, first * 64 + c * 16);
    gl.drawElementsInstanced(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0, count);
  }
  drawFields(vp, eye, light);
  gl.bindVertexArray(null);

  // HUD: rectangles and plain ASCII text, positions as fractions of the screen.
  hud.clearRect(0, 0, w, h);
  const items = take(1)[0];
  for (let i = 0; i < items; i++) {
    const [kind, hx, hy, a, b, r, g, bl, al] = take(9);
    hud.fillStyle = rgba(r, g, bl, al);
    if (kind === 0) {
      hud.fillRect(hx * w, hy * h, a * w, b * h);
    } else {
      const text = String.fromCharCode(...take(b).filter((c) => c >= 32 && c < 127));
      hud.font = `${Math.max(1, Math.round(a * h))}px ui-monospace, monospace`;
      hud.textBaseline = 'top';
      hud.fillText(text, hx * w, hy * h);
    }
  }
}

// ---------------------------------------------------------------- loop

const STEP = 1000 / 60;
let acc = 0, last = performance.now();
function frame(now) {
  acc += Math.min(now - last, 250);
  last = now;
  try {
    for (let n = 0; acc >= STEP; n++) {
      if (n === 8) { acc = 0; break; } // too slow to catch up: drop time, not frames
      x.lg_step(keys());
      acc -= STEP;
    }
    pumpAudio();
    syncMeshes();
    syncFields();
    render();
  } catch (e) {
    return die(`The game crashed at tick ${x.lg_tick()}. This build is broken; the next accepted change can fix it. (${e.message})`);
  }
  tickEl.textContent = `tick ${x.lg_tick()}`;
  requestAnimationFrame(frame);
}
canvas.focus();
requestAnimationFrame(frame);
