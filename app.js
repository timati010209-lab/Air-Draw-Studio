const video = document.querySelector("#cameraFeed");
const paintCanvas = document.querySelector("#paintCanvas");
const guideCanvas = document.querySelector("#guideCanvas");
const stage = document.querySelector("#stage");
const cameraButton = document.querySelector("#cameraButton");
const clearButton = document.querySelector("#clearButton");
const undoButton = document.querySelector("#undoButton");
const saveButton = document.querySelector("#saveButton");
const mirrorButton = document.querySelector("#mirrorButton");
const sizeSlider = document.querySelector("#sizeSlider");
const swatches = document.querySelector("#swatches");
const terminal = document.querySelector("#terminal");
const trackingDot = document.querySelector("#trackingDot");
const statusText = document.querySelector("#statusText");
const fpsText = document.querySelector("#fpsText");
const pointReadout = document.querySelector("#pointReadout");
const gestureReadout = document.querySelector("#gestureReadout");

const paintCtx = paintCanvas.getContext("2d", { willReadFrequently: false });
const guideCtx = guideCanvas.getContext("2d", { willReadFrequently: false });
const trackingCanvas = document.createElement("canvas");
const trackingCtx = trackingCanvas.getContext("2d", {
  alpha: false,
  desynchronized: true,
  willReadFrequently: false,
});

const TARGET_TRACKING_FPS = 60;
const TRACKING_WIDTH = 384;
const OBS_MODE = new URLSearchParams(window.location.search).get("obs") === "1";

const state = {
  color: "#f7f7f0",
  brushSize: 9,
  mirrored: true,
  running: false,
  tracking: false,
  drawing: false,
  mode: null,
  lastPoint: null,
  currentStroke: [],
  strokes: [],
  lostFrames: 0,
  idleFrames: 0,
  sizeGesture: {
    active: false,
    startDistance: 0,
    startSize: 9,
    lastLogAt: 0,
  },
  hands: null,
  rafId: 0,
  processingFrame: false,
  lastProcessAt: 0,
  processInterval: 1000 / TARGET_TRACKING_FPS,
  canvasScale: 1,
  frameCount: 0,
  fpsStartedAt: performance.now(),
};

function boot() {
  applyObsModeLayout();

  if (window.lucide) {
    window.lucide.createIcons();
  }

  resizeCanvases();
  video.classList.toggle("is-mirrored", state.mirrored);
  window.addEventListener("resize", resizeCanvases);
  cameraButton.addEventListener("click", toggleCamera);
  clearButton.addEventListener("click", clearPainting);
  undoButton.addEventListener("click", undoStroke);
  saveButton.addEventListener("click", saveComposite);
  mirrorButton.addEventListener("click", toggleMirror);
  sizeSlider.addEventListener("input", () => {
    setBrushSize(Number(sizeSlider.value), "slider");
  });
  swatches.addEventListener("click", selectColor);
  stage.addEventListener("pointerdown", startPointerDraw);
  stage.addEventListener("pointermove", movePointerDraw);
  window.addEventListener("pointerup", endPointerDraw);

  log("pointer fallback active");

  if (OBS_MODE) {
    window.setTimeout(() => {
      if (!state.running) {
        toggleCamera();
      }
    }, 400);
  }
}

function applyObsModeLayout() {
  document.body.classList.toggle("obs-mode", OBS_MODE);
  if (!OBS_MODE) return;

  document.querySelectorAll(".topbar, .code-panel, .console-panel, .live-badge").forEach((element) => {
    element.hidden = true;
  });
  document.querySelector(".app-shell").style.display = "block";
  document.querySelector(".viewport").style.height = "100vh";
  stage.style.height = "100vh";
}

