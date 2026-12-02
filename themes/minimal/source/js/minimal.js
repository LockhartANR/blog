(() => {
  function setupImageZoom(surface, image) {
    let zoomed = false;
    let x = 0;
    let y = 0;
    let drag;
    let dragged = false;

    function zoomGeometry() {
      const { left, top, width, height } = surface.getBoundingClientRect();
      const fit = Math.min(width / image.naturalWidth, height / image.naturalHeight);
      if (!Number.isFinite(fit) || fit === 0) return;
      const scale = Math.max(2.5, 1 / fit);
      const limitX = Math.max(0, (image.naturalWidth * fit * scale - width) / 2);
      const limitY = Math.max(0, (image.naturalHeight * fit * scale - height) / 2);
      return { scale, limitX, limitY, centerX: left + width / 2, centerY: top + height / 2 };
    }

    function pan(nextX, nextY, geometry = zoomGeometry()) {
      if (!geometry) return;
      const { scale, limitX, limitY } = geometry;
      x = Math.max(-limitX, Math.min(limitX, nextX));
      y = Math.max(-limitY, Math.min(limitY, nextY));
      image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    }

    function reset() {
      zoomed = false;
      x = y = 0;
      drag = undefined;
      dragged = false;
      surface.setAttribute('aria-pressed', 'false');
      surface.classList.remove('is-dragging');
      image.style.removeProperty('transform');
    }

    surface.addEventListener('click', event => {
      if ((event.detail && dragged) || !image.complete || !image.naturalWidth) return;
      if (zoomed) {
        reset();
        return;
      }
      const geometry = zoomGeometry();
      if (!geometry) return;
      const { scale, centerX, centerY } = geometry;
      const offsetX = event.detail ? centerX - event.clientX : 0;
      const offsetY = event.detail ? centerY - event.clientY : 0;
      zoomed = true;
      surface.setAttribute('aria-pressed', 'true');
      pan(offsetX * (scale - 1), offsetY * (scale - 1), geometry);
    });

    surface.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      dragged = false;
      if (!zoomed) return;
      drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x, y };
      surface.setPointerCapture(event.pointerId);
    });
    surface.addEventListener('pointermove', event => {
      if (drag?.pointerId !== event.pointerId) return;
      const deltaX = event.clientX - drag.startX;
      const deltaY = event.clientY - drag.startY;
      if (!dragged && Math.hypot(deltaX, deltaY) < 5) return;
      dragged = true;
      surface.classList.add('is-dragging');
      pan(drag.x + deltaX, drag.y + deltaY);
    });
    surface.addEventListener('lostpointercapture', event => {
      if (drag?.pointerId !== event.pointerId) return;
      drag = undefined;
      surface.classList.remove('is-dragging');
    });
    new ResizeObserver(() => {
      if (zoomed) pan(x, y);
    }).observe(surface);
    return reset;
  }

  const html = document.documentElement;
  const toggle = document.querySelector('.theme-toggle');
  const preference = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => html.dataset.theme === 'dark' || (!html.dataset.theme && preference.matches);
  const label = () => { toggle.setAttribute('aria-pressed', String(isDark())); toggle.setAttribute('aria-label', isDark() ? '切换到浅色外观' : '切换到深色外观'); };
  if (toggle) {
    toggle.hidden = false;
    label();
    toggle.addEventListener('click', () => {
      html.dataset.theme = isDark() ? 'light' : 'dark';
      try { localStorage.setItem('lockhart-theme', html.dataset.theme); } catch {}
      label();
    });
    preference.addEventListener('change', label);
  }
  const dialog = document.querySelector('.image-viewer');
  if (dialog && typeof dialog.showModal === 'function') {
    let opener;
    const preview = dialog.querySelector('img');
    const resetZoom = setupImageZoom(dialog.querySelector('.image-zoom'), preview);
    const caption = dialog.querySelector('.image-caption');
    const original = dialog.querySelector('.image-original');
    document.querySelectorAll('.prose img').forEach((image, index) => {
      image.decoding = 'async';
      if (index > 0) image.loading = 'lazy';
      if (image.closest('a, button')) return;
      const parent = image.parentElement;
      const figure = document.createElement('figure');
      figure.className = 'post-figure';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'image-open';
      button.setAttribute('aria-label', '放大图片：' + (image.alt || '文章配图'));
      if (parent.tagName === 'P' && parent.childNodes.length === 1) parent.replaceWith(figure);
      else image.before(figure);
      button.append(image);
      figure.append(button);
      if (image.alt) { const text = document.createElement('figcaption'); text.textContent = image.alt; figure.append(text); }
      button.addEventListener('click', () => {
        opener = button;
        const source = image.currentSrc || image.src;
        resetZoom();
        preview.src = source;
        preview.alt = image.alt;
        original.href = source;
        caption.textContent = image.alt;
        caption.hidden = !image.alt;
        dialog.showModal();
      });
    });
    dialog.querySelector('.image-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', e => { if (e.target === dialog) { const r = dialog.getBoundingClientRect(); if(e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close(); } });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      resetZoom();
      preview.removeAttribute('src');
      opener?.focus({ preventScroll: true });
    });
  }
  document.querySelectorAll('.prose table').forEach(table => {
    if (table.closest('figure.highlight')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'table-scroll'; table.before(wrapper); wrapper.append(table);
  });
})();

