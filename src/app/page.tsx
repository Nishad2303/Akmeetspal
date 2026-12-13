"use client";

import { motion, useMotionValueEvent, useReducedMotion, useScroll, useSpring, useTransform } from "framer-motion";
import { useCallback, useEffect, useRef, useState } from "react";

const FRAME_COUNT = 180;
const LOAD_BATCH_SIZE = 18;
const frameUrl = (index: number) => `/frames/ezgif-frame-${String(index + 1).padStart(3, "0")}.webp`;

type PendingFrame = {
  index: number;
  prefetch: boolean;
  active?: boolean;
  controller?: AbortController;
  promise: Promise<ImageBitmap | null>;
  resolve: (bitmap: ImageBitmap | null) => void;
};

export default function HomePage() {
  const trackRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<number, ImageBitmap>());
  const pending = useRef(new Map<number, PendingFrame>());
  const queue = useRef<PendingFrame[]>([]);
  const activeLoads = useRef(0);
  const currentFrame = useRef(0);
  const lastRequestedPair = useRef("0-0");
  const reducedMotion = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: trackRef, offset: ["start start", "end end"] });
  const scrubProgress = useSpring(scrollYProgress, { stiffness: 180, damping: 32, mass: 0.2, restDelta: 0.0005 });
  const titleOpacity = useTransform(scrollYProgress, [0, 0.06], [1, 0]);
  const closingOpacity = useTransform(scrubProgress, [0.985, 1], [0, 1]);
  const closingScale = useTransform(scrubProgress, [0.985, 1], [0.72, 1]);
  const [loaded, setLoaded] = useState(0);
  const [ready, setReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [entered, setEntered] = useState(false);
  const [leavingLoader, setLeavingLoader] = useState(false);

  const enterInvitation = useCallback(() => {
    if (!ready || leavingLoader) return;
    setLeavingLoader(true);
    window.setTimeout(() => setEntered(true), 850);
  }, [ready, leavingLoader]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    if (!entered) document.body.style.overflow = "hidden";
    else document.body.style.overflow = previousOverflow;
    return () => { document.body.style.overflow = previousOverflow; };
  }, [entered]);

  const pumpQueue = useCallback(() => {
    queue.current.sort((a, b) => {
      const distanceA = Math.abs(a.index - currentFrame.current);
      const distanceB = Math.abs(b.index - currentFrame.current);
      if (distanceA !== distanceB) return distanceA - distanceB;
      return Number(a.prefetch) - Number(b.prefetch);
    });

    while (activeLoads.current < 6 && queue.current.length) {
      const item = queue.current.shift();
      if (!item) break;
      activeLoads.current += 1;
      item.active = true;
      item.controller = new AbortController();
      fetch(frameUrl(item.index), { cache: "force-cache", signal: item.controller.signal })
        .then((response) => {
          if (!response.ok) throw new Error(`Frame ${item.index + 1} could not load`);
          return response.blob();
        })
        .then((blob) => createImageBitmap(blob))
        .then((bitmap) => {
          if (pending.current.get(item.index) !== item) {
            bitmap.close();
            return;
          }
          cache.current.set(item.index, bitmap);
          while (cache.current.size > 18) {
            const oldest = cache.current.keys().next().value;
            if (oldest === undefined) break;
            cache.current.get(oldest)?.close();
            cache.current.delete(oldest);
          }
          item.resolve(bitmap);
        })
        .catch(() => item.resolve(null))
        .finally(() => {
          if (pending.current.get(item.index) === item) pending.current.delete(item.index);
          activeLoads.current -= 1;
          pumpQueue();
        });
    }
  }, []);

  const loadFrame = useCallback((index: number, prefetch = false) => {
    const cached = cache.current.get(index);
    if (cached) return Promise.resolve(cached);
    const inFlight = pending.current.get(index);
    if (inFlight) {
      if (!prefetch) inFlight.prefetch = false;
      return inFlight.promise;
    }

    let resolve!: (bitmap: ImageBitmap | null) => void;
    const promise = new Promise<ImageBitmap | null>((done) => { resolve = done; });
    const item: PendingFrame = { index, prefetch, promise, resolve };
    pending.current.set(index, item);
    queue.current.push(item);
    pumpQueue();
    return promise;
  }, [pumpQueue]);

  const paint = useCallback((framePosition: number) => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { alpha: false });
    if (!canvas || !context) return;

    const safePosition = Math.max(0, Math.min(FRAME_COUNT - 1, framePosition));
    const lowerIndex = Math.floor(safePosition);
    const upperIndex = Math.ceil(safePosition);
    const blend = safePosition - lowerIndex;
    let lower = cache.current.get(lowerIndex);
    let upper = cache.current.get(upperIndex);
    if (!lower && upper) lower = upper;
    else if (lower && !upper) upper = lower;
    else if (!lower && !upper) {
      let nearestIndex = -1;
      let nearestDistance = Infinity;
      for (const cachedIndex of cache.current.keys()) {
        const distance = Math.abs(cachedIndex - safePosition);
        if (distance < nearestDistance) {
          nearestIndex = cachedIndex;
          nearestDistance = distance;
        }
      }
      if (nearestIndex < 0 || nearestDistance > 4) return;
      lower = cache.current.get(nearestIndex);
      upper = lower;
    }
    if (!lower || !upper) return;

    for (const index of new Set([lowerIndex, upperIndex])) {
      const bitmap = cache.current.get(index);
      if (bitmap) {
        cache.current.delete(index);
        cache.current.set(index, bitmap);
      }
    }

    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(window.innerWidth * ratio);
    const height = Math.round(window.innerHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const progress = safePosition / (FRAME_COUNT - 1);
    const start = [42, 91, 116];
    const end = [132, 94, 48];
    const color = start.map((value, channel) => Math.round(value + (end[channel] - value) * progress));
    context.fillStyle = `rgb(${color[0]} ${color[1]} ${color[2]})`;
    context.fillRect(0, 0, width, height);

    const draw = (bitmap: ImageBitmap, alpha: number) => {
      const scale = Math.min(width / bitmap.width, height / bitmap.height);
      const frameWidth = bitmap.width * scale;
      const frameHeight = bitmap.height * scale;
      context.globalAlpha = alpha;
      context.drawImage(bitmap, (width - frameWidth) / 2, (height - frameHeight) / 2, frameWidth, frameHeight);
    };
    if (lowerIndex === upperIndex || lower === upper) draw(lower, 1);
    else {
      draw(lower, 1 - blend);
      draw(upper, blend);
    }
    context.globalAlpha = 1;
  }, []);

  useMotionValueEvent(scrubProgress, "change", (progress) => {
    if (reducedMotion) return;
    const framePosition = Math.max(0, Math.min(FRAME_COUNT - 1, progress * (FRAME_COUNT - 1)));
    const index = Math.round(framePosition);
    const previousPosition = currentFrame.current;
    currentFrame.current = framePosition;
    paint(framePosition);
    const lowerIndex = Math.floor(framePosition);
    const upperIndex = Math.ceil(framePosition);
    const pair = `${lowerIndex}-${upperIndex}`;
    if (pair === lastRequestedPair.current) return;
    const direction = framePosition >= previousPosition ? 1 : -1;
    lastRequestedPair.current = pair;
    for (const [queuedIndex, item] of pending.current) {
      if (item.active || Math.abs(queuedIndex - index) <= 10) continue;
      pending.current.delete(queuedIndex);
      item.resolve(null);
    }
    queue.current = queue.current.filter((item) => pending.current.get(item.index) === item);
    pumpQueue();
    for (const neededIndex of new Set([lowerIndex, upperIndex])) {
      if (!cache.current.has(neededIndex)) {
        void loadFrame(neededIndex).then((bitmap) => { if (bitmap) paint(currentFrame.current); });
      }
    }
    for (let offset = 1; offset <= 10; offset += 1) {
      const neighbor = index + direction * offset;
      if (neighbor >= 0 && neighbor < FRAME_COUNT) void loadFrame(neighbor, true);
    }
    const behind = index - direction * 2;
    if (behind >= 0 && behind < FRAME_COUNT) void loadFrame(behind, true);
  });

  useEffect(() => {
    let cancelled = false;
    const prepare = async () => {
      const loadRequiredFrame = async (index: number) => {
        let bitmap = await loadFrame(index);
        if (!bitmap && !cancelled) {
          await new Promise((resolve) => window.setTimeout(resolve, 500));
          bitmap = await loadFrame(index);
        }
        return bitmap;
      };
      const first = await loadRequiredFrame(0);
      if (cancelled) return;
      if (!first) {
        setLoadFailed(true);
        return;
      }
      paint(0);
      if (reducedMotion) {
        const last = await loadRequiredFrame(FRAME_COUNT - 1);
        if (!cancelled) {
          if (!last) {
            setLoadFailed(true);
            return;
          }
          currentFrame.current = FRAME_COUNT - 1;
          lastRequestedPair.current = `${FRAME_COUNT - 1}-${FRAME_COUNT - 1}`;
          paint(currentFrame.current);
          setLoaded(FRAME_COUNT);
          setReady(true);
        }
        return;
      }

      setLoaded(1);
      for (let start = 1; start < FRAME_COUNT && !cancelled; start += LOAD_BATCH_SIZE) {
        const batch = Array.from({ length: Math.min(LOAD_BATCH_SIZE, FRAME_COUNT - start) }, (_, offset) => start + offset);
        const results = await Promise.all(batch.map(loadRequiredFrame));
        if (results.some((bitmap) => !bitmap)) {
          if (!cancelled) setLoadFailed(true);
          return;
        }
        if (!cancelled) setLoaded(start + batch.length);
      }
      if (!cancelled) {
        const openingFrames = Array.from({ length: LOAD_BATCH_SIZE }, (_, index) => index);
        const openingResults = await Promise.all(openingFrames.map(loadRequiredFrame));
        if (openingResults.some((bitmap) => !bitmap)) {
          setLoadFailed(true);
          return;
        }
      }
      if (!cancelled) {
        setReady(true);
      }
    };
    void prepare();
    const resize = () => paint(currentFrame.current);
    window.addEventListener("resize", resize);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", resize);
      cache.current.forEach((bitmap) => bitmap.close());
      cache.current.clear();
    };
  }, [loadFrame, paint, reducedMotion]);

  return (
    <main className="frame-page">
      <section className="frame-track" ref={trackRef} aria-label="Temple journey">
        <div className="frame-stage">
          <canvas ref={canvasRef} className="frame-canvas" role="img" aria-label="A continuous journey down a temple tower and into its glowing sanctum" />
          <motion.h1 className="opening-title" style={{ opacity: reducedMotion ? 1 : titleOpacity }}><span>Forever</span><span>begins</span><span>here</span></motion.h1>
          <motion.div className="closing-overlay-wrap" style={{ opacity: reducedMotion ? 1 : closingOpacity }}>
            <motion.div className="closing-overlay" style={{ scale: reducedMotion ? 1 : closingScale }}>
              <div className="closing-copy">
                <p className="closing-blessing">With the heavenly blessings of</p>
                <p className="closing-family">Smt. Anuradha J Hooli<br />&amp; Shri. Jinesh T Hooli</p>
                <p className="closing-invite">We joyfully invite you to be part of the wedding celebrations of</p>
                <div className="closing-person">
                  <h2>Akshay</h2>
                  <p>son of<br />Smt. Anuradha J Hooli<br />&amp; Shri. Jinesh T Hooli</p>
                </div>
                <p className="closing-and">&amp;</p>
                <div className="closing-person closing-person-last">
                  <h2>Pallavi</h2>
                  <p>daughter of<br />Smt. Shushila Devadiga<br />&amp; Shri Mahalinga Devadiga</p>
                </div>
              </div>
            </motion.div>
          </motion.div>
          {!entered && <div
            className={`frame-loader${leavingLoader ? " is-leaving" : ""}`}
            role={ready ? "button" : "status"}
            aria-live="polite"
            aria-label={ready ? "Tap to begin the wedding invitation" : "Loading the wedding invitation"}
            tabIndex={ready ? 0 : -1}
            onClick={enterInvitation}
            onKeyDown={(event) => {
              if (ready && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                enterInvitation();
              }
            }}
          >
            <div className="loader-content">
              <div className="loader-art-wipe" style={{ clipPath: `inset(${100 - (loaded / FRAME_COUNT) * 100}% 0 0 0)` }}>
                <img src="/invitation-loader.webp" alt="Akshay and Pallavi's illustrated wedding invitation" className="loader-art" />
              </div>
              <p className="loader-title">{loadFailed ? "Some frames could not load" : ready ? "Your invitation is ready" : "Preparing your invitation"}</p>
              <div className="loader-progress"><span style={{ width: `${Math.round((loaded / FRAME_COUNT) * 100)}%` }} /></div>
              <p className="loader-percent">{Math.round((loaded / FRAME_COUNT) * 100)}%</p>
              {ready && !loadFailed && <p className="loader-tap-prompt">Tap anywhere to begin</p>}
              {loadFailed && <button className="loader-retry" onClick={() => window.location.reload()}>Try again</button>}
            </div>
          </div>}
        </div>
      </section>
    </main>
  );
}
