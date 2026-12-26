// Membrane shaders. Each ribbon is a plane (uv in [0,1]^2) that the vertex
// shader bends into a silk band wrapped around a shared volume. Normals come
// from finite differences of the same surface function, so lighting follows
// every fold the deformation creates.

const noise = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}`;

export const vertexShader = /* glsl */ `
uniform float uTime;      // accumulated organism time (speed already applied)
uniform float uSeed;      // per-ribbon phase
uniform float uSweep;     // how far the ribbon wraps around the volume
uniform float uWidth;
uniform float uRadius;
uniform float uTilt;
uniform float uOpen;      // 0 contained … 1 unfolded
uniform float uMotion;    // deformation amount
uniform float uDensity;   // fold frequency (thinking packs folds tighter)
uniform float uVoice;     // smoothed voice amplitude
uniform float uBreath;

varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
varying float vFold;

${noise}

mat3 rotY(float a){float c=cos(a),s=sin(a);return mat3(c,0.,-s,0.,1.,0.,s,0.,c);}
mat3 rotX(float a){float c=cos(a),s=sin(a);return mat3(1.,0.,0.,0.,c,s,0.,-s,c);}

vec3 surface(vec2 uv){
  float u = uv.x;
  float v = uv.y * 2.0 - 1.0;
  float t = uTime;
  float env = max(sin(3.14159 * u), 0.0);                 // tapers both ends to silk tips
  float taper = pow(env, 0.6);

  // Spine: a sweep around the volume that rises and dips like a petal edge.
  float ang = uSeed * 6.2831 + u * uSweep + 0.25 * sin(t * 0.21 + uSeed * 4.0);
  float r = uRadius * (0.55 + 0.45 * env) * (0.85 + 0.35 * uOpen + 0.06 * uBreath);
  float y = 0.95 * sin(u * 3.3 + uSeed * 9.0 + t * 0.17) * (0.6 + 0.4 * uOpen);
  vec3 spine = vec3(cos(ang) * r, y, sin(ang) * r);

  // Cross direction twists along the band: this is what makes the fabric fold over itself.
  vec3 radial = normalize(vec3(cos(ang), 0.0, sin(ang)));
  float twist = u * (2.2 + uDensity) + uSeed * 5.0 + 0.6 * sin(t * 0.13 + uSeed * 3.0);
  vec3 side = normalize(mix(vec3(0.0, 1.0, 0.0), radial, 0.5 + 0.5 * sin(twist)));
  float w = uWidth * taper * (0.6 + 0.3 * uOpen + 0.25 * uVoice);
  vec3 p = spine + side * v * w;

  // Billowing: membrane bulges off its own plane, stronger mid-band.
  vec3 bulgeDir = normalize(side * 0.3 + radial);
  p += bulgeDir * (1.0 - v * v) * w * 0.35 * sin(u * 5.0 + t * 0.4 + uSeed * 7.0);

  p = rotY(uSeed * 2.1) * rotX(uTilt) * p;

  // Layered wave propagation, slow large + finer travelling ripples.
  vec3 q = p * (0.65 + 0.15 * uDensity);
  float n1 = snoise(q + vec3(0.0, t * 0.09, t * 0.05));
  float n2 = snoise(q * 2.1 + vec3(t * 0.17, 0.0, -t * 0.11));
  float ripple = sin(u * 18.0 - t * 1.6 + v * 2.0) * 0.5;
  vec3 disp = vec3(snoise(q + 11.0 + t * 0.07), n1, snoise(q - 7.0 - t * 0.06));
  p += disp * 0.32 * uMotion;
  p += normalize(p + 1e-4) * (n2 * 0.12 * uMotion + ripple * 0.04 * (uMotion + uVoice * 2.0) * taper);
  p *= 1.0 + 0.035 * uBreath + 0.09 * uVoice * (0.5 + 0.5 * n1);
  return p;
}

void main(){
  vUv = uv;
  vec2 e = vec2(0.0015, 0.0);
  vec3 p = surface(uv);
  vec3 du = surface(uv + e.xy) - p;
  vec3 dv = surface(uv + e.yx) - p;
  vec3 n = vec3(du.y * dv.z - du.z * dv.y, du.z * dv.x - du.x * dv.z, du.x * dv.y - du.y * dv.x);
  n *= inversesqrt(max(dot(n, n), 1e-20));
  vFold = length(du) / e.x;            // stretch hints at where folds compress
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vNormal = mat3(modelViewMatrix) * n;   // normalized per fragment
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

export const fragmentShader = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform float uEmissive;
uniform float uOpacity;
uniform float uPulse;
uniform float uFocus;     // thinking: shifts glow toward cool indigo core
uniform float uVoice;
uniform vec3 uDeep;
uniform vec3 uViolet;
uniform vec3 uMagenta;
uniform vec3 uPink;
uniform vec3 uIndigo;

varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
varying float vFold;

void main(){
  float u = vUv.x;
  float v = vUv.y * 2.0 - 1.0;
  float facing = abs(dot(normalize(vNormal), vView));
  float rim = pow(1.0 - facing, 2.2);          // edge-on silk glows the most

  // Fine filaments running along the fabric, slightly wavering.
  float fil = abs(sin((v * 70.0 + sin(u * 12.0 + uTime * 0.3 + uSeed * 6.0) * 2.5)));
  fil = pow(1.0 - fil, 10.0);
  float filCoarse = pow(1.0 - abs(sin(v * 9.0 + u * 3.0)), 6.0);

  // Light wave travelling along each ribbon.
  float wave = 0.5 + 0.5 * sin(u * 9.0 - uTime * (0.8 + 2.5 * uPulse) + uSeed * 4.0);
  float edge = smoothstep(0.55, 1.0, abs(v));
  float tips = smoothstep(0.0, 0.12, u) * smoothstep(1.0, 0.88, u);

  vec3 col = mix(uDeep, uViolet, 0.35 + 0.65 * rim);
  col = mix(col, uMagenta, smoothstep(0.3, 1.0, rim) * (0.55 + 0.45 * wave));
  col = mix(col, uPink, pow(rim, 3.0) * 0.8 + edge * 0.25);
  col = mix(col, uIndigo, uFocus * (1.0 - rim) * 0.6);

  float glow = 0.18 + 1.1 * rim + 0.55 * fil + 0.2 * filCoarse + 0.35 * edge;
  glow *= 0.75 + 0.35 * wave + 0.45 * uPulse * wave + 0.6 * uVoice;
  vec3 c = col * glow * uEmissive * 1.5;
  c += uPink * fil * (0.3 + rim) * 1.2 * uEmissive;

  float a = (0.06 + 0.6 * rim + 0.22 * fil + 0.15 * edge) * uOpacity * tips;
  gl_FragColor = vec4(c * a, a);
}`;
