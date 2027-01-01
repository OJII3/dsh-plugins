window.__ModuleLoader__.load({
  id: "@ojii3/dsh-plugin-mobile-sidebar",
  factory(require) {
    'use strict';
    var module = { exports: {} };
    var exports = module.exports;
Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
// src/client/gesture-logic.ts
const SWIPE_OPEN_DISTANCE = 60;
const SWIPE_SLOP = 8;
const SWIPE_CLAIM_DISTANCE = 16;
const SWIPE_HORIZONTAL_RATIO = 1.5;
const SWIPE_OPEN_FRACTION = .5;
const SWIPE_FLING_VELOCITY = .35;
const SWIPE_VELOCITY_WINDOW_MS = 100;
function clampProgress(value) {
	return Math.min(1, Math.max(0, value));
}
function pruneSamples(samples, now) {
	while (samples.length > 2 && (samples[1]?.at ?? now) < now - 100) samples.shift();
}
function releaseVelocity(samples, now) {
	const last = samples.at(-1);
	const previous = samples.at(-2);
	if (last === void 0 || previous === void 0) return 0;
	if (now - last.at > 100 || last.at <= previous.at) return 0;
	return (last.x - previous.x) / (last.at - previous.at);
}
function drawerProgress(closing, dx, width) {
	if (width <= 0) return 0;
	return clampProgress(closing ? 1 + dx / width : dx / width);
}
function shouldToggleDrawer(closing, progress, velocity) {
	if (closing) return velocity <= -.35 || velocity < .35 && progress <= .5;
	return velocity >= .35 || velocity > -.35 && progress >= .5;
}
function shouldExpandRail(dx, dy) {
	return dx >= 60 && dx > Math.abs(dy) * 1.5;
}
function classifyMove(closing, dx, dy) {
	const horizontal = Math.abs(dx);
	const vertical = Math.abs(dy);
	if (vertical > horizontal && vertical > 8) return "vertical";
	const horizontalClaim = horizontal > 16 && horizontal > vertical * 1.5;
	if (closing) {
		if (dx > 8 && dx > vertical) return "opposite";
		return horizontalClaim && dx < 0 ? "claim" : "pending";
	}
	if (dx < -8 && -dx > vertical) return "opposite";
	return horizontalClaim && dx > 0 ? "claim" : "pending";
}

// src/client/gestures.ts
const SETTLE_TIMEOUT_MS = 250;
const IGNORED_TARGET_SELECTOR = "input, textarea, select, [contenteditable]:not([contenteditable=\"false\"]), [role=\"slider\"]";
function resolveSidebarElements(doc) {
	const sidebarSlot = doc.querySelector("[data-slot=\"sidebar\"]");
	const sidebarCol = sidebarSlot?.parentElement ?? null;
	if (sidebarSlot === null || sidebarCol === null) return null;
	const frame = sidebarCol.parentElement;
	if (frame === null) return null;
	let centerCol = frame.querySelector("[data-slot=\"main\"]")?.parentElement ?? null;
	while (centerCol !== null && centerCol !== frame && centerCol.parentElement !== frame) centerCol = centerCol.parentElement;
	if (centerCol === null || centerCol === frame) return null;
	return {
		frame,
		centerCol,
		sidebarCol,
		sidebarSlot,
		mask: frame.querySelector("[data-sidebar-mask]")
	};
}
function isElement(target) {
	return target !== null && typeof target === "object" && "nodeType" in target && target.nodeType === 1;
}
function containsTarget(boundary, target) {
	return target !== null && typeof target === "object" && "nodeType" in target && boundary.contains(target);
}
function isIgnoredTarget(target) {
	return isElement(target) && target.closest(IGNORED_TARGET_SELECTOR) !== null;
}
function findTouch(list, identifier) {
	return Array.from(list).find((touch) => touch.identifier === identifier);
}
function swipePansScroll(target, boundary, direction) {
	let node = isElement(target) ? target : null;
	while (node !== null && node !== boundary) {
		if (node.scrollWidth > node.clientWidth) {
			const overflowX = getComputedStyle(node).overflowX;
			if (overflowX === "auto" || overflowX === "scroll") {
				if (direction === 1 ? node.scrollLeft > 0 : node.scrollLeft < node.scrollWidth - node.clientWidth) return true;
			}
		}
		node = node.parentElement;
	}
	return false;
}
function installSidebarGestures(doc, layout) {
	const win = doc.defaultView;
	if (win === null) return () => {};
	const view = win;
	let gesture = null;
	let cancelSettling = null;
	const now = () => view.performance.now();
	const attachMove = () => {
		doc.addEventListener("touchmove", onTouchMove, { passive: false });
		doc.addEventListener("touchend", onTouchEnd);
		doc.addEventListener("touchcancel", onTouchCancel);
	};
	const detachMove = () => {
		doc.removeEventListener("touchmove", onTouchMove);
		doc.removeEventListener("touchend", onTouchEnd);
		doc.removeEventListener("touchcancel", onTouchCancel);
	};
	const stopNativeWatch = (current) => {
		current.nativeObserver?.disconnect();
		current.nativeObserver = null;
	};
	const abortGesture = () => {
		if (gesture !== null) stopNativeWatch(gesture);
		gesture = null;
		detachMove();
	};
	const applyStyles = (current, progress) => {
		current.sidebarCol.style.transition = "none";
		current.sidebarCol.style.visibility = "visible";
		current.sidebarCol.style.transform = `translateX(${(progress - 1) * 100}%)`;
		if (current.mask !== null) {
			current.mask.style.transition = "none";
			current.mask.style.opacity = String(progress);
		}
	};
	const restoreTransition = (current) => {
		current.sidebarCol.style.removeProperty("transition");
		current.mask?.style.removeProperty("transition");
	};
	const clearStyles = (current) => {
		current.sidebarCol.style.removeProperty("transition");
		current.sidebarCol.style.removeProperty("transform");
		current.sidebarCol.style.removeProperty("visibility");
		current.mask?.style.removeProperty("transition");
		current.mask?.style.removeProperty("opacity");
	};
	const settle = (current, toggle, wantOpen) => {
		cancelSettling?.();
		cancelSettling = null;
		restoreTransition(current);
		if (!toggle) {
			clearStyles(current);
			return;
		}
		const frame = current.frame;
		const stateMatches = () => !frame.hasAttribute("data-sidebar-collapsed") === wantOpen;
		let frameHandle = null;
		let timer = null;
		let observer = null;
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			if (frameHandle !== null) view.cancelAnimationFrame(frameHandle);
			if (timer !== null) view.clearTimeout(timer);
			observer?.disconnect();
			clearStyles(current);
			if (cancelSettling === finish) cancelSettling = null;
		};
		cancelSettling = finish;
		frameHandle = view.requestAnimationFrame(() => {
			frameHandle = null;
			if (!stateMatches()) layout.toggleSidebar();
			if (stateMatches()) {
				frameHandle = view.requestAnimationFrame(() => {
					frameHandle = null;
					finish();
				});
				return;
			}
			observer = new view.MutationObserver(() => {
				if (stateMatches()) finish();
			});
			observer.observe(frame, {
				attributes: true,
				attributeFilter: ["data-sidebar-collapsed"]
			});
			timer = view.setTimeout(finish, SETTLE_TIMEOUT_MS);
		});
	};
	function onTouchStart(event) {
		if (gesture !== null || event.touches.length > 1) return;
		const touch = event.changedTouches[0];
		if (touch === void 0) return;
		const elements = resolveSidebarElements(doc);
		if (elements === null) return;
		const { frame, centerCol, sidebarCol, sidebarSlot, mask } = elements;
		if (sidebarSlot.firstElementChild === null) return;
		const drawer = frame.hasAttribute("data-sidebar-drawer");
		const collapsed = frame.hasAttribute("data-sidebar-collapsed");
		let mode;
		if (drawer && !collapsed) {
			if (!containsTarget(sidebarCol, event.target) || isIgnoredTarget(event.target)) return;
			mode = "close-drawer";
		} else if (collapsed) {
			if (!containsTarget(centerCol, event.target) || isIgnoredTarget(event.target)) return;
			mode = drawer ? "open-drawer" : "open-rail";
		} else return;
		if (drawer && frame.hasAttribute("data-sidebar-instant")) frame.removeAttribute("data-sidebar-instant");
		cancelSettling?.();
		cancelSettling = null;
		const current = {
			identifier: touch.identifier,
			startX: touch.clientX,
			startY: touch.clientY,
			dragging: false,
			samples: [{
				x: touch.clientX,
				at: now()
			}],
			mode,
			frame,
			centerCol,
			sidebarCol,
			mask,
			target: event.target,
			width: sidebarCol.getBoundingClientRect().width,
			native: false,
			nativeObserver: null
		};
		if (drawer) {
			const observer = new view.MutationObserver(() => {
				if (!frame.hasAttribute("data-sidebar-swiping")) return;
				current.native = true;
				stopNativeWatch(current);
				restoreTransition(current);
			});
			observer.observe(frame, {
				attributes: true,
				attributeFilter: ["data-sidebar-swiping"]
			});
			current.nativeObserver = observer;
		}
		gesture = current;
		attachMove();
	}
	function onTouchMove(event) {
		const current = gesture;
		if (current === null || current.native) return;
		const touch = findTouch(event.changedTouches, current.identifier);
		if (touch === void 0) return;
		const dx = touch.clientX - current.startX;
		const dy = touch.clientY - current.startY;
		const closing = current.mode === "close-drawer";
		if (!current.dragging) {
			const intent = classifyMove(closing, dx, dy);
			if (intent === "vertical" || intent === "opposite") {
				abortGesture();
				return;
			}
			if (intent === "pending") return;
			if (swipePansScroll(current.target, closing ? current.sidebarCol : current.centerCol, closing ? -1 : 1)) {
				abortGesture();
				return;
			}
			current.dragging = true;
		}
		event.preventDefault();
		if (current.mode === "open-rail") return;
		const at = now();
		current.samples.push({
			x: touch.clientX,
			at
		});
		pruneSamples(current.samples, at);
		const width = current.sidebarCol.getBoundingClientRect().width;
		if (width <= 0) return;
		current.width = width;
		applyStyles(current, drawerProgress(closing, dx, width));
	}
	function onTouchEnd(event) {
		const current = gesture;
		if (current === null) return;
		const touch = findTouch(event.changedTouches, current.identifier);
		if (touch === void 0) return;
		gesture = null;
		detachMove();
		stopNativeWatch(current);
		if (current.native) return;
		const dx = touch.clientX - current.startX;
		const dy = touch.clientY - current.startY;
		if (current.mode === "open-rail") {
			if (current.dragging && shouldExpandRail(dx, dy)) settle(current, true, true);
			return;
		}
		if (!current.dragging) return;
		const closing = current.mode === "close-drawer";
		const progress = drawerProgress(closing, dx, current.width);
		const velocity = releaseVelocity(current.samples, now());
		settle(current, shouldToggleDrawer(closing, progress, velocity), !closing);
	}
	function onTouchCancel() {
		const current = gesture;
		if (current === null) return;
		gesture = null;
		detachMove();
		stopNativeWatch(current);
		if (current.native) return;
		if (current.dragging) settle(current, false, false);
	}
	doc.addEventListener("touchstart", onTouchStart, { passive: true });
	return () => {
		doc.removeEventListener("touchstart", onTouchStart);
		if (gesture !== null) {
			const current = gesture;
			gesture = null;
			detachMove();
			stopNativeWatch(current);
			if (current.dragging && !current.native) {
				restoreTransition(current);
				clearStyles(current);
			}
		}
		cancelSettling?.();
		cancelSettling = null;
	};
}

// src/client/style.ts
const FULL_WIDTH_MAX_PX = 480;
const STYLE_ATTRIBUTE = "data-dsh-mobile-sidebar";
function mobileSidebarStyle() {
	return `@media (max-width: ${480}px), (pointer: coarse) and (max-height: ${480}px) {
  [data-sidebar-drawer] > [data-sidebar-mask] + div { width: 100% !important; }
  [data-sidebar-drawer] [data-shortcut-modal="sidebar"] { width: 100% !important; }
}
@media (pointer: coarse) {
  [data-sidebar-drawer] > [data-sidebar-mask] + div { touch-action: pan-y pinch-zoom; }
  [data-sidebar-drawer]:not([data-sidebar-collapsed]) [data-sidebar-list-area] { overflow-y: auto !important; }
}`;
}
function installMobileSidebarStyle(doc) {
	const style = doc.createElement("style");
	style.setAttribute(STYLE_ATTRIBUTE, "");
	style.textContent = mobileSidebarStyle();
	(doc.head ?? doc.documentElement).appendChild(style);
	return () => {
		style.remove();
	};
}

// src/client/index.ts
const inject = ["layout"];
function apply(ctx) {
	if (typeof window === "undefined" || typeof document === "undefined") return;
	ctx.effect(() => installMobileSidebarStyle(document), "mobile-sidebar: style");
	ctx.effect(() => installSidebarGestures(document, ctx.layout), "mobile-sidebar: gestures");
}

exports.apply = apply;
exports.inject = inject;
    return module.exports;
  },
});