async function toggleCamera() {
  if (state.running) {
    stopCamera();
    return;
  }

  try {
    setStatus("loading model", false);
    await ensureHands();

    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640, max: 640 },
        height: { ideal: 480, max: 480 },
        frameRate: { ideal: 60, max: 60 },
        facingMode: "user",
      },
      audio: false,
    });

    video.srcObject = stream;
    await video.play();
    state.running = true;
    cameraButton.classList.remove("primary");
    cameraButton.title = "Stop camera";
    cameraButton.setAttribute("aria-label", "Stop camera");
    cameraButton.innerHTML = '<i data-lucide="square"></i>';
    if (window.lucide) window.lucide.createIcons();
    setStatus("camera live", true);
    configureTrackingCanvas();
    log("camera stream connected");
    log(`tracking target: ${TARGET_TRACKING_FPS} fps`);
    analyzeLoop();
  } catch (error) {
    setStatus("camera blocked", false);
    log(`error: ${error.message}`);
  }
}

function stopCamera() {
  cancelAnimationFrame(state.rafId);
  const stream = video.srcObject;
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
  }
  video.srcObject = null;
  state.running = false;
  state.processingFrame = false;
  state.tracking = false;
  state.drawing = false;
  state.mode = null;
  state.lastPoint = null;
  resetSizeGesture();
  cameraButton.classList.add("primary");
  cameraButton.title = "Start camera";
  cameraButton.setAttribute("aria-label", "Start camera");
  cameraButton.innerHTML = '<i data-lucide="video"></i>';
  if (window.lucide) window.lucide.createIcons();
  clearGuide();
  setStatus("camera idle", false);
  log("camera stopped");
}

async function ensureHands() {
  if (state.hands) return;
  if (!window.Hands) {
    throw new Error("MediaPipe Hands did not load");
  }

  state.hands = new window.Hands({
    locateFile: (file) => `./assets/libs/mediapipe/hands/${file}`,
  });
  state.hands.setOptions({
    maxNumHands: 1,
    modelComplexity: 0,
    minDetectionConfidence: 0.58,
    minTrackingConfidence: 0.56,
  });
  state.hands.onResults(onHandResults);
}

function analyzeLoop(now = performance.now()) {
  if (!state.running) return;

  const canProcess =
    video.readyState >= 2 &&
    !state.processingFrame &&
    now - state.lastProcessAt >= state.processInterval;

  if (canProcess) {
    state.processingFrame = true;
    state.lastProcessAt = now;
    drawTrackingFrame();
    state.hands
      .send({ image: trackingCanvas })
      .then(updateFps)
      .catch((error) => log(`tracking error: ${error.message}`))
      .finally(() => {
        state.processingFrame = false;
      });
  }

  state.rafId = requestAnimationFrame(analyzeLoop);
}

function configureTrackingCanvas() {
  const videoWidth = video.videoWidth || 640;
  const videoHeight = video.videoHeight || 480;
  const ratio = videoHeight / videoWidth;
  trackingCanvas.width = TRACKING_WIDTH;
  trackingCanvas.height = Math.round(TRACKING_WIDTH * ratio);
  trackingCtx.imageSmoothingEnabled = false;
}

function drawTrackingFrame() {
  if (!trackingCanvas.width || !trackingCanvas.height) {
    configureTrackingCanvas();
  }
  trackingCtx.drawImage(video, 0, 0, trackingCanvas.width, trackingCanvas.height);
}

