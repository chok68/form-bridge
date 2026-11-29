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
 * Find a short orthogonal path from the visible right edge to the selected field.
 * @param {object} target - The selected field's page-relative bounds.
 * @param {object[]} blockers - Other widget and text bounds in page coordinates.
 * @param {number} width - Page width in CSS pixels.
 * @param {number} height - Page height in CSS pixels.
 * @param {object} [visible] - Visible page bounds in the same coordinate system.
 * @returns {{x:number, y:number}[]|undefined} Points in travel order, if unobstructed.
 */
export function guideRoute(target, blockers, width, height, visible = {}) {
  const right = target.left + target.width;
  const middle = target.top + target.height / 2;
  const leftBound = Math.max(0, visible.left ?? 0);
  const rightBound = Math.min(width, visible.right ?? width);
  const topBound = Math.max(0, visible.top ?? 0);
  const bottomBound = Math.min(height, visible.bottom ?? height);
  if (right < leftBound || target.left > rightBound || target.top > bottomBound ||
    target.top + target.height < topBound) return undefined;

  // Reserve space for the stroke beside printed text and other fields.
  const direct = [{ x: rightBound, y: middle }, { x: right + 2, y: middle }];
  if (right + 8 <= rightBound && middle >= topBound && middle <= bottomBound &&
    blockers.every(box => middle + 1 <= box.top || middle - 1 >= box.top + box.height ||
      direct[1].x - 1 >= box.left + box.width || rightBound + 1 <= box.left)) return direct;

  const bounds = { leftBound, rightBound, topBound, bottomBound };
  return searchGuideRoute(target, blockers, bounds, 2) ?? searchGuideRoute(target, blockers, bounds, 1);
}

/**
 * Search the visible page on a regular grid, with a finer pass for narrow gaps.
 * @param {object} target - Selected field bounds.
 * @param {object[]} blockers - Other fields and text rectangles.
 * @param {object} bounds - Visible page limits.
 * @param {number} step - Distance between adjacent grid points.
 */
function searchGuideRoute(target, blockers, { leftBound, rightBound, topBound, bottomBound }, step) {
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const cols = Math.floor((rightBound - leftBound) / step) + 1;
  const rows = Math.floor((bottomBound - topBound) / step) + 1;
  if (cols < 2 || rows < 2) return undefined;
  const xAt = col => rightBound - col * step;
  const yAt = row => topBound + row * step;
  const cells = new Int32Array(cols * rows);
  const queue = new Int32Array(cells.length);

  // Rasterize obstacle bounds with enough clearance between grid points.
  for (const box of [...blockers, target]) {
    const padding = box === target ? 0 : 1.25;
    const firstCol = Math.max(0, Math.ceil((rightBound - box.left - box.width - padding) / step));
    const lastCol = Math.min(cols - 1, Math.floor((rightBound - box.left + padding) / step));
    const firstRow = Math.max(0, Math.ceil((box.top - padding - topBound) / step));
    const lastRow = Math.min(rows - 1, Math.floor((box.top + box.height + padding - topBound) / step));
    if (firstCol > lastCol || firstRow > lastRow) continue;
    for (let row = firstRow; row <= lastRow; row++) cells.fill(-1, row * cols + firstCol, row * cols + lastCol + 1);
  }

  let count = 0;
  for (let row = 0; row < rows; row++) {
    const index = row * cols;
    if (cells[index]) continue;
    cells[index] = -2;
    queue[count++] = index;
  }

  // Search from every clear entry. Each step has the same cost, so the first reached edge is shortest on this grid.
  for (let head = 0; head < count; head++) {
    const index = queue[head];
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = xAt(col);
    const y = yAt(row);
    const withinRow = y >= target.top + Math.min(3, target.height / 3) && y <= bottom - Math.min(3, target.height / 3);
    const withinCol = x >= target.left + Math.min(3, target.width / 3) && x <= right - Math.min(3, target.width / 3);
    const tip = withinRow && x >= right + 2 && x < right + 2 + step ? { x: right + 1, y }
      : withinRow && x <= target.left - 2 && x > target.left - 2 - step ? { x: target.left - 1, y }
      : withinCol && y >= bottom + 2 && y < bottom + 2 + step ? { x, y: bottom + 1 }
      : withinCol && y <= target.top - 2 && y > target.top - 2 - step ? { x, y: target.top - 1 } : undefined;
    if (tip && blockers.every(box => {
      return Math.max(x, tip.x) + 1 <= box.left || Math.min(x, tip.x) - 1 >= box.left + box.width ||
        Math.max(y, tip.y) + 1 <= box.top || Math.min(y, tip.y) - 1 >= box.top + box.height;
    })) {
      return [...traceGuide(cells, index, cols, xAt, yAt), tip];
    }
    if (col + 1 < cols) visit(index + 1, index);
    if (row > 0) visit(index - cols, index);
    if (row + 1 < rows) visit(index + cols, index);
    if (col > 0) visit(index - 1, index);
  }

  /** @param {number} next - Neighbor index. @param {number} from - Its predecessor. */
  function visit(next, from) {
    if (cells[next]) return;
    cells[next] = from + 1;
    queue[count++] = next;
  }
}

/**
 * Trace the chosen route and retain only its entry, turns, and endpoint.
 * @param {Int32Array} cells - Predecessors indexed by grid position.
 * @param {number} index - Index of the field approach.
 * @param {number} cols - Grid width in cells.
 * @param {function(number):number} xAt - Map a column to page coordinates.
 * @param {function(number):number} yAt - Map a row to page coordinates.
 */
function traceGuide(cells, index, cols, xAt, yAt) {
  const points = [];
  let direction;
  // Walking backward lets consecutive segments in one direction collapse to a single line.
  while (true) {
    const previous = cells[index] - 1;
    const nextDirection = previous - index;
    if (nextDirection !== direction || previous < 0) {
      points.push({ x: xAt(index % cols), y: yAt(Math.floor(index / cols)) });
    }
    if (previous < 0) return points.reverse();
    direction = nextDirection;
    index = previous;
  }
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
