/**
 * SAVARRA — Safari Lodge Investment
 * WebGL Slat Renderer & Scroll-Driven Interactive Experience
 */

// Global config & eases
const BP = 992;
const isDesktop = () => window.innerWidth >= BP;

// Register GSAP plugins
gsap.registerPlugin(ScrollTrigger, CustomEase, SplitText);
gsap.config({ nullTargetWarn: false });

// Custom eases
CustomEase.create("InOut", "0.76, 0, 0.24, 1");
CustomEase.create("Out", "0.25, 1, 0.5, 1");
CustomEase.create("In", "0.5, 0, 0.75, 0");

const durS = 0.4;
const durL = 1.2;
const stagger = 0.1;
const delayReveal = 0.2;

const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Asset definitions
const CF = "https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/";
const wrapImg = (url, w = 2048) =>
  `https://images.higgs.ai/?default=1&output=webp&url=${encodeURIComponent(url)}&w=${w}&q=90`;

const ASSETS = {
  dolly: `${CF}hf_20261127_075326_45e42d39-00f4-4c74-9c90-5ba233fb43f4.mp4`,
  herd: `${CF}hf_20261127_075332_3402758d-81b7-4c2f-a15e-4af2c1d39f3b.mp4`,
  grow: `${CF}hf_20261127_075342_e4d5673d-dce5-4f3a-bbf6-b954479997e2.mp4`,
  egrets: `${CF}hf_20261127_075346_035c9c3b-fa18-4c20-8e09-5b3ab8ae5c0b.mp4`,
  plate: wrapImg(`${CF}hf_20261127_075131_03af1295-d235-4be2-98ac-3762e8b10de0.png`, 2048),
  acacia: wrapImg(`${CF}hf_20261127_075134_28bc20a4-7a98-45c6-8c50-9ab46dfa7187.png`, 2048),
  hills: wrapImg(`${CF}hf_20261127_090756_1f4f07e2-2ea7-49d7-b623-a0587dd288f5.png`, 2048),
  ridge: wrapImg(`${CF}hf_20261127_090759_edf571ce-eb55-4986-96dd-4ece3a90470a.png`, 2048),
  huts: wrapImg(`${CF}hf_20261127_090801_6b5e67c6-077f-4ba6-9179-86abaebda375.png`, 2048),
  cloud: wrapImg(`${CF}hf_20261127_090805_2a28cc34-c9b1-448e-aba8-6abc89cc2de6.png`, 2048),
  cards: wrapImg(`${CF}hf_20261127_075144_175f1302-11c1-4f72-b7ef-35320b7d50e1.png`, 2048),
};