function onHandResults(results) {
  clearGuide();

  const hand = results.multiHandLandmarks && results.multiHandLandmarks[0];
  if (!hand) {
    state.tracking = false;
    state.lostFrames += 1;
    if (state.lostFrames > 5) {
      finishStroke();
      state.lastPoint = null;
      resetSizeGesture();
    }
    gestureReadout.textContent = "WAIT";
    pointReadout.textContent = "x: -- y: --";
    setStatus("searching hand", state.running);
    return;
  }

  const indexTip = hand[8];
  const indexPip = hand[6];
  const middleTip = hand[12];
  const middlePip = hand[10];
  const thumbTip = hand[4];
  const point = landmarkToStagePoint(indexTip);
  const thumbPoint = landmarkToStagePoint(thumbTip);
  const middlePoint = landmarkToStagePoint(middleTip);
  const erasePoint = {
    x: (point.x + middlePoint.x) / 2,
    y: (point.y + middlePoint.y) / 2,
  };
  const sizePoint = {
    x: (point.x + thumbPoint.x) / 2,
    y: (point.y + thumbPoint.y) / 2,
  };
  const thumbIndexDistance = normalizedDistance(indexTip, thumbTip);
  const indexUp = indexTip.y < indexPip.y - 0.018;
  const middleUp = middleTip.y < middlePip.y - 0.018;
  const pinch = thumbIndexDistance < 0.055;
  const shouldSize = indexUp && !middleUp && (pinch || state.sizeGesture.active);
  const shouldDraw = indexUp && !middleUp && !shouldSize;
  const shouldErase = indexUp && middleUp && !pinch;

  state.tracking = true;
  state.lostFrames = 0;
  pointReadout.textContent = `x: ${Math.round(point.x)} y: ${Math.round(point.y)}`;
  setStatus("tracking hand", true);
  drawGuide(hand, shouldSize ? sizePoint : shouldErase ? erasePoint : point, shouldDraw, shouldErase, shouldSize, pinch);

  if (shouldDraw) {
    state.idleFrames = 0;
    resetSizeGesture();
    gestureReadout.textContent = "DRAW";
    addBrushPoint(point, "draw");
  } else if (shouldErase) {
    state.idleFrames = 0;
    resetSizeGesture();
    gestureReadout.textContent = "ERASE";
    addBrushPoint(erasePoint, "erase");
  } else if (shouldSize) {
    state.idleFrames = 0;
    finishStroke();
    updateBrushSizeFromGesture(thumbIndexDistance);
    gestureReadout.textContent = `SIZE ${state.brushSize}`;
  } else {
    state.idleFrames += 1;
    resetSizeGesture();
    gestureReadout.textContent = pinch ? "PINCH" : "MOVE";
    if (state.idleFrames > 4) {
      finishStroke();
    }
  }
}

function addBrushPoint(point, mode = "draw") {
  if (state.mode && state.mode !== mode) {
    finishStroke();
  }

  const smoothed = state.lastPoint
    ? {
        x: state.lastPoint.x + (point.x - state.lastPoint.x) * 0.38,
        y: state.lastPoint.y + (point.y - state.lastPoint.y) * 0.38,
      }
    : point;
  const size = mode === "erase" ? Math.max(36, state.brushSize * 3.4) : state.brushSize;

  if (!state.drawing) {
    state.drawing = true;
    state.mode = mode;
    state.currentStroke = [{ ...smoothed, color: state.color, size, mode }];
    state.lastPoint = smoothed;
    return;
  }

  const previous = {
    ...state.lastPoint,
    color: state.color,
    size,
    mode,
  };
  const current = { ...smoothed, color: state.color, size, mode };
  const mid = {
    x: (state.lastPoint.x + smoothed.x) / 2,
    y: (state.lastPoint.y + smoothed.y) / 2,
  };
  paintSegment(previous, { ...current, x: mid.x, y: mid.y });

  state.currentStroke.push(current);
  state.lastPoint = smoothed;
}

function finishStroke() {
  if (state.currentStroke.length > 1) {
    state.strokes.push(state.currentStroke);
    if (state.strokes.length > 80) state.strokes.shift();
    log(`stroke saved: ${state.currentStroke.length} points`);
  }
  state.currentStroke = [];
  state.drawing = false;
  state.mode = null;
  state.lastPoint = null;
}

