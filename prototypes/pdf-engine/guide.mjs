/**
 * Map PDF text spans to page-relative boxes for connector routing and field captions.
 * @param {object} viewport - The viewport used to render the page.
 * @param {object} content - The text content returned by PDF.js.
 * @returns {object[]} Text and bounds of the visible spans.
 */
export function textBoxes(viewport, content) {
  return content.items.filter(item => item.str?.trim()).map(item => {
    // Project the baseline and font bounds through the same rotation as the page.
    const [a, b, c, d, x, y] = item.transform;
    const scale = item.width / (Math.hypot(a, b) || 1);
    const { ascent = .8, descent = -.2 } = content.styles[item.fontName] ?? {};
    const corners = [0, scale].flatMap(along => [ascent, descent].map(height =>
      viewport.convertToViewportPoint(x + a * along + c * height, y + b * along + d * height)
    ));
    const xs = corners.map(point => point[0]);
    const ys = corners.map(point => point[1]);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top, text: item.str };
  });
}

/**
 * Find a clear path from the paper's right edge to the selected field.
 * @param {object} target - The selected field's page-relative bounds.
 * @param {object[]} blockers - Other widget and text bounds in page coordinates.
 * @param {number} width - Page width in CSS pixels.
 * @param {number} height - Page height in CSS pixels.
 * @returns {{x:number, y:number}[]|undefined} Points in travel order, if unobstructed.
 */
export function guideRoute(target, blockers, width, height) {
  const right = target.left + target.width;
  const middle = target.top + target.height / 2;
  const endX = right - Math.min(target.width / 2, 14);
  const paths = [];
  if (width - right >= 8) paths.push([{ x: width, y: middle }, { x: right + 2, y: middle }]);

  // Try short detours below and above the field when its right edge has a neighbor.
  for (const offset of [7, 9, 12, 16, 22]) {
    for (const direction of [1, -1]) {
      const edge = target.top + (direction > 0 ? target.height : 0);
      const y = edge + offset * direction;
      if (y < 2 || y > height - 2) continue;
      paths.push([{ x: width, y }, { x: endX, y }, { x: endX, y: edge + 2 * direction }]);
    }
  }

  return paths.find(points => points.slice(1).every((point, index) => {
    // Allow room for the two-pixel stroke beside text and widget borders.
    const previous = points[index];
    const left = Math.min(previous.x, point.x) - 1;
    const right = Math.max(previous.x, point.x) + 1;
    const top = Math.min(previous.y, point.y) - 1;
    const bottom = Math.max(previous.y, point.y) + 1;
    return blockers.every(box =>
      right <= box.left || left >= box.left + box.width ||
      bottom <= box.top || top >= box.top + box.height
    );
  }));
}

/**
 * Pan the PDF with the mouse while preserving taps, keyboard clicks, and native touch scrolling.
 * @param {HTMLElement} viewport - Scrollable document pane containing the PDF and field buttons.
 */
export function attachPreviewDrag(viewport) {
  let gesture;
  let ignoreClick = false;

  viewport.addEventListener("pointerdown", event => {
    if (gesture) return;
    ignoreClick = false;
    if (event.pointerType !== "mouse" || event.button !== 0 ||
      (viewport.scrollHeight <= viewport.clientHeight && viewport.scrollWidth <= viewport.clientWidth)) return;

    // Keep the native scrollbar and touch gestures. Delay capture until the mouse moves.
    const bounds = viewport.getBoundingClientRect();
    if (event.clientX >= bounds.left + viewport.clientLeft + viewport.clientWidth ||
      event.clientY >= bounds.top + viewport.clientTop + viewport.clientHeight) return;
    event.preventDefault();
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY,
      left: viewport.scrollLeft, top: viewport.scrollTop, dragging: false };
  });

  viewport.addEventListener("pointermove", event => {
    if (gesture?.id !== event.pointerId) return;
    if (!(event.buttons & 1)) {
      finish(event);
      return;
    }
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.dragging) {
      // A small dead zone preserves ordinary field clicks.
      if (Math.hypot(dx, dy) < 5) return;
      gesture.dragging = true;
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add("is-dragging");
    }
    viewport.scrollLeft = gesture.left - dx;
    viewport.scrollTop = gesture.top - dy;
  });

  /** @param {PointerEvent} event - The end of the tracked pointer gesture. */
  function finish(event) {
    if (gesture?.id !== event.pointerId) return;
    ignoreClick = gesture.dragging;
    gesture = undefined;
    viewport.classList.remove("is-dragging");
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) viewport.addEventListener(type, finish);
  viewport.addEventListener("pointerleave", event => {
    if (!gesture?.dragging) finish(event);
  });
  viewport.addEventListener("click", event => {
    if (!ignoreClick || !event.detail) return;
    ignoreClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
}
