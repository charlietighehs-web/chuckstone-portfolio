// The Sedona painting on the menu page: a trained Gaussian splat that turns slowly, and by hand.
//
// window.PaintingSplat(gl, { points, splats, still }) loads two files made by Sedona/scripts/web.py:
//   *.points.gz  a thinned RealityScan point cloud; it arrives first and flies together into the painting
//   *.paint.gz   the splats, which take over from the particles when they are ready
// and returns { draw, res, END }, drawn by splat.js like the painted head. Each splat carries which side of
// the canvas it can be seen from, so the far side is neither sorted nor drawn.
(() => {
  const TURN = 2 * Math.PI / 26;                       // one slow turn every 26 seconds
  const IDLE = 3000;                                    // ms without the mouse before it starts to turn
  const GATHER = 2.7, REVEAL = 1.25;                    // seconds: particles fly in; splats take over

  const COMMON = `#version 300 es
  precision highp float; precision highp int; precision highp sampler2D;
  uniform mat4 u_view; uniform vec2 u_focal; uniform vec2 u_viewport; uniform vec2 u_center; uniform float u_reveal;
  float hash(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return float(x >> 8) / 16777216.0; }
  // 0..1 as the splats wash over the canvas from one corner to the other
  float wash(vec3 p, float h) { return clamp((u_reveal * 1.55 - (p.x + 1.0) * 0.34 - (p.y + 0.8) * 0.2 - h * 0.16) / 0.32, 0.0, 1.0); }`;

  const SPLAT_VS = COMMON + `
  uniform sampler2D u_geo; uniform sampler2D u_col; uniform sampler2D u_sh; uniform int u_texW; uniform float u_shScale; uniform vec3 u_cam; uniform float u_aa; uniform float u_thin;
  in vec2 a_corner; in uint a_index; out vec4 v_color; out vec2 v_pos;
  ivec2 at(int t) { return ivec2(t % u_texW, t / u_texW); }
  vec3 co(int t) { return texelFetch(u_sh, at(t), 0).rgb * 255.0 - 128.0; }
  void main() {
    int i = int(a_index);
    vec4 g0 = texelFetch(u_geo, at(i * 3), 0), g1 = texelFetch(u_geo, at(i * 3 + 1), 0), g2 = texelFetch(u_geo, at(i * 3 + 2), 0);
    vec4 cam = u_view * vec4(g0.xyz, 1.0);
    float w = wash(g0.xyz, hash(a_index));
    if (cam.z < 0.05 || w <= 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    mat3 V = mat3(g1.x, g1.y, g1.z,  g1.y, g1.w, g2.x,  g1.z, g2.x, g2.y);
    float z2 = cam.z * cam.z;
    mat3 J = mat3(u_focal.x / cam.z, 0.0, 0.0,  0.0, u_focal.y / cam.z, 0.0,  -u_focal.x * cam.x / z2, -u_focal.y * cam.y / z2, 0.0);
    mat3 T = J * mat3(u_view), c2 = T * V * transpose(T);
    float a = c2[0][0] + u_aa, b = c2[0][1], d = c2[1][1] + u_aa;
    float thin = mix(1.0, sqrt(max(c2[0][0] * c2[1][1] - b * b, 0.0) / (a * d - b * b)), u_thin);
    float mid = 0.5 * (a + d), rad = length(vec2(0.5 * (a - d), b)), l1 = mid + rad, l2 = max(mid - rad, 0.02);
    vec2 dv = abs(b) < 1e-7 ? (a >= d ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) : normalize(vec2(b, l1 - a));
    vec2 px = u_focal * cam.xy / cam.z + u_center + (a_corner.x * min(sqrt(2.0 * l1), 512.0) * dv + a_corner.y * min(sqrt(2.0 * l2), 512.0) * vec2(dv.y, -dv.x)) * mix(0.35, 1.0, w);
    gl_Position = vec4(px.x / (0.5 * u_viewport.x), -px.y / (0.5 * u_viewport.y), 0.0, 1.0);
    vec3 r = normalize(g0.xyz - u_cam);
    v_color = texelFetch(u_col, at(i), 0);
    v_color.rgb = clamp(v_color.rgb + 0.4886025 * u_shScale * (-r.y * co(i * 3) + r.z * co(i * 3 + 1) - r.x * co(i * 3 + 2)), 0.0, 1.0);
    v_color.a *= w * thin;
    v_pos = a_corner;
  }`;
  const SPLAT_FS = `#version 300 es
  precision highp float; in vec4 v_color; in vec2 v_pos; out vec4 o;
  void main() { float A = -dot(v_pos, v_pos); if (A < -4.0) discard; float B = exp(A) * v_color.a; o = vec4(v_color.rgb * B, B); }`;

  // each particle leaves its own spot in a wide, slowly turning cloud, curls inward, and settles on the canvas
  const DOT_VS = COMMON + `
  uniform float u_t; uniform float u_px; uniform float u_still;
  in vec3 a_pos; in vec3 a_rgb; out vec3 v_rgb; out float v_a;
  void main() {
    uint id = uint(gl_VertexID) * 3u + 1u; float h1 = hash(id), h2 = hash(id + 1u), h3 = hash(id + 2u);
    float begin = 0.1 + 0.75 * h1 + 0.3 * (a_pos.x + 1.0) * 0.5, k = clamp((u_t - begin) / 1.55, 0.0, 1.0);
    float e = 1.0 - pow(1.0 - k, 4.0), off = 1.0 - e;
    float th = 6.2831853 * h2 + u_t * 0.35, up = (h3 - 0.5) * 2.0, R = 1.5 + 1.5 * h1;
    vec3 far = vec3(cos(th) * R, up * 1.5, sin(th) * R * 0.8);
    float c = cos(off * 2.4), s = sin(off * 2.4);
    vec3 p = mix(a_pos, far, off); p.xz = mat2(c, -s, s, c) * p.xz;
    p += (1.0 - u_still) * e * 0.0035 * sin(u_t * vec3(2.1, 1.7, 2.6) + 40.0 * vec3(h1, h2, h3));   // alive while it waits
    vec4 cam = u_view * vec4(p, 1.0);
    float gone = wash(a_pos, h2), size = u_px * mix(1.5, 2.5, e) * (0.75 + 0.5 * h3) * (1.0 - smoothstep(0.35, 1.0, gone));
    v_a = smoothstep(0.0, 0.5, u_t - 0.45 * h2);
    if (cam.z < 0.1 || size < 0.15 || v_a <= 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); gl_PointSize = 1.0; return; }
    vec2 q = u_focal * cam.xy / cam.z + u_center;
    gl_Position = vec4(q.x / (0.5 * u_viewport.x), -q.y / (0.5 * u_viewport.y), clamp((cam.z - 0.1) / 12.0, 0.0, 1.0) * 2.0 - 1.0, 1.0);
    gl_PointSize = max(1.0, size * 4.2 / cam.z);
    v_rgb = a_rgb;
  }`;
  const DOT_FS = `#version 300 es
  precision highp float; in vec3 v_rgb; in float v_a; out vec4 o;
  void main() { vec2 d = gl_PointCoord - 0.5; if (dot(d, d) > 0.25) discard; o = vec4(v_rgb * v_a, v_a); }`;

  // far splats first, on a worker thread so turning stays smooth; keeps only those seen from this side
  const WORKER = `let P, S, n, D, K, C = new Uint32Array(65536);
  onmessage = ({ data: m }) => {
    if (m.pos) { P = m.pos; S = m.side; n = S.length; D = new Float32Array(n); K = new Uint32Array(n); return; }
    const { a, b, c, bit } = m, out = new Uint32Array(m.buf); let k = 0, lo = Infinity, hi = -Infinity;
    for (let i = 0, j = 0; i < n; i++, j += 3) if (S[i] & bit) { const z = a * P[j] + b * P[j + 1] + c * P[j + 2]; D[k] = z; K[k++] = i; if (z < lo) lo = z; if (z > hi) hi = z; }
    const f = 65535 / Math.max(1e-6, hi - lo); C.fill(0);
    for (let i = 0; i < k; i++) C[D[i] = 65535 - ((D[i] - lo) * f | 0)]++;
    for (let i = 1; i < 65536; i++) C[i] += C[i - 1];
    for (let i = k - 1; i >= 0; i--) out[--C[D[i]]] = K[i];
    postMessage({ buf: m.buf, k, bit }, [m.buf]);
  };`;

  async function fetchGz(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(url + ' ' + res.status);
    const buf = await res.arrayBuffer(), b = new Uint8Array(buf, 0, 2);
    if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;    // a server may already have unpacked it
    return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  // planes of bytes: each 16-bit column is stored as differences, low bytes then high bytes
  function reader(buf) {
    const u = new Uint8Array(buf); let at = 0;
    const bytes = k => u.subarray(at, at += k);
    return { bytes, head: k => new DataView(buf, (at += k) - k, k),
      delta: k => { const lo = bytes(k), hi = bytes(k), o = new Uint16Array(k); let v = 0; for (let i = 0; i < k; i++) o[i] = v = (v + (lo[i] | hi[i] << 8)) & 65535; return o; } };
  }

  window.PaintingSplat = async (gl, opts) => {
    const make = (vs, fs) => {
      const p = gl.createProgram();
      for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o);
        if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o));
        gl.attachShader(p, o);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}; return { p, u: k => k in u ? u[k] : (u[k] = gl.getUniformLocation(p, k)), a: k => gl.getAttribLocation(p, k) };
    };
    const dotP = make(DOT_VS, DOT_FS), splP = make(SPLAT_VS, SPLAT_FS);

    // ── the point cloud, first ──
    let dots = 0, dotVao;
    try {
      const r = reader(await fetchGz(opts.points)), h = r.head(8); dots = h.getUint32(4, true);
      const x = r.delta(dots), y = r.delta(dots), z = r.delta(dots), rgb = r.bytes(dots * 3), pos = new Float32Array(dots * 3), col = new Uint8Array(dots * 3);
      for (let i = 0; i < dots; i++) {
        pos[i * 3] = x[i] / 65535 * 2.4 - 1.2; pos[i * 3 + 1] = y[i] / 65535 * 2.4 - 1.2; pos[i * 3 + 2] = z[i] / 65535 * 2.4 - 1.2;
        for (let c = 0; c < 3; c++) col[i * 3 + c] = rgb[c * dots + i];
      }
      dotVao = gl.createVertexArray(); gl.bindVertexArray(dotVao);
      for (const [name, data, type, norm] of [['a_pos', pos, gl.FLOAT, false], ['a_rgb', col, gl.UNSIGNED_BYTE, true]]) {
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(dotP.a(name)); gl.vertexAttribPointer(dotP.a(name), 3, type, norm, 0, 0);
      }
      gl.bindVertexArray(null);
    } catch (err) { dots = 0; console.warn('Painting: no particles', err); }

    // ── the splats, in the background ──
    let S = null, failed = false;
    const loading = (async () => {
      const r = reader(await fetchGz(opts.splats)), h = r.head(20), n = h.getUint32(4, true), sLo = h.getFloat32(8, true), sHi = h.getFloat32(12, true), shScale = h.getFloat32(16, true);
      const X = [r.delta(n), r.delta(n), r.delta(n)], sc = r.bytes(n * 3), qt = r.bytes(n * 4), rgba = r.bytes(n * 4), sh = r.bytes(n * 9), side = r.bytes(n).slice();
      const W = 2048, pos = new Float32Array(n * 3), geo = new Float32Array(W * Math.ceil(n * 3 / W) * 4), col = new Uint8Array(W * Math.ceil(n / W) * 4), shT = new Uint8Array(W * Math.ceil(n * 3 / W) * 4);
      const size = Float32Array.from({ length: 256 }, (_, v) => Math.exp(sLo + (sHi - sLo) * v / 255)), q = [0, 0, 0, 0];
      let rest = performance.now();
      for (let i = 0; i < n; i++) {
        if (!(i & 16383) && performance.now() - rest > 7) { await new Promise(f => setTimeout(f)); rest = performance.now(); }   // never stall the particles
        const px = X[0][i] / 65535 * 2.4 - 1.2, py = X[1][i] / 65535 * 2.4 - 1.2, pz = X[2][i] / 65535 * 2.4 - 1.2;
        const sx = size[sc[i]], sy = size[sc[n + i]], sz = size[sc[2 * n + i]];
        // smallest-three quaternion, 10 bits each and 2 bits for which was left out
        const v = (qt[i] | qt[n + i] << 8 | qt[2 * n + i] << 16 | qt[3 * n + i] << 24) >>> 0, big = v >>> 30; let sum = 0;
        for (let k = 0, s = 20; k < 4; k++) if (k !== big) { q[k] = ((v >>> s & 1023) / 1023 * 2 - 1) * Math.SQRT1_2; sum += q[k] * q[k]; s -= 10; }
        q[big] = Math.sqrt(Math.max(0, 1 - sum));
        const [w, x, y, z] = q;
        const a = (1 - 2 * (y * y + z * z)) * sx, b = 2 * (x * y - w * z) * sy, c = 2 * (x * z + w * y) * sz,
              d = 2 * (x * y + w * z) * sx, e = (1 - 2 * (x * x + z * z)) * sy, f = 2 * (y * z - w * x) * sz,
              g = 2 * (x * z - w * y) * sx, m = 2 * (y * z + w * x) * sy, o = (1 - 2 * (x * x + y * y)) * sz, t = i * 12;
        pos[i * 3] = geo[t] = px; pos[i * 3 + 1] = geo[t + 1] = py; pos[i * 3 + 2] = geo[t + 2] = pz;
        geo[t + 4] = a * a + b * b + c * c; geo[t + 5] = a * d + b * e + c * f; geo[t + 6] = a * g + b * m + c * o; geo[t + 7] = d * d + e * e + f * f;
        geo[t + 8] = d * g + e * m + f * o; geo[t + 9] = g * g + m * m + o * o;
        for (let k = 0; k < 4; k++) col[i * 4 + k] = rgba[k * n + i];
        for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) shT[(i * 3 + k) * 4 + j] = sh[(k * 3 + j) * n + i];
      }
      const tex = (fi, f, ty, data) => {
        const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, t);
        for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
        for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, fi, W, data.length / 4 / W, 0, f, ty, data); return t;
      };
      const T = []; for (const a of [[gl.RGBA32F, gl.RGBA, gl.FLOAT, geo], [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, col], [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, shT]]) { T.push(tex(...a)); await new Promise(f => setTimeout(f)); }
      const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-2, -2, 2, -2, 2, 2, -2, 2]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(splP.a('a_corner')); gl.vertexAttribPointer(splP.a('a_corner'), 2, gl.FLOAT, false, 0, 0);
      const idx = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, idx); gl.bufferData(gl.ARRAY_BUFFER, n * 4, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(splP.a('a_index')); gl.vertexAttribIPointer(splP.a('a_index'), 1, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(splP.a('a_index'), 1);
      gl.bindVertexArray(null);
      const worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })));
      worker.postMessage({ pos, side }, [pos.buffer, side.buffer]);
      const s = { n, W, T, vao, idx, shScale, worker, count: 0, busy: false, spare: new ArrayBuffer(n * 4), key: null };
      worker.onmessage = ({ data: m }) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, idx); gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Uint32Array(m.buf, 0, m.k));
        s.count = m.k; s.spare = m.buf; s.busy = false;
      };
      S = s;
    })();
    loading.catch(err => { failed = true; console.warn('Painting: splats', err); });
    if (!dots) await loading;                           // nothing to show yet, so wait for the painting itself

    // ── turning by hand: press and drag anywhere that isn't a link or the offer box ──
    let spin = 0, speed = 0, grab = null, moved = -1e9;
    for (const k of ['pointermove', 'pointerdown', 'wheel']) addEventListener(k, () => { moved = performance.now(); }, { passive: true });
    const held = new URLSearchParams(location.search).get('spin');       // ?spin=DEGREES stops it at an angle
    if (held !== null) spin = held * Math.PI / 180;
    addEventListener('pointerdown', e => {
      if (e.button !== 0 || grab || e.target.closest('a, button, dialog, .wordmark')) return;
      grab = { id: e.pointerId, x: e.clientX, at: performance.now(), v: 0 }; speed = 0;
      document.body.classList.add('turning'); getSelection()?.removeAllRanges();
      try { document.documentElement.setPointerCapture(e.pointerId); } catch {}
    });
    addEventListener('pointermove', e => {
      if (!grab || e.pointerId !== grab.id) return;
      const now = performance.now(), da = -(e.clientX - grab.x) * api.perPx, dt = Math.max(0.004, (now - grab.at) / 1000);
      spin += da; grab.v += (da / dt - grab.v) * Math.min(1, dt / 0.05); grab.x = e.clientX; grab.at = now;
    });
    const drop = e => {
      if (!grab || e.pointerId !== grab.id) return;
      speed = performance.now() - grab.at < 90 ? Math.max(-7, Math.min(7, grab.v)) : 0;   // it keeps the flick
      grab = null; moved = performance.now(); document.body.classList.remove('turning');
    };
    addEventListener('pointerup', drop); addEventListener('pointercancel', drop);

    const mul = (A, B) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let v = 0; for (let k = 0; k < 4; k++) v += A[k * 4 + r] * B[c * 4 + k]; o[c * 4 + r] = v; } return o; };
    let from = null, slow = 0, seen = 0, settled = 0;
    const api = {
      aa: 0.1, thin: null, res: 1, perPx: 0.008, END: GATHER + REVEAL, angle: () => spin,
      get failed() { return failed && !dots; },
      draw(view, { W, H, f, cx, cy }, yaw, pitch, dt, t) {
        const free = held === null;
        if (!grab && free) {
          const idle = performance.now() - moved > IDLE;                              // a moving mouse brings it to rest; a flick coasts first
          speed += ((idle && !opts.still ? TURN : 0) - speed) * (1 - Math.exp(-dt / (idle || Math.abs(speed) > TURN * 1.2 ? 0.9 : 0.3)));
          if (t > 0) spin += speed * dt;
        }
        const c = Math.cos(spin), s = Math.sin(spin), M = mul(view, [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
        const cam = [0, 1, 2].map(k => -(M[k * 4] * M[12] + M[k * 4 + 1] * M[13] + M[k * 4 + 2] * M[14]));      // the camera, in the painting's own axes
        const bit = cam[2] < 0 ? 1 : 2;
        if (S && !S.busy && S.spare) {
          const key = [M[2], M[6], M[10], bit];
          if (!S.key || S.key[3] !== bit || Math.abs(S.key[0] - key[0]) + Math.abs(S.key[1] - key[1]) + Math.abs(S.key[2] - key[2]) > 0.004) {
            S.busy = true; S.key = key; const buf = S.spare; S.spare = null;
            S.worker.postMessage({ a: M[2], b: M[6], c: M[10], bit, buf }, [buf]);
          }
        }
        // the splats take over once they are sorted and the particles have landed
        if (from === null && S && S.count && (t >= GATHER || !dots)) from = t;
        const rv = api.hold !== undefined ? (S && S.count ? api.hold : 0) : opts.still ? (S && S.count ? 1 : 0) : from === null ? 0 : Math.min(1, (t - from) / REVEAL);
        const common = P => { gl.useProgram(P.p); gl.uniformMatrix4fv(P.u('u_view'), false, M); gl.uniform2f(P.u('u_focal'), f, f); gl.uniform2f(P.u('u_viewport'), W, H); gl.uniform2f(P.u('u_center'), cx, cy); gl.uniform1f(P.u('u_reveal'), rv); };
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        if (S && S.count && rv > 0) {
          common(splP);
          S.T.forEach((x, k) => { gl.activeTexture(gl.TEXTURE4 + k); gl.bindTexture(gl.TEXTURE_2D, x); });
          gl.uniform1i(splP.u('u_geo'), 4); gl.uniform1i(splP.u('u_col'), 5); gl.uniform1i(splP.u('u_sh'), 6); gl.uniform1i(splP.u('u_texW'), S.W);
          gl.uniform1f(splP.u('u_shScale'), S.shScale); gl.uniform3f(splP.u('u_cam'), ...cam); gl.uniform1f(splP.u('u_aa'), api.aa); 
          // how much to thin, by the size of the painting on screen; fitted against exact renders at 450, 900 and 1800 px
          const fine = f / Math.hypot(...cam) / 419;
          gl.uniform1f(splP.u('u_thin'), api.thin ?? Math.max(0.1, Math.min(0.8, 0.47 - 0.31 * Math.log2(fine))));
          gl.bindVertexArray(S.vao); gl.drawArraysInstanced(gl.TRIANGLE_FAN, 0, 4, S.count);
        }
        if (dots && rv < 1 && t > 0) {
          common(dotP); gl.uniform1f(dotP.u('u_t'), t); gl.uniform1f(dotP.u('u_px'), f / 4.2 / 270); gl.uniform1f(dotP.u('u_still'), opts.still ? 1 : 0);
          gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT);
          gl.bindVertexArray(dotVao); gl.drawArrays(gl.POINTS, 0, dots); gl.disable(gl.DEPTH_TEST);
        }
        gl.bindVertexArray(null);
        // if the graphics card can't keep up, draw a little coarser (only once the painting is complete)
        if (rv >= 1 && dt > 0 && dt < 0.1) {
          slow += (dt - slow) * 0.04;
          if (++seen > 90 && slow > 1 / 42 && api.res > 0.5) { api.res = Math.max(0.5, api.res * 0.84); seen = 0; settled++; }
        }
        api.done = rv >= 1; api.count = S ? S.count : 0; api.ms = slow * 1000;
        return rv;
      },
    };
    return api;
  };

  // ── the offer box: there is no server behind this site, so the offer is written as an email to send ──
  const form = document.getElementById('offer-form'), box = document.getElementById('offer-box');
  if (form) {
    const email = form.elements.email, amount = form.elements.amount, note = form.querySelector('.offer-note');
    document.querySelector('#offer button').addEventListener('click', () => { note.textContent = ''; box.showModal(); });
    box.addEventListener('pointerdown', e => { if (e.target === box) box.close(); });      // a press outside the box closes it, as Esc does
    const value = () => +amount.value.replace(/[$,\s]/g, '');
    const money = v => v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
    const check = () => amount.setCustomValidity(/^\$?\s*\d[\d,]*(\.\d{1,2})?$/.test(amount.value.trim()) && value() > 0 ? '' : 'Enter an amount in US dollars, like 500.');
    amount.addEventListener('input', check);
    amount.addEventListener('blur', () => { check(); if (amount.validity.valid) amount.value = money(value()); });
    form.addEventListener('submit', e => {
      e.preventDefault(); check();
      if (!form.reportValidity()) return;
      const sum = `$${money(value())} USD`, to = form.dataset.to;
      const body = `Hi Chuck,\n\nI'd like to offer ${sum} for your Sedona painting.\n\nYou can reach me at ${email.value.trim()}.\n`;
      const link = document.createElement('a');
      link.href = `mailto:${to}?subject=${encodeURIComponent(`Offer on Sedona: ${sum}`)}&body=${encodeURIComponent(body)}`;
      link.click();
      note.innerHTML = `Press send in your email app to finish. Nothing opened? Write to <a href="mailto:${to}">${to}</a>.`;
    });
  }
})();
