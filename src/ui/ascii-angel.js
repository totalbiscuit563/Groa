/**
 * Detailed Floating Seraph ASCII Angel with 3D Spinning Ophanim Rings
 * rendered behind all playback studio panes.
 */

const RAW_ANGEL_LINES = [
  '                                          .   *   \\  |  /   *   .                                         ',
  '                                      .  -  =  *  { (@) }  *  =  -  .                                     ',
  '                                    *   /    ~-.   \\ | /   .-~    \\   *                                   ',
  '                   _..---.._       /   /   _.-=^\\  ( * )  /^=-._   \\   \\       _..---.._                  ',
  '              _.-~*   ...   *~-._ ;   ;  .\'  .-~\\\\ \\\\|// //~-.  `.  ;   ; _.-~*   ...   *~-._             ',
  '          _.-~  _.-\'~~   ~~\'-._  ~-\\  |  /  /  ~\\\\ \\\\|// //~  \\  \\  |  /-~  _.-\'~~   ~~\'-._  ~-._         ',
  '       .-~  _.-\'  _.-\'~~~\\    ~-._  ~-| ;  ;  ;  \\\\ \\ / //  ;  ;  ; |-~  _.-~    /~~~`-._  `-._  ~-.      ',
  '     .\'  .-\'   .-\'  _..--.\\      ~-.  `\\|  |  |   \\\\ v //   |  |  |/`  .-~      /.--.._  `-.   `-.  `.    ',
  '   .\'  .\'    .\'   .\'  .-~  \\    _..-~\\  \\  |  |  _/ \\|/ \\_  |  |  /  /~-.._    /  ~-.  `.   `.    `.  `.  ',
  '  /   /     /    /   /  .-~\\\\  /   .-~\\  \\ \\  \\ /  /[+]\\  \\ /  / /  /~-.   \\  //~-.  \\   \\    \\     \\   \\ ',
  ' /   /     /    /   ;  /  .-\\\\;   /  .-\\  \\ \\  V  / /|\\ \\  V  / /  /-.  \\   ;//-.  \\  ;   \\    \\     \\   \\',
  ';   ;     ;    ;   ;  ;  /  .\\|  ;  /  .\\  \\ \\   / / | \\ \\   / /  /.  \\  ;  |/.  \\  ;  ;   ;    ;     ;   ;',
  '|   |     |    |   |  | ;  / .\\\\ | ;  / .\\\\ \\ \\_/ /  |  \\ \\_/ / // .  \\ ; | //.  \\ ; |  |  |   |     |   |',
  '|   |     |    |   |  | | ; / .\\\\| | ; / .\\\\ \\   / ( * ) \\   / // . \\ ; | | //. \\ ; | |  |  |   |     |   |',
  ';   ;     ;    ;   ;  ; ; | ; / .\\\\; ; | ; .\\\\\\_/  / | \\  \\_/// . ; | ; ; // . ; | ; ;  ;   ;    ;     ;   ;',
  ' \\   \\     \\    \\   \\  \\ \\ | | ; .\\\\\\ \\ | ; .\\\\   / /|\\ \\   // . ; | / / /// . ; | / /  /   /    /     /   /',
  '  \\   \\     \\    \\   `. `\\ \\ \\ | ; .\\\\ \\ \\ | ;\\\\ / / | \\ \\ // ; | / / // . ; | / / .\'  /   /    /     /   /',
  '   `.  `.    `.   `.   `-._\\ \\ \\ | ; .\\\\\\ \\ \\ | / / /|\\ \\ \\ | / / /// . ; | / /_.-\'  .\'   .\'   .\'    .\'  .\'',
  '     `.  `-.   `-.  `-._   ~-\\\\\\ \\ \\ | ; .\\\\ \\|/ / / | \\ \\ \\|/ // . ; | / ///-~   _.-\'  _.-\'  _.-\'   .-\'  .\'',
  '       `-._ ~-._  `-._  ~-._  ~-\\\\\\ \\ \\ | ; .\\\\ / /  |  \\ \\ // . ; | / ///-~  _.-~  _.-\'  _.-\'  _.-\' _.-~  ',
  '           ~-._ ~-._  `-._  ~-._ ~-\\\\\\ \\ \\ | ; X /   |   \\ X ; | / ///-~ _.-~  _.-\'  _.-\'  _.-\' _.-~      ',
  '               ~-.__~-._  ~-._  ~-. ~-\\\\\\ \\ \\ | /   /|\\   \\ | / ///-~ .~  _.-~  _.-\'  _.-\'__.-~          ',
  '                    ~-.__~-._ ~-._ ~-. ~-\\\\\\ \\|/   / | \\   \\|///-~ .~ _.-~ _.-~ _.-\'__.-~                 ',
  '                         ~-.__~-.__~-. ~-. ~-\\|   /  |  \\   |/-~ .~ .~ _.-~__.-~__.-~                     ',
  '                              ~---.__~-.__~-. /  /  /|\\  \\  \\ .~ _.-~__.-~___.---~                        ',
  '                                     ~~---.__/  /  / | \\  \\  \\___.---~~                                   ',
  '                                       _..--/  /  /  |  \\  \\  \\--.._                                      ',
  '                                    .-\'   ./  /  /  /|\\  \\  \\  \\.   `-.                                   ',
  '                                   /   .-~;  ;  ;  / | \\  ;  ;  ;~-.   \\                                  ',
  '                                  ;   /   |  |  | /  |  \\ |  |  |   \\   ;                                 ',
  '                                  |  ;    ;  ;  ;/   |   \\;  ;  ;    ;  |                                 ',
  '                                  ;  |     \\  \\ /  * | *  \\ /  /     |  ;                                 ',
  '                                   \\ `.     \\  V  /| | |\\  V  /     .\' /                                  ',
  '                                    `. ~-.   \\   / | | | \\   /   .-~ .\'                                   ',
  '                                      `-._~-. \\ /  | | |  \\ / .-~_.-\'                                     ',
  '                                          `~-. \\   | | |   / .-~`                                         ',
  '                                              \\|   | | |   |/                                             ',
  '                                               |   | | |   |                                              ',
  '                                               |   | | |   |                                              ',
  '                                               :   | | |   :                                              ',
  '                                                \\  | | |  /                                               ',
  '                                                 \\ | | | /                                                ',
  '                                                  \\| | |/                                                 ',
  '                                                   \\ | /                                                  ',
  '                                                    \\|/                                                   ',
  '                                                     *                                                    ',
];

