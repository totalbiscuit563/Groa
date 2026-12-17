/**
 * Modular Drag-and-Drop Layout Manager.
 * Supports pointer-based Grid Reorder (live swapping inside the broken grid)
 * and Free-Float Collage Mode (drag modules anywhere with z-index stacking).
 * Uses pointer events so OS file drag-and-drop never collides with UI dragging.
 */

const STORAGE_KEY = 'groa.layout.v3';

export class DragLayoutManager {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.container
   * @param {HTMLButtonElement} opts.freeModeBtn
   * @param {HTMLButtonElement} opts.resetBtn
   * @param {function} [opts.onLayoutChange]
   */
  constructor({ container, freeModeBtn, resetBtn, onLayoutChange }) {
    this.container = container;
    this.freeModeBtn = freeModeBtn;
    this.resetBtn = resetBtn;
    this.onLayoutChange = onLayoutChange;

    this.freeMode = false;
    this.topZ = 20;
    this.defaultOrder = this._getModules().map((el) => el.dataset.moduleId);
    this.defaultSpans = {};
    for (const el of this._getModules()) {
      const m = el.className.match(/\bspan-(\d+)\b/);
      this.defaultSpans[el.dataset.moduleId] = m ? Number(m[1]) : 4;
    }
    this.positions = {}; // { [id]: { x, y, w, h, z } }
    this.gridSizes = {}; // { [id]: { span, minH } }
    this.dragState = null;
    this.resizeState = null;

    this._ensureResizeHandles();
    this._loadState();
    this._bindEvents();
    this._applyState();
  }

  _ensureResizeHandles() {
    for (const el of this._getModules()) {
      if (el.querySelector(':scope > .module-resize-handle')) continue;
      const handle = document.createElement('div');
      handle.className = 'module-resize-handle';
      handle.title = 'Drag to resize module';
      handle.setAttribute('aria-hidden', 'true');
      el.appendChild(handle);
    }
  }

  _setSpanClass(el, span) {
    const clamped = Math.max(2, Math.min(12, Math.round(span)));
    for (const cls of Array.from(el.classList)) {
      if (/^span-\d+$/.test(cls)) el.classList.remove(cls);
    }
    el.classList.add(`span-${clamped}`);
  }

  _getModules() {
    return Array.from(this.container.querySelectorAll(':scope > [data-module-id]'));
  }

