// Canvas 2D renderer and asset loading for the browser.

/** Draw the current frame of a runtime into a 2D context sized to the application. */
export function renderRuntime(ctx, rt) {
  const W = rt.width;
  const H = rt.height;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = !rt.project.settings.pixelArt;
  ctx.globalAlpha = 1;
  ctx.fillStyle = rt.background || '#000';
  ctx.fillRect(0, 0, W, H);
  const layers = rt.frame.layers;
  const buckets = layers.map(() => []);
  for (const inst of rt.instances) {
    if (inst.dead || !inst.visible || inst.flashHidden) continue;
    (buckets[inst.layer] || buckets[0]).push(inst);
  }
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    if (layer.visible === false) continue;
    const list = buckets[li];
    list.sort((a, b) => a.z - b.z);
    // "Shake the display" moves every layer, the HUD included, by the same few pixels.
    const ox = Math.round(rt.camera.x * (layer.scrollX ?? 1)) + (rt.shakeX || 0);
    const oy = Math.round(rt.camera.y * (layer.scrollY ?? 1)) + (rt.shakeY || 0);
    ctx.save();
    ctx.translate(-ox, -oy);
    for (const inst of list) {
      const t = rt.typeOf(inst);
      if (!t || !t.runtime || !t.runtime.render) continue;
      // Skip what is far outside the view.
      const b = rt.bounds(inst);
      if (b.x2 < ox - 64 || b.x1 > ox + W + 64 || b.y2 < oy - 64 || b.y1 > oy + H + 64) continue;
      ctx.globalAlpha = inst.alpha ?? 1;
      try {
        t.runtime.render(ctx, inst, rt);
      } catch (e) {
        rt.error(`Drawing "${inst.def.name}": ${e.message}`);
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }
  ctx.restore();
}

/** Decode every image asset. Returns { images: Map(id -> HTMLImageElement), masks: Map(id -> mask) }. */
export async function loadImages(project) {
  const images = new Map();
  const masks = new Map();
  const jobs = Object.values(project.assets.images).map(async (a) => {
    if (!a.data) return;
    try {
      const img = await loadImage(a.data);
      images.set(a.id, img);
      masks.set(a.id, makeMask(img));
    } catch {
      /* a broken picture draws as a placeholder */
    }
  });
  await Promise.all(jobs);
  return { images, masks };
}

const imageCache = new Map();
export function loadImage(src) {
  if (imageCache.has(src)) return imageCache.get(src);
  const p = new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image failed to load'));
    img.src = src;
  });
  imageCache.set(src, p);
  if (imageCache.size > 2000) imageCache.delete(imageCache.keys().next().value);
  return p;
}

const maskCache = new WeakMap();
export function makeMask(img) {
  if (maskCache.has(img)) return maskCache.get(img);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, w, h).data;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) data[i] = px[i * 4 + 3] > 16 ? 1 : 0;
  const mask = { w, h, data };
  maskCache.set(img, mask);
  return mask;
}
