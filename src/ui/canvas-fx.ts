import { getActiveTheme, type AppTheme } from "./theme.ts";

export type RippleKind = "tap" | "new" | "origin" | "milestone";

interface ActiveRipple {
  x: number;
  y: number;
  kind: RippleKind;
  startTime: number;
  duration: number;
  maxRadius: number;
}

type RgbTuple = readonly [number, number, number];

interface FxPalette {
  inkDot: RgbTuple;
  tapInk: RgbTuple;
  jade: RgbTuple;
  gold: RgbTuple;
  cinnabar: RgbTuple;
  baseAlphaMin: number;
  baseAlphaSpan: number;
}

const GRID_STEP = 32;
const THEME_LERP_MS = 280;

function getFxPalette(theme: AppTheme): FxPalette {
  if (theme === "dark") {
    return {
      inkDot: [152, 142, 128],
      tapInk: [184, 174, 158],
      jade: [78, 163, 130],
      gold: [217, 172, 75],
      cinnabar: [224, 90, 77],
      baseAlphaMin: 0.14,
      baseAlphaSpan: 0.16,
    };
  }
  if (theme === "high-contrast") {
    return {
      inkDot: [0, 0, 0],
      tapInk: [0, 0, 0],
      jade: [0, 102, 51],
      gold: [138, 86, 0],
      cinnabar: [181, 0, 0],
      baseAlphaMin: 0.18,
      baseAlphaSpan: 0.16,
    };
  }
  return {
    inkDot: [146, 137, 124],
    tapInk: [132, 123, 111],
    jade: [43, 103, 80],
    gold: [184, 139, 42],
    cinnabar: [184, 59, 46],
    baseAlphaMin: 0.14,
    baseAlphaSpan: 0.14,
  };
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return [
    Math.round(lerpNum(a[0], b[0], t)),
    Math.round(lerpNum(a[1], b[1], t)),
    Math.round(lerpNum(a[2], b[2], t)),
  ];
}

function rgbStr(c: RgbTuple): string {
  return `${c[0]}, ${c[1]}, ${c[2]}`;
}

function lerpPalette(a: FxPalette, b: FxPalette, t: number): FxPalette {
  if (t <= 0) return a;
  if (t >= 1) return b;
  return {
    inkDot: lerpRgb(a.inkDot, b.inkDot, t),
    tapInk: lerpRgb(a.tapInk, b.tapInk, t),
    jade: lerpRgb(a.jade, b.jade, t),
    gold: lerpRgb(a.gold, b.gold, t),
    cinnabar: lerpRgb(a.cinnabar, b.cinnabar, t),
    baseAlphaMin: lerpNum(a.baseAlphaMin, b.baseAlphaMin, t),
    baseAlphaSpan: lerpNum(a.baseAlphaSpan, b.baseAlphaSpan, t),
  };
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Renders two understated, ink-on-xuan-paper visual layers on a single HiDPI canvas:
 * 1) Ambient breathing dot lattice (slow diagonal wave, ultra-low contrast).
 * 2) Full-canvas razor-thin fading ripples on new / First Discovery crafts,
 *    gently illuminating lattice dots as each wave crest passes.
 */
export class CanvasBackdropFx {
  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly reducedMotion: boolean;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private ripples: ActiveRipple[] = [];
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private fromPal: FxPalette = getFxPalette(getActiveTheme());
  private toPal: FxPalette = this.fromPal;
  private themeLerpStart: number | null = null;

  constructor(host: HTMLElement, canvas: HTMLCanvasElement) {
    this.host = host;
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  }

