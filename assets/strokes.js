// The painted head: a portrait made of about 90,000 brushstrokes in 3D, drawn inside splat.js's scene.
//
// StrokeHead(gl, buffer) reads a .strokes file (made by brushstroke/web.py from the head scan) and
// returns { draw }. Each stroke is a small curved strip textured with one of 27 real brush marks:
// the ink is its shape, the height gives it raised paint that catches the light.
//   - neighbours change places as the head turns; two paint orders are drawn and dissolved into
//     each other, so a stroke fades over or under its neighbour and never pops
//   - at the start the portrait paints itself: loose block-in strokes, then the broad planes from
//     the top left down, then finer and finer touches closing in on the eyes (u_t, in seconds)
window.StrokeHead = async (gl, buf, opts = {}) => {
  const head = new DataView(buf), REC = 26, HDR = 12;
  if (head.getUint32(0, false) !== 0x53544b31) throw new Error('not a .strokes file');      // 'STK1'
  const nh = head.getUint32(4, true), picSize = head.getUint32(8, true);
  const raw = new Uint8Array(buf, HDR, nh * REC), dv = new DataView(buf, HDR, nh * REC);
  const FL = 84, n = nh + FL, TW = 2048, TEX = 6;                  // FL: the loose block-in strokes
  const F = new Float32Array(TW * Math.ceil(n * TEX / TW) * 4), P = new Float32Array(n * 3);
  const LVL = new Uint8Array(n), LUM = new Float32Array(n);
  const END = 2.9;                                                 // the painting is finished (seconds)

  // ── strokes: centre+length, tangent+width, normal+bend, colour+side bend, brush/level/alpha/id, form normal ──
  for (let i = 0; i < nh; i++) {
    const o = i * REC, q = i * 24;
    for (let k = 0; k < 3; k++) {
      F[q + k] = P[i * 3 + k] = dv.getUint16(o + k * 2, true) / 65535 * 1.2 - 0.8;
      F[q + 4 + k] = dv.getInt8(o + 6 + k) / 127;
      F[q + 8 + k] = dv.getInt8(o + 9 + k) / 127;
      F[q + 12 + k] = raw[o + 20 + k] / 255;
    }
    F[q + 3] = dv.getUint16(o + 12, true) / 65535 * 0.1; F[q + 7] = dv.getUint16(o + 14, true) / 65535 * 0.1;
    F[q + 11] = dv.getInt16(o + 16, true) / 32767 * 0.05; F[q + 15] = dv.getInt16(o + 18, true) / 32767 * 0.05;
    F[q + 16] = raw[o + 23]; F[q + 17] = LVL[i] = raw[o + 24]; F[q + 18] = raw[o + 25] / 255; F[q + 19] = i;
    LUM[i] = 0.3 * F[q + 12] + 0.59 * F[q + 13] + 0.11 * F[q + 14];
  }
  // the large form under each stroke: neighbouring normals averaged, so light falls on planes and not on single marks
  {
    const C = 0.011, X = 96, Y = 112, Z = 96, lo = [-0.72, -0.76, -0.6], A = new Float32Array(X * Y * Z * 3);
    const cell = i => [0, 1, 2].map(k => Math.floor((P[i * 3 + k] - lo[k]) / C));
    const ok = c => c[0] > 0 && c[1] > 0 && c[2] > 0 && c[0] < X - 1 && c[1] < Y - 1 && c[2] < Z - 1;
    for (let i = 0; i < nh; i++) {
      const q = i * 24, c = cell(i); if (!ok(c) || F[q + 16] >= 64) continue;
      const k = ((c[2] * Y + c[1]) * X + c[0]) * 3, w = F[q + 3] * F[q + 7];
      for (let j = 0; j < 3; j++) A[k + j] += w * F[q + 8 + j];
    }
    for (let i = 0; i < nh; i++) {
      const q = i * 24, c = cell(i); let mx = 0, my = 0, mz = 0;
      if (ok(c)) for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let e = -1; e < 2; e++) {
        const k = (((c[2] + a) * Y + c[1] + b) * X + c[0] + e) * 3, w = (a ? 1 : 2) * (b ? 1 : 2) * (e ? 1 : 2);
        mx += w * A[k]; my += w * A[k + 1]; mz += w * A[k + 2];
      }
      const l = Math.hypot(mx, my, mz), own = F[q + 16] >= 64 ? 0 : 0.3, m = [mx, my, mz];
      for (let j = 0; j < 3; j++) F[q + 20 + j] = l > 1e-9 ? m[j] / l * (1 - own) + own * F[q + 8 + j] : F[q + 8 + j];
    }
  }
  // the block-in: big loose strokes picked from the broad ones that face the front, spread evenly
  {
    let sd = 5; const rnd = () => (sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296;
    const BIG = [0, 1, 3, 7, 8, 10, 17, 18, 26], got = [];
    for (let tries = 0, gap = 0.05; got.length < FL && tries < 60000; tries++) {
      if (tries % 6000 === 5999) gap *= 0.82;
      const i = Math.floor(rnd() * nh), q = i * 24;
      if (LVL[i] < 1 || LVL[i] > 2 || F[q + 16] >= 64 || F[q + 10] > -0.35 || LUM[i] < 0.12) continue;
      if (got.some(g => Math.hypot(P[g * 3] - P[i * 3], P[g * 3 + 1] - P[i * 3 + 1], P[g * 3 + 2] - P[i * 3 + 2]) < gap)) continue;
      const j = nh + got.length, o = j * 24, L = 0.05 + 0.035 * rnd(); got.push(i);
      F.copyWithin(o, q, q + 24);
      F[o + 3] = L; F[o + 7] = L * (0.24 + 0.1 * rnd()); F[o + 11] = L * 0.22; F[o + 15] = (rnd() - 0.5) * L * 0.35;
      F[o + 16] = BIG[Math.floor(rnd() * BIG.length)] + (rnd() < 0.5 ? 32 : 0); F[o + 17] = LVL[j] = 7; F[o + 18] = 1; F[o + 19] = j;
      for (let k = 0; k < 3; k++) P[j * 3 + k] = F[o + k];
      LUM[j] = LUM[i];
    }
    for (let j = nh + got.length; j < n; j++) { F[j * 24 + 18] = 0; F[j * 24 + 3] = F[j * 24 + 7] = 0.001; LVL[j] = 7; }
  }

  const tex = (unit, target) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, t); return t; };
  tex(4, gl.TEXTURE_2D);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TW, F.length / 4 / TW, 0, gl.RGBA, gl.FLOAT, F);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  // ── the 27 brushes: ink, height, and the slope of the height worked out once ──
  {
    const pic = await createImageBitmap(new Blob([new Uint8Array(buf, HDR + nh * REC, picSize)], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64 * 27;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(pic, 0, 0);
    const td = new Uint8Array(cx.getImageData(0, 0, 256, 64 * 27).data.buffer), G = new Float32Array(16384), B = new Float32Array(16384);
    const X = x => x < 0 ? 0 : x > 255 ? 255 : x, Y = y => y < 0 ? 0 : y > 63 ? 63 : y, byte = v => Math.max(0, Math.min(255, Math.round(128 + v * 160)));
    for (let b = 0; b < 27; b++) {
      const o = b * 16384;
      for (let i = 0; i < 16384; i++) G[i] = td[(o + i) * 4 + 1] / 255;
      for (let y = 0; y < 64; y++) for (let x = 0; x < 256; x++) {
        let v = 0; for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) v += (i ? 1 : 2) * (j ? 1 : 2) * G[Y(y + j) * 256 + X(x + i)];
        B[y * 256 + x] = v / 16;
      }
      for (let y = 0; y < 64; y++) for (let x = 0; x < 256; x++) {
        const k = (o + y * 256 + x) * 4;
        td[k + 2] = byte(B[y * 256 + X(x + 3)] - B[y * 256 + X(x - 3)]); td[k + 3] = byte((B[Y(y + 1) * 256 + x] - B[Y(y - 1) * 256 + x]) * 1.4);
      }
    }
    const A = gl.TEXTURE_2D_ARRAY; tex(5, A);
    gl.texImage3D(A, 0, gl.RGBA8, 256, 64, 27, 0, gl.RGBA, gl.UNSIGNED_BYTE, td); gl.generateMipmap(A);
    gl.texParameteri(A, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(A, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(A, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(A, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  const SEG = opts.light ? 3 : 6;                                  // bends per stroke; phones get fewer
  const VS = `#version 300 es
  precision highp float; precision highp int; precision highp sampler2D;
  uniform sampler2D u_d; uniform mat3 u_V; uniform vec3 u_o; uniform vec2 u_f; uniform vec2 u_c;
  uniform vec3 u_l; uniform vec3 u_r; uniform float u_key; uniform float u_px; uniform float u_t;
  in uint a_i;
  out vec2 v_uv; flat out float v_br; out vec3 v_n; out vec3 v_t; out vec3 v_b; out vec3 v_p; flat out vec4 v_col;
  flat out vec2 v_k; flat out vec3 v_w;
  vec4 g(int k) { int j = int(a_i) * 6 + k; return texelFetch(u_d, ivec2(j % 2048, j / 2048), 0); }
  float h1(float x) { return fract(sin(x * 12.9898) * 43758.5453); }
  void main() {
    vec4 A = g(0), B = g(1), C = g(2), D = g(3), E = g(4);
    vec3 t = B.xyz, n = C.xyz, b = cross(n, t);
    float s = -1.0 + 2.0 * float(gl_VertexID / 2) / ${SEG}.0, v = (gl_VertexID & 1) == 0 ? -1.0 : 1.0, lv = E.y;

    // when this stroke is painted: broad ones first, sweeping from the top left; fine ones close in on the eyes
    float hs = h1(E.w + 3.3), on = 1.0, wet = 0.0, off = 0.0;
    if (u_t < ${END.toFixed(1)}) {
      float diag = clamp(dot(A.xyz - vec3(-0.36, -0.40, 0.0), vec3(0.42, 0.91, 0.0)) / 0.66, 0.0, 1.0);
      float eyes = clamp(length((A.xyz - vec3(-0.187, -0.125, -0.19)) * vec3(0.8, 1.0, 0.6)) / 0.30, 0.0, 1.0);
      float at = lv > 6.5 ? diag * 0.42 : lv < 0.5 ? 0.25 + diag * 0.45 : lv < 1.5 ? 0.30 + diag * 0.50 : lv < 2.5 ? 0.48 + diag * 0.55
               : (lv < 3.5 ? 0.80 : lv < 4.5 ? 1.02 : lv < 5.5 ? 1.42 : 1.72) + (1.0 - eyes) * 0.45;
      at += hs * 0.18;
      float dur = lv > 6.5 ? 0.42 : lv < 2.5 ? 0.46 : 0.34, a = clamp((u_t - at) / dur, 0.0, 1.0);
      on = 1.0 - pow(1.0 - a, 3.0);
      wet = 1.0 - smoothstep(0.0, 0.8, u_t - at - dur);
      if (lv > 6.5) off = smoothstep(0.0, 0.55, u_t - 1.0 - diag * 0.55 - hs * 0.3);
      if (a <= 0.0 || off >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    } else if (lv > 6.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    float back = h1(E.w + 9.1) < 0.35 ? -1.0 : 1.0, late = 1.0 - on;           // some strokes are pulled the other way

    A.xyz += late * (n * 0.035 - t * back * A.w * 0.7);                         // it lands on the face as it is drawn
    B.w *= 1.0 + 0.5 * late;
    // grown by a pixel or so, so the edge can fade out and a hair-thin stroke never blinks
    float pd = 1.5 * u_px * distance(A.xyz, u_o); s *= 1.0 + pd / A.w; v *= 1.0 + pd / B.w;
    float ff = floor(E.x), two = step(64.0, ff); ff -= 64.0 * two; float fl = step(32.0, ff); ff -= 32.0 * fl;
    vec3 p = A.xyz + t * (A.w * s) + b * (B.w * v + D.w * s * s) - n * (C.w * s * s);
    vec3 tt = normalize(t * A.w + 2.0 * s * (b * D.w - n * C.w)), nn = normalize(cross(tt, b)); if (dot(nn, n) < 0.0) nn = -nn;
    vec3 vd = normalize(A.xyz - u_o);
    float f = -dot(n, vd); if (two > 0.5) f = abs(f) + 0.3; f = smoothstep(0.0, 0.34, f) * E.z;
    vec3 c = u_V * (p - u_o);
    gl_Position = vec4(c.x * u_f.x + u_c.x * c.z, -(c.y * u_f.y + u_c.y * c.z), 0.0, c.z);
    if (f < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_uv = vec2(s * 0.5 + 0.5, (fl > 0.5 ? -v : v) * 0.5 + 0.5); v_br = ff; v_n = nn; v_t = tt; v_b = b * (fl > 0.5 ? -1.0 : 1.0); v_p = p;
    v_k = vec2(lv, 1.0 + 1.3 * wet); v_w = vec3(on, off, back);

    // colour: small differences between neighbours, a key light from the upper left, a cool rim from behind
    float am = lv > 6.5 ? 1.0 : lv < 1.5 ? 1.0 : lv < 2.5 ? 0.85 : lv < 3.5 ? 0.45 : 0.12, j = h1(E.w) - 0.5, w = h1(E.w + 7.7) - 0.5;
    vec3 col = D.rgb * (1.0 + am * 0.10 * j) + am * 0.030 * w * vec3(1.0, 0.05, -1.0);
    float l = dot(col, vec3(0.3, 0.59, 0.11)); col = l + (col - l) * (1.12 + (lv > 6.5 ? 0.16 : 0.3 * late));
    float sc = l * l * (3.0 - 2.0 * l); col *= mix(1.0, sc / max(l, 0.02), 0.38);
    col *= mix(vec3(0.93, 0.985, 1.07), vec3(1.035, 1.0, 0.95), smoothstep(0.12, 0.72, l));
    vec3 fn = normalize(g(5).xyz); float sd = two > 0.5 ? smoothstep(-0.35, 0.35, -dot(fn, vd)) : 1.0;
    float dl = mix(smoothstep(-0.35, 0.85, -dot(fn, u_l)), smoothstep(-0.35, 0.85, dot(fn, u_l)), sd);
    col *= mix(vec3(1.0), mix(vec3(0.60, 0.63, 0.74), vec3(1.10, 1.065, 1.0), dl), u_key);
    float rm = pow(clamp(1.0 - abs(dot(fn, vd)), 0.0, 1.0), 2.2) * mix(smoothstep(0.05, 0.75, -dot(fn, u_r)), smoothstep(0.05, 0.75, dot(fn, u_r)), sd);
    col += u_key * rm * 0.16 * vec3(0.62, 0.78, 1.0) * (0.35 + l);
    v_col = vec4(col, f);
  }`;
  const FS = `#version 300 es
  precision highp float; precision highp sampler2DArray;
  uniform sampler2DArray u_b; uniform vec3 u_o; uniform vec3 u_l;
  in vec2 v_uv; flat in float v_br; in vec3 v_n; in vec3 v_t; in vec3 v_b; in vec3 v_p; flat in vec4 v_col; flat in vec2 v_k; flat in vec3 v_w;
  out vec4 o;
  void main() {
    vec4 s = texture(u_b, vec3(v_uv, v_br));
    float w = max(fwidth(s.r), 0.18), a = mix(s.r, smoothstep(0.5 - w, 0.5 + w, s.r), 0.7) * v_col.a;
    vec2 ew = max(vec2(length(vec2(dFdx(v_uv.x), dFdy(v_uv.x))), length(vec2(dFdx(v_uv.y), dFdy(v_uv.y)))) * 2.0, vec2(1e-5));
    vec2 cv = clamp((1.0 - abs(v_uv * 2.0 - 1.0)) / ew + 0.5, 0.0, 1.0) * min(vec2(1.0), 2.0 / ew);
    a *= cv.x * cv.y;
    // drawn along its length, with a ragged bristle edge; the block-in strokes later lift off the same way
    float x = clamp(v_w.z > 0.0 ? v_uv.x : 1.0 - v_uv.x, 0.0, 1.0) + s.g * 0.16;
    if (v_w.x < 1.0) a *= smoothstep(0.0, 0.2, v_w.x * 1.5 - x);
    if (v_w.y > 0.0) a *= smoothstep(0.0, 0.3, x + 0.3 - v_w.y * 1.5);
    if (a < 0.004) discard;
    float hx = (s.b - 0.50196) * 1.594, hy = (s.a - 0.50196) * 1.594, lv = v_k.x;
    float k = 1.25 * v_k.y * (lv > 6.5 ? 0.8 : lv < 1.5 ? 0.7 : lv < 3.5 ? 0.6 : 0.25);
    vec3 n = normalize(v_n), m = normalize(n - k * (hx * 0.55 * v_t + hy * v_b)), h = normalize(u_l + normalize(u_o - v_p));
    vec3 c = v_col.rgb * (1.0 + 0.62 * (dot(m, u_l) - dot(n, u_l)));
    float sp = pow(max(dot(m, h), 0.0), 38.0), s0 = pow(max(dot(n, h), 0.0), 38.0);
    c += 0.20 * v_k.y * max(sp - s0 * 0.55, 0.0) * vec3(1.0, 0.97, 0.9);
    o = vec4(c * a, a);
  }`;
  const MIX_VS = `#version 300 es
  out vec2 v; void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); v = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
  const MIX_FS = `#version 300 es
  precision highp float; in vec2 v; uniform sampler2D u_a; uniform sampler2D u_b; uniform float u_m; out vec4 o;
  void main() { o = u_m <= 0.0 ? texture(u_a, v) : u_m >= 1.0 ? texture(u_b, v) : mix(texture(u_a, v), texture(u_b, v), u_m); }`;
  const program = (vs, fs) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  };
  const prog = program(VS, FS), mixer = program(MIX_VS, MIX_FS), U = {};
  for (const k of ['V', 'o', 'f', 'c', 'l', 'r', 'key', 'px', 't']) U[k] = gl.getUniformLocation(prog, 'u_' + k);
  const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
  gl.useProgram(prog);
  gl.uniform1i(gl.getUniformLocation(prog, 'u_d'), 4); gl.uniform1i(gl.getUniformLocation(prog, 'u_b'), 5);
  gl.uniform3f(U.l, ...unit([-0.52, -0.62, -0.59])); gl.uniform3f(U.r, ...unit([0.80, -0.28, 0.53])); gl.uniform1f(U.key, 0.55);
  gl.useProgram(mixer);
  gl.uniform1i(gl.getUniformLocation(mixer, 'u_a'), 6); gl.uniform1i(gl.getUniformLocation(mixer, 'u_b'), 7);
  const uMix = gl.getUniformLocation(mixer, 'u_m'), loc = gl.getAttribLocation(prog, 'a_i'), empty = gl.createVertexArray();

  // two layers, each with its own paint order
  const layers = [0, 1].map(i => {
    const L = { unit: 6 + i, tx: tex(6 + i, gl.TEXTURE_2D), fb: gl.createFramebuffer(), ib: gl.createBuffer(), vao: gl.createVertexArray(), w: 0, h: 0, n: 0 };
    gl.bindVertexArray(L.vao); gl.bindBuffer(gl.ARRAY_BUFFER, L.ib); gl.bufferData(gl.ARRAY_BUFFER, n * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(loc); gl.vertexAttribIPointer(loc, 1, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(loc, 1); gl.bindVertexArray(null);
    return L;
  });
  const resize = (L, w, h) => {
    if (L.w === w && L.h === h) return;
    L.w = w; L.h = h; gl.activeTexture(gl.TEXTURE0 + L.unit); gl.bindTexture(gl.TEXTURE_2D, L.tx);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, L.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, L.tx, 0);
  };

  // farthest first; finer passes sit slightly nearer, and lights go over darks as a painter would
  const BIAS = [0, 0.004, 0.008, 0.0115, 0.0145, 0.017, 0.0185, 0.0062], key = new Uint16Array(n), cnt = new Uint32Array(65537), ord = new Uint32Array(n), zs = new Float32Array(n);
  function sort(L, V, o, painting) {
    let lo = 1e9, hi = -1e9, m = 0;
    for (let i = 0; i < n; i++) {
      const d = V[6] * (P[i * 3] - o[0]) + V[7] * (P[i * 3 + 1] - o[1]) + V[8] * (P[i * 3 + 2] - o[2]) - BIAS[LVL[i]] - 0.004 * LUM[i];
      zs[i] = d; if (d < lo) lo = d; if (d > hi) hi = d;
    }
    const k = 65000 / Math.max(1e-6, hi - lo); cnt.fill(0);
    for (let i = 0; i < n; i++) {
      const a = i * 24; let q = ((hi - zs[i]) * k) | 0;
      const away = F[a + 16] < 64 && F[a + 8] * (P[i * 3] - o[0]) + F[a + 9] * (P[i * 3 + 1] - o[1]) + F[a + 10] * (P[i * 3 + 2] - o[2]) > 0.17;
      if (away || (i >= nh && !painting)) q = 65535; else m++;
      key[i] = q; cnt[q + 1]++;
    }
    for (let i = 0; i < 65536; i++) cnt[i + 1] += cnt[i];
    for (let i = 0; i < n; i++) ord[cnt[key[i]]++] = i;
    L.n = m; gl.bindBuffer(gl.ARRAY_BUFFER, L.ib); gl.bufferSubData(gl.ARRAY_BUFFER, 0, ord);
  }

  const K = 2 / 0.665, MID = [-0.186, -0.0975, -0.01], FADE = 0.32;          // the head, centred and two units tall
  const tilt = (opts.tilt || 0) * Math.PI / 180, ct = Math.cos(tilt), st = Math.sin(tilt);
  let cur = 0, mixT = 1, sy = 1e9, sp = 1e9, q = 1, slow = 16, dropped = 0, first = true;

  // view: splat.js's camera (column-major 4x4); S: the canvas in pixels and where the head sits on it
  function draw(view, S, yaw, pitch, dt, t, now) {
    // the head nods forward by `tilt` inside the scene: V = view turn * tilt, rows
    const r = [0, 1, 2].map(i => [view[i], view[4 + i], view[8 + i]]);
    const V = r.flatMap(a => [a[0], a[1] * ct + a[2] * st, -a[1] * st + a[2] * ct]);
    const T = [view[12], view[13], view[14]], o = MID.map((c, i) => c - (V[i] * T[0] + V[3 + i] * T[1] + V[6 + i] * T[2]) / K);
    const moved = Math.abs(yaw - sy) + Math.abs(pitch - sp), painting = t < END;
    if (mixT < 1) { mixT = Math.min(1, mixT + dt / FADE); if (mixT >= 1) cur ^= 1; }
    if (first) { sort(layers[cur], V, o, painting); sy = yaw; sp = pitch; first = false; }
    else if (mixT >= 1 && moved > 0.001) { sort(layers[cur ^ 1], V, o, painting); sy = yaw; sp = pitch; mixT = 0; }

    // a machine that can't keep up gets a slightly smaller picture, a step at a time
    if (dt > 0 && dt < 0.09 && t > 0.2) {
      slow += (dt * 1000 - slow) * 0.08;
      if (slow > 20.5 && q > 0.5 && now - dropped > 350) { q = Math.max(0.5, q * 0.88); dropped = now; slow = 17; }
      else if (slow < 17.6 && q < 1 && now - dropped > 9000) { q = Math.min(1, q * 1.06); dropped = now - 6000; }
    }
    const w = Math.max(2, Math.round(S.W * q)), h = Math.max(2, Math.round(S.H * q));
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(prog);
    gl.uniformMatrix3fv(U.V, false, [V[0], V[3], V[6], V[1], V[4], V[7], V[2], V[5], V[8]]); gl.uniform3f(U.o, ...o);
    gl.uniform2f(U.f, 2 * S.f / S.W, 2 * S.f / S.H); gl.uniform2f(U.c, 2 * S.cx / S.W, 2 * S.cy / S.H);
    gl.uniform1f(U.px, 1 / (S.f * q)); gl.uniform1f(U.t, t);
    gl.clearColor(0, 0, 0, 0);
    for (const i of mixT < 1 ? [0, 1] : [cur]) {
      const L = layers[i]; resize(L, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, L.fb); gl.viewport(0, 0, w, h); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindVertexArray(L.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * SEG + 2, L.n);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, S.W, S.H);
    gl.useProgram(mixer); gl.uniform1f(uMix, mixT < 1 ? (cur ? 1 - mixT : mixT) : cur);
    gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
    return q;
  }
  return { draw, n: nh, END };
};
