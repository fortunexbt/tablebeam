/** Light from a number to its cells, drawn behind the table's text.
 *
 * Every shaft and every lit cell is one quad. The edges are computed per pixel from the
 * shapes themselves, so nothing is blurred, nothing is drawn while the light is still,
 * and a lit table costs a few dozen quads however many rows it has.
 */

export interface Source { left: number; right: number; y: number; light: number }
export interface Target { left: number; top: number; width: number; height: number; light: number }

const CORNERS = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
const FLOATS = 12, MOST = 160, REACH = 30;

const VERTEX = `#version 300 es
in vec2 corner; in vec4 from; in vec4 to; in vec4 look;
uniform vec2 size;
out vec2 at; flat out vec4 source; flat out vec4 cell; flat out vec4 style;
void main() {
  vec2 low, high;
  if (look.w < 0.5) {
    low = vec2(min(from.x, to.x), from.z) - vec2(${REACH}.0, 0.0);
    high = vec2(max(from.y, to.x + to.z), to.y) + vec2(${REACH}.0, 0.0);
  } else { low = to.xy - ${REACH}.0; high = to.xy + to.zw + ${REACH}.0; }
  at = mix(low, high, corner);
  source = from; cell = to; style = look;
  gl_Position = vec4(at.x / size.x * 2.0 - 1.0, 1.0 - at.y / size.y * 2.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 at; flat in vec4 source; flat in vec4 cell; flat in vec4 style;
uniform float front; uniform vec4 clip;
uniform vec3 warm; uniform vec3 sun;
out vec4 colour;
float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453) - 0.5; }
void main() {
  float strength;
  if (style.w < 0.5) {
    float v = (at.y - source.z) / max(cell.y - source.z, 1.0);
    if (v < 0.0 || v > 1.0) discard;
    float left = mix(source.x, cell.x, v), right = mix(source.y, cell.x + cell.z, v);
    float soft = mix(1.5, 13.0, v * (1.0 - v) * 2.0 + v * 0.35);
    strength = smoothstep(-soft, soft, at.x - left) * smoothstep(-soft, soft, right - at.x);
    strength *= style.y * mix(1.0, 0.72, v) * (1.0 - smoothstep(front - 0.16, front, v * 0.92));
  } else {
    vec2 near = max(max(cell.xy - at, at - cell.xy - cell.zw), 0.0);
    float away = length(near) / ${REACH}.0;
    strength = pow(max(1.0 - away, 0.0), 2.4) * style.y * smoothstep(0.86, 1.0, front);
    if (at.y < clip.y || at.x < clip.x || at.x > clip.z) discard;
  }
  strength += grain(at) * 0.006 * step(0.004, strength);
  strength = max(strength, 0.0);
  colour = vec4((style.x > 1.5 ? warm : sun) * strength, strength);
}`;

export class Beam {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext | null;
  private readonly data = new Float32Array(MOST * FLOATS);
  private at: Record<string, WebGLUniformLocation | null> = {};
  private front = 1;
  private frame = 0;
  private drawn = false;
  scene: () => { sources: Source[]; targets: Target[]; clip: DOMRect } | null = () => null;
  /** Main-thread milliseconds spent on the last draw, for measuring. */
  cost = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    // Without a graphics card the shafts would cost seconds a frame. The cells still light up.
    this.gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: true, alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power" });
    canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => { this.setup(); this.draw(); });
    this.setup();
  }

  private setup() {
    const { gl } = this;
    if (!gl) return;
    const program = gl.createProgram()!;
    for (const [kind, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, code); gl.compileShader(shader); gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.error("The light couldn't be set up:", gl.getProgramInfoLog(program)); return; }
    gl.useProgram(program);
    for (const name of ["size", "front", "clip", "warm", "sun"]) this.at[name] = gl.getUniformLocation(program, name);
    const attribute = (name: string, count: number, stride: number, offset: number, each: number) => {
      const index = gl.getAttribLocation(program, name);

      gl.enableVertexAttribArray(index); gl.vertexAttribPointer(index, count, gl.FLOAT, false, stride, offset); gl.vertexAttribDivisor(index, each);
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, CORNERS, gl.STATIC_DRAW);
    attribute("corner", 2, 0, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    attribute("from", 4, FLOATS * 4, 0, 1);
    attribute("to", 4, FLOATS * 4, 16, 1);
    attribute("look", 4, FLOATS * 4, 32, 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform3f(this.at.warm, 1, 0.58, 0.42);
    gl.uniform3f(this.at.sun, 1, 0.955, 0.85);
  }

  /** Sends the light out from the number. It takes under half a second and then nothing runs. */
  travel(still: boolean, arrived: () => void) {
    cancelAnimationFrame(this.frame);
    if (still || !this.gl) { this.front = 2; this.draw(); arrived(); return; }
    const started = performance.now(), length = 620;
    let told = false;
    const step = (now: number) => {
      const t = Math.min(Math.max((now - started) / length, 0), 1);
      this.front = 0.02 + 1.2 * (1 - (1 - t) ** 2.2);
      if (!told && this.front > 0.86) { told = true; arrived(); }
      this.draw();
      if (t < 1) this.frame = requestAnimationFrame(step);
      else if (!told) arrived();
    };
    this.frame = requestAnimationFrame(step);
  }

  draw() {
    const { gl, canvas, data } = this;
    if (!gl || gl.isContextLost()) return;
    const started = performance.now(), scene = this.scene();
    const ratio = Math.min(devicePixelRatio, 2), width = canvas.clientWidth, height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    }
    if (!scene || !scene.targets.length) {
      if (this.drawn) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); this.drawn = false; }
      return;
    }
    const { sources, targets, clip } = scene;
    let count = 0;
    const put = (...values: number[]) => { if (count < MOST) data.set(values, count++ * FLOATS); };
    const most = width < 761 ? 0.34 : 0.54;
    const each = sources.map((source) => targets.filter((target) => target.light === source.light).length);
    for (const target of targets) {
      sources.forEach((source, i) => {
        if (source.light !== target.light || target.top <= source.y) return;
        // Overlapping shafts add up, so each gets the part that keeps text readable through all of them.
        const share = Math.min(0.36, 1 - (1 - most) ** (1 / Math.max(each[i], 1))) * (source.light === 2 ? 1 : 0.85);
        put(source.left, source.right, source.y, 0, target.left, target.top, target.width, target.height, target.light, share, 0, 0);
      });
    }
    for (const target of targets) put(0, 0, 0, 0, target.left, target.top, target.width, target.height, target.light, target.light === 2 ? 0.5 : 0.3, 0, 1);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.at.size, width, height);
    gl.uniform1f(this.at.front, this.front);
    gl.uniform4f(this.at.clip, clip.left, clip.top, clip.right, clip.bottom);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * FLOATS);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    this.drawn = true;
    this.cost = performance.now() - started;
  }
}
