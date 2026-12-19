/* The break page of a break that brings the visitor: one animal on the floor, no cats. Bundled after cats.ts's
   sibling (see scripts/bundle-webview.js); cats.ts does nothing when the page asks for the visitor, and this does
   nothing otherwise (so exactly one of the two runs, and acquireVsCodeApi is called once). */
(function () {
  if (document.body.dataset.visitor !== '1') {
    return;
  }
  type Action = import('../visitorArt').VisitorAction;
  const vscodeApi = acquireVsCodeApi();

  const SIZE = CatArt.FRAME_SIZE;
  const stage = document.getElementById('stage') as HTMLDivElement;
  let W = window.innerWidth;
  let H = window.innerHeight;
  let scale = 4;

  const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
  const rand = (min: number, max: number): number => min + Math.random() * (max - min);
  const pickScale = (): number => clamp(Math.floor(Math.min(W / 170, H / 115)), 4, 6);
  const floorY = (): number => H - CatArt.FEET_ROWS * scale;
  const minX = (): number => -CatArt.CONTENT_MIN_COL * scale;
  const maxX = (): number => W - (CatArt.CONTENT_MAX_COL + 1) * scale;
  /** The free width the sprite can travel over, in px. */
  const span = (): number => Math.max(0, maxX() - minX());

  /** A sprint covers this share of the free width per second (the same as over the code). */
  const ZOOM_SPEED = 0.35;
  /** One hop takes the visitor this far, in sprite pixels. */
  const HOP_STEP: readonly [number, number] = [9, 22];

  const el = document.createElement('canvas');
  el.className = 'cat';
  el.width = SIZE;
  el.height = SIZE;
  stage.appendChild(el);
  const ctx = el.getContext('2d') as CanvasRenderingContext2D;
  const images = new Map<string, ImageData>();

  const me = {
    x: 0,
    y: 0,
    dir: 1 as 1 | -1,
    action: 'sit' as Action,
    last: undefined as Action | undefined,
    animTime: 0,
    timer: 0,
    /** Px per second while it travels (hops: during the airborne frames only; zoom: all the time). */
    speed: 0,
    /** Which pass of the hop animation was last set up (a hop is one pass). */
    hopPass: -1,
    frameKey: ''
  };

  const cycle = (action: Action): number => {
    const a = VisitorArt.VISITOR_ANIMATIONS[action];
    return a.frames.length / a.fps;
  };

  function frameName(): string {
    const anim = VisitorArt.VISITOR_ANIMATIONS[me.action];
    const count = anim.frames.length;
    const raw = Math.floor(me.animTime * anim.fps);
    // Safe modulo: never negative (or NaN), whatever animTime is.
    return anim.frames[Number.isFinite(raw) ? ((raw % count) + count) % count : 0];
  }

  function draw(): void {
    const name = frameName();
    if (name !== me.frameKey) {
      me.frameKey = name;
      let img = images.get(name);
      if (!img) {
        const px = VisitorArt.visitorRgba(name);
        img = new ImageData(px.data, px.width, px.height);
        images.set(name, img);
      }
      ctx.putImageData(img, 0, 0);
    }
    el.style.width = `${SIZE * scale}px`;
    el.style.height = `${SIZE * scale}px`;
    el.style.transform = `translate(${Math.round(me.x)}px, ${Math.round(me.y)}px) scaleX(${me.dir})`;
  }

  /** The way with more room, now and then the other one when it has room enough for `need` px. */
  function direction(need: number): 1 | -1 {
    const right = maxX() - me.x;
    const left = me.x - minX();
    let dir: 1 | -1 = right >= left ? 1 : -1;
    if (Math.random() < 0.3 && (dir === 1 ? left : right) >= need) {
      dir = dir === 1 ? -1 : 1;
    }
    return dir;
  }

  function loops(action: Action): number {
    const [lo, hi] = VisitorArt.VISITOR_LOOPS[action];
    return lo + Math.floor(Math.random() * (hi - lo + 1));
  }

  function begin(action: Action): void {
    me.action = action;
    me.last = action;
    me.animTime = 0;
    me.speed = 0;
    me.hopPass = -1;
    me.y = floorY();
    const pass = cycle(action);
    if (action === 'hop') {
      me.dir = direction(HOP_STEP[1] * scale);
      me.timer = loops('hop') * pass;
    } else if (action === 'zoom') {
      me.dir = direction(0.3 * span());
      const room = me.dir === 1 ? maxX() - me.x : me.x - minX();
      const dist = Math.min(rand(0.3, 0.6) * span(), room);
      me.speed = ZOOM_SPEED * span();
      me.timer = Math.max(pass * 2, dist / Math.max(1, me.speed));
    } else {
      if (Math.random() < 0.25) {
        me.dir = me.dir === 1 ? -1 : 1; // now and then it looks the other way first
      }
      me.timer = loops(action) * pass;
    }
  }

  function step(dt: number): void {
    me.animTime += dt;
    me.timer -= dt;
    me.y = floorY();
    if (me.action === 'hop') {
      // Crouch (frame 0), push off and fly (frames 1 and 2), land (frame 3): it travels while in the air only.
      const anim = VisitorArt.VISITOR_ANIMATIONS.hop;
      const pass = cycle('hop');
      const local = me.animTime % pass;
      if (Math.floor(me.animTime / pass) !== me.hopPass) {
        me.hopPass = Math.floor(me.animTime / pass);
        // A new hop starts: how far it goes, and turn around instead of hopping into a wall.
        const px = rand(HOP_STEP[0], HOP_STEP[1]) * scale;
        const room = me.dir === 1 ? maxX() - me.x : me.x - minX();
        if (room < HOP_STEP[0] * scale) {
          me.dir = me.dir === 1 ? -1 : 1;
        }
        me.speed = px / (2 / anim.fps);
      }
      const frame = Math.floor(local * anim.fps);
      if (frame === 1 || frame === 2) {
        me.x += me.dir * me.speed * dt;
      }
    } else if (me.action === 'zoom') {
      me.x += me.dir * me.speed * dt;
      if (me.x <= minX() || me.x >= maxX()) {
        me.timer = 0; // reached a wall: that is far enough
      }
    }
    me.x = clamp(me.x, minX(), Math.max(minX(), maxX()));
    if (me.timer <= 0) {
      begin(VisitorArt.pickAction(Math.random, me.last));
    }
    draw();
  }

  function recover(): void {
    try {
      me.action = 'sit';
      me.animTime = 0;
      me.timer = 1;
      me.speed = 0;
      me.frameKey = '';
      me.y = floorY();
      me.x = clamp(me.x, minX(), Math.max(minX(), maxX()));
    } catch {
      // nothing more to do
    }
  }

  let last: number | undefined;
  let failed = false;
  function frame(now: number): void {
    // Re-arm first: nothing below may ever stop the loop.
    requestAnimationFrame(frame);
    const raw = last === undefined || !Number.isFinite(now) ? 0 : (now - last) / 1000;
    const dt = clamp(Number.isFinite(raw) ? raw : 0, 0, 0.05);
    if (Number.isFinite(now)) {
      last = now;
    }
    try {
      step(dt);
    } catch (err) {
      if (!failed) {
        failed = true;
        console.error('Meowter: visitor step failed', err);
      }
      recover();
    }
  }

  function onResize(): void {
    W = window.innerWidth;
    H = window.innerHeight;
    scale = pickScale();
    me.x = clamp(me.x, minX(), Math.max(minX(), maxX()));
    me.y = floorY();
    try {
      draw();
    } catch (err) {
      console.error('Meowter: visitor resize failed', err);
      recover();
    }
  }

  scale = pickScale();
  me.x = rand(minX(), Math.max(minX() + 1, maxX()));
  me.dir = Math.random() < 0.5 ? 1 : -1;
  begin('sit');
  me.animTime = rand(0, 3);
  draw();
  window.addEventListener('resize', onResize);
  requestAnimationFrame(frame);
  document.body.dataset.ready = 'true';
  vscodeApi.postMessage({ type: 'ready', cats: 0, styles: [], visitors: 1 });
})();