  start(): void {
    this.syncSize();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.syncSize());
      this.resizeObserver.observe(this.host);
    }
    window.addEventListener("resize", this.handleResize);
    window.addEventListener("tsalongs:themechange", this.handleThemeChange);
    document.addEventListener("visibilitychange", this.handleVisibility);

    if (this.reducedMotion) {
      this.drawFrame(performance.now());
      return;
    }
    this.scheduleNextFrame();
  }

  triggerRipple(cx: number, cy: number, kind: RippleKind): void {
    const farX = Math.max(cx, this.width - cx);
    const farY = Math.max(cy, this.height - cy);
    const maxRadius = Math.hypot(farX, farY) + 48;

    this.ripples.push({
      x: cx,
      y: cy,
      kind,
      startTime: performance.now(),
      duration:
        kind === "milestone"
          ? 3800
          : kind === "origin"
            ? 3200
            : kind === "new"
              ? 2400
              : 1850,
      maxRadius,
    });

    if (this.rafId === null) {
      this.scheduleNextFrame();
    }
  }

  private readonly handleResize = (): void => {
    this.syncSize();
  };

  private getInterpolatedPalette(now: number): FxPalette {
    if (this.themeLerpStart === null) return this.toPal;
    const raw = (now - this.themeLerpStart) / THEME_LERP_MS;
    if (raw >= 1) {
      this.fromPal = this.toPal;
      this.themeLerpStart = null;
      return this.toPal;
    }
    return lerpPalette(this.fromPal, this.toPal, easeOutCubic(Math.max(0, raw)));
  }

  private readonly handleThemeChange = (): void => {
    const now = performance.now();
    const target = getFxPalette(getActiveTheme());
    if (this.reducedMotion) {
      this.fromPal = target;
      this.toPal = target;
      this.themeLerpStart = null;
      if (this.ripples.length === 0) {
        this.drawFrame(now);
      }
      return;
    }
    this.fromPal = this.getInterpolatedPalette(now);
    this.toPal = target;
    this.themeLerpStart = now;
    if (this.rafId === null) {
      this.scheduleNextFrame();
    }
  };

  private readonly handleVisibility = (): void => {
    if (document.hidden) {
      if (this.rafId !== null) {
        window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      return;
    }
    if (!this.reducedMotion || this.ripples.length > 0) {
      this.scheduleNextFrame();
    }
  };

  private syncSize(): void {
    const rect = this.host.getBoundingClientRect();
    const nextW = Math.max(1, Math.floor(rect.width));
    const nextH = Math.max(1, Math.floor(rect.height));
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);

    if (nextW === this.width && nextH === this.height && nextDpr === this.dpr) {
      return;
    }
    this.width = nextW;
    this.height = nextH;
    this.dpr = nextDpr;
    this.canvas.width = Math.round(nextW * nextDpr);
    this.canvas.height = Math.round(nextH * nextDpr);
    this.canvas.style.width = `${nextW}px`;
    this.canvas.style.height = `${nextH}px`;

    if (this.reducedMotion && this.ripples.length === 0) {
      this.drawFrame(performance.now());
    }
  }

  private scheduleNextFrame(): void {
    if (this.rafId !== null || document.hidden) return;
    this.rafId = window.requestAnimationFrame((now) => {
      this.rafId = null;
      this.drawFrame(now);
      if (!this.reducedMotion || this.ripples.length > 0) {
        this.scheduleNextFrame();
      }
    });
  }

  private drawFrame(now: number): void {
    const ctx = this.ctx;
    if (!ctx || this.width <= 0 || this.height <= 0) return;

    // Prune completed ripples
    this.ripples = this.ripples.filter((r) => {
      const tailDelay =
        r.kind === "milestone" ? 820 : r.kind === "origin" ? 560 : r.kind === "new" ? 260 : 0;
      return now - r.startTime < r.duration + tailDelay;
    });

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    // Precompute primary wave crests for subtle lattice resonance
    const crests = this.ripples
      .map((r) => {
        const t = (now - r.startTime) / r.duration;
        if (t <= 0 || t >= 1) return null;
        return {
          x: r.x,
          y: r.y,
          radius: 18 + easeOutCubic(t) * r.maxRadius,
          fade: Math.pow(1 - t, 1.5),
          kind: r.kind,
        };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null);

    const pal = this.getInterpolatedPalette(now);
    const inkDotStr = rgbStr(pal.inkDot);
    const tapInkStr = rgbStr(pal.tapInk);
    const jadeStr = rgbStr(pal.jade);
    const goldStr = rgbStr(pal.gold);
    const cinnabarStr = rgbStr(pal.cinnabar);
    // 1. Subtle breathing ink-dot lattice (diagonal gentle drift)
    const phase = this.reducedMotion ? 0 : now * 0.00042;
    const offsetX = Math.floor((this.width % GRID_STEP) / 2) || GRID_STEP / 2;
    const offsetY = Math.floor((this.height % GRID_STEP) / 2) || GRID_STEP / 2;

    for (let y = offsetY; y < this.height; y += GRID_STEP) {
      for (let x = offsetX; x < this.width; x += GRID_STEP) {
        // Gentle overlapping diagonal sine waves for calm paper breathing
        const wave =
          0.5 +
          0.32 * Math.sin(x * 0.014 + y * 0.011 - phase) +
          0.18 * Math.cos(x * 0.009 - y * 0.013 + phase * 0.7);
        let alpha = pal.baseAlphaMin + wave * pal.baseAlphaSpan;
        let radius = 0.85 + wave * 0.35;
        let rgb = inkDotStr;

        // Soft resonance when a full-screen ripple crest passes over this dot
        for (const c of crests) {
          const dist = Math.hypot(x - c.x, y - c.y);
          const band = Math.abs(dist - c.radius);
          if (band < 46) {
            const boost = (1 - band / 46) * c.fade;
            if (c.kind === "milestone") {
              rgb = dist >= c.radius ? cinnabarStr : goldStr;
              alpha = Math.max(alpha, 0.24 + boost * 0.42);
              radius = Math.max(radius, 1.2 + boost * 1.0);
            } else if (c.kind === "origin") {
              rgb = goldStr;
              alpha = Math.max(alpha, 0.22 + boost * 0.36);
              radius = Math.max(radius, 1.15 + boost * 0.85);
            } else if (c.kind === "new") {
              rgb = jadeStr;
              alpha = Math.max(alpha, 0.2 + boost * 0.28);
              radius = Math.max(radius, 1.05 + boost * 0.65);
            } else {
              rgb = tapInkStr;
              alpha = Math.max(alpha, 0.2 + boost * 0.22);
              radius = Math.max(radius, 1.0 + boost * 0.45);
            }
          }
        }

        ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. Full-canvas fine fading ripples (consistent 0.75-1.2px hairline all the way to edges)
    for (const r of this.ripples) {
      const rings =
        r.kind === "milestone"
          ? [
              { delay: 0, rgb: cinnabarStr, baseAlpha: 0.42, width: 1.3 },
              { delay: 220, rgb: goldStr, baseAlpha: 0.38, width: 1.1 },
              { delay: 500, rgb: jadeStr, baseAlpha: 0.26, width: 0.9 },
              { delay: 820, rgb: cinnabarStr, baseAlpha: 0.24, width: 0.8 },
            ]
          : r.kind === "origin"
            ? [
                { delay: 0, rgb: goldStr, baseAlpha: 0.38, width: 1.2 },
                { delay: 260, rgb: cinnabarStr, baseAlpha: 0.22, width: 0.9 },
                { delay: 560, rgb: goldStr, baseAlpha: 0.26, width: 0.8 },
              ]
            : r.kind === "new"
              ? [
                  { delay: 0, rgb: jadeStr, baseAlpha: 0.3, width: 1.0 },
                  { delay: 240, rgb: inkDotStr, baseAlpha: 0.22, width: 0.8 },
                ]
              : [{ delay: 0, rgb: tapInkStr, baseAlpha: 0.28, width: 0.9 }];

      for (const ring of rings) {
        const elapsed = now - r.startTime - ring.delay;
        if (elapsed <= 0 || elapsed >= r.duration) continue;
        const t = elapsed / r.duration;
        const radius = 20 + easeOutCubic(t) * r.maxRadius;
        // Smooth ease-in-out fade: quick soft rise at birth, long serene tail to 0
        const intro = Math.min(1, t / 0.06);
        const outro = Math.pow(1 - t, 1.85);
        const alpha = ring.baseAlpha * intro * outro;
        if (alpha <= 0.004) continue;

        ctx.strokeStyle = `rgba(${ring.rgb}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = ring.width;
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }
}
