// The head on the menu page, and the scene that turns with the cursor.
//
// Loads the first file that exists from the canvas's data-splat list (.strokes: the painted head,
// drawn by strokes.js; or a scan as .splat or a 3D Gaussian Splatting .ply), renders it with WebGL2, and turns the head toward the cursor.
// To use a real scan, put it at assets/splat/head.ply (or head.splat): it is tried first.
// Optional tuning on the canvas: data-rotate="x y z" (degrees, to fix a scan's orientation),
// data-zoom (bigger number = bigger head), data-lift (move the head up or down, in head heights).
// A file in the list can carry its own, which win when that file is the one loaded:
//   assets/splat/head.splat#zoom=0.8&lift=0.1&rotate=0,10,0
// With data-show="painting" the scene holds the Sedona painting instead (painting.js), above the offer box.
(() => {
  const canvas = document.getElementById('head');
  if (!canvas) return;
  const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: true });
  const stage = canvas.closest('.head-stage');
  const fail = msg => { stage?.classList.add('no-splat'); document.body.classList.remove('scene-live'); console.warn('Splat head:', msg); };
  if (!gl) return fail('WebGL2 is not available');
  document.body.classList.add('scene-live');          // the whole menu becomes one scene (see site.css)

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FOV = 30 * Math.PI / 180;
  const MAX_YAW = 0.55, MAX_PITCH = 0.22;      // radians the head may turn toward the cursor

  // ── shaders ──
  const VS = `#version 300 es
  precision highp float; precision highp int; precision highp sampler2D;
  uniform sampler2D u_geo; uniform sampler2D u_col; uniform int u_texW;
  uniform mat4 u_view; uniform vec2 u_focal; uniform vec2 u_viewport; uniform vec2 u_center;
  uniform sampler2D u_sh; uniform int u_shDeg; uniform float u_shScale; uniform mat3 u_shRot; uniform vec3 u_camPos;
  uniform float u_t; uniform float u_glitch; uniform float u_gseed;
  in vec2 a_corner; in uint a_index;
  out vec4 v_color; out vec2 v_pos; out float v_m; out float v_edge; out vec3 v_holo;
  ivec2 at(int t) { return ivec2(t % u_texW, t / u_texW); }
  float hash(float x) { return fract(sin(x * 12.9898) * 43758.5453); }

  // view-dependent colour (spherical harmonics, bands 1-3, as 3DGS trains them): d is the
  // direction from the camera to the splat in the training axes; 12 RGBA8 texels hold 15 RGB
  // coefficients as bytes
  vec3 shColor(int i, vec3 d) {
    float b[48];
    for (int j = 0; j < 12; j++) {
      vec4 t = texelFetch(u_sh, at(i * 12 + j), 0) * 255.0;
      b[j * 4] = t.x; b[j * 4 + 1] = t.y; b[j * 4 + 2] = t.z; b[j * 4 + 3] = t.w;
    }
    vec3 c[15];
    for (int k = 0; k < 15; k++) c[k] = (vec3(b[k * 3], b[k * 3 + 1], b[k * 3 + 2]) - 128.0) / 127.0 * u_shScale;
    float x = d.x, y = d.y, z = d.z, xx = x * x, yy = y * y, zz = z * z;
    vec3 r = 0.4886025 * (-y * c[0] + z * c[1] - x * c[2]);
    if (u_shDeg > 1) {
      r += 1.0925484 * x * y * c[3] - 1.0925484 * y * z * c[4] + 0.3153916 * (2.0 * zz - xx - yy) * c[5]
         - 1.0925484 * x * z * c[6] + 0.5462742 * (xx - yy) * c[7];
      if (u_shDeg > 2) {
        r += -0.5900436 * y * (3.0 * xx - yy) * c[8] + 2.8906114 * x * y * z * c[9]
           - 0.4570458 * y * (4.0 * zz - xx - yy) * c[10] + 0.3731763 * z * (2.0 * zz - 3.0 * xx - 3.0 * yy) * c[11]
           - 0.4570458 * x * (4.0 * zz - xx - yy) * c[12] + 1.4453057 * z * (xx - yy) * c[13]
           - 0.5900436 * x * (xx - 3.0 * yy) * c[14];
      }
    }
    return r;
  }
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
    vec2 px = center + a_corner.x * major + a_corner.y * minor + u_center;

    // the hologram load-in (u_t: seconds since the head arrived). A scan edge climbs from the
    // collar to the hat (model y points down, -1 hat .. 1 collar), drawing the head in blue;
    // rows of it slip sideways now and then; from 2.2s it resolves into the real colours, and
    // from 3.3s every term below is exactly zero, so the head is drawn as it always was
    float hgt = clamp(0.5 - 0.5 * g0.y, 0.0, 1.0);
    float sweep = smoothstep(0.0, 1.0, u_t / 1.8);
    float lead = -0.1 + 1.3 * sweep - hgt - hash(float(i)) * 0.06;
    v_m = 1.0 - smoothstep(2.2, 3.3, u_t);
    v_edge = exp(-pow(lead / 0.04, 2.0)) * (1.0 - smoothstep(1.6, 1.9, u_t));
    float band = floor(hgt * 22.0 + u_gseed);
    px.x += u_glitch * step(0.7, hash(band + 3.1)) * (hash(band + 7.7) - 0.5) * 2.0 * v_m;

    gl_Position = vec4(px.x / (0.5 * u_viewport.x), -px.y / (0.5 * u_viewport.y), 0.0, 1.0);
    v_color = texelFetch(u_col, ivec2(i % u_texW, i / u_texW), 0);
    if (u_shDeg > 0) v_color.rgb = clamp(v_color.rgb + shColor(i, normalize(u_shRot * (g0.xyz - u_camPos))), 0.0, 1.0);
    float l = dot(v_color.rgb, vec3(0.3, 0.59, 0.11));
    v_holo = mix(vec3(0.03, 0.16, 0.78), vec3(0.5, 0.8, 1.0), smoothstep(0.12, 0.85, l));
    v_color.a *= smoothstep(0.0, 0.05, lead);
    v_pos = a_corner;
  }`;
  const FS = `#version 300 es
  precision highp float;
  uniform float u_scanPx; uniform float u_roll; uniform float u_flick;
  in vec4 v_color; in vec2 v_pos; in float v_m; in float v_edge; in vec3 v_holo; out vec4 o;
  void main() {
    float A = -dot(v_pos, v_pos);
    if (A < -4.0) discard;
    float B = exp(A) * v_color.a;
    // scanlines every 4 css px, a brighter band rolling up through them, and the flicker
    float y = gl_FragCoord.y / u_scanPx;
    float scan = 0.42 + 0.58 * smoothstep(0.15, 0.45, abs(fract(y / 4.0) - 0.5));
    float roll = 0.35 * exp(-pow((gl_FragCoord.y - u_roll) / (36.0 * u_scanPx), 2.0));
    float a = B * mix(1.0, min(1.0, (0.68 * scan + roll) * u_flick), v_m);
    vec3 rgb = mix(v_color.rgb, min(vec3(1.0), v_holo * (1.0 + roll)), v_m);
    float e = v_edge * B;
    o = vec4(rgb * a + vec3(0.1, 0.62, 1.0) * e, min(1.0, a + e));
  }`;

  // the canvas weave, on part of a sphere round the resting camera: it faces the camera, and
  // turns with the head because the camera orbits the head
  const BG_VS = `#version 300 es
  precision highp float;
  uniform mat4 u_view; uniform vec2 u_focal; uniform vec2 u_viewport; uniform vec2 u_center;
  uniform vec3 u_origin; uniform float u_radius; uniform float u_tile;
  in vec2 a_ang; out vec2 v_uv;
  void main() {
    vec3 p = u_origin + u_radius * vec3(sin(a_ang.x) * cos(a_ang.y), sin(a_ang.y), cos(a_ang.x) * cos(a_ang.y));
    vec4 cam = u_view * vec4(p, 1.0);
    vec2 px = u_focal * cam.xy + u_center * cam.z;          // pixels, times w = depth
    gl_Position = vec4(px.x / (0.5 * u_viewport.x), -px.y / (0.5 * u_viewport.y), 0.0, cam.z);
    v_uv = a_ang * u_tile;
  }`;
  const BG_FS = `#version 300 es
  precision highp float;
  uniform sampler2D u_tex; uniform vec3 u_wall; uniform float u_has;
  in vec2 v_uv; out vec4 o;
  void main() {
    vec4 t = texture(u_tex, v_uv);
    o = vec4(mix(u_wall, t.rgb, t.a * u_has), 1.0);           // the same mix as the CSS overlay on the wall
  }`;

  function program(vs = VS, fs = FS) {
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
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
    normRot = R;                                     // the view-dependent colour needs it undone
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
    const y0 = q(ys.slice(), 0.01), y1 = q(ys.slice(), 0.99), cy = (y0 + y1) / 2;
    // centre left-right and front-back on the head itself, at face height (below a hat brim,
    // above the shoulders), so the head turns about its own axis
    const hx = [], hz = [];
    for (let j = 0; j < ys.length; j++) {
      const t = (ys[j] - y0) / Math.max(1e-6, y1 - y0);
      if (t > 0.3 && t < 0.6) { hx.push(xs[j]); hz.push(zs[j]); }
    }
    if (hx.length < 50) { hx.push(...xs); hz.push(...zs); }
    const cx = (q(hx, 0.02) + q(hx, 0.98)) / 2, cz = (q(hz, 0.02) + q(hz, 0.98)) / 2;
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
  let normRot = [1, 0, 0, 0, 1, 0, 0, 0, 1], shDeg = 0, shScale = 1, shRot = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

  // the companion .sh file (see splat_for_web.py): view-dependent colour for each splat, in order
  function uploadSH(buf) {
    const head = new DataView(buf, 0, 52);
    if (head.getUint32(0, true) !== 0x31514853 || head.getUint32(4, true) !== n) return;   // 'SHQ1', same count
    const deg = head.getUint32(8, true), F = [];
    for (let k = 0; k < 9; k++) F.push(head.getFloat32(16 + k * 4, true));       // training -> file axes, row-major
    // undo both turns: training axes = F^T * normRot^T * scene axes (sent column-major)
    const M = new Float32Array(9);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      let v = 0; for (let k = 0; k < 3; k++) v += F[k * 3 + r] * normRot[k * 3 + c];
      M[c * 3 + r] = v;
    }
    const rows = Math.ceil(n * 12 / texW), data = new Uint8Array(texW * rows * 4);
    data.set(new Uint8Array(buf, 52, n * 48));
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, texW, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    shDeg = deg; shScale = head.getFloat32(12, true); shRot = M;
  }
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

  // ── the scene: the camera orbits the head as the cursor moves, so the head, the links and the
  //    canvas weave all turn together. The links sit on a curved surface a little behind the head,
  //    the weave on a farther one; both are parts of spheres round the resting camera, so at rest
  //    they face it squarely and only lean as the scene turns.
  const LINK_DEPTH = 1.1, WEAVE_DEPTH = 4.5;           // behind the head's centre, in half head heights
  // where each link rests: fractions of the half screen from the centre (x right, y down)
  const WIDE = { about: [-0.5, -0.42], vagueism: [0.5, -0.44], paintings: [-0.62, 0.04], design: [0.62, 0.0],
                 motion: [-0.54, 0.48], film: [0.54, 0.46], contact: [0, -0.6], more: [0, -0.735] };
  const TALL = { about: [-0.47, -0.6], vagueism: [0.47, -0.6], paintings: [-0.47, -0.46], design: [0.47, -0.46],
                 motion: [-0.47, -0.32], film: [0.47, -0.32], contact: [0, -0.18], more: [0, -0.76] };
  const items = [...document.querySelectorAll('.menu-links a')]
    .map(el => ({ el, key: (el.getAttribute('href') || '').replace(/\.html$/, '') }));
  const more = document.querySelector('.menu-more');
  if (more) items.push({ el: more, key: 'more' });

  // phones (narrow or touch screens) get the lighter copy in data-splat-phone, when the page names one
  const fileList = (matchMedia('(max-width: 760px), (pointer: coarse)').matches && canvas.dataset.splatPhone) || canvas.dataset.splat || '';

  // the first file's framing, so the scene doesn't jump when the head arrives
  {
    const opts = new URLSearchParams((fileList.split(/\s+/)[0] || '').split('#')[1] || '');
    for (const k of ['zoom', 'lift', 'reach']) if (opts.has(k) && !canvas.dataset[k]) canvas.dataset[k] = opts.get(k);
  }

  const showPainting = canvas.dataset.show === 'painting', offer = document.getElementById('offer');
  // where the head sits: low and centred, its chin just above the bottom of the screen
  function layout() {
    const W = canvas.clientWidth || innerWidth, H = canvas.clientHeight || innerHeight, tall = W / H < 0.9;
    if (showPainting) {                                  // between the links and the offer box, as big as fits
      const top = H * (tall ? 0.44 : 0.3), end = offer ? offer.offsetTop - (tall ? 14 : 22) : H * 0.9;
      const unit = Math.max(40, Math.min((end - top) / (tall ? 2.05 : 1.95), W * (tall ? 0.8 : 0.345) / 1.95)), dist = 4.2;   // css px per unit; it is 1.93 x 1.6 units
      return { W, H, tall, f: unit * dist, cx: W / 2, cy: (top + end) / 2, lift: 0, dist, unit };
    }
    const Hs = tall ? Math.min(0.44 * H, 0.86 * W) : Math.min(0.6 * H, 0.9 * W);
    const zoom = +canvas.dataset.zoom || 1, lift = +canvas.dataset.lift || 0;
    const f = (Hs / 2) / Math.tan(FOV / 2), dist = (1.08 / Math.tan(FOV / 2)) / zoom;
    return { W, H, tall, f, cx: W / 2, cy: H * 0.97 - f * (lift + 1) / dist, lift, dist };
  }
  const xform = (v, x, y, z) => [v[0] * x + v[4] * y + v[8] * z + v[12], v[1] * x + v[5] * y + v[9] * z + v[13], v[2] * x + v[6] * y + v[10] * z + v[14]];
  const turn = (v, x, y, z) => [v[0] * x + v[4] * y + v[8] * z, v[1] * x + v[5] * y + v[9] * z, v[2] * x + v[6] * y + v[10] * z];

  // each link: its resting spot on screen, cast back onto the link surface, then seen from the turned camera
  function placeItems(view, L) {
    const spots = L.tall ? TALL : WIDE, r = L.dist + LINK_DEPTH;
    for (const it of items) {
      const a = spots[it.key];
      if (!a) continue;
      const dx = (L.W / 2 * (1 + a[0]) - L.cx) / L.f, dy = (L.H / 2 * (1 + a[1]) - L.cy) / L.f, k = 1 / Math.hypot(dx, dy, 1);
      const d = [dx * k, dy * k, k];                                  // direction from the resting camera
      const c = xform(view, d[0] * r, d[1] * r - L.lift, d[2] * r - L.dist);
      const n = turn(view, -d[0], -d[1], -d[2]);                       // the surface faces the resting camera
      const cl = Math.hypot(c[0], c[1], c[2]), v = [-c[0] / cl, -c[1] / cl, -c[2] / cl];
      const ay = Math.atan2(n[0], -n[2]) - Math.atan2(v[0], -v[2]);    // how far it leans from facing the camera
      const ax = Math.atan2(n[1], -n[2]) - Math.atan2(v[1], -v[2]);
      const s = (r * d[2]) / c[2];                                     // nearer is bigger
      const x = L.cx + L.f * c[0] / c[2], y = L.cy + L.f * c[1] / c[2];
      it.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) scale(${s.toFixed(4)}) ` +
        `perspective(${(L.f / s).toFixed(0)}px) rotateY(${ay.toFixed(4)}rad) rotateX(${(-ax).toFixed(4)}rad)`;
    }
  }

  // the weave: a grid of angles on its sphere, and the tile from the page's own background
  let bgProg, bgVao, bgCount = 0, hasTex = 0, texDone = false;
  const wall = (() => {
    const m = /^#?([0-9a-f]{6})$/i.exec(getComputedStyle(document.body).getPropertyValue('--wall').trim());
    const h = m ? parseInt(m[1], 16) : 0xf6f5f1;
    return [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255];
  })();
  try {
    bgProg = program(BG_VS, BG_FS);
    const NX = 72, NY = 56, A = 1.35, E = 1.25, ang = [], idx = [];
    for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) ang.push(-A + 2 * A * i / NX, -E + 2 * E * j / NY);
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const p = j * (NX + 1) + i, q = p + NX + 1;
      idx.push(p, p + 1, q, p + 1, q + 1, q);
    }
    bgVao = gl.createVertexArray(); gl.bindVertexArray(bgVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ang), gl.STATIC_DRAW);
    const aAng = gl.getAttribLocation(bgProg, 'a_ang');
    gl.enableVertexAttribArray(aAng); gl.vertexAttribPointer(aAng, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    bgCount = idx.length;
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    const img = new Image();
    img.onload = () => {
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      hasTex = 1; texDone = true;
    };
    img.onerror = () => { texDone = true; };
    if (canvas.dataset.texture) img.src = canvas.dataset.texture; else texDone = true;
  } catch (err) { console.warn('Splat head: no weave', err); bgCount = 0; texDone = true; }

  // ── the cursor turns the scene ──
  let lastFrame = 0, yaw = 0, pitch = 0, tYaw = 0, tPitch = 0, lastMove = 0, sortedYaw = 1e9, sortedPitch = 1e9;
  let painted = null, paintFrom = 0, shownAt = 0;      // the painted head, and when it starts to paint itself
  let visible = true, running = false, ready = false, dead = false, shown = false, fadeFrom = 0, L = layout();
  addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || document.body.classList.contains('turning')) return;   // while the painting is held, the room keeps still
    const eyeY = L.cy + L.f * (L.lift - 0.35) / L.dist;              // about where the eyes are
    const mx = Math.max(-1, Math.min(1, (e.clientX - L.cx) / (L.W / 2)));
    const my = Math.max(-1, Math.min(1, (e.clientY - eyeY) / (L.H / 2)));
    const reach = +canvas.dataset.reach || 1;           // a front-only scan turns less, so its missing back stays hidden
    tYaw = -mx * MAX_YAW * reach; tPitch = my * MAX_PITCH * reach; lastMove = performance.now();
  }, { passive: true });
  addEventListener('pointerleave', () => { lastMove = 0; });

  const hash = x => { const s = Math.sin(x * 12.9898) * 43758.5453; return s - Math.floor(s); };
  const query = new URLSearchParams(location.search);
  const holdHolo = query.has('holo');                 // for trying a look out: the scanned head as a hologram
  const holdPaint = query.get('paint');               // and the painting stopped at a moment, e.g. ?paint=0.8

  function size() {
    const d = Math.min(Math.max(devicePixelRatio || 1, showPainting ? 1.5 : 1), 2) * (painted?.res || 1);
    const w = Math.round(canvas.clientWidth * d), h = Math.round(canvas.clientHeight * d);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }

  function frame(now) {
    if (!visible || dead) { running = false; return; }
    if (!reduce && now - lastMove > 3500 && !document.body.classList.contains('turning')) {           // idle: a slow look around
      const reach = +canvas.dataset.reach || 1;
      tYaw = Math.sin(now / 2400) * 0.22 * reach; tPitch = Math.sin(now / 3700) * 0.05 * reach;
    }
    const dt = Math.max(0, Math.min(0.1, (now - (lastFrame || now)) / 1000)); lastFrame = now;
    const ease = 1 - Math.exp(-dt / 0.22);              // the same feel at any frame rate
    yaw += (tYaw - yaw) * ease; pitch += (tPitch - pitch) * ease;
    canvas.dataset.turn = (yaw * 57.3).toFixed(0) + ' ' + (pitch * 57.3).toFixed(0);   // degrees, for checking
    size();
    L = layout();
    const W = canvas.width, H = canvas.height, px = W / Math.max(1, L.W);
    const f = L.f * px, cx = (L.cx - L.W / 2) * px, cy = (L.cy - L.H / 2) * px;
    const view = viewMatrix(yaw, pitch, L.dist, L.lift);
    gl.viewport(0, 0, W, H);
    gl.clearColor(wall[0], wall[1], wall[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);

    if (bgCount) {
      gl.disable(gl.BLEND);
      gl.useProgram(bgProg);
      const u = name => gl.getUniformLocation(bgProg, name);
      gl.uniformMatrix4fv(u('u_view'), false, view);
      gl.uniform2f(u('u_focal'), f, f); gl.uniform2f(u('u_viewport'), W, H); gl.uniform2f(u('u_center'), cx, cy);
      gl.uniform3f(u('u_origin'), 0, -L.lift, -L.dist); gl.uniform1f(u('u_radius'), L.dist + WEAVE_DEPTH);
      gl.uniform1f(u('u_tile'), L.f / 480);              // one tile = 480 css px at rest, as in the CSS
      gl.uniform1i(u('u_tex'), 2); gl.uniform3f(u('u_wall'), wall[0], wall[1], wall[2]); gl.uniform1f(u('u_has'), hasTex);
      gl.bindVertexArray(bgVao);
      gl.drawElements(gl.TRIANGLES, bgCount, gl.UNSIGNED_SHORT, 0);
    }

    if (painted) {
      // hold the brush until the canvas has faded in, so the first strokes are seen
      if (!paintFrom && shown && now - shownAt > 500) paintFrom = now;
      if (showPainting && holdPaint?.includes(',')) painted.hold = +holdPaint.split(',')[1];
      const t = reduce ? 99 : holdPaint !== null ? parseFloat(holdPaint) : paintFrom ? (now - paintFrom) / 1000 : -1;
      if (showPainting) painted.perPx = 0.95 / L.unit;        // the near face follows the pointer
      canvas.dataset.detail = painted.draw(view, { W, H, f, cx, cy }, yaw, pitch, dt, t, now).toFixed(2);
      canvas.dataset.painted = t >= painted.END ? 1 : 0;
    } else if (ready) {
      if (Math.abs(yaw - sortedYaw) + Math.abs(pitch - sortedPitch) > 0.012) { sort(view); sortedYaw = yaw; sortedPitch = pitch; }
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(prog);
      const u = name => gl.getUniformLocation(prog, name);
      gl.uniformMatrix4fv(u('u_view'), false, view);
      gl.uniform2f(u('u_focal'), f, f); gl.uniform2f(u('u_viewport'), W, H); gl.uniform2f(u('u_center'), cx, cy);
      // the hologram load-in: flicker (with three short dropouts), sideways glitches, and the
      // rolling band; reduced motion skips straight to the finished head
      const t = reduce ? 99 : (now - fadeFrom) / 1000, beat = Math.floor(t * 20), slip = Math.floor(t * 12);
      let flick = 1, glitch = 0;
      if (holdHolo && t >= 2.2) {                         // ?holo: it stays a hologram, with a softer flicker
        if (!reduce) {                                    // and only the odd dropout and glitch
          flick = hash(beat + 200) > 0.985 ? 0.35 : 0.86 + 0.14 * hash(beat);
          if (hash(slip + 50) > 0.93) glitch = (4 + 7 * hash(slip + 90)) * px;
        }
      } else if (t < 3.3) {
        flick = (t > 0.55 && t < 0.62) || (t > 1.25 && t < 1.31) || (t > 2.25 && t < 2.3) ? 0.3 : 0.8 + 0.2 * hash(beat);
        if (t < 2.6 && hash(slip + 50) > 0.72) glitch = (5 + 9 * hash(slip + 90)) * px;
      }
      gl.uniform1f(u('u_t'), holdHolo ? Math.min(t, 2.2) : t); gl.uniform1f(u('u_flick'), flick);
      gl.uniform1f(u('u_glitch'), glitch); gl.uniform1f(u('u_gseed'), slip * 7);
      gl.uniform1f(u('u_scanPx'), px); gl.uniform1f(u('u_roll'), ((t * 0.55) % 1.4 - 0.2) * H);
      gl.uniform1i(u('u_sh'), 3); gl.uniform1i(u('u_shDeg'), shDeg); gl.uniform1f(u('u_shScale'), shScale);
      gl.uniformMatrix3fv(u('u_shRot'), false, shRot);
      const tx = view[12], ty = view[13], tz = view[14];        // camera position: -V^T t
      gl.uniform3f(u('u_camPos'), -(view[0] * tx + view[1] * ty + view[2] * tz), -(view[4] * tx + view[5] * ty + view[6] * tz), -(view[8] * tx + view[9] * ty + view[10] * tz));
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLE_FAN, 0, 4, n);
    }

    placeItems(view, L);
    if (!shown && texDone) { shown = true; shownAt = now; stage?.classList.add('ready'); }
    requestAnimationFrame(frame);
  }
  function start() { if (visible && !running && !dead) { running = true; requestAnimationFrame(frame); } }
  placeItems(viewMatrix(0, 0, L.dist, L.lift), L);     // in place before the first paint
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; start(); }).observe(canvas);
  start();

  // ── load the first file that exists ──
  (async () => {
    if (showPainting) {
      const light = matchMedia('(max-width: 760px), (pointer: coarse)').matches;
      try {
        painted = await window.PaintingSplat(gl, { points: canvas.dataset.points, splats: (light && canvas.dataset.splatPhone) || canvas.dataset.splat, still: reduce });
        canvas.dataset.loaded = 'painting'; ready = true; window.__painting = painted;
        start();
      } catch (err) {
        dead = true; stage?.classList.remove('ready');
        for (const it of items) it.el.style.transform = '';
        fail(err);
      }
      return;
    }
    const urls = fileList.split(/\s+/).filter(Boolean);
    for (const entry of urls) {
      const [url, frag] = entry.split('#');
      const strokes = /\.strokes(\?|$)/i.test(url);
      if (strokes && (holdHolo || !window.StrokeHead)) continue;
      let res;
      try { res = await fetch(url); } catch { continue; }
      if (!res.ok) continue;
      try {
        const opts = new URLSearchParams(frag || '');
        for (const k of ['zoom', 'lift', 'rotate', 'reach']) if (opts.has(k)) canvas.dataset[k] = opts.get(k);
        const buf = await res.arrayBuffer();
        if (strokes) {
          painted = await window.StrokeHead(gl, buf, { tilt: +opts.get('tilt') || 0, light: matchMedia('(max-width: 760px), (pointer: coarse)').matches });
          canvas.dataset.loaded = url; ready = true;
          start();
          return;
        }
        const s = /\.ply(\?|$)/i.test(url) ? readPly(buf) : readSplat(buf);
        if (!s.n) continue;
        normalise(s);
        upload(s);
        if (/\.splat(\?|$)/i.test(url)) {                  // its view-dependent colour, if there is one
          try { const r2 = await fetch(url.replace(/\.splat(\?|$)/i, '.sh$1')); if (r2.ok) uploadSH(await r2.arrayBuffer()); }
          catch (err) { console.warn('Splat head: no view-dependent colour', err); }
        }
        canvas.dataset.sh = shDeg;
        ready = true; fadeFrom = performance.now();
        canvas.dataset.loaded = url;
        start();
        return;
      } catch (err) { console.warn('Splat head: could not read', url, err); }
    }
    // no head at all: back to the plain page with the drawn portrait
    dead = true;
    stage?.classList.remove('ready');
    for (const it of items) it.el.style.transform = '';
    fail('no splat file could be loaded');
  })();
})();