const MAX_COLS = RAW_ANGEL_LINES.reduce((m, l) => Math.max(m, l.length), 0);
const ANGEL_ART = RAW_ANGEL_LINES.map((l) => l.padEnd(MAX_COLS, ' '));

const RINGS = [
  { rx: 0.44, ry: 0.14, rz: 0.44, tiltX: 1.18, tiltZ: 0.14, speed: 0.65, count: 64, glyphs: ['(o)', '-', '=', '*', ':', '-', '~', '='] },
  { rx: 0.34, ry: 0.34, rz: 0.34, tiltX: 0.72, tiltZ: 0.68, speed: -0.95, count: 54, glyphs: ['#', '+', '*', '/', '-', ':', 'o', '\\'] },
  { rx: 0.24, ry: 0.24, rz: 0.24, tiltX: 0.78, tiltZ: -0.68, speed: 1.25, count: 44, glyphs: ['@', '=', '*', '.', '~', '+', 'o', ':'] },
];

export class AsciiAngelController {
  /**
   * @param {HTMLCanvasElement | null} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.active = false;
    this.playing = false;
    this.rafId = null;
    this.width = 0;
    this.height = 0;
    this.motes = Array.from({ length: 58 }, (_, i) => ({
      u: ((i * 73) % 100) / 100,
      v: ((i * 41) % 100) / 100,
      speed: 0.018 + (i % 5) * 0.007,
      glyph: ['*', '+', '.', ':', "'", 'o'][i % 6],
      warm: i % 2 === 0,
    }));

    if (this.canvas) {
      this._onResize = () => this.resize();
      this._ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(this._onResize) : null;
      this._ro?.observe(this.canvas);
      window.addEventListener('resize', this._onResize);
      this.resize();
    }
  }

  setActive(isActive) {
    this.active = Boolean(isActive && this.canvas && this.ctx);
    if (this.active) {
      this.resize();
      this.start();
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  setPlayback(playing) {
    this.playing = Boolean(playing);
  }

  resize() {
    if (!this.canvas || !this.ctx) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  start() {
    if (this.rafId || !this.active) return;
    const tick = (now) => {
      if (!this.active) {
        this.rafId = null;
        return;
      }
      this.rafId = requestAnimationFrame(tick);
      this.render(now);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _projectRings(t, cx, cy, scaleX, scaleY) {
    const back = [];
    const front = [];
    const playSpinBoost = this.playing ? 1.35 : 1.0;

    for (let rIdx = 0; rIdx < RINGS.length; rIdx++) {
      const ring = RINGS[rIdx];
      const spin = t * ring.speed * playSpinBoost;
      const precess = t * 0.22 * (rIdx % 2 === 0 ? 1 : -1);
      const ax = ring.tiltX + Math.sin(precess) * 0.16;
      const az = ring.tiltZ + Math.cos(precess * 0.8) * 0.14;

      const cosX = Math.cos(ax);
      const sinX = Math.sin(ax);
      const cosZ = Math.cos(az);
      const sinZ = Math.sin(az);

      for (let i = 0; i < ring.count; i++) {
        const theta = (i / ring.count) * Math.PI * 2 + spin;
        const x0 = Math.cos(theta) * ring.rx;
        const y0 = Math.sin(theta) * ring.ry;
        const z0 = 0;

        // Rotate around X axis
        const y1 = y0 * cosX - z0 * sinX;
        const z1 = y0 * sinX + z0 * cosX;

        // Rotate around Z axis
        const x2 = x0 * cosZ - y1 * sinZ;
        const y2 = x0 * sinZ + y1 * cosZ;

        const persp = 1 / (1 - z1 * 0.45);
        const sx = cx + x2 * scaleX * persp;
        const sy = cy + y2 * scaleY * persp;
        const glyph = ring.glyphs[i % ring.glyphs.length];

        const item = { x: sx, y: sy, z: z1, glyph, ringIdx: rIdx };
        if (z1 < 0) {
          back.push(item);
        } else {
          front.push(item);
        }
      }
    }

    back.sort((a, b) => a.z - b.z);
    front.sort((a, b) => a.z - b.z);
    return { back, front };
  }

  render(nowMs = performance.now()) {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.width <= 0 || this.height <= 0) {
      this.resize();
      if (this.width <= 0 || this.height <= 0) return;
    }

    const t = nowMs * 0.001;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const pulse = this.playing ? (0.08 + 0.06 * Math.sin(t * 3.4)) : 0;

    const bodyColor = isLight
      ? `rgba(26, 26, 26, ${0.44 + pulse})`
      : `rgba(255, 255, 255, ${0.46 + pulse})`;
    const wingInnerColor = isLight
      ? `rgba(227, 76, 16, ${0.56 + pulse})`
      : `rgba(255, 143, 92, ${0.54 + pulse})`;
    const wingTipColor = isLight
      ? `rgba(227, 76, 16, ${0.68 + pulse})`
      : `rgba(227, 76, 16, ${0.72 + pulse})`;
    const haloColor = isLight
      ? `rgba(227, 76, 16, ${0.86 + pulse * 0.4})`
      : `rgba(255, 158, 108, ${0.88 + pulse * 0.4})`;
    const ringBackColor = isLight
      ? 'rgba(26, 26, 26, 0.34)'
      : 'rgba(255, 255, 255, 0.36)';
    const ringFrontColor = isLight
      ? `rgba(227, 76, 16, ${0.82 + pulse * 0.4})`
      : `rgba(255, 143, 92, ${0.84 + pulse * 0.4})`;
    const moteInk = isLight ? 'rgba(26, 26, 26, 0.3)' : 'rgba(255, 255, 255, 0.32)';

    ctx.clearRect(0, 0, this.width, this.height);

    // Subtle warm seraphic aura shifted slightly down to follow lowered angel
    const aura = ctx.createRadialGradient(
      this.width * 0.5,
      this.height * 0.58,
      10,
      this.width * 0.5,
      this.height * 0.58,
      Math.max(this.width, this.height) * 0.44
    );
    aura.addColorStop(0, isLight ? 'rgba(227, 76, 16, 0.12)' : 'rgba(227, 76, 16, 0.14)');
    aura.addColorStop(0.55, isLight ? 'rgba(227, 76, 16, 0.04)' : 'rgba(227, 76, 16, 0.045)');
    aura.addColorStop(1, 'transparent');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, this.width, this.height);

    // 1. Rising ASCII celestial dust
    ctx.font = '700 12px "IBM Plex Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      const vy = ((m.v - t * m.speed) % 1 + 1) % 1;
      const vx = m.u + Math.sin(t * 0.75 + i) * 0.015;
      ctx.fillStyle = m.warm ? wingTipColor : moteInk;
      ctx.fillText(m.glyph, vx * this.width, vy * this.height);
    }

    // Scale angel comfortably with generous top headroom, positioned lower in the backdrop
    const rows = ANGEL_ART.length;
    const cols = MAX_COLS;
    const targetH = this.height * 0.72;
    const targetW = this.width * 0.9;
    const fontSize = Math.max(7.5, Math.min(16.5, targetH / (rows * 1.04), targetW / (cols * 0.6)));
    const lineHeight = fontSize * 1.04;
    const charW = fontSize * 0.6;
    const blockH = rows * lineHeight;

    const bobY = Math.sin(t * 0.95) * 6;
    const swayX = Math.cos(t * 0.6) * 5;
    const originX = (this.width - cols * charW) * 0.5 + swayX;
    const maxOriginY = Math.max(16, this.height - blockH - 8);
    const preferredOriginY = Math.max(22, (this.height - blockH) * 0.9);
    const originY = Math.min(maxOriginY, preferredOriginY) + bobY;

    const centerX = originX + cols * charW * 0.5;
    const centerY = originY + blockH * 0.42;
    const ringScaleX = Math.min(this.width, this.height * 1.2) * 0.74;
    const ringScaleY = this.height * 0.7;
    const { back, front } = this._projectRings(t, centerX, centerY, ringScaleX, ringScaleY);

    // 2. Back half of spinning 3D ASCII rings (passes behind angel)
    const ringFontSize = Math.max(11, Math.round(fontSize * 1.1));
    ctx.font = `700 ${ringFontSize}px "IBM Plex Mono", Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ringBackColor;
    for (let i = 0; i < back.length; i++) {
      const p = back[i];
      ctx.fillText(p.glyph, p.x, p.y);
    }

    // 3. Detailed Seraph Angel (halo, triple-tiered wings, core sigil, vestments)
    ctx.font = `700 ${fontSize.toFixed(1)}px "IBM Plex Mono", Consolas, monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const leftWingEnd = 34;
    const rightWingStart = cols - 34;

    for (let r = 0; r < rows; r++) {
      const line = ANGEL_ART[r];
      const y = originY + r * lineHeight;

      if (r <= 4) {
        ctx.fillStyle = haloColor;
        ctx.fillText(line, originX, y);
        continue;
      }

      const rowWave = Math.sin(t * 1.85 - r * 0.16) * 2.6;
      const leftOuter = line.slice(0, 18);
      const leftInner = line.slice(18, leftWingEnd);
      const centerBody = line.slice(leftWingEnd, rightWingStart);
      const rightInner = line.slice(rightWingStart, cols - 18);
      const rightOuter = line.slice(cols - 18);

      ctx.fillStyle = wingTipColor;
      ctx.fillText(leftOuter, originX + rowWave, y);
      ctx.fillText(rightOuter, originX + (cols - 18) * charW - rowWave, y);

      ctx.fillStyle = wingInnerColor;
      ctx.fillText(leftInner, originX + 18 * charW + rowWave * 0.45, y);
      ctx.fillText(rightInner, originX + rightWingStart * charW - rowWave * 0.45, y);

      ctx.fillStyle = r >= 9 && r <= 14 ? haloColor : bodyColor;
      ctx.fillText(centerBody, originX + leftWingEnd * charW, y);
    }

    // 4. Front half of spinning 3D ASCII rings (sweeps in front of angel in glowing orange)
    ctx.font = `600 ${ringFontSize}px "IBM Plex Mono", Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ringFrontColor;
    for (let i = 0; i < front.length; i++) {
      const p = front[i];
      ctx.fillText(p.glyph, p.x, p.y);
    }
  }
}
