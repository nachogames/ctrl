/**
 * The see-through page covering one display. It draws the user's fading pointer
 * trail, the agent's cursor strokes, and its notepad card. It only redraws while
 * a trail is fading, so an idle overlay costs nothing.
 */
const OVERLAY_SCRIPT = String.raw`
const FADE_MS = 2600;
const bridge = window.screenCompanion;
const canvas = document.getElementById("trail");
const context = canvas.getContext("2d");
const labelsLayer = document.getElementById("labels");
const cardSlot = document.getElementById("card-slot");
const status = document.getElementById("status");
const clearButton = document.getElementById("clear");
let strokes = [];
let frame = 0;
let reportedRegions = "";

// Each stroke is drawn opaque on a hidden canvas, then composited once with transparency and glow,
// so overlapping segment ends never stack into darker beads.
const buffer = document.createElement("canvas");
const bufferContext = buffer.getContext("2d");

function resize() {
  const ratio = window.devicePixelRatio || 1;
  for (const target of [canvas, buffer]) {
    target.width = Math.round(innerWidth * ratio);
    target.height = Math.round(innerHeight * ratio);
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  bufferContext.setTransform(ratio, 0, 0, ratio, 0, 0);
}
addEventListener("resize", resize);
resize();

// The oldest part of a stroke narrows to a point. Fresh ink is full width and deep yellow; older ink thins to a point and pales.
function inkSegment(fromX, fromY, controlX, controlY, toX, toY, life, taper) {
  bufferContext.strokeStyle = "rgb(255, " + Math.round(196 + 44 * (1 - life)) + ", " + Math.round(110 * (1 - life)) + ")";
  bufferContext.lineWidth = 0.5 + 7.5 * Math.pow(life, 0.7) * taper;
  bufferContext.beginPath();
  bufferContext.moveTo(fromX, fromY);
  bufferContext.quadraticCurveTo(controlX, controlY, toX, toY);
  bufferContext.stroke();
}

function paint() {
  frame = 0;
  const now = performance.now();
  context.clearRect(0, 0, innerWidth, innerHeight);
  bufferContext.clearRect(0, 0, innerWidth, innerHeight);
  bufferContext.lineCap = "round";
  bufferContext.lineJoin = "round";
  let live = false;
  for (const stroke of strokes) {
    const points = stroke.filter((point) => now - point.t < FADE_MS);
    if (points.length === 0) continue;
    live = true;
    const life = (point) => 1 - (now - point.t) / FADE_MS;
    // Curves run between segment midpoints, with each recorded point as the control point.
    let fromX = points[0].x;
    let fromY = points[0].y;
    for (let index = 1; index < points.length; index++) {
      const point = points[index];
      const next = points[index + 1];
      const toX = next ? (point.x + next.x) / 2 : point.x;
      const toY = next ? (point.y + next.y) / 2 : point.y;
      const taper = Math.pow(Math.min(1, index / Math.max(4, points.length * 0.4)), 0.8);
      inkSegment(fromX, fromY, point.x, point.y, toX, toY, life(point), taper);
      fromX = toX;
      fromY = toY;
    }
  }
  if (live) {
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 0.85;
    context.shadowColor = "rgba(255, 190, 0, 0.5)";
    context.shadowBlur = 10 * (window.devicePixelRatio || 1);
    context.drawImage(buffer, 0, 0);
    context.restore();
    frame = requestAnimationFrame(paint);
  } else strokes = [];
}
function schedulePaint() {
  if (frame === 0) frame = requestAnimationFrame(paint);
}

function setStatus(text) {
  status.textContent = text || "";
  status.hidden = !text;
}

// The window lets every click through, and asking macOS to forward mouse moves makes the app below
// flicker its hover states. So the page reports where its controls are, and the desktop side
// takes the mouse only while the pointer is over one of them.
function reportRegions() {
  const regions = [];
  for (const node of document.querySelectorAll("[data-interactive]")) {
    if (node.hidden) continue;
    const box = node.getBoundingClientRect();
    if (box.width > 0 && box.height > 0)
      regions.push({ x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) });
  }
  const key = JSON.stringify(regions);
  if (key === reportedRegions) return;
  reportedRegions = key;
  bridge.act({ type: "regions", regions });
}
const regionWatcher = new ResizeObserver(reportRegions);

// Shift's cursor acts out a drawing step by step. A newer drawing or a clear bumps the token,
// which stops the playback in flight; every animation is finite, so idle costs nothing.
const SVG_NS = "http://www.w3.org/2000/svg";
const SKETCH_WIDTH = 400;
const SKETCH_HEIGHT = 240;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ink = document.getElementById("ink");
const cursor = document.getElementById("cursor");
let token = 0;
// Strokes Shift has reached in its spoken reply; each waits for its cue before it is drawn.
let cued = new Set();
let cueWaiter = null;
let cursorX = 0;
let cursorY = 0;
let lastPointer = null;
let parkTimer = 0;

function tween(ms, frame, my) {
  return new Promise((resolve) => {
    if (my !== token) return resolve(false);
    if (calm || ms <= 0) {
      frame(1);
      return resolve(true);
    }
    const start = performance.now();
    const tick = (now) => {
      if (my !== token) return resolve(false);
      const t = Math.min(1, (now - start) / ms);
      frame(t);
      if (t < 1) requestAnimationFrame(tick);
      else resolve(true);
    };
    requestAnimationFrame(tick);
  });
}
function pause(ms, my) {
  return new Promise((resolve) => setTimeout(() => resolve(my === token), calm ? 0 : ms));
}

function setCursor(x, y) {
  cursorX = x;
  cursorY = y;
  cursor.style.transform = "translate(" + (x - 2) + "px, " + (y - 2) + "px)";
}
function press(down) {
  cursor.classList.toggle("press", down);
}
function hideCursor() {
  clearTimeout(parkTimer);
  cursor.hidden = true;
  cursor.classList.remove("gone", "press");
}
function showCursor() {
  clearTimeout(parkTimer);
  if (cursor.hidden) {
    const from = lastPointer || { x: innerWidth / 2, y: innerHeight - 60 };
    setCursor(from.x + 36, from.y + 36);
    cursor.hidden = false;
  }
  cursor.classList.remove("gone");
}
// Done drawing: the cursor fades where it is, so it never sits on what it just marked.
function parkCursor(my) {
  parkTimer = setTimeout(() => {
    if (my === token) cursor.classList.add("gone");
  }, 150);
}
function moveCursor(x, y, my) {
  const fromX = cursorX;
  const fromY = cursorY;
  const distance = Math.hypot(x - fromX, y - fromY);
  if (distance < 2) return Promise.resolve(my === token);
  const normalX = -(y - fromY) / distance;
  const normalY = (x - fromX) / distance;
  const bend = Math.min(50, distance * 0.1);
  return tween(Math.min(800, 260 + distance * 0.4), (t) => {
    const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const arc = Math.sin(Math.PI * eased) * bend;
    setCursor(fromX + (x - fromX) * eased + normalX * arc, fromY + (y - fromY) * eased + normalY * arc);
  }, my);
}

function svgElement(tag, attributes) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const name in attributes) node.setAttribute(name, attributes[name]);
  return node;
}
function linePoints(x1, y1, x2, y2, count) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const points = [];
  for (let index = 0; index <= count; index++) {
    const t = index / count;
    points.push([x1 + dx * t, y1 + dy * t]);
  }
  return points;
}
function boxPoints(x1, y1, x2, y2) {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  return [
    ...linePoints(left, top, right, top, 12),
    ...linePoints(right, top, right, bottom, 8).slice(1),
    ...linePoints(right, bottom, left, bottom, 12).slice(1),
    ...linePoints(left, bottom, left, top + 2, 8).slice(1),
  ];
}
// The outline of a rounded box, clockwise from the top-left corner, dense enough to trace smoothly.
function framePoints(left, top, right, bottom, radius) {
  const r = Math.min(radius, (right - left) / 2, (bottom - top) / 2);
  const points = [];
  const side = (x1, y1, x2, y2) => {
    const steps = Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 6));
    for (let index = 1; index <= steps; index++)
      points.push([x1 + ((x2 - x1) * index) / steps, y1 + ((y2 - y1) * index) / steps]);
  };
  const corner = (cx, cy, from) => {
    for (let index = 1; index <= 8; index++) {
      const angle = from + (index / 8) * (Math.PI / 2);
      points.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
    }
  };
  points.push([left + r, top]);
  side(left + r, top, right - r, top);
  corner(right - r, top + r, -Math.PI / 2);
  side(right, top + r, right, bottom - r);
  corner(right - r, bottom - r, 0);
  side(right - r, bottom, left + r, bottom);
  corner(left + r, bottom - r, Math.PI / 2);
  side(left, bottom - r, left, top + r);
  corner(left + r, top + r, Math.PI);
  return points;
}
function ellipsePoints(x1, y1, x2, y2) {
  const centerX = (x1 + x2) / 2;
  const centerY = (y1 + y2) / 2;
  const radiusX = Math.abs(x2 - x1) / 2;
  const radiusY = Math.abs(y2 - y1) / 2;
  const points = [];
  for (let index = 0; index <= 64; index++) {
    const angle = -Math.PI / 2 + (index / 64) * Math.PI * 2;
    points.push([centerX + Math.cos(angle) * radiusX, centerY + Math.sin(angle) * radiusY]);
  }
  return points;
}
function arrowHead(points, size) {
  const [x2, y2] = points[points.length - 1];
  const [x1, y1] = points[Math.max(0, points.length - 4)];
  const angle = Math.atan2(y2 - y1, x2 - x1);
  return [
    [x2 + Math.cos(angle + 2.6) * size, y2 + Math.sin(angle + 2.6) * size],
    [x2, y2],
    [x2 + Math.cos(angle - 2.6) * size, y2 + Math.sin(angle - 2.6) * size],
  ];
}
function pathOf(points, count) {
  let d = "M" + points[0][0].toFixed(1) + " " + points[0][1].toFixed(1);
  for (let index = 1; index < count; index++)
    d += " L" + points[index][0].toFixed(1) + " " + points[index][1].toFixed(1);
  return d;
}
function lengthOf(points) {
  let total = 0;
  for (let index = 1; index < points.length; index++)
    total += Math.hypot(points[index][0] - points[index - 1][0], points[index][1] - points[index - 1][1]);
  return total;
}
const onScreen = (point) => point;

async function drawPath(parent, points, className, toScreen, my) {
  const start = toScreen(points[0]);
  if (!(await moveCursor(start[0], start[1], my))) return false;
  const path = svgElement("path", { class: className, d: pathOf(points, 1) });
  parent.append(path);
  press(true);
  let drawn = 1;
  const done = await tween(Math.min(1100, 220 + lengthOf(points) * 1.1), (t) => {
    const count = Math.max(1, Math.ceil(t * points.length));
    if (count === drawn) return;
    drawn = count;
    path.setAttribute("d", pathOf(points, count));
    const tip = toScreen(points[count - 1]);
    setCursor(tip[0], tip[1]);
  }, my);
  press(false);
  return done;
}

function floatLabel(text, x, y) {
  if (!text) return;
  const node = element("div", "ink-label", text);
  node.style.left = Math.min(innerWidth - 220, Math.max(8, x)) + "px";
  node.style.top = Math.min(innerHeight - 30, Math.max(8, y)) + "px";
  labelsLayer.append(node);
}

async function playStroke(stroke, my) {
  const left = Math.min(stroke.x, stroke.x2);
  const top = Math.min(stroke.y, stroke.y2);
  const width = Math.abs(stroke.x2 - stroke.x);
  const height = Math.abs(stroke.y2 - stroke.y);
  if (stroke.kind === "highlight") {
    const band = Math.max(16, height);
    if (!(await moveCursor(left, top + band * 0.6, my))) return false;
    const rect = svgElement("rect", { class: "highlight", x: left - 3, y: top - 2, width: 0, height: band + 4, rx: 6 });
    ink.append(rect);
    press(true);
    const done = await tween(Math.min(900, 280 + width * 0.9), (t) => {
      rect.setAttribute("width", String(width * t + 6));
      setCursor(left + width * t, top + band * 0.6);
    }, my);
    press(false);
    if (done) floatLabel(stroke.label, left, top + band + 8);
    return done && (await pause(120, my));
  }
  if (stroke.kind === "circle") {
    // A clean rounded box around the control, traced by the cursor, then filled faintly.
    const fill = svgElement("rect", { class: "frame-fill", x: left, y: top, width, height, rx: 8 });
    ink.append(fill);
    const points = framePoints(left, top, left + width, top + height, 8);
    if (!(await drawPath(ink, points, "frame", onScreen, my))) return false;
    fill.classList.add("shown");
    floatLabel(stroke.label, left, top + height + 8);
    return pause(120, my);
  }
  const points = linePoints(stroke.x, stroke.y, stroke.x2, stroke.y2, 28);
  if (!(await drawPath(ink, points, "pen", onScreen, my))) return false;
  if (stroke.kind === "arrow" && !(await drawPath(ink, arrowHead(points, 16), "pen", onScreen, my)))
    return false;
  floatLabel(stroke.label, stroke.x2 + 12, stroke.y2 + 8);
  return pause(120, my);
}

async function typeInto(node, text, my) {
  const box = node.getBoundingClientRect();
  if (!(await moveCursor(box.left + 4, box.top + 14, my))) return false;
  const typed = document.createTextNode("");
  const caret = element("span", "caret");
  node.append(typed, caret);
  const perCharacter = Math.min(30, 2600 / Math.max(1, text.length));
  let shown = 0;
  const done = await tween(text.length * perCharacter, (t) => {
    const count = Math.round(t * text.length);
    if (count === shown) return;
    shown = count;
    typed.data = text.slice(0, count);
    const at = caret.getBoundingClientRect();
    setCursor(at.right + 3, at.bottom - 2);
  }, my);
  caret.remove();
  typed.data = text;
  return done;
}

async function playSketch(sketch, shape, my) {
  const toScreen = (point) => {
    const box = sketch.getBoundingClientRect();
    const scale = box.width / SKETCH_WIDTH;
    return [box.left + point[0] * scale, box.top + point[1] * scale];
  };
  if (shape.kind === "text") {
    const start = toScreen([shape.x, shape.y]);
    if (!(await moveCursor(start[0], start[1], my))) return false;
    const node = svgElement("text", { class: "sketch-text", x: shape.x, y: shape.y });
    sketch.append(node);
    const text = shape.text || "";
    return tween(text.length * Math.min(45, 1200 / Math.max(1, text.length)), (t) => {
      node.textContent = text.slice(0, Math.round(t * text.length));
      const tip = toScreen([shape.x + node.getComputedTextLength(), shape.y]);
      setCursor(tip[0], tip[1]);
    }, my);
  }
  const x2 = shape.x2 ?? shape.x;
  const y2 = shape.y2 ?? shape.y;
  const points =
    shape.kind === "box"
      ? boxPoints(shape.x, shape.y, x2, y2)
      : shape.kind === "circle"
        ? ellipsePoints(shape.x, shape.y, x2, y2)
        : linePoints(shape.x, shape.y, x2, y2, 20);
  if (!(await drawPath(sketch, points, "pen", toScreen, my))) return false;
  return shape.kind !== "arrow" || drawPath(sketch, arrowHead(points, 9), "pen", toScreen, my);
}

function sketchHeight(shapes) {
  let bottom = 0;
  for (const shape of shapes) bottom = Math.max(bottom, shape.y, shape.y2 ?? 0);
  return Math.min(SKETCH_HEIGHT, bottom + 18);
}

function clearDrawing() {
  token++;
  const waiter = cueWaiter;
  cueWaiter = null;
  if (waiter) waiter();
  labelsLayer.replaceChildren();
  cardSlot.replaceChildren();
  ink.replaceChildren();
  clearButton.hidden = true;
  hideCursor();
  regionWatcher.disconnect();
  reportRegions();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The notepad sits on the side away from what Shift is pointing at.
function cardSide(drawing) {
  const xs = drawing.strokes.map((stroke) => (stroke.x + stroke.x2) / 2);
  if (xs.length === 0) return "left";
  const average = xs.reduce((sum, x) => sum + x, 0) / xs.length;
  return average < innerWidth / 2 ? "right" : "left";
}

async function playCard(drawing, my) {
  const { note, card: page, chips } = drawing;
  if (!note && !page && chips.length === 0) return true;
  const card = element("section", "card " + cardSide(drawing));
  card.dataset.interactive = "";
  const close = element("button", "close", "×");
  close.title = "Close";
  close.addEventListener("click", () => bridge.act({ type: "clear" }));
  card.append(close, element("div", "tab", "Shift"));
  const title = (note && note.title) || (page && page.title) || "";
  const heading = element("h1", "");
  if (title) card.append(heading);
  const text = element("p", "note-text");
  if (note && note.text) card.append(text);
  let sketch = null;
  if (note && note.sketch.length > 0) {
    sketch = svgElement("svg", { class: "sketch", viewBox: "0 0 " + SKETCH_WIDTH + " " + sketchHeight(note.sketch) });
    card.append(sketch);
  }
  let body = null;
  if (page) {
    body = element("iframe", "body");
    body.src = page.url;
    body.setAttribute("sandbox", "allow-scripts");
    body.style.height = Math.min(page.height, Math.round(innerHeight * 0.5)) + "px";
    card.append(body);
  }
  cardSlot.append(card);
  regionWatcher.observe(card);
  if (!(await pause(240, my))) return false;
  reportRegions();
  if (title && !(await typeInto(heading, title, my))) return false;
  if (note && note.text && !(await typeInto(text, note.text, my))) return false;
  if (sketch) for (const shape of note.sketch) if (!(await playSketch(sketch, shape, my))) return false;
  if (body) body.classList.add("shown");
  if (chips.length > 0) {
    const row = element("div", "chips");
    for (const chipText of chips) {
      const chip = element("button", "chip", chipText);
      chip.addEventListener("click", () => bridge.act({ type: "chip", text: chipText }));
      row.append(chip);
    }
    card.append(row);
  }
  return true;
}

function waitCue(index, my) {
  return new Promise((resolve) => {
    const check = () => {
      if (my !== token) return resolve(false);
      if (cued.has(index)) return resolve(true);
      cueWaiter = check;
    };
    check();
  });
}

async function draw(drawing) {
  clearDrawing();
  setStatus("");
  const my = token;
  clearButton.hidden = false;
  reportRegions();
  cued = new Set();
  for (let index = 0; index < drawing.strokes.length; index++) {
    if (!cued.has(index)) parkCursor(my);
    if (!(await waitCue(index, my))) return;
    showCursor();
    if (!(await playStroke(drawing.strokes[index], my))) return;
  }
  if (drawing.note || drawing.card) showCursor();
  if (!(await playCard(drawing, my))) return;
  parkCursor(my);
}

clearButton.addEventListener("click", () => bridge.act({ type: "clear" }));

bridge.onCommand((command) => {
  switch (command.type) {
    case "trail-start":
      strokes.push([]);
      clearDrawing();
      setStatus("Listening");
      break;
    case "trail-point": {
      lastPointer = { x: command.x, y: command.y };
      // A fully faded trail is dropped, so pointing again after a pause starts a new stroke.
      if (strokes.length === 0) strokes.push([]);
      const stroke = strokes[strokes.length - 1];
      stroke.push({ x: command.x, y: command.y, t: performance.now() });
      schedulePaint();
      break;
    }
    case "status":
      setStatus(command.text);
      break;
    case "draw":
      void draw(command.drawing);
      break;
    case "cue": {
      for (const index of command.indexes) cued.add(index);
      const waiter = cueWaiter;
      cueWaiter = null;
      if (waiter) waiter();
      break;
    }
    case "clear":
      clearDrawing();
      setStatus("");
      break;
  }
});
`;

