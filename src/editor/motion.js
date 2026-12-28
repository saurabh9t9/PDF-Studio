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

export function resetMotionElement(element) {
  if (!element) return;
  gsap.killTweensOf(element);
  gsap.set(element, { clearProps: 'transform,opacity,visibility,filter' });
}

export function animateToast(element, visible) {
  if (!element) return;
  gsap.killTweensOf(element);
  if (prefersReducedMotion()) {
    element.classList.toggle('show', visible);
    if (!visible) gsap.set(element, { clearProps: 'transform,opacity,visibility' });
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
      onComplete: () => {
        element.classList.remove('show');
        gsap.set(element, { clearProps: 'transform,opacity,visibility' });
      }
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

let themeRippleInFlight = false;
const THEME_TRANSITION_MS = 1800;
const BLOOM_BASE_PX = 460;

function animateThemeButtonDetent(originEl) {
  if (!originEl || prefersReducedMotion()) return;
  gsap.killTweensOf(originEl);
  gsap.fromTo(
    originEl,
    { scale: 0.93 },
    { scale: 1, duration: 0.72, ease: 'power3.out', clearProps: 'transform' }
  );
}

export function animateThemeTransition({ originEl, nextTheme, applyThemeFn }) {
  if (typeof applyThemeFn !== 'function') return;
  if (prefersReducedMotion() || typeof document === 'undefined' || typeof window === 'undefined') {
    applyThemeFn();
    return;
  }
  if (themeRippleInFlight) return;
  themeRippleInFlight = true;

  const isToDark = nextTheme === 'dark';
  const dirClass = isToDark ? 'is-theme-to-dark' : 'is-theme-to-light';
  const rect = originEl?.getBoundingClientRect();
  const cx = rect ? rect.left + rect.width / 2 : window.innerWidth - 60;
  const cy = rect ? rect.top + rect.height / 2 : 30;
  const maxR = Math.hypot(
    Math.max(cx, window.innerWidth - cx),
    Math.max(cy, window.innerHeight - cy)
  );
  const cxPx = `${cx.toFixed(1)}px`;
  const cyPx = `${cy.toFixed(1)}px`;
  const bloomEndScale = Math.max(2.6, (maxR * 2.2) / BLOOM_BASE_PX);

  const root = document.documentElement;
  const iconStack = originEl?.querySelector('.theme-icon-stack') || null;
  root.style.setProperty('--bloom-mid-scale', (bloomEndScale * 0.34).toFixed(3));
  root.style.setProperty('--bloom-end-scale', bloomEndScale.toFixed(3));

  const bloom = document.createElement('div');
  bloom.className = `theme-ambient-bloom ${isToDark ? 'to-dark' : 'to-light'}`;
  bloom.style.left = cxPx;
  bloom.style.top = cyPx;
  bloom.style.width = `${BLOOM_BASE_PX}px`;
  bloom.style.height = `${BLOOM_BASE_PX}px`;

  let cleaned = false;
  let safetyTimer = null;
  const cleanupRoot = () => {
    if (cleaned) return;
    cleaned = true;
    if (safetyTimer) clearTimeout(safetyTimer);
    bloom.remove();
    if (iconStack) iconStack.style.viewTransitionName = '';
    root.classList.remove('is-theme-rippling', 'is-theme-fading', 'is-theme-to-dark', 'is-theme-to-light');
    root.style.removeProperty('--bloom-mid-scale');
    root.style.removeProperty('--bloom-end-scale');
    themeRippleInFlight = false;
  };
  safetyTimer = window.setTimeout(cleanupRoot, THEME_TRANSITION_MS + 900);

  if (typeof document.startViewTransition === 'function') {
    root.classList.add('is-theme-rippling', dirClass);
    if (iconStack) iconStack.style.viewTransitionName = 'theme-icon';

    let transition;
    try {
      transition = document.startViewTransition(() => {
        applyThemeFn();
        bloom.style.viewTransitionName = 'theme-bloom';
        document.body.appendChild(bloom);
      });
    } catch {
      if (iconStack) iconStack.style.viewTransitionName = '';
      root.classList.remove('is-theme-rippling', dirClass);
      transition = null;
    }

    if (transition) {
      animateThemeButtonDetent(originEl);
      transition.finished.finally(cleanupRoot);
      return;
    }
  }

  // Fallback: unified 1.8s real CSS color cross-dissolve + feather ambient glow
  root.classList.add('is-theme-fading', dirClass);
  document.body.appendChild(bloom);
  animateThemeButtonDetent(originEl);

  requestAnimationFrame(() => {
    applyThemeFn();
  });

  const bloomAnim = bloom.animate(
    [
      { transform: 'translate3d(-50%, -50%, 0) scale(0.28)', opacity: 0, offset: 0 },
      { transform: `translate3d(-50%, -50%, 0) scale(${(bloomEndScale * 0.34).toFixed(3)})`, opacity: 0.78, offset: 0.28 },
      { transform: `translate3d(-50%, -50%, 0) scale(${bloomEndScale.toFixed(3)})`, opacity: 0, offset: 1 }
    ],
    {
      duration: THEME_TRANSITION_MS,
      easing: 'cubic-bezier(0.37, 0, 0.25, 1)',
      fill: 'forwards'
    }
  );

  bloomAnim.finished.finally(cleanupRoot);
}



