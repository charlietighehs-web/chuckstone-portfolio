// Gaussian splat head for the menu page.
//
// Loads the first file that exists from the canvas's data-splat list (.splat or a 3D Gaussian
// Splatting .ply), renders it with WebGL2, and turns the head toward the cursor.
// To use a real scan, put it at assets/splat/head.ply (or head.splat): it is tried first.
// Optional tuning on the canvas: data-rotate="x y z" (degrees, to fix a scan's orientation),
// data-zoom (bigger number = bigger head), data-lift (move the head up or down, in head heights).
// A file in the list can carry its own, which win when that file is the one loaded:
//   assets/splat/head.splat#zoom=0.8&lift=0.1&rotate=0,10,0
(() => {
  const canvas = document.getElementById('head');
  if (!canvas) return;
  const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: true });
  const fail = msg => { canvas.closest('.head-stage')?.classList.add('no-splat'); console.warn('Splat head:', msg); };
  if (!gl) return fail('WebGL2 is not available');

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FOV = 30 * Math.PI / 180;
  const MAX_YAW = 0.55, MAX_PITCH = 0.22;      // radians the head may turn toward the cursor

  // ── shaders ──
  const VS = `#version 300 es
  precision highp float; precision highp int; precision highp sampler2D;
  uniform sampler2D u_geo; uniform sampler2D u_col; uniform int u_texW;
  uniform mat4 u_view; uniform vec2 u_focal; uniform vec2 u_viewport;
  in vec2 a_corner; in uint a_index;
  out vec4 v_color; out vec2 v_pos;
  ivec2 at(int t) { return ivec2(t % u_texW, t / u_texW); }
  void main() {
    int i = int(a_index);
    vec4 g0 = texelFetch(u_geo, at(i * 3), 0);
    vec4 g1 = texelFetch(u_geo, at(i * 3 + 1), 0);
    vec4 g2 = texelFetch(u_geo, at(i * 3 + 2), 0);
    vec4 cam = u_view * vec4(g0.xyz, 1.0);
    if (cam.z < 0.05) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    mat3 V = mat3(g1.x, g1.y, g1.z,  g1.y, g1.w, g2.x,  g1.z, g2.x, g2.y);   // 3D covariance
    float z2 = cam.z * cam.z;
    mat3 J = mat3(u_focal.x / cam.z, 0.0, 0.0,
                  0.0, u_focal.y / cam.z, 0.0,
                  -u_focal.x * cam.x / z2, -u_focal.y * cam.y / z2, 0.0);
    mat3 T = J * mat3(u_view);
    mat3 c2 = T * V * transpose(T);                                          // 2D covariance, pixels
    float a = c2[0][0] + 0.3, b = c2[0][1], d = c2[1][1] + 0.3;
    float mid = 0.5 * (a + d), rad = length(vec2(0.5 * (a - d), b));
    float l1 = mid + rad, l2 = max(mid - rad, 0.1);
    vec2 dv = abs(b) < 1e-7 ? (a >= d ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) : normalize(vec2(b, l1 - a));
    vec2 major = min(sqrt(2.0 * l1), 1024.0) * dv;
    vec2 minor = min(sqrt(2.0 * l2), 1024.0) * vec2(dv.y, -dv.x);
    vec2 center = u_focal * cam.xy / cam.z;
    vec2 px = center + a_corner.x * major + a_corner.y * minor;
    gl_Position = vec4(px.x / (0.5 * u_viewport.x), -px.y / (0.5 * u_viewport.y), 0.0, 1.0);
    v_color = texelFetch(u_col, ivec2(i % u_texW, i / u_texW), 0);
    v_pos = a_corner;
  }`;
  const FS = `#version 300 es
  precision highp float;
  in vec4 v_color; in vec2 v_pos; out vec4 o;
  void main() {
    float A = -dot(v_pos, v_pos);
    if (A < -4.0) discard;
    float B = exp(A) * v_color.a;
    o = vec4(B * v_color.rgb, B);
  }`;

  function program() {
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  // ── file readers: both return { n, pos, scale, color (u8 rgba), quat (w,x,y,z) } ──
  function readSplat(buf) {
    const n = Math.floor(buf.byteLength / 32), f = new Float32Array(buf), u = new Uint8Array(buf);
    const pos = new Float32Array(n * 3), scale = new Float32Array(n * 3), color = new Uint8Array(n * 4), quat = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      pos.set(f.subarray(i * 8, i * 8 + 3), i * 3);
      scale.set(f.subarray(i * 8 + 3, i * 8 + 6), i * 3);
      color.set(u.subarray(i * 32 + 24, i * 32 + 28), i * 4);
      for (let k = 0; k < 4; k++) quat[i * 4 + k] = (u[i * 32 + 28 + k] - 128) / 128;
    }
    return { n, pos, scale, color, quat };
  }

  function readPly(buf) {
    const bytes = new Uint8Array(buf);
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
    const endAt = head.indexOf('end_header');
    if (endAt < 0 || !head.startsWith('ply')) throw new Error('not a PLY file');
    if (!/format binary_little_endian/.test(head)) throw new Error('only binary little-endian PLY files are supported');
    let offset = endAt + 'end_header'.length;
    while (bytes[offset] === 10 || bytes[offset] === 13) offset++;
    const sizes = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
    let n = 0, stride = 0, inVertex = false;
    const props = {};
    for (const line of head.slice(0, endAt).split(/\r?\n/)) {
      const w = line.trim().split(/\s+/);
      if (w[0] === 'element') { inVertex = w[1] === 'vertex'; if (inVertex) n = +w[2]; }
      else if (w[0] === 'property' && inVertex) { props[w[2]] = { off: stride, type: w[1] }; stride += sizes[w[1]] || 4; }
    }
    const dv = new DataView(buf, offset);
    const get = (name, i, fallback) => {
      const p = props[name]; if (!p) return fallback;
      const o = i * stride + p.off;
      switch (p.type) {
        case 'float': case 'float32': return dv.getFloat32(o, true);
        case 'double': case 'float64': return dv.getFloat64(o, true);
        case 'uchar': case 'uint8': return dv.getUint8(o);
        default: return dv.getFloat32(o, true);
      }
    };
    const gaussian = 'scale_0' in props;
    const SH0 = 0.28209479177387814;
    const pos = new Float32Array(n * 3), scale = new Float32Array(n * 3), color = new Uint8Array(n * 4), quat = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = get('x', i, 0); pos[i * 3 + 1] = get('y', i, 0); pos[i * 3 + 2] = get('z', i, 0);
      if (gaussian) {
        for (let k = 0; k < 3; k++) {
          scale[i * 3 + k] = Math.exp(get('scale_' + k, i, -5));
          color[i * 4 + k] = Math.max(0, Math.min(255, (0.5 + SH0 * get('f_dc_' + k, i, 0)) * 255));
        }
        color[i * 4 + 3] = 255 / (1 + Math.exp(-get('opacity', i, 0)));
        let w = get('rot_0', i, 1), x = get('rot_1', i, 0), y = get('rot_2', i, 0), z = get('rot_3', i, 0);
        const l = Math.hypot(w, x, y, z) || 1;
        quat.set([w / l, x / l, y / l, z / l], i * 4);
      } else {
        // a plain colored point cloud: give each point a small round splat
        scale.fill(0.004, i * 3, i * 3 + 3);
        color[i * 4] = get('red', i, 200); color[i * 4 + 1] = get('green', i, 200); color[i * 4 + 2] = get('blue', i, 200); color[i * 4 + 3] = 255;
        quat.set([1, 0, 0, 0], i * 4);
      }
    }
    return { n, pos, scale, color, quat, pointCloud: !gaussian };
  }

  // ── centre the scan, size it to two units tall, and apply the optional orientation fix ──
  function normalise(s) {
    const deg = (canvas.dataset.rotate || '0 0 0').split(/[\s,]+/).map(v => (+v || 0) * Math.PI / 180);
    const R = mul3(rotZ3(deg[2]), mul3(rotY3(deg[1]), rotX3(deg[0])));
    const { n, pos } = s;
    for (let i = 0; i < n; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      pos[i * 3] = R[0] * x + R[3] * y + R[6] * z;
      pos[i * 3 + 1] = R[1] * x + R[4] * y + R[7] * z;
      pos[i * 3 + 2] = R[2] * x + R[5] * y + R[8] * z;
    }
    // rotate each splat's orientation by R too
    const rq = quatFromMat3(R);
    for (let i = 0; i < n; i++) {
      const q = qmul(rq, [s.quat[i * 4], s.quat[i * 4 + 1], s.quat[i * 4 + 2], s.quat[i * 4 + 3]]);
      s.quat.set(q, i * 4);
    }
    // robust bounds from the opaque splats (sampled), so stray floaters don't shrink the head
    const step = Math.max(1, Math.floor(n / 40000)), xs = [], ys = [], zs = [];
    for (let i = 0; i < n; i += step) if (s.color[i * 4 + 3] > 60) { xs.push(pos[i * 3]); ys.push(pos[i * 3 + 1]); zs.push(pos[i * 3 + 2]); }
    const q = (a, p) => { a.sort((u, v) => u - v); return a[Math.floor(p * (a.length - 1))]; };
    const cx = (q(xs, 0.02) + q(xs, 0.98)) / 2, cz = (q(zs, 0.02) + q(zs, 0.98)) / 2;
    const y0 = q(ys, 0.01), y1 = q(ys, 0.99), cy = (y0 + y1) / 2;
    const k = 2 / Math.max(1e-6, y1 - y0);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (pos[i * 3] - cx) * k; pos[i * 3 + 1] = (pos[i * 3 + 1] - cy) * k; pos[i * 3 + 2] = (pos[i * 3 + 2] - cz) * k;
      s.scale[i * 3] *= k; s.scale[i * 3 + 1] *= k; s.scale[i * 3 + 2] *= k;
    }
  }

  // ── small matrix helpers (3x3 and 4x4 column-major) ──
  function rotX3(a) { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, s, 0, -s, c]; }
  function rotY3(a) { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 1, 0, s, 0, c]; }
  function rotZ3(a) { const c = Math.cos(a), s = Math.sin(a); return [c, s, 0, -s, c, 0, 0, 0, 1]; }
  function mul3(A, B) {
    const o = new Array(9);
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) o[c * 3 + r] = A[r] * B[c * 3] + A[3 + r] * B[c * 3 + 1] + A[6 + r] * B[c * 3 + 2];
    return o;
  }
  function quatFromMat3(m) {
    const t = m[0] + m[4] + m[8];
    let w, x, y, z;
    if (t > 0) { const s = Math.sqrt(t + 1) * 2; w = s / 4; x = (m[5] - m[7]) / s; y = (m[6] - m[2]) / s; z = (m[1] - m[3]) / s; }
    else if (m[0] > m[4] && m[0] > m[8]) { const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2; w = (m[5] - m[7]) / s; x = s / 4; y = (m[3] + m[1]) / s; z = (m[6] + m[2]) / s; }
    else if (m[4] > m[8]) { const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2; w = (m[6] - m[2]) / s; x = (m[3] + m[1]) / s; y = s / 4; z = (m[7] + m[5]) / s; }
    else { const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2; w = (m[1] - m[3]) / s; x = (m[6] + m[2]) / s; y = (m[7] + m[5]) / s; z = s / 4; }
    return [w, x, y, z];
  }
  function qmul(a, b) {
    return [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
            a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
            a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
            a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
  }
  function viewMatrix(yaw, pitch, dist, lift) {
    const R = mul3(rotX3(pitch), rotY3(yaw));
    return new Float32Array([R[0], R[1], R[2], 0, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0, 0, lift, dist, 1]);
  }

  // ── GPU upload: geometry (centre + covariance) and color as data textures ──
  let n = 0, texW = 2048, prog, vao, indexBuf, order, depth32, keys, counts, posArr;
  function upload(s) {
    n = s.n; posArr = s.pos;
    const geoRows = Math.ceil(n * 3 / texW), colRows = Math.ceil(n / texW);
    const geo = new Float32Array(texW * geoRows * 4);
    for (let i = 0; i < n; i++) {
      const [w, x, y, z] = [s.quat[i * 4], s.quat[i * 4 + 1], s.quat[i * 4 + 2], s.quat[i * 4 + 3]];
      const sx = s.scale[i * 3], sy = s.scale[i * 3 + 1], sz = s.scale[i * 3 + 2];
      // R (row-major) from the quaternion, then M = R * S and covariance = M * M^T
      const R = [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
                 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
                 2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
      const M = [R[0] * sx, R[1] * sy, R[2] * sz, R[3] * sx, R[4] * sy, R[5] * sz, R[6] * sx, R[7] * sy, R[8] * sz];
      const c11 = M[0] * M[0] + M[1] * M[1] + M[2] * M[2], c12 = M[0] * M[3] + M[1] * M[4] + M[2] * M[5], c13 = M[0] * M[6] + M[1] * M[7] + M[2] * M[8];
      const c22 = M[3] * M[3] + M[4] * M[4] + M[5] * M[5], c23 = M[3] * M[6] + M[4] * M[7] + M[5] * M[8], c33 = M[6] * M[6] + M[7] * M[7] + M[8] * M[8];
      const o = i * 12;
      geo[o] = s.pos[i * 3]; geo[o + 1] = s.pos[i * 3 + 1]; geo[o + 2] = s.pos[i * 3 + 2]; geo[o + 3] = 1;
      geo[o + 4] = c11; geo[o + 5] = c12; geo[o + 6] = c13; geo[o + 7] = c22;
      geo[o + 8] = c23; geo[o + 9] = c33;
    }
    const col = new Uint8Array(texW * colRows * 4); col.set(s.color);

    prog = program();
    gl.useProgram(prog);
    const tex = (unit, internal, format, type, rows, data) => {
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, texW, rows, 0, format, type, data);
    };
    tex(0, gl.RGBA32F, gl.RGBA, gl.FLOAT, geoRows, geo);
    tex(1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, colRows, col);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_geo'), 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_col'), 1);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_texW'), texW);

    vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-2, -2, 2, -2, 2, 2, -2, 2]), gl.STATIC_DRAW);
    const aCorner = gl.getAttribLocation(prog, 'a_corner');
    gl.enableVertexAttribArray(aCorner); gl.vertexAttribPointer(aCorner, 2, gl.FLOAT, false, 0, 0);
    indexBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, indexBuf);
    order = new Uint32Array(n); depth32 = new Float32Array(n); keys = new Uint16Array(n); counts = new Uint32Array(65536);
    for (let i = 0; i < n; i++) order[i] = i;
    gl.bufferData(gl.ARRAY_BUFFER, order, gl.DYNAMIC_DRAW);
    const aIndex = gl.getAttribLocation(prog, 'a_index');
    gl.enableVertexAttribArray(aIndex); gl.vertexAttribIPointer(aIndex, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(aIndex, 1);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);      // premultiplied "over", drawn back to front
  }

  // farthest splats first (16-bit counting sort on camera depth), so nearer ones paint over them
  function sort(view) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) {
      const z = view[2] * posArr[i * 3] + view[6] * posArr[i * 3 + 1] + view[10] * posArr[i * 3 + 2];
      depth32[i] = z; if (z < lo) lo = z; if (z > hi) hi = z;
    }
    const k = 65535 / Math.max(1e-6, hi - lo);
    counts.fill(0);
    for (let i = 0; i < n; i++) { const key = 65535 - (((depth32[i] - lo) * k) | 0); keys[i] = key; counts[key]++; }
    for (let i = 1; i < 65536; i++) counts[i] += counts[i - 1];
    for (let i = n - 1; i >= 0; i--) order[--counts[keys[i]]] = i;
    gl.bindBuffer(gl.ARRAY_BUFFER, indexBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, order);
  }

  // ── the head turns toward the cursor ──
  let lastFrame = 0, yaw = 0, pitch = 0, tYaw = 0, tPitch = 0, lastMove = 0, sortedYaw = 1e9, sortedPitch = 1e9, visible = true, running = false, ready = false;
  addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    const r = canvas.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height * 0.32;      // about where the eyes are
    const mx = Math.max(-1, Math.min(1, (e.clientX - cx) / (innerWidth / 2)));
    const my = Math.max(-1, Math.min(1, (e.clientY - cy) / (innerHeight / 2)));
    const reach = +canvas.dataset.reach || 1;           // a front-only scan turns less, so its missing back stays hidden
    tYaw = -mx * MAX_YAW * reach; tPitch = my * MAX_PITCH * reach; lastMove = performance.now();
  }, { passive: true });
  addEventListener('pointerleave', () => { lastMove = 0; });

  function size() {
    const d = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(canvas.clientWidth * d), h = Math.round(canvas.clientHeight * d);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }

  function frame(now) {
    if (!visible) { running = false; return; }
    if (!reduce && now - lastMove > 3500) {           // idle: a slow look around
      const reach = +canvas.dataset.reach || 1;
      tYaw = Math.sin(now / 2400) * 0.22 * reach; tPitch = Math.sin(now / 3700) * 0.05 * reach;
    }
    const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000); lastFrame = now;
    const ease = 1 - Math.exp(-dt / 0.22);              // the same feel at any frame rate
    yaw += (tYaw - yaw) * ease; pitch += (tPitch - pitch) * ease;
    canvas.dataset.turn = (yaw * 57.3).toFixed(0) + ' ' + (pitch * 57.3).toFixed(0);   // degrees, for checking
    size();
    const W = canvas.width, H = canvas.height;
    const f = (H / 2) / Math.tan(FOV / 2);
    const zoom = +canvas.dataset.zoom || 1, lift = +canvas.dataset.lift || 0;
    const dist = (1.08 / Math.tan(FOV / 2)) / zoom;
    const view = viewMatrix(yaw, pitch, dist, lift);
    if (Math.abs(yaw - sortedYaw) + Math.abs(pitch - sortedPitch) > 0.012) { sort(view); sortedYaw = yaw; sortedPitch = pitch; }
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'u_view'), false, view);
    gl.uniform2f(gl.getUniformLocation(prog, 'u_focal'), f, f);
    gl.uniform2f(gl.getUniformLocation(prog, 'u_viewport'), W, H);
    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLE_FAN, 0, 4, n);
    requestAnimationFrame(frame);
  }
  function start() { if (ready && visible && !running) { running = true; requestAnimationFrame(frame); } }
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; start(); }).observe(canvas);

  // ── load the first file that exists ──
  (async () => {
    const urls = (canvas.dataset.splat || '').split(/\s+/).filter(Boolean);
    for (const entry of urls) {
      const [url, frag] = entry.split('#');
      let res;
      try { res = await fetch(url); } catch { continue; }
      if (!res.ok) continue;
      try {
        const opts = new URLSearchParams(frag || '');
        for (const k of ['zoom', 'lift', 'rotate', 'reach']) if (opts.has(k)) canvas.dataset[k] = opts.get(k);
        const buf = await res.arrayBuffer();
        const s = /\.ply(\?|$)/i.test(url) ? readPly(buf) : readSplat(buf);
        if (!s.n) continue;
        normalise(s);
        upload(s);
        ready = true;
        canvas.closest('.head-stage')?.classList.add('ready');
        canvas.dataset.loaded = url;
        start();
        return;
      } catch (err) { console.warn('Splat head: could not read', url, err); }
    }
    fail('no splat file could be loaded');
  })();
})();
