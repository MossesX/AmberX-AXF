/* ------------------------------------------------------------------ windows */

/** Where a window is: the rectangle and the stacking order the windows engine gave it, and nothing else. */
function place(node, w) {
  for (const [side, value] of [['left', w.x], ['top', w.y], ['width', w.width], ['height', w.height]]) node.style.setProperty(side, `${Math.round(Number(value) || 0)}px`);
  node.style.setProperty('z-index', String(Math.round(Number(w.z) || 0)));
}

