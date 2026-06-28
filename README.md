# Air Draw Studio

Browser-only portfolio demo for hand-tracked air drawing.

This public copy is self-contained: MediaPipe Hands and Lucide runtime files are stored locally in `assets/libs`. It does not require a backend, external CDN, API key, account, activation key or cloud service.

## Features

- Draw on Canvas with the index finger.
- Erase with index and middle fingers raised together.
- Change brush size with a thumb-index pinch gesture.
- Use color swatches, brush slider, undo, clear, mirror and PNG export controls.
- Use mouse or touch fallback when camera permission is unavailable.
- Use OBS-friendly fullscreen mode with `?obs=1`.

## Run

Use any static local server. A server is needed only because browsers restrict camera and WebAssembly loading from `file://`.

```powershell
python -m http.server 5173
```

Open:

```text
http://localhost:5173
```

## Privacy Notes

- The camera stream stays in the browser.
- No frames are uploaded anywhere.
- The original reference video was not included in this GitHub copy.

## Portfolio Notes

This project is useful as a frontend/Web API portfolio item: Canvas, WebRTC camera access, MediaPipe hand landmarks, gesture logic, responsive UI and export to PNG.