function drawGuide(hand, point, shouldDraw, shouldErase, shouldSize, pinch) {
  const wrist = landmarkToStagePoint(hand[0]);
  const indexBase = landmarkToStagePoint(hand[5]);
  const middleBase = landmarkToStagePoint(hand[9]);
  const thumbBase = landmarkToStagePoint(hand[2]);

  guideCtx.save();
  guideCtx.strokeStyle = "rgba(255,255,255,0.22)";
  guideCtx.lineWidth = 2;
  guideCtx.beginPath();
  guideCtx.moveTo(wrist.x, wrist.y);
  guideCtx.lineTo(indexBase.x, indexBase.y);
  guideCtx.lineTo(point.x, point.y);
  guideCtx.moveTo(wrist.x, wrist.y);
  guideCtx.lineTo(middleBase.x, middleBase.y);
  guideCtx.moveTo(wrist.x, wrist.y);
  guideCtx.lineTo(thumbBase.x, thumbBase.y);
  guideCtx.stroke();

  const guideColor = shouldSize ? "#ffd84d" : shouldErase ? "#ff365d" : shouldDraw ? state.color : "#ff365d";
  guideCtx.shadowColor = guideColor;
  guideCtx.shadowBlur = shouldDraw || shouldErase || shouldSize ? 14 : 8;
  guideCtx.strokeStyle = guideColor;
  guideCtx.lineWidth = shouldErase ? 3 : 4;
  guideCtx.beginPath();
  guideCtx.arc(
    point.x,
    point.y,
    shouldSize ? Math.max(12, state.brushSize) : shouldErase ? Math.max(18, state.brushSize * 1.9) : pinch ? 10 : 17,
    0,
    Math.PI * 2,
  );
  guideCtx.stroke();

  guideCtx.fillStyle = "rgba(255, 54, 93, 0.32)";
  guideCtx.beginPath();
  guideCtx.arc(point.x, point.y, 4, 0, Math.PI * 2);
  guideCtx.fill();
  guideCtx.restore();
}

function landmarkToStagePoint(landmark) {
  const width = paintCanvas.width / state.canvasScale;
  const height = paintCanvas.height / state.canvasScale;
  const videoWidth = video.videoWidth || 16;
  const videoHeight = video.videoHeight || 9;
  const videoRatio = videoWidth / videoHeight;
  const stageRatio = width / height;
  let drawnWidth = width;
  let drawnHeight = height;
  let offsetX = 0;
  let offsetY = 0;

  if (stageRatio > videoRatio) {
    drawnHeight = width / videoRatio;
    offsetY = (height - drawnHeight) / 2;
  } else {
    drawnWidth = height * videoRatio;
    offsetX = (width - drawnWidth) / 2;
  }

  const x = state.mirrored ? 1 - landmark.x : landmark.x;
  return {
    x: offsetX + x * drawnWidth,
    y: offsetY + landmark.y * drawnHeight,
  };
}

function normalizedDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function updateBrushSizeFromGesture(distance) {
  if (!state.sizeGesture.active) {
    state.sizeGesture.active = true;
    state.sizeGesture.startDistance = distance;
    state.sizeGesture.startSize = state.brushSize;
    return;
  }

  const delta = distance - state.sizeGesture.startDistance;
  const nextSize = state.sizeGesture.startSize + delta * 125;
  setBrushSize(nextSize, "gesture");
}

function resetSizeGesture() {
  state.sizeGesture.active = false;
}

function setBrushSize(value, source) {
  const min = Number(sizeSlider.min);
  const max = Number(sizeSlider.max);
  const nextSize = Math.max(min, Math.min(max, Math.round(value)));
  if (nextSize === state.brushSize) return;

  state.brushSize = nextSize;
  sizeSlider.value = String(nextSize);

  const now = performance.now();
  if (source !== "gesture" || now - state.sizeGesture.lastLogAt > 220) {
    log(`brush size: ${state.brushSize}px`);
    state.sizeGesture.lastLogAt = now;
  }
}

function resizeCanvases() {
  const rect = stage.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 1.35);
  state.canvasScale = ratio;
  [paintCanvas, guideCanvas].forEach((canvas) => {
    canvas.width = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  });
  if (state.strokes.length) {
    redrawStrokes();
  }
}

function clearGuide() {
  guideCtx.clearRect(0, 0, guideCanvas.width, guideCanvas.height);
}

function clearPainting() {
  state.strokes = [];
  state.currentStroke = [];
  state.lastPoint = null;
  state.mode = null;
  resetSizeGesture();
  paintCtx.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
  log("canvas cleared");
}