// Seeded PRNG (LCG, seed 7, multiplier 16807, mod 2147483647)
function createRNG(seed = 7) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return function () {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

// Color parser utility (hex to [r,g,b,a] 0..1)
function parseColor(c) {
  if (Array.isArray(c)) return c;
  c = c.trim();
  if (c.startsWith("#")) {
    let hex = c.slice(1);
    if (hex.length === 3) hex = hex.split("").map((x) => x + x).join("");
    const num = parseInt(hex, 16);
    return [(num >> 16 & 255) / 255, (num >> 8 & 255) / 255, (num & 255) / 255, 1];
  }
  return [0, 0, 0, 1];
}

/* ==========================================================================
   Shared Video Pool (Avoids Chrome 6-connection stall)
   ========================================================================== */
const videoPool = new Map();

function getSharedVideo(url, loop = true) {
  if (videoPool.has(url)) {
    const entry = videoPool.get(url);
    entry.refCount++;
    return entry;
  }
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.loop = loop;
  video.src = url;

  const entry = {
    video,
    refCount: 1,
    activeCanvases: new Set(),
    ready: false,
    lastTime: -1,
  };

  video.addEventListener("loadedmetadata", () => {
    entry.ready = true;
  });

  videoPool.set(url, entry);
  return entry;
}

function releaseSharedVideo(url, canvasId) {
  if (!videoPool.has(url)) return;
  const entry = videoPool.get(url);
  entry.activeCanvases.delete(canvasId);
  if (entry.activeCanvases.size === 0) {
    entry.video.pause();
  }
}

function markSharedVideoActive(url, canvasId, active) {
  if (!videoPool.has(url)) return;
  const entry = videoPool.get(url);
  if (active) {
    entry.activeCanvases.add(canvasId);
    if (entry.video.paused && !prefersReduced) {
      entry.video.play().catch(() => { });
    }
  } else {
    entry.activeCanvases.delete(canvasId);
    if (entry.activeCanvases.size === 0) {
      entry.video.pause();
    }
  }
}

/* ==========================================================================
   WebGL Slat Renderer
   ========================================================================== */
const VS_SOURCE = `
  attribute vec2 a_pos;
  varying vec2 v_uv;
  void main() {
    v_uv = (a_pos + 1.0) * 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const FS_SOURCE = `
  precision highp float;
  varying vec2 v_uv;

  uniform vec2 u_resolution; // Canvas physical px [w, h]
  uniform sampler2D u_tex;
  uniform vec2 u_texSize;

  // Layer bounds in GL coordinates [x, y, w, h] (y from bottom)
  uniform vec4 u_rect;
  uniform vec2 u_grid; // [xSquares, ySquares]
  uniform vec2 u_flip; // [flipX, flipY] (1.0 or -1.0)
  uniform float u_cut;
  uniform float u_gamma;
  uniform float u_blackPoint;
  uniform float u_whitePoint;
  uniform float u_threshold;
  uniform float u_minSquareWidth;
  uniform float u_maxSquareWidth;
  uniform float u_fade;
  uniform vec4 u_bg;
  uniform vec4 u_fill;
  uniform float u_bgOpacity;
  uniform float u_fillOpacity;

  void main() {
    vec2 fragCoord = gl_FragCoord.xy; // physical px from bottom-left

    // 1. Discard outside layer rect
    if (fragCoord.x < u_rect.x || fragCoord.x > u_rect.x + u_rect.z ||
        fragCoord.y < u_rect.y || fragCoord.y > u_rect.y + u_rect.w) {
      discard;
    }

    // 2. Local 0..1 coords in layer rect (y goes from top to bottom)
    vec2 localPos = vec2(
      (fragCoord.x - u_rect.x) / u_rect.z,
      1.0 - (fragCoord.y - u_rect.y) / u_rect.w
    );

    // Grid cell index & cell center
    vec2 ci = floor(localPos * u_grid);
    vec2 cc0 = (ci + 0.5) / u_grid;

    // Apply flip
    vec2 sampleUV = cc0;
    if (u_flip.x < 0.0) sampleUV.x = 1.0 - sampleUV.x;
    if (u_flip.y < 0.0) sampleUV.y = 1.0 - sampleUV.y;

    // 3. Sample center and 8 neighbours for edge erosion
    vec4 c = texture2D(u_tex, sampleUV);
    if (c.a < 0.01 || (c.r < u_cut && c.g < u_cut && c.b < u_cut)) {
      discard;
    }

    vec2 texel = 1.0 / u_texSize;
    // Neighbour checks
    for (int dy = -1; dy <= 1; dy++) {
      for (int dx = -1; dx <= 1; dx++) {
        if (dx == 0 && dy == 0) continue;
        vec4 nc = texture2D(u_tex, sampleUV + vec2(float(dx), float(dy)) * texel);
        if (nc.a < 0.01 || (nc.r < u_cut && nc.g < u_cut && nc.b < u_cut)) {
          discard;
        }
      }
    }

    // 4. Levels calculation
    vec3 rgb = c.rgb;
    if (u_gamma != 1.0) {
      rgb = pow(clamp(rgb, 0.0, 1.0), vec3(u_gamma));
    }

    // Level stretch
    float denom = u_whitePoint - u_blackPoint;
    if (abs(denom) < 0.001) denom = 0.001;
    rgb = clamp((rgb * 255.0 - u_blackPoint) / denom, 0.0, 1.0);

    float br = ((rgb.r + rgb.g + rgb.b) / 3.0) * c.a;

    // 5. Optional bottom fade
    if (u_fade > 0.0) {
      float fadeFactor = 1.0 - smoothstep(0.0, u_fade, localPos.y);
      br = mix(br, 1.0, fadeFactor);
    }

    // 6. Threshold test
    if (br > u_threshold / 255.0) {
      if (u_bgOpacity <= 0.0) discard;
      gl_FragColor = vec4(u_bg.rgb, u_bg.a * u_bgOpacity);
      return;
    }

    // 7. Slat bar width calculation
    float lw = (1.0 - br) * (u_maxSquareWidth - u_minSquareWidth) + u_minSquareWidth;
    float cellLocalX = fract(localPos.x * u_grid.x);

    if (abs(cellLocalX - 0.5) < lw * 0.5) {
      gl_FragColor = vec4(u_fill.rgb, u_fill.a * u_fillOpacity);
    } else {
      if (u_bgOpacity <= 0.0) discard;
      gl_FragColor = vec4(u_bg.rgb, u_bg.a * u_bgOpacity);
    }
  }
`;

function createShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error(gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(p));
    return null;
  }
  return p;
}

let canvasCounter = 0;

function slatCanvas(canvas, layersConfig, options = {}) {
  const cid = `slat_canvas_${++canvasCounter}`;
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: false,
    premultipliedAlpha: false,
  });

  if (!gl) {
    console.warn("WebGL not supported for slat canvas");
    return null;
  }

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  const vs = createShader(gl, gl.VERTEX_SHADER, VS_SOURCE);
  const fs = createShader(gl, gl.FRAGMENT_SHADER, FS_SOURCE);
  const program = createProgram(gl, vs, fs);
  gl.useProgram(program);

  // Quad buffer
  const posBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1,
    1, -1,
    -1, 1,
    -1, 1,
    1, -1,
    1, 1
  ]), gl.STATIC_DRAW);

  const a_pos = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(a_pos);
  gl.vertexAttribPointer(a_pos, 2, gl.FLOAT, false, 0, 0);

  // Uniform locations
  const uLoc = {
    resolution: gl.getUniformLocation(program, "u_resolution"),
    tex: gl.getUniformLocation(program, "u_tex"),
    texSize: gl.getUniformLocation(program, "u_texSize"),
    rect: gl.getUniformLocation(program, "u_rect"),
    grid: gl.getUniformLocation(program, "u_grid"),
    flip: gl.getUniformLocation(program, "u_flip"),
    cut: gl.getUniformLocation(program, "u_cut"),
    gamma: gl.getUniformLocation(program, "u_gamma"),
    blackPoint: gl.getUniformLocation(program, "u_blackPoint"),
    whitePoint: gl.getUniformLocation(program, "u_whitePoint"),
    threshold: gl.getUniformLocation(program, "u_threshold"),
    minSquareWidth: gl.getUniformLocation(program, "u_minSquareWidth"),
    maxSquareWidth: gl.getUniformLocation(program, "u_maxSquareWidth"),
    fade: gl.getUniformLocation(program, "u_fade"),
    bg: gl.getUniformLocation(program, "u_bg"),
    fill: gl.getUniformLocation(program, "u_fill"),
    bgOpacity: gl.getUniformLocation(program, "u_bgOpacity"),
    fillOpacity: gl.getUniformLocation(program, "u_fillOpacity"),
  };

  const defaultFill = parseColor(options.fill || "#f0e2d4");
  const defaultBg = parseColor(options.bg || "#120c07");

  // Prepare layers
  const layers = layersConfig.map((cfg) => {
    const l = {
      type: cfg.type || "image",
      src: cfg.src,
      el: cfg.el,
      flipX: !!cfg.flipX,
      flipY: !!cfg.flipY,
      loop: cfg.loop !== false,
      cut: cfg.cut !== undefined ? cfg.cut : (cfg.type === "video" ? 0.01 : 0.035),
      fade: cfg.fade || 0,
      config: Object.assign({
        gamma: 1.0,
        blackPoint: 0,
        whitePoint: 255,
        threshold: 255,
        xSquares: 100,
        ySquares: 100,
        minSquareWidth: -0.02,
        maxSquareWidth: 1.02,
        x: 0,
        y: 0,
        width: "100%",
        height: "100%",
        bgOpacity: options.bgOpacity !== undefined ? options.bgOpacity : 1,
        fillOpacity: options.fillOpacity !== undefined ? options.fillOpacity : 1,
      }, cfg.config || {}),
      tex: gl.createTexture(),
      avgCanvas: document.createElement("canvas"),
      ready: false,
      videoEntry: null,
      sourceWidth: 1,
      sourceHeight: 1,
    };

    // Initialize GL texture
    gl.bindTexture(gl.TEXTURE_2D, l.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // Setup source
    if (l.type === "video") {
      l.videoEntry = getSharedVideo(l.src, l.loop);
      l.el = l.videoEntry.video;
    } else if (l.type === "image") {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        l.sourceWidth = img.naturalWidth;
        l.sourceHeight = img.naturalHeight;
        l.ready = true;
        l.el = img;
        updateLayerTexture(l);
      };
      img.src = l.src;
    } else if (l.type === "canvas") {
      l.ready = true;
      l.sourceWidth = l.el.width;
      l.sourceHeight = l.el.height;
      updateLayerTexture(l);
    }

    return l;
  });

  // Grid averaging into small canvas
  function updateLayerTexture(l) {
    if (!l.el) return;
    const xSq = l.config.xSquares || 100;
    const ySq = l.config.ySquares || 100;
    const targetW = Math.max(8, xSq * 3);
    const targetH = Math.max(8, ySq * 3);

    if (l.avgCanvas.width !== targetW || l.avgCanvas.height !== targetH) {
      l.avgCanvas.width = targetW;
      l.avgCanvas.height = targetH;
    }

    const ctx = l.avgCanvas.getContext("2d", { alpha: true });
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    try {
      ctx.drawImage(l.el, 0, 0, targetW, targetH);
      gl.bindTexture(gl.TEXTURE_2D, l.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, l.avgCanvas);
    } catch (e) {
      // Ignore cross-origin error during initial load frames
    }
  }

  // Parse rect values (% or px or vw)
  function parseVal(v, basePx, canvasCssWidth) {
    if (typeof v === "number") return v;
    if (typeof v === "string") {
      v = v.trim();
      if (v.endsWith("vw")) {
        return (parseFloat(v) / 100) * canvasCssWidth;
      }
      if (v.endsWith("%")) {
        return (parseFloat(v) / 100) * basePx;
      }
      return parseFloat(v);
    }
    return 0;
  }

  let isVisible = false;
  let rafId = null;
  let canvasW = 0;
  let canvasH = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));

    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    canvasW = w;
    canvasH = h;
  }

  const ro = new ResizeObserver(() => resize());
  ro.observe(canvas);
  resize();

  // IntersectionObserver (rootMargin: 20% 0px 20% 0px)
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((e) => {
        isVisible = e.isIntersecting;
        layers.forEach((l) => {
          if (l.type === "video" && l.src) {
            markSharedVideoActive(l.src, cid, isVisible);
          }
        });
        if (isVisible) {
          if (!rafId) rafId = requestAnimationFrame(render);
        }
      });
    },
    { rootMargin: "20% 0px 20% 0px" }
  );
  io.observe(canvas);

  function render() {
    if (!isVisible) {
      rafId = null;
      return;
    }

    gl.viewport(0, 0, canvasW, canvasH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(program);
    gl.uniform2f(uLoc.resolution, canvasW, canvasH);

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const cssW = canvas.getBoundingClientRect().width || (canvasW / dpr);
    const cssH = canvas.getBoundingClientRect().height || (canvasH / dpr);

    layers.forEach((l) => {
      if (l.type === "video" && l.videoEntry) {
        const v = l.videoEntry.video;
        if (v.readyState >= 2) {
          l.ready = true;
          if (v.currentTime !== l.videoEntry.lastTime) {
            l.videoEntry.lastTime = v.currentTime;
            updateLayerTexture(l);
          }
        }
      } else if (l.type === "canvas") {
        updateLayerTexture(l);
      }

      if (!l.ready) return;

      const cfg = l.config;
      // Calculate layer rect in CSS px then scale to DPR
      const rx = parseVal(cfg.x, cssW, cssW) * dpr;
      const ry = parseVal(cfg.y, cssH, cssW) * dpr;
      const rw = parseVal(cfg.width, cssW, cssW) * dpr;
      const rh = parseVal(cfg.height, cssH, cssW) * dpr;

      // GL bottom-left y
      const glY = canvasH - ry - rh;

      gl.uniform4f(uLoc.rect, rx, glY, rw, rh);
      gl.uniform2f(uLoc.grid, cfg.xSquares, cfg.ySquares);
      gl.uniform2f(uLoc.flip, l.flipX ? -1 : 1, l.flipY ? -1 : 1);
      gl.uniform1f(uLoc.cut, l.cut);
      gl.uniform1f(uLoc.gamma, cfg.gamma !== undefined ? cfg.gamma : 1.0);
      gl.uniform1f(uLoc.blackPoint, cfg.blackPoint);
      gl.uniform1f(uLoc.whitePoint, cfg.whitePoint);
      gl.uniform1f(uLoc.threshold, cfg.threshold !== undefined ? cfg.threshold : 255.0);
      gl.uniform1f(uLoc.minSquareWidth, cfg.minSquareWidth !== undefined ? cfg.minSquareWidth : -0.02);
      gl.uniform1f(uLoc.maxSquareWidth, cfg.maxSquareWidth !== undefined ? cfg.maxSquareWidth : 1.02);
      gl.uniform1f(uLoc.fade, l.fade);

      gl.uniform4fv(uLoc.bg, defaultBg);
      gl.uniform4fv(uLoc.fill, defaultFill);
      gl.uniform1f(uLoc.bgOpacity, cfg.bgOpacity !== undefined ? cfg.bgOpacity : 1);
      gl.uniform1f(uLoc.fillOpacity, cfg.fillOpacity !== undefined ? cfg.fillOpacity : 1);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, l.tex);
      gl.uniform1i(uLoc.tex, 0);
      gl.uniform2f(uLoc.texSize, l.avgCanvas.width || 100, l.avgCanvas.height || 100);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
    });

    rafId = requestAnimationFrame(render);
  }

  return {
    layers,
    destroy() {
      if (rafId) cancelAnimationFrame(rafId);
      io.disconnect();
      ro.disconnect();
      layers.forEach((l) => {
        if (l.type === "video" && l.src) {
          releaseSharedVideo(l.src, cid);
        }
        gl.deleteTexture(l.tex);
      });
      gl.deleteBuffer(posBuf);
      gl.deleteProgram(program);
    },
  };
}

/* ==========================================================================
   Lenis & Global Scroll Setup
   ========================================================================== */
let lenis = null;

function initLenis() {
  if (prefersReduced) return;

  lenis = new Lenis({
    duration: 1.2,
    smoothWheel: true,
    touchMultiplier: 2,
    easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
    infinite: false,
    autoRaf: false,
  });

  lenis.on("scroll", ScrollTrigger.update);

  gsap.ticker.add((time) => {
    lenis.raf(time * 1000);
  });
  gsap.ticker.lagSmoothing(0);

  // In-page smooth scroll links
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener("click", (e) => {
      const targetId = link.getAttribute("href");
      if (targetId && targetId !== "#") {
        e.preventDefault();
        const targetEl = document.querySelector(targetId);
        if (targetEl) {
          lenis.scrollTo(targetEl, { duration: 1.6 });
        }
      }
    });
  });
}

/* ==========================================================================
   Hero Camera Dolly (Frame Cache & Scrub)
   ========================================================================== */
function initScrollVideo() {
  const canvas = document.querySelector(".hero-video-canvas");
  const fallbackImg = document.querySelector(".hero-poster-fallback");
  const area = document.querySelector(".hero-scroll-area");
  if (!canvas || !area) return;

  const ctx = canvas.getContext("2d");
  const frames = new Array(120);
  let framesLoaded = 0;
  let isDollyReady = false;

  // Cover paint helper (crops top 40/2048, height 1152/2048)
  function paintSource(src) {
    if (!src) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth * dpr;
    const h = canvas.clientHeight * dpr;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    const sw = src.width || src.videoWidth || src.naturalWidth;
    const sh = src.height || src.videoHeight || src.naturalHeight;

    const sx = 0;
    const sy = (40 / 2048) * sh;
    const sCropW = sw;
    const sCropH = (1152 / 2048) * sh;

    const scale = Math.max(cw / sCropW, ch / sCropH);
    const dw = sCropW * scale;
    const dh = sCropH * scale;
    const dx = (cw - dw) * 0.5;
    const dy = (ch - dh) * 0.5;

    ctx.drawImage(src, sx, sy, sCropW, sCropH, dx, dy, dw, dh);
  }

  // 1. Paint poster plate immediately
  const poster = new Image();
  poster.crossOrigin = "anonymous";
  poster.src = ASSETS.plate;
  poster.onload = () => {
    if (!isDollyReady) paintSource(poster);
  };

  if (!isDesktop() || prefersReduced) {
    if (fallbackImg) fallbackImg.src = ASSETS.plate;
    return;
  }

  // 2. Cache 120 frames using requestVideoFrameCallback or timeupdate fallback
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = ASSETS.dolly;

  const grabCanvas = document.createElement("canvas");
  const grabCtx = grabCanvas.getContext("2d");

  function grabFrame(now, metadata) {
    const mediaTime = metadata ? metadata.mediaTime : video.currentTime;
    const fIndex = Math.min(119, Math.max(0, Math.round(mediaTime * 24)));

    if (!frames[fIndex]) {
      if (!grabCanvas.width && video.videoWidth) {
        grabCanvas.width = video.videoWidth;
        grabCanvas.height = video.videoHeight;
      }
      grabCtx.drawImage(video, 0, 0);
      grabCanvas.toBlob(
        (blob) => {
          if (blob && !frames[fIndex]) {
            createImageBitmap(blob).then((bmp) => {
              frames[fIndex] = bmp;
              framesLoaded++;
              if (framesLoaded > 20 && !isDollyReady) {
                isDollyReady = true;
              }
            });
          }
        },
        "image/jpeg",
        0.9
      );
    }

    if (!video.ended && video.currentTime < video.duration) {
      if ("requestVideoFrameCallback" in video) {
        video.requestVideoFrameCallback(grabFrame);
      }
    }
  }

  video.addEventListener("loadeddata", () => {
    grabCanvas.width = video.videoWidth;
    grabCanvas.height = video.videoHeight;
    video.play().catch(() => { });
    if ("requestVideoFrameCallback" in video) {
      video.requestVideoFrameCallback(grabFrame);
    } else {
      video.ontimeupdate = () => grabFrame(0, null);
    }
  });

  // 3. Scrub via GSAP ScrollTrigger
  const scrubObj = { f: 0 };
  gsap.to(scrubObj, {
    f: 119,
    snap: "f",
    ease: "none",
    scrollTrigger: {
      trigger: area,
      start: "top top",
      end: "75% bottom",
      scrub: 0.25,
      onUpdate: () => {
        const idx = Math.floor(scrubObj.f);
        let bmp = frames[idx];
        if (!bmp) {
          // Find closest available frame
          for (let offset = 1; offset < 30; offset++) {
            if (frames[idx - offset]) { bmp = frames[idx - offset]; break; }
            if (frames[idx + offset]) { bmp = frames[idx + offset]; break; }
          }
        }
        if (bmp) {
          paintSource(bmp);
        }
      },
    },
  });

  window.addEventListener("resize", () => {
    const idx = Math.floor(scrubObj.f);
    if (frames[idx]) paintSource(frames[idx]);
    else if (poster.complete) paintSource(poster);
  });
}

/* ==========================================================================
   Giant Slat Wordmark Generation
   ========================================================================== */
function initWordmark() {
  const canvas = document.querySelector(".wordmark-canvas");
  if (!canvas) return;

  const cols = isDesktop() ? 240 : 150;
  const offCanvas = document.createElement("canvas");
  offCanvas.width = 2400;
  offCanvas.height = 440;
  const ctx = offCanvas.getContext("2d", { willReadFrequently: true });

  // Black fill
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, 2400, 440);

  // Draw SAVARRA in Syncopate 700 300px on baseline 352
  ctx.save();
  ctx.scale(0.98, 1.08);
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 300px Syncopate, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("SAVARRA", (2400 / 0.98) * 0.5, 352 / 1.08);
  ctx.restore();

  // Column brightness & drips
  const imgData = ctx.getImageData(0, 0, 2400, 440);
  const data = imgData.data;
  const rng = createRNG(7);
  const colWidth = 2400 / cols;

  for (let c = 0; c < cols; c++) {
    const colXStart = Math.floor(c * colWidth);
    const colXEnd = Math.floor((c + 1) * colWidth);
    const brightness = 0.7 + rng() * 0.2; // 0.7..0.9

    let topY = -1;
    let botY = -1;

    for (let x = colXStart; x < colXEnd; x++) {
      for (let y = 0; y < 440; y++) {
        const idx = (y * 2400 + x) * 4;
        if (data[idx] > 50) {
          if (topY === -1 || y < topY) topY = y;
          if (botY === -1 || y > botY) botY = y;
          data[idx] = Math.round(data[idx] * brightness);
          data[idx + 1] = Math.round(data[idx + 1] * brightness);
          data[idx + 2] = Math.round(data[idx + 2] * brightness);
        }
      }
    }

    // Drips (centred stripe 34% wide)
    if (topY !== -1 && botY !== -1) {
      const dripW = Math.max(1, Math.floor(colWidth * 0.34));
      const dripXStart = Math.floor(colXStart + (colWidth - dripW) * 0.5);
      const dripXEnd = dripXStart + dripW;

      const rTop = rng();
      const rBot = rng();
      const upDrip = Math.floor(60 * rTop * rTop);
      const downDrip = Math.floor(90 * rBot * rBot);

      const dTop = Math.max(0, topY - upDrip);
      for (let x = dripXStart; x < dripXEnd; x++) {
        for (let y = dTop; y < topY; y++) {
          const idx = (y * 2400 + x) * 4;
          data[idx] = Math.round(255 * brightness * 0.7);
          data[idx + 1] = Math.round(255 * brightness * 0.7);
          data[idx + 2] = Math.round(255 * brightness * 0.7);
          data[idx + 3] = 255;
        }
      }

      const dBot = Math.min(439, botY + downDrip);
      for (let x = dripXStart; x < dripXEnd; x++) {
        for (let y = botY; y <= dBot; y++) {
          const idx = (y * 2400 + x) * 4;
          data[idx] = Math.round(255 * brightness * 0.7);
          data[idx + 1] = Math.round(255 * brightness * 0.7);
          data[idx + 2] = Math.round(255 * brightness * 0.7);
          data[idx + 3] = 255;
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);

  // Initialize slat renderer for wordmark
  const slatInstance = slatCanvas(
    canvas,
    [
      {
        type: "canvas",
        el: offCanvas,
        config: {
          xSquares: cols,
          ySquares: 60,
          blackPoint: 255,
          whitePoint: 255.5,
          bgOpacity: 0,
        },
      },
    ],
    {
      fill: "#f0e2d4",
      bg: "#120c07",
      bgOpacity: 0,
    }
  );

  // Load-in animation: tween whitePoint 255.5 -> 0 over 1.6s, delay .35s, ease Out
  if (slatInstance && !prefersReduced) {
    const layer = slatInstance.layers[0];
    gsap.to(layer.config, {
      whitePoint: 0,
      duration: 1.6,
      delay: 0.35,
      ease: "Out",
    });
  } else if (slatInstance && prefersReduced) {
    slatInstance.layers[0].config.whitePoint = 0;
  }
}

/* ==========================================================================
   Hero Motion & Scroll Orchestration
   ========================================================================== */
function initHeroMotion() {
  const heroTag = document.querySelector(".hero-tag");
  const nav = document.querySelector(".hero-nav");
  const infoRow = document.querySelector(".hero-info-row");
  const badge = document.querySelector(".hero-badge");
  const wordmarkBox = document.querySelector(".wordmark-w");
  const heroWrapper = document.querySelector(".hero-w");
  const heroOverlay = document.querySelector(".hero-s");
  const heroScrollArea = document.querySelector(".hero-scroll-area");

  // 1. Initial Load In
  if (heroTag) {
    // Split into words
    const words = heroTag.textContent.trim().split(/\s+/);
    heroTag.innerHTML = words
      .map((w) => `<span class="word-wrap">${w}</span>`)
      .join(" ");

    const wraps = heroTag.querySelectorAll(".word-wrap");
    const yVals = [-150, 75, -75, 150];

    wraps.forEach((el, i) => {
      if (!prefersReduced) {
        gsap.fromTo(
          el,
          {
            scale: 0,
            opacity: 0,
            yPercent: yVals[i % yVals.length],
          },
          {
            scale: 1,
            opacity: 1,
            yPercent: 0,
            duration: 1.2,
            delay: 0.25,
            ease: "Out",
            stagger: {
              each: 0.025,
              from: "random",
            },
          }
        );
      }
    });
  }

  if (nav && !prefersReduced) {
    gsap.from(nav.children, {
      yPercent: 60,
      opacity: 0,
      duration: 1.2,
      delay: 0.3,
      stagger: 0.1,
      ease: "Out",
    });
  }

  if (infoRow && !prefersReduced) {
    gsap.from(infoRow.children, {
      yPercent: 60,
      opacity: 0,
      duration: 1.2,
      delay: 0.3,
      stagger: 0.1,
      ease: "Out",
    });
  }

  if (badge && !prefersReduced) {
    gsap.from(badge, {
      scale: 0,
      rotate: -25,
      opacity: 0,
      duration: 1.2,
      delay: 0.5,
      ease: "Out",
    });
  }

  // 2. Scroll motion
  if (!prefersReduced && heroScrollArea) {
    if (isDesktop()) {
      // Label + wordmark scroll
      gsap.to([heroTag, wordmarkBox], {
        yPercent: -100,
        scale: 0.5,
        opacity: 0,
        ease: "none",
        scrollTrigger: {
          trigger: heroScrollArea,
          start: "top top",
          end: "50% bottom",
          scrub: 0.25,
        },
      });

      // Hero shrink: from 70% bottom to bottom bottom (scrub 1)
      const shrinkTl = gsap.timeline({
        scrollTrigger: {
          trigger: heroScrollArea,
          start: "70% bottom",
          end: "bottom bottom",
          scrub: 1,
        },
      });

      shrinkTl
        .to(heroWrapper, {
          scale: 0.3,
          ease: "Out",
          duration: 1,
        }, 0)
        .to(heroOverlay, {
          opacity: 0,
          duration: 0.33,
          ease: "none",
        }, 0);
    } else {
      // Mobile scroll motion
      gsap.to([heroTag, wordmarkBox], {
        yPercent: -60,
        opacity: 0,
        ease: "none",
        scrollTrigger: {
          trigger: heroScrollArea,
          start: "top top",
          end: "40% bottom",
          scrub: 0.25,
        },
      });

      gsap.to(heroWrapper, {
        scale: 0.55,
        ease: "none",
        scrollTrigger: {
          trigger: heroScrollArea,
          start: "50% bottom",
          end: "bottom bottom",
          scrub: 1,
        },
      });
    }
  }
}

/* ==========================================================================
   Section 1 Intro Slat Scenes (Background & Over)
   ========================================================================== */
function initScenes() {
  const overCanvas = document.querySelector(".intro-over-canvas");
  const bgCanvas = document.querySelector(".intro-bg-canvas");
  const heroScrollArea = document.querySelector(".hero-scroll-area");

  // .intro-over slat scene (sand bg, dark bars)
  if (overCanvas) {
    const isDesk = isDesktop();
    const overLayers = [
      {
        type: "image",
        src: ASSETS.hills,
        cut: 0.003,
        config: { x: "0%", y: "40%", width: "100%", height: "60%", blackPoint: 25, whitePoint: 200 },
      },
      {
        type: "image",
        src: ASSETS.huts,
        config: { x: "56%", y: "66%", width: "14%", height: "12%", blackPoint: 25, whitePoint: 200 },
      },
      ...(isDesk
        ? [
          {
            type: "image",
            src: ASSETS.acacia,
            config: {
              x: "70%",
              y: "42%",
              width: "43.5%",
              height: "52%",
              blackPoint: 55,
              whitePoint: 175,
              xSquares: 150,
              ySquares: 100,
            },
          },
        ]
        : []),
      {
        type: "video",
        src: ASSETS.herd,
        config: {
          x: "0%",
          y: "72%",
          width: "72%",
          height: "32%",
          blackPoint: 15,
          whitePoint: 255,
          xSquares: 200,
          ySquares: 150,
        },
      },
      ...(isDesk
        ? [
          {
            type: "image",
            src: ASSETS.cloud,
            config: {
              x: "5%",
              y: "25%",
              width: "65%",
              height: "45vw",
              gamma: 0.55,
              blackPoint: 25,
              whitePoint: 255,
            },
          },
        ]
        : []),
      {
        type: "video",
        src: ASSETS.egrets,
        config: {
          x: isDesk ? "-33.33%" : "-66.66%",
          y: "30%",
          width: isDesk ? "33.33%" : "66.66%",
          height: isDesk ? "33.33vw" : "66.66vw",
          blackPoint: 255,
          whitePoint: 0, // Inverted
        },
      },
    ];

    const overSlat = slatCanvas(overCanvas, overLayers, {
      bg: "#c09272",
      fill: "#120c07",
      bgOpacity: 1,
    });

    if (overSlat && !prefersReduced && heroScrollArea) {
      // Hills & huts scrub
      const hillsLayer = overSlat.layers[0];
      const hutsLayer = overSlat.layers[1];
      const cloudLayer = isDesk ? overSlat.layers[4] : null;
      const egretsLayer = isDesk ? overSlat.layers[5] : overSlat.layers[3];

      gsap.to(
        {},
        {
          scrollTrigger: {
            trigger: heroScrollArea,
            start: "50% bottom",
            end: "bottom top",
            scrub: true,
            onUpdate: (self) => {
              const p = self.progress;
              hillsLayer.config.blackPoint = 25 + (45 - 25) * p;
              hillsLayer.config.whitePoint = 200 + (175 - 200) * p;
              hutsLayer.config.blackPoint = 25 + (75 - 25) * p;
              hutsLayer.config.whitePoint = 200 + (150 - 200) * p;
            },
          },
        }
      );

      // Cloud x -> -30%
      if (cloudLayer) {
        gsap.to(
          {},
          {
            scrollTrigger: {
              trigger: heroScrollArea,
              start: "top bottom",
              end: "bottom 50%",
              scrub: true,
              onUpdate: (self) => {
                cloudLayer.config.x = `${5 + (-30 - 5) * self.progress}%`;
              },
            },
          }
        );
      }

      // Egrets flight loop: x -> 100% over 5s, linear, repeat, delay 5s
      const egretTween = gsap.to(
        {},
        {
          duration: 5,
          ease: "none",
          repeat: -1,
          repeatDelay: 5,
          delay: 5,
          onUpdate: function () {
            const p = this.progress();
            const startX = isDesk ? -33.33 : -66.66;
            egretsLayer.config.x = `${startX + (100 - startX) * p}%`;
          },
        }
      );

      ScrollTrigger.create({
        trigger: heroScrollArea,
        start: "top bottom",
        end: "bottom top",
        onEnter: () => egretTween.play(),
        onLeave: () => egretTween.pause(),
        onEnterBack: () => egretTween.play(),
        onLeaveBack: () => egretTween.pause(),
      });
    }
  }

  // .intro-bg slat scene (desktop only)
  if (bgCanvas && isDesktop()) {
    const bgLayers = [
      {
        type: "image",
        src: ASSETS.ridge,
        config: { x: "0%", y: "45%", width: "100%", height: "60%", blackPoint: 0, whitePoint: 255 },
      },
      {
        type: "image",
        src: ASSETS.cloud,
        flipX: true,
        config: {
          x: "30%",
          y: "0%",
          width: "65%",
          height: "45vw",
          gamma: 0.55,
          blackPoint: 0,
          whitePoint: 255,
        },
      },
      {
        type: "video",
        src: ASSETS.egrets,
        config: {
          x: "-33.33%",
          y: "0%",
          width: "33.33%",
          height: "33.33vw",
          blackPoint: 255,
          whitePoint: 0, // Inverted
        },
      },
    ];

    const bgSlat = slatCanvas(bgCanvas, bgLayers, {
      bg: "#c09272",
      fill: "#120c07",
      bgOpacity: 1,
    });

    if (bgSlat && !prefersReduced && heroScrollArea) {
      const bgCloud = bgSlat.layers[1];
      const bgEgrets = bgSlat.layers[2];

      // Cloud x -> 60%
      gsap.to(
        {},
        {
          scrollTrigger: {
            trigger: heroScrollArea,
            start: "top bottom",
            end: "bottom 50%",
            scrub: true,
            onUpdate: (self) => {
              bgCloud.config.x = `${30 + (60 - 30) * self.progress}%`;
            },
          },
        }
      );

      // Egret loop
      const bgEgretTween = gsap.to(
        {},
        {
          duration: 5,
          ease: "none",
          repeat: -1,
          repeatDelay: 5,
          delay: 5,
          onUpdate: function () {
            const p = this.progress();
            bgEgrets.config.x = `${-33.33 + (100 - -33.33) * p}%`;
          },
        }
      );

      ScrollTrigger.create({
        trigger: heroScrollArea,
        start: "top bottom",
        end: "bottom top",
        onEnter: () => bgEgretTween.play(),
        onLeave: () => bgEgretTween.pause(),
        onEnterBack: () => bgEgretTween.play(),
        onLeaveBack: () => bgEgretTween.pause(),
      });
    }
  }
}

/* ==========================================================================
   Section 2 — Prologue & Slat Band Strip
   ========================================================================== */
function initPrologue() {
  const prologueSec = document.querySelector(".prologue-sec");
  const canvas = document.querySelector(".prologue-canvas");
  const bandCanvas = document.querySelector(".band-canvas");
  if (!prologueSec || !canvas) return;

  const isDesk = isDesktop();

  // Desktop vs Mobile rects
  const layers = [
    // Left acacia (grow, play-once)
    {
      type: "video",
      src: ASSETS.grow,
      loop: false,
      config: isDesk
        ? { x: "-8%", y: "8%", width: "36%", height: "90%", xSquares: 125, ySquares: 150, blackPoint: 200, whitePoint: 25 }
        : { x: "-22%", y: "52%", width: "70%", height: "48%", xSquares: 125, ySquares: 150, blackPoint: 200, whitePoint: 25 },
    },
    // Right acacia (grow, flipX)
    {
      type: "video",
      src: ASSETS.grow,
      loop: false,
      flipX: true,
      config: isDesk
        ? { x: "62%", y: "40%", width: "24%", height: "58%", xSquares: 125, ySquares: 150, blackPoint: 200, whitePoint: 25 }
        : { x: "52%", y: "64%", width: "52%", height: "36%", xSquares: 125, ySquares: 150, blackPoint: 200, whitePoint: 25 },
    },
    // Giraffes (herd loop)
    {
      type: "video",
      src: ASSETS.herd,
      config: isDesk
        ? { x: "8%", y: "52%", width: "50%", height: "38%", xSquares: 200, ySquares: 120, blackPoint: 200, whitePoint: 25 }
        : { x: "-4%", y: "72%", width: "92%", height: "26%", xSquares: 200, ySquares: 120, blackPoint: 200, whitePoint: 25 },
    },
    // Egrets (flying forward)
    {
      type: "video",
      src: ASSETS.egrets,
      config: isDesk
        ? { x: "-20%", y: "39%", width: "20%", height: "20vw", xSquares: 140, ySquares: 140, blackPoint: 255, whitePoint: 0 }
        : { x: "-50%", y: "40%", width: "50%", height: "50vw", xSquares: 140, ySquares: 140, blackPoint: 255, whitePoint: 0 },
    },
  ];

  const slatInstance = slatCanvas(canvas, layers, {
    bg: "#120c07",
    fill: "#f0e2d4",
    bgOpacity: 0,
  });

  // Egrets flight animation
  if (slatInstance && !prefersReduced) {
    const egretLayer = slatInstance.layers[3];
    const startX = isDesk ? -20 : -50;
    const dur = isDesk ? 7 : 5;

    const egretTween = gsap.to(
      {},
      {
        duration: dur,
        ease: "none",
        repeat: -1,
        repeatDelay: 2,
        onUpdate: function () {
          const p = this.progress();
          egretLayer.config.x = `${startX + (100 - startX) * p}%`;
        },
      }
    );

    ScrollTrigger.create({
      trigger: prologueSec,
      start: "top bottom",
      end: "bottom top",
      onEnter: () => egretTween.play(),
      onLeave: () => egretTween.pause(),
      onEnterBack: () => egretTween.play(),
      onLeaveBack: () => egretTween.pause(),
    });
  }

  // Quote text highlight character by character
  const quoteEl = document.querySelector(".prologue-quote");
  if (quoteEl && !prefersReduced) {
    const split = new SplitText(quoteEl, { type: "chars" });
    gsap.from(split.chars, {
      opacity: 0.1,
      stagger: 0.1,
      ease: "Out",
      scrollTrigger: {
        trigger: prologueSec,
        start: "top 75%",
        end: "bottom 60%",
        scrub: true,
      },
    });
  }

  // Label "··· PROLOGUE ···" word pop reveal
  const proLabel = document.querySelector(".prologue-label");
  if (proLabel && !prefersReduced) {
    gsap.from(proLabel, {
      scale: 0,
      opacity: 0,
      duration: 1.2,
      ease: "Out",
      scrollTrigger: {
        trigger: proLabel,
        start: "top bottom",
        toggleActions: "play none none none",
      },
    });
  }

  // Slat Band Strip (transition to section 3)
  if (bandCanvas) {
    const bw = 600;
    const bh = 200;
    const offCanvas = document.createElement("canvas");
    offCanvas.width = bw;
    offCanvas.height = bh;
    const bctx = offCanvas.getContext("2d");

    // Per-column vertical gradient: rgb(4,4,4) -> rgb(60,60,60) at wavy height -> white at bottom
    // lift = .5 + .3·sin(i/600·2.2π + 1.3) + rand·.12, seeded 11
    const rng = createRNG(11);
    const imgData = bctx.createImageData(bw, bh);
    const d = imgData.data;

    for (let x = 0; x < bw; x++) {
      const lift = 0.5 + 0.3 * Math.sin((x / bw) * 2.2 * Math.PI + 1.3) + rng() * 0.12;
      const wavyH = 0.6 - lift * 0.4;
      const midY = Math.floor(bh * wavyH);

      for (let y = 0; y < bh; y++) {
        const idx = (y * bw + x) * 4;
        let r, g, b;

        if (y < midY) {
          const t = y / Math.max(1, midY);
          r = g = b = Math.round(4 + (60 - 4) * t);
        } else {
          const t = (y - midY) / Math.max(1, bh - midY);
          r = g = b = Math.round(60 + (255 - 60) * t);
        }

        d[idx] = r;
        d[idx + 1] = g;
        d[idx + 2] = b;
        d[idx + 3] = 255;
      }
    }
    bctx.putImageData(imgData, 0, 0);

    slatCanvas(
      bandCanvas,
      [
        {
          type: "canvas",
          el: offCanvas,
          config: {
            xSquares: 150,
            ySquares: 40,
            blackPoint: 255,
            whitePoint: 0, // Inverted
            bgOpacity: 0,
          },
        },
      ],
      {
        bg: "#120c07",
        fill: "#edd9cf", // Cream bars on dark
        bgOpacity: 0,
      }
    );
  }
}

/* ==========================================================================
   Section 3 — Why Savarra Captivates
   ========================================================================== */
function initWhy() {
  const whySec = document.querySelector(".why-sec");
  const whyCanvas = document.querySelector(".why-slat-canvas");
  const titleBlock = document.querySelector(".why-title-block");
  const whyLabel = document.querySelector(".why-label");
  const cards = document.querySelectorAll(".card-item");
  if (!whySec || !whyCanvas) return;

  const isDesk = isDesktop();

  // Desktop rects in 1440x900 design units
  // Live % conversion
  function getDesktopRect(x, y, w, h) {
    return {
      x: `${(x / 1440) * 100}%`,
      y: `${(y / 900) * 100}%`,
      width: `${(w / 1440) * 100}%`,
      height: `${(h / 900) * 100}%`,
    };
  }

  const egretRect = isDesk
    ? getDesktopRect(130, 102, 317, 316)
    : { x: "52%", y: "0%", width: "46%", height: "18%" };

  const topTreeRect = isDesk
    ? getDesktopRect(1110, 35, 300, 452)
    : { x: "62%", y: "1%", width: "34%", height: "13%" };

  const botTreeRect = isDesk
    ? getDesktopRect(15, 560, 200, 301)
    : { x: "2%", y: "86%", width: "30%", height: "12%" };

  const layers = [
    // Egrets (flying across)
    {
      type: "video",
      src: ASSETS.egrets,
      config: Object.assign(
        {
          xSquares: 140,
          ySquares: 140,
          blackPoint: 256,
          whitePoint: 255, // Initially invisible
        },
        egretRect
      ),
    },
    // Top-right acacia (flipX)
    {
      type: "image",
      src: ASSETS.acacia,
      flipX: true,
      config: Object.assign(
        {
          gamma: 0.6,
          xSquares: 170,
          ySquares: 150,
          blackPoint: 256,
          whitePoint: 255,
        },
        topTreeRect
      ),
    },
    // Bottom-left acacia
    {
      type: "image",
      src: ASSETS.acacia,
      config: Object.assign(
        {
          gamma: 0.6,
          xSquares: 170,
          ySquares: 150,
          blackPoint: 256,
          whitePoint: 255,
        },
        botTreeRect
      ),
    },
  ];

  const slatInstance = slatCanvas(whyCanvas, layers, {
    bg: "#edd9cf",
    fill: "#29190c",
    bgOpacity: 0,
  });

  // Recompute layer positions on resize
  window.addEventListener("resize", () => {
    if (isDesktop() && slatInstance) {
      const eR = getDesktopRect(130, 102, 317, 316);
      const tR = getDesktopRect(1110, 35, 300, 452);
      const bR = getDesktopRect(15, 560, 200, 301);
      Object.assign(slatInstance.layers[0].config, eR);
      Object.assign(slatInstance.layers[1].config, tR);
      Object.assign(slatInstance.layers[2].config, bR);
    }
  });

  // Sound bars color toggle when Section 3 is visible
  const soundBtn = document.querySelector(".sound-btn");
  if (soundBtn) {
    ScrollTrigger.create({
      trigger: whySec,
      start: "top 60%",
      end: "bottom bottom",
      onEnter: () => soundBtn.classList.add("theme-ink"),
      onLeave: () => soundBtn.classList.remove("theme-ink"),
      onEnterBack: () => soundBtn.classList.add("theme-ink"),
      onLeaveBack: () => soundBtn.classList.remove("theme-ink"),
    });
  }

  // Label UNIQUENESS word-pop
  if (whyLabel && !prefersReduced) {
    gsap.from(whyLabel, {
      scale: 0,
      opacity: 0,
      duration: 1.2,
      ease: "Out",
      scrollTrigger: {
        trigger: whySec,
        start: "top 70%",
        toggleActions: "play none none none",
      },
    });
  }

  if (isDesk) {
    if (!prefersReduced && slatInstance) {
      const egretLayer = slatInstance.layers[0];
      const topTree = slatInstance.layers[1];
      const botTree = slatInstance.layers[2];

      // Title: scale 0 -> 1, ease InOut
      if (titleBlock) {
        gsap.fromTo(
          titleBlock,
          { scale: 0.3, opacity: 0 },
          {
            scale: 1,
            opacity: 1,
            ease: "InOut",
            scrollTrigger: {
              trigger: whySec,
              start: "top 85%",
              end: "top 25%",
              scrub: true,
            },
          }
        );
      }

      // Draw-in: egrets and trees tween to final levels
      gsap.to(
        {},
        {
          scrollTrigger: {
            trigger: whySec,
            start: "top 95%",
            end: "top 20%",
            scrub: true,
            onUpdate: (self) => {
              const p = self.progress;
              // Egrets final BP 200 / WP 55
              egretLayer.config.blackPoint = 256 + (200 - 256) * p;
              egretLayer.config.whitePoint = 255 + (55 - 255) * p;

              // Trees final BP 30 / WP 235
              const treeBP = 256 + (30 - 256) * p;
              const treeWP = 255 + (235 - 255) * p;
              topTree.config.blackPoint = treeBP;
              topTree.config.whitePoint = treeWP;
              botTree.config.blackPoint = treeBP;
              botTree.config.whitePoint = treeWP;
            },
          },
        }
      );

      // Egrets fly across: x -w% -> 100%, 7s linear, repeat, delay 2s
      const egretFly = gsap.to(
        {},
        {
          duration: 7,
          ease: "none",
          repeat: -1,
          repeatDelay: 2,
          onUpdate: function () {
            const p = this.progress();
            egretLayer.config.x = `${-22 + (100 - -22) * p}%`;
          },
        }
      );

      ScrollTrigger.create({
        trigger: whySec,
        start: "top bottom",
        end: "bottom top",
        onEnter: () => egretFly.play(),
        onLeave: () => egretFly.pause(),
        onEnterBack: () => egretFly.play(),
        onLeaveBack: () => egretFly.pause(),
      });

      // Cards fly in tilted from right into mockup layout
      // Triggers as soon as Section 3 approaches viewport top and settles gracefully
      const rng = createRNG(3);
      const cardTl = gsap.timeline({
        scrollTrigger: {
          trigger: whySec,
          start: "top 70%",
          end: "bottom 95%",
          scrub: 0.4,
        },
      });

      cards.forEach((card, i) => {
        const signX = (i % 2 === 0 ? 1 : -1);
        const signY = (i % 2 === 0 ? 1 : -1);
        const signRot = (i % 2 === 0 ? 1 : -1);

        const rx = (10 * rng() + 20) * signX;
        const ry = 5 * signY;
        const rrot = (5 * rng() + 5) * signRot;

        // Position from offscreen right in viewport coordinates
        const cardParent = card.parentElement;
        const parentRect = cardParent.getBoundingClientRect();
        const startXDist = Math.max(window.innerWidth, parentRect.width) + 120;
        const extraY = i % 2 === 0 ? 15 : -15;

        cardTl.fromTo(
          card,
          {
            x: startXDist,
            xPercent: rx,
            yPercent: ry + 50 + extraY,
            rotation: rrot,
            opacity: 0,
          },
          {
            x: 0,
            xPercent: 0,
            yPercent: 0,
            rotation: 0,
            opacity: 1,
            ease: "Out",
            duration: 1,
          },
          i * 0.25
        );
      });

      // Brief settling hold so cards are fully rested at the page bottom
      cardTl.to({}, { duration: 0.25 });
    } else if (slatInstance && prefersReduced) {
      slatInstance.layers[0].config.blackPoint = 200;
      slatInstance.layers[0].config.whitePoint = 55;
      slatInstance.layers[1].config.blackPoint = 30;
      slatInstance.layers[1].config.whitePoint = 235;
      slatInstance.layers[2].config.blackPoint = 30;
      slatInstance.layers[2].config.whitePoint = 235;
    }
  } else {
    // Mobile: cards stacked reveal
    if (!prefersReduced) {
      cards.forEach((card) => {
        gsap.fromTo(
          card,
          {
            scale: 0,
            rotateY: -90,
            rotate: -25,
            transformPerspective: 1000,
          },
          {
            scale: 1,
            rotateY: 0,
            rotate: 0,
            duration: 1.2,
            delay: 0.2,
            ease: "Out",
            scrollTrigger: {
              trigger: card,
              start: "top 85%",
              toggleActions: "play none none reset",
            },
          }
        );
      });
    }
  }
}

/* ==========================================================================
   Magnetic Buttons (Desktop hover-capable only)
   ========================================================================== */
function initMagnetic() {
  if (prefersReduced || !window.matchMedia("(hover: hover)").matches) return;

  const magneticElements = document.querySelectorAll(
    ".menu-btn, .consult-btn, .hero-badge"
  );

  magneticElements.forEach((el) => {
    el.addEventListener("mousemove", (e) => {
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = (e.clientX - cx) * 0.35;
      const dy = (e.clientY - cy) * 0.35;
      const rot = (dx / (rect.width * 0.5)) * 4;

      gsap.to(el, {
        x: dx,
        y: dy,
        rotate: rot,
        duration: 0.6,
        ease: "power3.out",
        overwrite: "auto",
      });
    });

    el.addEventListener("mouseleave", () => {
      gsap.to(el, {
        x: 0,
        y: 0,
        rotate: 0,
        duration: 1.2,
        ease: "elastic.out(1, 0.3)",
        overwrite: "auto",
      });
    });
  });
}

/* ==========================================================================
   Sound Equalizer Toggle
   ========================================================================== */
function initSoundToggle() {
  const btn = document.querySelector(".sound-btn");
  if (!btn) return;

  btn.addEventListener("click", () => {
    btn.classList.toggle("off");
    const isOff = btn.classList.contains("off");
    // Pause or resume video audio/playback if present
    document.querySelectorAll("video").forEach((v) => {
      if (isOff) v.muted = true;
    });
  });
}

/* ==========================================================================
   Resize Breakpoint Monitor
   ========================================================================== */
let prevIsDesktop = isDesktop();
window.addEventListener("resize", () => {
  const currentIsDesktop = isDesktop();
  if (currentIsDesktop !== prevIsDesktop) {
    window.location.reload();
  }
});

/* ==========================================================================
   Font Loading & Bootstrap Sequence
   ========================================================================== */
async function bootstrap() {
  initLenis();
  initSoundToggle();

  try {
    await Promise.all([
      document.fonts.load('700 100px Syncopate'),
      document.fonts.load('600 40px "Cormorant Garamond"'),
      document.fonts.load('20px "Krona One"'),
    ]);
  } catch (err) {
    console.warn("Font preloading notice:", err);
  }

  // Exact call order specified in prompt:
  // initScrollVideo -> initHeroMotion -> initScenes -> initWhy -> initText -> initMagnetic -> ScrollTrigger.refresh()
  initScrollVideo();
  initWordmark();
  initHeroMotion();
  initScenes();
  initPrologue();
  initWhy();
  initMagnetic();

  ScrollTrigger.refresh();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
