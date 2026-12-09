/**
 * canyonGlsl — the GLSL sources of the canyon wall ShaderMaterial
 * (CanyonMaterial.ts split): strata, weathering, moss, parallax. The
 * ShaderMaterial itself is still constructed in CanyonMaterial.ts.
 */

export const CANYON_VERTEX_SHADER = `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying float vHeight;
  varying vec3 vViewDir;
  varying float vMossMask;
  varying float vHighWaterMask;
  
  uniform float time;
  uniform float wallHeight;
  attribute vec3 color;
  attribute float mossMask;
  attribute float highWaterMask;
  
  // Simplex noise for surface variation
  vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }
  
  float snoise(vec2 v) {
    const vec4 C = vec4(0.211324865405187, 0.366025403784439,
             -0.577350269189626, 0.024390243902439);
    vec2 i  = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;
    i = mod289(i);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0))
      + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy),
      dot(x12.zw,x12.zw)), 0.0);
    m = m*m; m = m*m;
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;
    m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
    vec3 g;
    g.x  = a0.x  * x0.x  + h.x  * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 130.0 * dot(m, g);
  }
  
  void main() {
    vUv = uv;
    vColor = color;
    vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
    vNormal = normalize(normalMatrix * normal);
    
    // Calculate height normalized to wall (0 = base, 1 = top)
    vHeight = (vWorldPos.y + 5.0) / wallHeight;
    
    // Add surface variation noise
    float surfaceNoise = snoise(vWorldPos.xz * 0.15) * 0.3 
                       + snoise(vWorldPos.xz * 0.5) * 0.1;
    vHeight += surfaceNoise * 0.05;
    vHeight = clamp(vHeight, 0.0, 1.0);
    
    // View direction for parallax
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    vMossMask = mossMask;
    vHighWaterMask = highWaterMask;
    
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const CANYON_FRAGMENT_SHADER = `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying float vHeight;
  varying vec3 vViewDir;
  varying float vMossMask;
  varying float vHighWaterMask;
  
  uniform float time;
  uniform vec3 bedrockColor;
  uniform vec3 sedimentaryColor;
  uniform vec3 graniteColor;
  uniform vec3 mossColor;
  uniform vec3 soilColor;
  uniform float roughness;
  uniform float metalness;
  uniform float weatheringIntensity;
  uniform vec3 sunDirection;
  uniform float parallaxScale;
  uniform float flowSpeed;
  uniform float mossCoverage;
  uniform float highWaterMark;
  uniform float highWaterIntensity;
  
  // Noise functions
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
               mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
  }
  
  float fbm(vec2 p) {
    float value = 0.0;
    float amp = 0.5;
    for(int i = 0; i < 4; i++) {
      value += noise(p) * amp;
      p *= 2.0;
      amp *= 0.5;
    }
    return value;
  }
  
  // Smooth step function for geological layers
  float smoothLayer(float h, float min1, float max1, float min2, float max2) {
    float inLayer1 = smoothstep(min1, max1, h);
    float inLayer2 = smoothstep(min2, max2, h);
    return inLayer1 * (1.0 - inLayer2);
  }
  
  // Weathering streaks (water channels)
  float weatheringStreaks(vec2 uv, float h) {
    float streaks = 0.0;
    float freq = 0.3;
    float flowAnim = time * (0.03 + flowSpeed * 0.02);
    
    // Vertical water channels
    for(int i = 0; i < 3; i++) {
      float offset = float(i) * 10.0;
      float x = uv.x * freq + sin(uv.y * 0.5 + offset + flowAnim) * 0.3;
      float streak = smoothstep(0.6, 0.9, noise(vec2(x * 3.0, uv.y * 0.2 - flowAnim)));
      streaks += streak * 0.3;
    }
    
    // Height-based intensity band with adjustable high-water mark
    float lowerBand = max(0.0, highWaterMark - 0.14);
    float upperBand = min(1.0, highWaterMark + 0.26);
    float streakBand = 1.0 - smoothstep(lowerBand, upperBand, h);
    streaks *= streakBand * weatheringIntensity;
    
    return streaks;
  }

  float seepStreaks(vec3 worldPos, vec2 uv, float h) {
    float crackSeed = noise(vec2(worldPos.x * 0.08 + worldPos.z * 0.04, worldPos.z * 0.09));
    float anchor = smoothstep(0.62, 0.92, crackSeed);
    float verticalRun = smoothstep(0.2, 0.95, 1.0 - h);
    float waviness = noise(vec2(worldPos.x * 0.12, worldPos.y * 0.08 - time * 0.04));
    float stripe = smoothstep(0.58, 0.86, waviness);
    return anchor * verticalRun * stripe * weatheringIntensity;
  }
  
  // Moss coverage (authored mask + procedural variation)
  float computeMossCoverage(float h, vec2 uv, float authoredMask) {
    float baseCoverage = smoothstep(0.8, 0.95, h);
    float noiseVar = fbm(uv * 2.0 + time * 0.01) * 0.4 + 0.6;
    float proceduralCoverage = baseCoverage * noiseVar * weatheringIntensity;
    float authoredCoverage = authoredMask * mossCoverage;
    return max(proceduralCoverage * 0.4, authoredCoverage);
  }
  
  // Crack patterns for realism
  float crackPattern(vec2 uv) {
    float cracks = 0.0;
    float n = fbm(uv * 4.0 + vec2(time * 0.02 + flowSpeed * 0.03, -time * 0.01));
    cracks = smoothstep(0.7, 0.75, n) * 0.3;
    return cracks;
  }
  
  void main() {
    // Parallax offset for depth
    vec2 parallaxOffset = vViewDir.xy * parallaxScale * (1.0 - dot(vNormal, vec3(0,1,0)));
    vec2 uv = vUv + parallaxOffset;
    
    float h = vHeight;
    
    // Geological layer blending
    vec3 color = bedrockColor;
    float layerMix = 0.0;
    
    // Layer 1: Bedrock (0-50%)
    layerMix = smoothstep(0.0, 0.5, h) - smoothstep(0.5, 0.7, h);
    color = mix(color, sedimentaryColor, layerMix);
    
    // Layer 2: Sedimentary (50-70%)
    layerMix = smoothstep(0.5, 0.7, h) - smoothstep(0.7, 0.85, h);
    color = mix(color, graniteColor, layerMix);
    
    // Layer 3: Granite (70-85%)
    layerMix = smoothstep(0.7, 0.85, h) - smoothstep(0.85, 0.95, h);
    
    // Layer 4: Moss (85-95%)
    float mossAmt = computeMossCoverage(h, uv, vMossMask);
    color = mix(color, mossColor, mossAmt * 0.7);
    
    // Layer 5: Soil (95-100%)
    layerMix = smoothstep(0.95, 1.0, h);
    color = mix(color, soilColor, layerMix);
    
    // Macro variation - large-scale tint that breaks tiling across hundreds of meters
    float macroNoise = fbm(vWorldPos.xz * 0.012 + vec2(91.0, 47.0));
    vec3 macroWarm = vec3(1.05, 0.97, 0.9);
    vec3 macroCool = vec3(0.92, 0.97, 1.04);
    color *= mix(macroWarm, macroCool, macroNoise);
    color *= 0.9 + macroNoise * 0.2;

    // Shadow pockets - deep crevices the river carved over millennia
    float pocketNoise = fbm(vWorldPos.xz * 0.22 + vec2(vWorldPos.y * 0.05 + 7.0, 3.0));
    float shadowPocket = smoothstep(0.6, 0.85, pocketNoise) * (1.0 - smoothstep(0.85, 1.0, pocketNoise));
    color *= 1.0 - shadowPocket * 0.6;

    // Mineral veins - bright quartz/iron seams that catch the eye at speed
    float veinNoise = fbm(vWorldPos.xz * 0.55 + vec2(vWorldPos.y * 0.35 + 31.0, -17.0));
    float vein = 1.0 - abs(veinNoise * 2.0 - 1.0);
    vein = smoothstep(0.965, 0.99, vein) * smoothstep(0.3, 0.55, macroNoise);
    vec3 veinColor = mix(vec3(0.92, 0.8, 0.5), vec3(0.85, 0.92, 0.95), step(0.5, macroNoise));
    color = mix(color, veinColor, vein * 0.85);

    // Moss "explosion" - vivid surprise growth patches independent of height bands
    float explosionNoise = fbm(vWorldPos.xz * 0.07 + vec2(13.7, -8.2));
    float mossExplosion = smoothstep(0.74, 0.9, explosionNoise) * smoothstep(0.05, 0.4, h);
    color = mix(color, mossColor * 1.6, mossExplosion * 0.5);

    // Near-water caustic shimmer - walls reflect the river's dance
    float causticPattern = sin(vWorldPos.x * 0.6 + time * 1.3) * sin(vWorldPos.z * 0.6 - time * 1.0);
    float causticBand = (1.0 - smoothstep(0.0, 0.18, h)) * smoothstep(0.0, 0.05, h);
    color += causticPattern * causticBand * 0.05 * weatheringIntensity;

    // Apply weathering streaks
    float streaks = weatheringStreaks(uv, h);
    color = mix(color, color * 0.7, streaks); // Darken where water runs

    // Dark seep channels and mineral staining below ledges/cracks
    float seeps = seepStreaks(vWorldPos, uv, h);
    vec3 mineralTint = mix(vec3(0.28, 0.22, 0.16), vec3(0.48, 0.34, 0.22), smoothstep(0.1, 0.75, h));
    color = mix(color, color * 0.58, seeps * 0.55);
    color = mix(color, mineralTint, seeps * 0.16);
    
    // Apply crack patterns (darker in cracks)
    float cracks = crackPattern(uv);
    color = mix(color, color * 0.6, cracks);

    // Authored flood scar band from geometry (historical high-water line)
    float floodStripe = clamp(vHighWaterMask * highWaterIntensity, 0.0, 1.0);
    float luma = dot(color, vec3(0.299, 0.587, 0.114));
    vec3 floodDesat = mix(color, vec3(luma), floodStripe * 0.55);
    color = mix(color, floodDesat * 0.82, floodStripe);
    
    // Surface detail noise
    float detailNoise = fbm(uv * 8.0) * 0.1 - 0.05;
    color += detailNoise;
    
    // Height-based roughness variation
    float heightRoughness = mix(0.85, 0.45, h); // Smoother at top
    heightRoughness = mix(heightRoughness, 0.3, mossAmt); // Moss is rough
    
    // Metalness variation (minerals in cracks, wet patches)
    float heightMetalness = mix(0.05, 0.15, streaks + cracks * 0.5);
    
    // Rim lighting for visual appeal
    float rim = 1.0 - dot(vNormal, normalize(vViewDir));
    rim = smoothstep(0.4, 0.8, rim);
    vec3 rimColor = vec3(0.3, 0.25, 0.2) * rim * 0.3;
    color += rimColor;

    // Heat glow - dramatic warm rim light on iron-stained, sun-baked walls
    vec3 heatGlow = vec3(1.0, 0.45, 0.15) * rim * weatheringIntensity * 0.4;
    color += heatGlow;
    
    // Blend authored geological vertex color bands with procedural strata
    color *= vColor;

    // Output
    gl_FragColor = vec4(color, 1.0);
    
    // Store material properties in additional buffers (if using MRT)
    // gl_FragData[1] = vec4(heightRoughness, heightMetalness, 0.0, 1.0);
  }
`;
