// Sabine Festive Invaders
//
// Original game code by Seb Lee-Delisle — http://seb.ly (he asks for credit; kept with thanks).
// 2026 rewrite: responsive canvas, touch controls, Web Audio, no dependencies.
//
// The game logic, numbers and feel are carried over from the original. Everything
// is still tuned "per frame at 60fps", so we run the simulation in fixed 60Hz
// steps — it plays the same on a 60Hz laptop and a 120Hz phone.

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TICK_MS = 1000 / 60;
const INVADER_SIZE = 64;        // hitbox (the PNGs are 66px)
const SPACING = 70;             // grid spacing between invaders
const SHIP_BOTTOM = 70;         // ship's distance from the bottom edge
const SHIP_SPEED = 10;          // keyboard movement per frame
const BULLET_SPEED = 25;
const DRAG_GAIN = 1.5;          // touch: ship moves 1.5× the finger distance
const AUTOFIRE_MS = 160;        // touch: hold to fire ~6 shots a second
const RESTART_DELAY_MS = 800;   // ignore taps right after game over
const MAX_SCALE = 1.5;          // don't blow the 66px sprites up further than this
const FONT = '"Courier New", Courier, monospace';

const WAITING = 0, PLAYING = 1, GAMEOVER = 2;

// ---------------------------------------------------------------------------
// DOM + assets
// ---------------------------------------------------------------------------

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const picker = document.getElementById('picker');
const soundButton = document.getElementById('sound');
const actions = document.getElementById('actions');
const playButton = document.getElementById('play');
const retryButton = document.getElementById('retry');
const safeArea = document.getElementById('safe-area');
const isTouch = matchMedia('(pointer: coarse)').matches;

const images = await Promise.all([0, 1, 2, 3, 4].map(async (i) => {
  const img = new Image();
  img.src = `png-${i}.png`;
  await img.decode();
  return img;
}));

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

// The world is measured in "logical" units. On a laptop that's roughly the
// original 1000×600 stage; on a portrait phone it becomes a tall, narrow stage.
let W = 1000, H = 600, scale = 1, dpr = 1, safeTop = 0, safeBottom = 0;

let state = WAITING;
let frame = 0;
let gameStart = 0, gameTime = 0, gameOverAt = 0;
let playerType = 0;
let formationCols = 10;

let invaders = [], bullets = [], particles = [], stars = [];

