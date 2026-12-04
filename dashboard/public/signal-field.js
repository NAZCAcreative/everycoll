'use strict';

(() => {
  const canvas = document.getElementById('signalField');
  const context = canvas?.getContext('2d');
  if (!context) return;

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const frameInterval = 1000 / 30;
  const tau = Math.PI * 2;
  let width = 0, height = 0, band = 0, steps = 0, threadCount = 0;
  let centers, spreads, folds, wireColor;
  let phase = 0, previousTime = 0, frame = 0;

  // Each column is a cross-section of the same twisting ribbon. All filaments
  // and travelling pulses share its shape so the light stays on the wire.
  function shape() {
    const sway = 0.13 * Math.sin(phase * 0.23);
    for (let column = 0; column <= steps; column++) {
      const x = column / steps;
      const twist = tau * (1.31 * x + 0.17) + 0.45 * Math.sin(phase * 0.22);
      const sweep = 0.42 + 0.19 * Math.cos(tau * x - 0.55 + sway)
        + 0.12 * Math.sin(tau * 1.66 * x + 0.5 - 0.3 * Math.sin(phase * 0.18));
      centers[column] = height - band * sweep;
      spreads[column] = band * (0.26 * Math.sin(twist) + 0.045 * Math.sin(2.3 * twist));
      folds[column] = band * (0.15 * Math.cos(twist) + 0.035 * Math.cos(2 * twist));
    }
  }

  function wireY(column, lane) {
    return centers[column] + lane * spreads[column] + (1 - lane * lane) * folds[column];
  }

  function yAtPixel(x, lane) {
    const sample = Math.max(0, Math.min(steps, x / width * steps));
    const start = Math.min(Math.floor(sample), steps - 1);
    const a = wireY(start, lane);
    return a + (wireY(start + 1, lane) - a) * (sample - start);
  }

  function drawPulse(lane, position) {
    const length = Math.min(32, width * 0.035);
    const end = position * (width + length) - length;
    // Four short, progressively brighter segments form a fading pulse tail.
    context.strokeStyle = '#e2ffa6';
    context.lineWidth = 1.15;
    for (let segment = 0; segment < 4; segment++) {
      const x = end + length * segment / 4;
      const next = end + length * (segment + 1) / 4;
      context.globalAlpha = (segment + 1) * 0.20;
      context.beginPath();
      context.moveTo(x, yAtPixel(x, lane));
      context.lineTo(next, yAtPixel(next, lane));
      context.stroke();
    }
  }

  function draw() {
    if (!width || !height) return;
    shape();
    context.clearRect(0, height - band * 1.2, width, band * 1.2 + 1);
    for (let index = 0; index < threadCount; index++) {
      const lane = 2 * index / (threadCount - 1) - 1;
      const bright = index === 2 || index === threadCount - 2;
      context.beginPath();
      context.moveTo(0, wireY(0, lane));
      for (let column = 1; column <= steps; column++) {
        context.lineTo(width * column / steps, wireY(column, lane));
      }
      context.strokeStyle = wireColor;
      context.lineWidth = bright ? 1 : 0.65;
      context.globalAlpha = bright ? 0.78 : 0.21 + (1 - lane * lane) * 0.18;
      context.stroke();
    }
    drawPulse(2 * 2 / (threadCount - 1) - 1, (0.12 + phase * 0.049) % 1);
    drawPulse(2 * (threadCount - 2) / (threadCount - 1) - 1, (0.71 + phase * 0.037) % 1);
    context.globalAlpha = 1;
  }

  function tick(now) {
    const elapsed = now - previousTime;
    if (elapsed >= frameInterval) {
      phase += Math.min(elapsed, 100) / 1000;
      previousTime = now;
      draw();
    }
    frame = requestAnimationFrame(tick);
  }

  function syncMotion() {
    cancelAnimationFrame(frame);
    if (document.hidden || !width || !height) return;
    if (motion.matches) phase = 0;
    draw();
    if (!motion.matches) {
      previousTime = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const mobile = width < 700;
    const scale = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    band = Math.min(height * (mobile ? 0.14 : 0.26), 280);
    steps = Math.max(48, Math.min(250, Math.ceil(width / 8)));
    threadCount = mobile ? 26 : 46;
    centers = new Float32Array(steps + 1);
    spreads = new Float32Array(steps + 1);
    folds = new Float32Array(steps + 1);
    wireColor = context.createLinearGradient(0, 0, width, 0);
    wireColor.addColorStop(0, '#9bdf99');
    wireColor.addColorStop(0.25, '#c8fa80');
    wireColor.addColorStop(0.53, '#608b74');
    wireColor.addColorStop(0.78, '#bded87');
    wireColor.addColorStop(1, '#749c86');
    syncMotion();
  }

  resize();
  new ResizeObserver(resize).observe(canvas);
  document.addEventListener('visibilitychange', syncMotion);
  motion.addEventListener('change', syncMotion);
})();