function undoStroke() {
  finishStroke();
  state.strokes.pop();
  redrawStrokes();
  log("undo stroke");
}

function redrawStrokes() {
  paintCtx.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
  state.strokes.forEach((stroke) => {
    for (let index = 1; index < stroke.length; index += 1) {
      const previous = stroke[index - 1];
      const current = stroke[index];
      paintSegment(previous, current);
    }
  });
}

function paintSegment(previous, current) {
  paintCtx.save();
  paintCtx.lineCap = "round";
  paintCtx.lineJoin = "round";
  paintCtx.lineWidth = current.size;
  paintCtx.globalCompositeOperation = current.mode === "erase" ? "destination-out" : "source-over";
  paintCtx.strokeStyle = current.mode === "erase" ? "rgba(0,0,0,1)" : current.color;
  paintCtx.shadowColor = current.mode === "erase" ? "transparent" : current.color;
  paintCtx.shadowBlur = current.mode === "erase" ? 0 : 8;
  paintCtx.beginPath();
  paintCtx.moveTo(previous.x, previous.y);
  paintCtx.lineTo(current.x, current.y);
  paintCtx.stroke();
  paintCtx.restore();
}

function saveComposite() {
  const output = document.createElement("canvas");
  output.width = paintCanvas.width;
  output.height = paintCanvas.height;
  const ctx = output.getContext("2d");
  ctx.fillStyle = "#030406";
  ctx.fillRect(0, 0, output.width, output.height);
  ctx.drawImage(paintCanvas, 0, 0);

  const anchor = document.createElement("a");
  anchor.download = `air-draw-${Date.now()}.png`;
  anchor.href = output.toDataURL("image/png");
  anchor.click();
  log("drawing exported");
}

function toggleMirror() {
  state.mirrored = !state.mirrored;
  video.classList.toggle("is-mirrored", state.mirrored);
  mirrorButton.classList.toggle("is-active", state.mirrored);
  log(`mirror: ${state.mirrored ? "on" : "off"}`);
}

function selectColor(event) {
  const button = event.target.closest(".swatch");
  if (!button) return;
  document.querySelectorAll(".swatch").forEach((swatch) => swatch.classList.remove("is-selected"));
  button.classList.add("is-selected");
  state.color = button.dataset.color;
  log(`color: ${state.color}`);
}

function setStatus(text, live) {
  statusText.textContent = text;
  trackingDot.classList.toggle("is-live", live);
}

function updateFps() {
  state.frameCount += 1;
  const now = performance.now();
  const elapsed = now - state.fpsStartedAt;
  if (elapsed >= 1000) {
    fpsText.textContent = `fps ${Math.round((state.frameCount * 1000) / elapsed)}`;
    state.frameCount = 0;
    state.fpsStartedAt = now;
  }
}

function log(message) {
  const line = document.createElement("div");
  line.textContent = `> ${message}`;
  terminal.append(line);
  while (terminal.children.length > 8) {
    terminal.firstElementChild.remove();
  }
}

function startPointerDraw(event) {
  if (state.running) return;
  stage.setPointerCapture(event.pointerId);
  state.drawing = true;
  state.mode = event.shiftKey ? "erase" : "draw";
  state.lastPoint = pointerPoint(event);
  const size = state.mode === "erase" ? Math.max(36, state.brushSize * 3.4) : state.brushSize;
  state.currentStroke = [{ ...state.lastPoint, color: state.color, size, mode: state.mode }];
  gestureReadout.textContent = state.mode === "erase" ? "ERASE" : "DRAW";
}

function movePointerDraw(event) {
  if (state.running || !state.drawing) return;
  addBrushPoint(pointerPoint(event), event.shiftKey ? "erase" : state.mode);
}

function endPointerDraw() {
  if (state.running) return;
  finishStroke();
  gestureReadout.textContent = "WAIT";
}

function pointerPoint(event) {
  const rect = stage.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
}

boot();