const ship = {
  image: images[0],
  x: 0,
  stretchVel: 0,
  yScale: 1,
  get w() { return this.image.width; },
  get h() { return this.image.height; },
  get y() { return H - SHIP_BOTTOM - safeBottom; },
  move(dx) { this.x = clamp(this.x + dx, 0, W - this.w); },
  center() { this.x = (W - this.w) / 2; },
  kick() { this.stretchVel += 0.3; },            // squash-and-stretch on fire
  update() {
    this.stretchVel *= 0.7;
    this.stretchVel += (1 - this.yScale) * 0.5;
    this.yScale += this.stretchVel;
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const random = (min, max) => min + Math.random() * (max - min);
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const map = (v, a, b, c, d) => c + ((v - a) / (b - a)) * (d - c);
const now = () => performance.now();

function formatTime(ms) {
  const secs = Math.floor(ms / 1000);
  const cents = String(Math.floor(ms / 10) % 100).padStart(2, '0');
  return `${secs}:${cents}`;
}

// ---------------------------------------------------------------------------
// Audio — Web Audio for effects (they can overlap), a plain <audio> for the
// song (streams instead of decoding 4MB up front). Browsers only allow sound
// after the first tap/keypress, so everything starts in unlockAudio().
// ---------------------------------------------------------------------------

const audio = {
  ctx: null,
  master: null,
  buffers: {},
  song: Object.assign(new Audio('toto.mp3'), { loop: true, preload: 'auto' }),
  muted: localStorage.getItem('sfi-muted') === '1',
};

function unlockAudio() {
  if (audio.ctx) return;
  audio.ctx = new AudioContext();
  audio.master = audio.ctx.createGain();
  audio.master.connect(audio.ctx.destination);
  for (const name of ['laser', 'explode']) {
    fetch(`${name}.wav`)
      .then((r) => r.arrayBuffer())
      .then((data) => audio.ctx.decodeAudioData(data))
      .then((buffer) => { audio.buffers[name] = buffer; });
  }
  applySound();
}

function playSfx(name, volume = 1) {
  const buffer = audio.buffers[name];
  if (!buffer || audio.muted) return;
  const source = audio.ctx.createBufferSource();
  const gain = audio.ctx.createGain();
  source.buffer = buffer;
  gain.gain.value = volume;
  source.connect(gain).connect(audio.master);
  source.start();
}

function applySound() {
  soundButton.textContent = audio.muted ? 'SKAŅA IZSLĒGTA' : 'SKAŅA IESLĒGTA';
  soundButton.setAttribute('aria-pressed', String(!audio.muted));
  if (!audio.ctx) return;
  audio.master.gain.value = audio.muted ? 0 : 1;
  if (audio.muted || document.hidden) audio.song.pause();
  else audio.song.play().catch(() => {});
}

function toggleSound() {
  audio.muted = !audio.muted;
  localStorage.setItem('sfi-muted', audio.muted ? '1' : '0');
  applySound();
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

function resize() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 3);

  // Fit a ~600×640 "safe" stage into the screen; whatever is left over just
  // makes the world wider (landscape) or taller (portrait).
  scale = Math.min(vw / 600, vh / 640, MAX_SCALE);
  W = vw / scale;
  H = vh / scale;

  canvas.width = Math.round(vw * dpr);
  canvas.height = Math.round(vh * dpr);

  const insets = getComputedStyle(safeArea);
  safeTop = parseFloat(insets.paddingTop) / scale;
  safeBottom = parseFloat(insets.paddingBottom) / scale;

  ship.move(0); // keep the ship on screen
  initStars();
  picker.style.bottom = `${(SHIP_BOTTOM + safeBottom + 28) * scale}px`;
  layoutActions();
}

// Where the start/retry button sits (screen pixels), lined up with the canvas text.
const ACTIONS_GAP = 76; // px below the "LAIKS" line on the game-over screen

function layoutActions() {
  const y = state === GAMEOVER ? H * 0.42 * scale + ACTIONS_GAP : H * 0.5 * scale;
  actions.style.top = `${y}px`;
}

// ---------------------------------------------------------------------------
// Game flow
// ---------------------------------------------------------------------------

function setState(next) {
  state = next;
  picker.hidden = state === PLAYING;
  playButton.hidden = state !== WAITING;
  retryButton.hidden = true; // appears after RESTART_DELAY_MS, see tick()
  layoutActions();
}

function startGame() {
  ship.center();
  resetInvaders();
  gameStart = now();
  pointer.lastShot = gameStart;
  setState(PLAYING);
}

function endGame() {
  gameTime = now() - gameStart;
  gameOverAt = now();
  setState(GAMEOVER);
}

function selectPlayer(i) {
  playerType = i;
  ship.image = images[i];
  ship.move(0);
  picker.querySelectorAll('.face').forEach((el, j) => {
    el.setAttribute('aria-checked', String(j === i));
  });
}

// Keyboard: space / arrow-up fires while playing, and starts or retries otherwise.
function pressFire() {
  if (state === PLAYING) shoot();
  else if (state === WAITING || canRetry()) startGame();
}

const canRetry = () => state === GAMEOVER && now() - gameOverAt > RESTART_DELAY_MS;

function shoot() {
  bullets.push({ x: ship.x + ship.w / 2, y: ship.y });
  playSfx('laser', 0.5);
  ship.kick();
  pointer.lastShot = now();
}

function resetInvaders() {
  // Fewer columns on narrow screens, more rows to keep roughly 40 invaders.
  const cols = clamp(Math.floor((W * 0.72) / SPACING), 4, 10);
  const maxRows = Math.max(4, Math.floor((H * 0.5 - SPACING) / SPACING));
  const rows = clamp(Math.ceil(40 / cols), 4, maxRows);
  const others = images.filter((_, i) => i !== playerType); // everyone but you

  formationCols = cols;
  invaders = [];
  let count = 0;
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      invaders.push({
        col, row,
        image: others[row % others.length],
        phase: Math.PI / 2 + count * 0.5,
        x: 0, y: 0,
      });
      count++;
    }
  }
  updateInvaders();
}

// ---------------------------------------------------------------------------
// Simulation (one call = one 60fps frame)
// ---------------------------------------------------------------------------