const OVERLAY_STYLE = `
html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; cursor: default;
  font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; user-select: none; }
#trail { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; }
#status { position: fixed; top: 10px; left: 50%; transform: translateX(-50%); padding: 4px 12px;
  border-radius: 999px; background: rgba(20, 20, 20, 0.82); color: #ffd84d; font-weight: 600;
  letter-spacing: 0.02em; }
#clear { position: fixed; top: 46px; left: 50%; transform: translateX(-50%); padding: 4px 12px;
  border: 0; border-radius: 999px; background: rgba(250, 247, 238, 0.95); color: #2b2b2b;
  font: 600 12px -apple-system, sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.25); cursor: pointer; }
#ink { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.highlight { fill: rgba(255, 90, 54, 0.2); }
.pen { fill: none; stroke: #ff5a36; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.frame { fill: none; stroke: #ff5a36; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round;
  filter: drop-shadow(0 0 6px rgba(255, 90, 54, 0.75)); }
.frame-fill { fill: rgba(255, 90, 54, 0.08); opacity: 0; transition: opacity 180ms ease-out; }
.frame-fill.shown { opacity: 1; }
.sketch .pen { stroke: #2f2a22; stroke-width: 2.5; }
.sketch-text { font: 17px "Marker Felt", "Chalkboard SE", cursive; fill: #2f2a22; }
.ink-label { position: fixed; padding: 3px 8px; border-radius: 6px; background: #ff5a36; color: #fff;
  font-weight: 600; white-space: nowrap; animation: rise 200ms ease-out both; pointer-events: none; }
#cursor { position: fixed; left: 0; top: 0; z-index: 5; pointer-events: none; transition: opacity 220ms; }
#cursor.gone { opacity: 0; }
#cursor svg { display: block; transform-origin: 2px 2px; transition: transform 120ms;
  filter: drop-shadow(0 2px 3px rgba(0,0,0,.35)); }
#cursor.press svg { transform: scale(.82); }
.note-text { margin: 0 10px 8px; font: 18px "Noteworthy", "Marker Felt", cursive; color: #2b2620;
  white-space: pre-wrap; line-height: 1.35; }
.note-text:empty, .card h1:empty { min-height: 1.3em; }
.caret { display: inline-block; width: 2px; height: 1em; margin-left: 1px; vertical-align: -2px; background: #ff5a36; }
.sketch { display: block; width: 420px; margin: 2px 0 6px; overflow: visible; }
.body.shown { opacity: 1; }
.card.right { left: auto; right: 24px; }
.card { position: fixed; left: 24px; bottom: 24px; width: 440px; box-sizing: border-box;
  max-height: calc(100vh - 48px); overflow-y: auto;
  padding: 26px 10px 12px; border-radius: 10px; color: #2b2620;
  background-color: #fbf6e6;
  background-image: linear-gradient(rgba(120,100,60,.07) 1px, transparent 1px),
    linear-gradient(90deg, rgba(120,100,60,.07) 1px, transparent 1px);
  background-size: 22px 22px; border: 1px solid #ddd2b4;
  box-shadow: 0 18px 50px rgba(0,0,0,.35); animation: rise 260ms ease-out both; }
@keyframes rise { from { opacity: 0; transform: translateY(14px); } }
.tab { position: absolute; top: 0; left: 0; right: 0; height: 20px; border-radius: 10px 10px 0 0;
  background: #ece3c8; color: #7a6d4f; font-size: 11px; text-align: center; line-height: 20px; }
.card h1 { margin: 4px 10px 8px; font: 26px "Marker Felt", "Chalkboard SE", "Comic Sans MS", cursive;
  color: #24201a; }
.body { display: block; width: 420px; border: 0; background: transparent; opacity: 0; transition: opacity 300ms; }
.close { position: absolute; top: 1px; right: 6px; border: 0; background: none; color: #7a6d4f;
  font-size: 16px; line-height: 18px; cursor: pointer; z-index: 1; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 10px 0; }
.chip { border: 1px solid #e0c35c; border-radius: 999px; padding: 5px 11px; background: #fff3c4;
  color: #4a3b06; font: 600 12px -apple-system, sans-serif; cursor: pointer; }
.chip:hover { background: #ffe991; }
`;

export const SCREEN_COMPANION_OVERLAY_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-src http: https:;">
<style>${OVERLAY_STYLE}</style></head>
<body>
<canvas id="trail"></canvas>
<svg id="ink"></svg>
<div id="labels"></div>
<div id="card-slot"></div>
<div id="cursor" hidden><svg width="17" height="18" viewBox="0 0 17 18"><path d="M2.4 2.2 Q2 1.8 2.5 2 L14.6 8.6 Q15.3 9 14.5 9.3 L9.6 10.7 Q9.1 10.9 8.9 11.4 L6.9 16 Q6.5 16.8 6.3 16 Z" fill="#ff5a36" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg></div>
<div id="status" hidden></div>
<button id="clear" data-interactive hidden>× Clear</button>
<script>${OVERLAY_SCRIPT}</script>
</body></html>`;
