import type { WebGLRenderer } from "three";

const tracked = new WeakSet<WebGL2RenderingContext>();

/** Three's region copy reads these five client states synchronously each time.
 * Mirror only pixelStorei-owned UNPACK integers, never GPU/query result state.
 */
export function trackUnpackState(renderer: WebGLRenderer): void {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (tracked.has(gl) || gl.isContextLost()) return;
  const parameters = new Set<number>([gl.UNPACK_ROW_LENGTH, gl.UNPACK_IMAGE_HEIGHT,
    gl.UNPACK_SKIP_PIXELS, gl.UNPACK_SKIP_ROWS, gl.UNPACK_SKIP_IMAGES]);
  const getParameter = gl.getParameter, pixelStorei = gl.pixelStorei;
  const values = new Map<number, unknown>();
  const refresh = () => {
    for (const parameter of parameters) values.set(parameter, getParameter.call(gl, parameter));
  };
  refresh(); // First warmup or context restoration, before interactive uploads.
  const cachedGet: typeof gl.getParameter = function(this: WebGL2RenderingContext, parameter: number) {
    const key = typeof parameter === "number" ? parameter >>> 0 : -1;
    if (this === gl && parameters.has(key) && !gl.isContextLost()) return values.get(key);
    return getParameter.call(this, parameter);
  };
  const trackedStore: typeof gl.pixelStorei = function(this: WebGL2RenderingContext, parameter: number, value: number | boolean) {
    const lost = this.isContextLost();
    pixelStorei.call(this, parameter, value);
    if (this !== gl || lost) return;
    if (typeof parameter !== "number" || (typeof value !== "number" && typeof value !== "boolean")) { refresh(); return; }
    const key = parameter >>> 0;
    if (!parameters.has(key)) return;
    // WebIDL converts GLint to int32. Negative UNPACK values generate an error
    // and leave the native value unchanged, so they must not enter the mirror.
    const converted = Number(value) | 0;
    if (converted >= 0) values.set(key, converted);
  };
  try {
    gl.getParameter = cachedGet;
    gl.pixelStorei = trackedStore;
  } catch {
    if (gl.getParameter === cachedGet) gl.getParameter = getParameter;
    if (gl.pixelStorei === trackedStore) gl.pixelStorei = pixelStorei;
    return;
  }
  renderer.domElement.addEventListener("webglcontextrestored", refresh);
  tracked.add(gl);
}