function tick() {
  updateStars();

  if (state === PLAYING) {
    if (keys.has('ArrowLeft') || keys.has('KeyA')) ship.move(-SHIP_SPEED);
    if (keys.has('ArrowRight') || keys.has('KeyD')) ship.move(SHIP_SPEED);
    if (pointer.id !== null && now() - pointer.lastShot >= AUTOFIRE_MS) shoot();
  }

  ship.update();
  updateInvaders();
  updateBullets();
  updateParticles();
  checkCollisions();

  if (state === PLAYING && invaders.length === 0) endGame();
  if (retryButton.hidden && canRetry()) retryButton.hidden = false;
  frame++;
}

function updateInvaders() {
  // They speed up as their numbers drop.
  const speed = map(invaders.length, 50, 0, 0.001, 0.05);
  const formationWidth = formationCols * SPACING;
  const left = (W - formationWidth) / 2;
  const swing = Math.min(300, (W - formationWidth) / 2 + 100);
  for (const inv of invaders) {
    inv.x = left + inv.col * SPACING + Math.sin(inv.phase) * swing;
    inv.y = safeTop + SPACING + inv.row * SPACING;
    inv.phase += speed;
  }
}

function updateBullets() {
  for (const b of bullets) b.y -= BULLET_SPEED;
  bullets = bullets.filter((b) => b.y > 0);
}

function checkCollisions() {
  bullets = bullets.filter((b) => {
    const i = invaders.findIndex((inv) =>
      b.x > inv.x && b.x < inv.x + INVADER_SIZE &&
      b.y > inv.y && b.y < inv.y + INVADER_SIZE);
    if (i === -1) return true;
    const [hit] = invaders.splice(i, 1);
    explode(hit);
    return false;
  });
}

function explode(inv) {
  playSfx('explode');
  const cx = inv.x + INVADER_SIZE / 2;
  const cy = inv.y + INVADER_SIZE / 2;
  for (let i = 0; i < 60; i++) {
    const speed = random(20, 26);
    const angle = random(0, Math.PI * 2);
    particles.push({
      x: cx, y: cy,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 0.5,
      image: inv.image,
    });
  }
}

function updateParticles() {
  for (const p of particles) {
    p.x += p.vx;
    p.y += p.vy;
    p.vx *= 0.9;
    p.vy *= 0.9;
    p.size *= 0.91;
  }
  particles = particles.filter((p) => p.y > 0 && p.size > 0.01);
}

function initStars() {
  // Same density as the original 200 stars on a 1000×600 stage.
  const count = Math.round((200 * W * H) / (1000 * 600));
  stars = Array.from({ length: count }, () => ({
    x: random(0, W),
    y: random(0, H),
    scale: 250 / (250 + random(300, 2000)),
  }));
}

function updateStars() {
  for (const s of stars) {
    s.y += s.scale * 10;
    if (s.y > H) {
      s.y -= H;
      s.x = random(0, W);
    }
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);

  ctx.fillStyle = 'hsl(230, 30%, 60%)';
  for (const s of stars) ctx.fillRect(s.x, s.y, s.scale * 10, s.scale * 10);

  renderShip();
  if (state === PLAYING) {
    for (const inv of invaders) ctx.drawImage(inv.image, inv.x, inv.y);
  }
  renderBullets();
  renderParticles();
  renderText();
}

function renderShip() {
  ctx.save();
  ctx.translate(ship.x + ship.w / 2, ship.y + ship.h / 2);
  ctx.scale(1 / ship.yScale, ship.yScale);
  ctx.drawImage(ship.image, -ship.w / 2, -ship.h / 2);
  ctx.restore();
}

function renderBullets() {
  for (const b of bullets) {
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = `hsl(230, 50%, ${(i / 3) * 100}%)`;
      ctx.fillRect(b.x - 2, b.y - i * 8, 4, 8);
    }
  }
}

function renderParticles() {
  for (const p of particles) {
    const w = p.image.width * p.size;
    const h = p.image.height * p.size;
    ctx.drawImage(p.image, p.x - w / 2, p.y - h / 2, w, h);
  }
}

