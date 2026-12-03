// Background PNG decoding for the iPhone path (see png.js decodePngInWorker).
import { decodePng, shrinkToFit } from './png.js';

self.onmessage = async (e) => {
  const { id, buf, max } = e.data;
  try {
    const img = await decodePng(buf);
    if (!img) { self.postMessage({ id, error: 'unsupported' }); return; }
    const out = shrinkToFit(img, max);
    self.postMessage({ id, img: out }, [out.data.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
