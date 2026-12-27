import gsap from 'gsap';

export function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function revealElement(element, options = {}) {
  if (!element) return;
  if (prefersReducedMotion()) {
    gsap.set(element, { clearProps: 'transform,opacity,visibility' });
    return;
  }
  const { y = 14, scale = 0.985, duration = 0.28, delay = 0, ease = 'power3.out' } = options;
  gsap.fromTo(
    element,
    { autoAlpha: 0, y, scale },
    { autoAlpha: 1, y: 0, scale: 1, duration, delay, ease, clearProps: 'transform' }
  );
}

export function staggerChildren(container, selector = ':scope > *', options = {}) {
  if (!container) return;
  const targets = selector ? container.querySelectorAll(selector) : container.children;
  if (!targets.length) return;
  if (prefersReducedMotion()) {
    gsap.set(targets, { clearProps: 'transform,opacity,visibility' });
    return;
  }
  const { y = 12, x = 0, duration = 0.24, stagger = 0.03, delay = 0 } = options;
  gsap.fromTo(
    targets,
    { autoAlpha: 0, x, y },
    {
      autoAlpha: 1,
      x: 0,
      y: 0,
      duration,
      stagger: Math.min(stagger, 0.3 / Math.max(targets.length, 1)),
      delay,
      ease: 'power2.out',
      clearProps: 'transform'
    }
  );
}

export function animatePanelShow(element, fromX = 0, fromY = 18) {
  if (!element) return;
  if (prefersReducedMotion()) {
    element.classList.remove('hidden');
    gsap.set(element, { autoAlpha: 1, x: 0, y: 0, scale: 1 });
    return;
  }
  element.classList.remove('hidden');
  gsap.fromTo(
    element,
    { autoAlpha: 0, x: fromX, y: fromY, scale: 0.98 },
    { autoAlpha: 1, x: 0, y: 0, scale: 1, duration: 0.26, ease: 'power3.out', clearProps: 'transform' }
  );
}

export function animatePanelHide(element, onDone) {
  if (!element) {
    onDone?.();
    return;
  }
  if (prefersReducedMotion()) {
    element.classList.add('hidden');
    onDone?.();
    return;
  }
  gsap.to(element, {
    autoAlpha: 0,
    y: 10,
    scale: 0.98,
    duration: 0.18,
    ease: 'power2.in',
    onComplete: () => {
      element.classList.add('hidden');
      gsap.set(element, { clearProps: 'transform,opacity,visibility' });
      onDone?.();
    }
  });
}

export function animateWidth(element, percent) {
  if (!element) return;
  const clamped = Math.min(100, Math.max(0, percent));
  if (prefersReducedMotion()) {
    element.style.width = `${clamped}%`;
    return;
  }
  gsap.to(element, { width: `${clamped}%`, duration: 0.28, ease: 'power2.out' });
}

export function animateToast(element, visible) {
  if (!element) return;
  gsap.killTweensOf(element);
  if (prefersReducedMotion()) {
    element.classList.toggle('show', visible);
    return;
  }
  if (visible) {
    element.classList.add('show');
    gsap.fromTo(
      element,
      { autoAlpha: 0, y: 14, xPercent: -50 },
      { autoAlpha: 1, y: 0, xPercent: -50, duration: 0.22, ease: 'power3.out' }
    );
  } else {
    gsap.to(element, {
      autoAlpha: 0,
      y: 10,
      xPercent: -50,
      duration: 0.18,
      ease: 'power2.in',
      onComplete: () => element.classList.remove('show')
    });
  }
}

export function animateDialogOpen(dialog) {
  if (!dialog || prefersReducedMotion()) return;
  const panel = dialog.firstElementChild;
  if (!panel) return;
  gsap.fromTo(
    panel,
    { autoAlpha: 0, y: 14, scale: 0.98 },
    { autoAlpha: 1, y: 0, scale: 1, duration: 0.22, ease: 'power3.out', clearProps: 'transform' }
  );
}