  _loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (Array.isArray(saved.order) && saved.order.length > 0) {
        const byId = new Map(this._getModules().map((el) => [el.dataset.moduleId, el]));
        for (const id of saved.order) {
          const el = byId.get(id);
          if (el) {
            this.container.appendChild(el);
            byId.delete(id);
          }
        }
        // Append any new modules not in saved order
        for (const el of byId.values()) {
          this.container.appendChild(el);
        }
      }
      if (saved.positions && typeof saved.positions === 'object') {
        this.positions = saved.positions;
      }
      if (saved.gridSizes && typeof saved.gridSizes === 'object') {
        this.gridSizes = saved.gridSizes;
      }
      this.freeMode = Boolean(saved.freeMode);
    } catch {
      // Ignore corrupt saved layout
    }
  }

  _saveState() {
    try {
      const order = this._getModules().map((el) => el.dataset.moduleId);
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          order,
          freeMode: this.freeMode,
          positions: this.positions,
          gridSizes: this.gridSizes,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  _applyState() {
    this.container.classList.toggle('free-drag-active', this.freeMode);
    if (this.freeModeBtn) {
      this.freeModeBtn.classList.toggle('active', this.freeMode);
      const labelEl = this.freeModeBtn.querySelector('.nav-text');
      const txt = this.freeMode ? 'Free Drag: On' : 'Free Drag';
      if (labelEl) labelEl.textContent = txt;
      else this.freeModeBtn.textContent = txt;
    }

    const modules = this._getModules();
    if (!this.freeMode) {
      this.container.style.minHeight = '';
      for (const el of modules) {
        const id = el.dataset.moduleId;
        el.style.position = '';
        el.style.left = '';
        el.style.top = '';
        el.style.width = '';
        el.style.height = '';
        el.style.zIndex = '';
        const gs = this.gridSizes[id];
        if (gs?.span) {
          this._setSpanClass(el, gs.span);
        } else if (this.defaultSpans[id]) {
          this._setSpanClass(el, this.defaultSpans[id]);
        }
        el.style.minHeight = gs?.minH ? `${gs.minH}px` : '';
      }
      return;
    }

    for (const el of modules) {
      el.style.minHeight = '';
    }

    const cRect = this.container.getBoundingClientRect();
    for (const el of modules) {
      const id = el.dataset.moduleId;
      const pos = this.positions[id];
      if (pos) {
        const w = Math.min(pos.w || 380, Math.max(220, cRect.width - 16));
        const h = pos.h ? Math.min(pos.h, Math.max(120, cRect.height - 16)) : null;
        const x = Math.max(0, Math.min(pos.x, Math.max(0, cRect.width - w)));
        const y = Math.max(0, Math.min(pos.y, Math.max(0, cRect.height - (h || 180))));
        el.style.position = 'absolute';
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
        el.style.width = `${w}px`;
        if (h) el.style.height = `${h}px`;
        if (pos.z) {
          el.style.zIndex = String(pos.z);
          this.topZ = Math.max(this.topZ, pos.z);
        }
      }
    }
  }

  toggleFreeMode() {
    if (!this.freeMode) {
      // Snapshot current grid coordinates before switching to absolute positioning
      const cRect = this.container.getBoundingClientRect();
      const modules = this._getModules().filter((el) => !el.hidden);
      const snapshots = modules.map((el) => {
        const r = el.getBoundingClientRect();
        return {
          el,
          id: el.dataset.moduleId,
          x: Math.round(r.left - cRect.left),
          y: Math.round(r.top - cRect.top),
          w: Math.round(r.width),
          h: Math.round(r.height),
        };
      });
      for (const s of snapshots) {
        if (!this.positions[s.id]) {
          this.positions[s.id] = { x: s.x, y: s.y, w: s.w, h: s.h, z: ++this.topZ };
        }
      }
      this.freeMode = true;
    } else {
      this.freeMode = false;
    }
    this._applyState();
    this._saveState();
    if (this.onLayoutChange) this.onLayoutChange();
  }

  resetLayout() {
    this.freeMode = false;
    this.positions = {};
    this.gridSizes = {};
    const byId = new Map(this._getModules().map((el) => [el.dataset.moduleId, el]));
    for (const id of this.defaultOrder) {
      const el = byId.get(id);
      if (el) {
        this.container.appendChild(el);
        if (this.defaultSpans[id]) this._setSpanClass(el, this.defaultSpans[id]);
        el.style.minHeight = '';
      }
    }
    this._applyState();
    localStorage.removeItem(STORAGE_KEY);
    if (this.onLayoutChange) this.onLayoutChange();
  }

  refreshFreeBounds() {
    if (!this.freeMode) return;
    // Ensure newly revealed modules (like video stage) get valid coordinates
    const cRect = this.container.getBoundingClientRect();
    let changed = false;
    for (const el of this._getModules()) {
      if (el.hidden) continue;
      const id = el.dataset.moduleId;
      if (!this.positions[id]) {
        this.positions[id] = {
          x: 16,
          y: 16,
          w: Math.min(Math.round(cRect.width - 32), 620),
          z: ++this.topZ,
        };
        changed = true;
      }
    }
    if (changed) {
      this._applyState();
      this._saveState();
    }
  }

  _bindEvents() {
    if (this.freeModeBtn) {
      this.freeModeBtn.addEventListener('click', () => this.toggleFreeMode());
    }
    if (this.resetBtn) {
      this.resetBtn.addEventListener('click', () => this.resetLayout());
    }

    window.addEventListener('resize', () => {
      if (this.freeMode) this._applyState();
    });

    this.container.addEventListener('pointerdown', (e) => {
      const resizeHandle = e.target.closest('.module-resize-handle');
      if (resizeHandle) {
        const mod = resizeHandle.closest('[data-module-id]');
        if (!mod || mod.parentElement !== this.container || mod.dataset.layout === 'popout') return;
        e.preventDefault();
        resizeHandle.setPointerCapture(e.pointerId);
        const modRect = mod.getBoundingClientRect();
        const cRect = this.container.getBoundingClientRect();
        if (this.freeMode) {
          this.topZ += 1;
          mod.style.zIndex = String(this.topZ);
        }
        mod.classList.add('is-dragging');
        this.resizeState = {
          mod,
          handle: resizeHandle,
          id: mod.dataset.moduleId,
          startX: e.clientX,
          startY: e.clientY,
          origW: modRect.width,
          origH: modRect.height,
          origLeft: modRect.left - cRect.left,
          origTop: modRect.top - cRect.top,
        };
        return;
      }

      const handle = e.target.closest('.module-drag-handle');
      if (!handle) {
        // Bring clicked module forward in free mode
        if (this.freeMode) {
          const mod = e.target.closest('[data-module-id]');
          if (mod && mod.parentElement === this.container) {
            const id = mod.dataset.moduleId;
            this.topZ += 1;
            mod.style.zIndex = String(this.topZ);
            if (this.positions[id]) this.positions[id].z = this.topZ;
          }
        }
        return;
      }
      // Don't hijack button clicks inside a handle if any
      if (e.target.closest('button, input')) return;

      const mod = handle.closest('[data-module-id]');
      if (!mod || mod.parentElement !== this.container || mod.dataset.layout === 'popout') return;

      e.preventDefault();
      handle.setPointerCapture(e.pointerId);

      const modRect = mod.getBoundingClientRect();
      const cRect = this.container.getBoundingClientRect();

      if (this.freeMode) {
        this.topZ += 1;
        mod.style.zIndex = String(this.topZ);
      }

      mod.classList.add('is-dragging');
      this.dragState = {
        mod,
        handle,
        id: mod.dataset.moduleId,
        startX: e.clientX,
        startY: e.clientY,
        origLeft: modRect.left - cRect.left,
        origTop: modRect.top - cRect.top,
        origWidth: modRect.width,
        lastSwapTime: 0,
      };
    });

    this.container.addEventListener('pointermove', (e) => {
      if (this.resizeState) {
        const rs = this.resizeState;
        const cRect = this.container.getBoundingClientRect();
        const dx = e.clientX - rs.startX;
        const dy = e.clientY - rs.startY;

        if (this.freeMode) {
          const maxW = Math.max(200, cRect.width - rs.origLeft);
          const maxH = Math.max(110, cRect.height - rs.origTop);
          const nextW = Math.max(190, Math.min(maxW, Math.round(rs.origW + dx)));
          const nextH = Math.max(100, Math.min(maxH, Math.round(rs.origH + dy)));
          rs.mod.style.position = 'absolute';
          rs.mod.style.left = `${Math.round(rs.origLeft)}px`;
          rs.mod.style.top = `${Math.round(rs.origTop)}px`;
          rs.mod.style.width = `${nextW}px`;
          rs.mod.style.height = `${nextH}px`;
          this.positions[rs.id] = {
            x: Math.round(rs.origLeft),
            y: Math.round(rs.origTop),
            w: nextW,
            h: nextH,
            z: this.topZ,
          };
        } else {
          const colW = Math.max(24, cRect.width / 12);
          const newSpan = Math.max(2, Math.min(12, Math.round((rs.origW + dx) / colW)));
          const maxH = Math.max(140, Math.round(cRect.height * 0.72));
          const newMinH = Math.max(90, Math.min(maxH, Math.round(rs.origH + dy)));
          this._setSpanClass(rs.mod, newSpan);
          rs.mod.style.minHeight = `${newMinH}px`;
          this.gridSizes[rs.id] = { span: newSpan, minH: newMinH };
        }
        if (this.onLayoutChange) this.onLayoutChange();
        return;
      }

      if (!this.dragState) return;
      const d = this.dragState;

      if (this.freeMode) {
        const cRect = this.container.getBoundingClientRect();
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        const maxX = Math.max(0, cRect.width - d.mod.offsetWidth);
        const maxY = Math.max(0, cRect.height - d.mod.offsetHeight);
        const nextX = Math.max(0, Math.min(maxX, Math.round(d.origLeft + dx)));
        const nextY = Math.max(0, Math.min(maxY, Math.round(d.origTop + dy)));
        d.mod.style.position = 'absolute';
        d.mod.style.left = `${nextX}px`;
        d.mod.style.top = `${nextY}px`;
        d.mod.style.width = `${Math.round(d.origWidth)}px`;
        this.positions[d.id] = {
          x: nextX,
          y: nextY,
          w: Math.round(d.origWidth),
          h: Math.round(d.mod.offsetHeight),
          z: this.topZ,
        };
        return;
      }

      // Grid Reorder Mode: find target module under pointer
      const now = performance.now();
      if (now - d.lastSwapTime < 90) return;

      const modules = this._getModules().filter((el) => !el.hidden && el !== d.mod);
      for (const target of modules) {
        const r = target.getBoundingClientRect();
        if (
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom
        ) {
          const children = Array.from(this.container.children);
          const dragIdx = children.indexOf(d.mod);
          const targetIdx = children.indexOf(target);
          if (dragIdx < targetIdx) {
            this.container.insertBefore(d.mod, target.nextSibling);
          } else {
            this.container.insertBefore(d.mod, target);
          }
          d.lastSwapTime = now;
          if (this.onLayoutChange) this.onLayoutChange();
          break;
        }
      }
    });

    const endDrag = (e) => {
      if (this.resizeState) {
        const rs = this.resizeState;
        this.resizeState = null;
        rs.mod.classList.remove('is-dragging');
        if (rs.handle.hasPointerCapture(e.pointerId)) {
          rs.handle.releasePointerCapture(e.pointerId);
        }
        this._saveState();
        if (this.onLayoutChange) this.onLayoutChange();
        return;
      }
      if (!this.dragState) return;
      const d = this.dragState;
      this.dragState = null;
      d.mod.classList.remove('is-dragging');
      if (d.handle.hasPointerCapture(e.pointerId)) {
        d.handle.releasePointerCapture(e.pointerId);
      }
      this._saveState();
      if (this.onLayoutChange) this.onLayoutChange();
    };

    this.container.addEventListener('pointerup', endDrag);
    this.container.addEventListener('pointercancel', endDrag);
  }
}