function renderText() {
  ctx.textAlign = 'center';

  if (state === PLAYING) {
    ctx.font = `32px ${FONT}`;
    ctx.fillStyle = '#fff';
    ctx.fillText(formatTime(now() - gameStart), W / 2, safeTop + 50);
    return;
  }

  if (state === WAITING) {
    flashingText('NĀKOTNE IR TAVĀS ROKĀS', H / 3, 47);
    // The PLAY button sits at H/2; the hint goes just under it.
    hint(isTouch
      ? 'VELC, LAI KUSTĒTOS · TURI, LAI ŠAUTU'
      : '← → KUSTĒTIES · ATSTARPE ŠAUT · 1–5 SPĒLĒTĀJS', H / 2 + 56 / scale);
    return;
  }

  flashingText('LŪDZU PACENTIES VAIRĀK', H * 0.28, 47);
  flashingText(`LAIKS: ${formatTime(gameTime)}, NOT GOOD ENOUGH`, H * 0.42, 53);
}

// Big pulsing message, shrunk to fit narrow screens.
function flashingText(text, y, size) {
  ctx.font = `${size}px ${FONT}`;
  const maxWidth = W * 0.92;
  const width = ctx.measureText(text).width;
  if (width > maxWidth) ctx.font = `${size * (maxWidth / width)}px ${FONT}`;
  ctx.fillStyle = `hsl(0, 0%, ${100 - ((frame * 2) % 100)}%)`;
  ctx.fillText(text, W / 2, y);
}

// Small static instruction line, ~13 screen pixels on any device.
function hint(text, y) {
  ctx.font = `${13 / scale}px Monaco, Menlo, monospace`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.fillText(text, W / 2, y);
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const keys = new Set();
const pointer = { id: null, lastX: 0, lastShot: 0 };

window.addEventListener('keydown', (e) => {
  unlockAudio();
  // Enter/space on a focused button belongs to that button.
  if ((e.code === 'Enter' || e.code === 'Space') && e.target.closest?.('button')) return;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
    e.preventDefault();
  }
  keys.add(e.code);
  if (e.repeat) return;

  if (e.code === 'Space' || e.code === 'ArrowUp') pressFire();
  else if (e.code === 'KeyM') toggleSound();
  else if (state !== PLAYING && e.key >= '1' && e.key <= String(images.length)) {
    selectPlayer(Number(e.key) - 1);
  } else if (state === GAMEOVER && (e.code === 'KeyS' || e.code === 'Enter')) {
    pressFire();
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

// Touch / mouse on the playfield: drag anywhere to steer (relative, so your
// thumb never covers the ship), hold to auto-fire, tap with a second finger for
// an extra shot. Starting and retrying only happen through the buttons.
canvas.addEventListener('pointerdown', (e) => {
  unlockAudio();
  if (state === PLAYING) shoot();
  if (pointer.id !== null) return;
  pointer.id = e.pointerId;
  pointer.lastX = e.clientX;
  try { canvas.setPointerCapture(e.pointerId); } catch { /* not capturable, fine */ }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerId !== pointer.id) return;
  if (state === PLAYING) ship.move(((e.clientX - pointer.lastX) / scale) * DRAG_GAIN);
  pointer.lastX = e.clientX;
});
const releasePointer = (e) => {
  if (e.pointerId === pointer.id) pointer.id = null;
};
canvas.addEventListener('pointerup', releasePointer);
canvas.addEventListener('pointercancel', releasePointer);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

for (const button of [playButton, retryButton]) {
  button.addEventListener('click', () => {
    unlockAudio();
    if (state === WAITING || canRetry()) startGame();
  });
}

soundButton.addEventListener('click', () => {
  unlockAudio();
  toggleSound();
});

images.forEach((img, i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'face';
  button.setAttribute('role', 'radio');
  button.setAttribute('aria-label', `Spēlētājs ${i + 1}`);
  button.append(img.cloneNode());
  button.addEventListener('click', () => {
    unlockAudio();
    selectPlayer(i);
  });
  picker.append(button);
});

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

let lastFrame = now();
let accumulator = 0;
let hiddenAt = 0;

function loop(time) {
  // Cap the catch-up so a long hitch doesn't fast-forward the game.
  accumulator += Math.min(time - lastFrame, 250);
  lastFrame = time;
  while (accumulator >= TICK_MS) {
    tick();
    accumulator -= TICK_MS;
  }
  render();
  requestAnimationFrame(loop);
}

// Pause the clock (and the song) when the tab is in the background.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = now();
  } else {
    if (state === PLAYING) gameStart += now() - hiddenAt;
    lastFrame = now();
    accumulator = 0;
  }
  applySound();
});

window.addEventListener('resize', resize);
resize();
selectPlayer(0);
ship.center();
setState(WAITING);
requestAnimationFrame(loop);
