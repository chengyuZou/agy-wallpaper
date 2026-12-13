const MAX_THUMBNAIL_WIDTH_PX = 480;
const THUMBNAIL_JPEG_QUALITY = 0.82;
const VIDEO_CAPTURE_TIMEOUT_MS = 4000;

function computeScaledDimensions(
  naturalWidth: number,
  naturalHeight: number,
): { readonly width: number; readonly height: number } {
  if (naturalWidth <= MAX_THUMBNAIL_WIDTH_PX) {
    return { width: naturalWidth, height: naturalHeight };
  }

  const scale = MAX_THUMBNAIL_WIDTH_PX / naturalWidth;
  return {
    width: MAX_THUMBNAIL_WIDTH_PX,
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

function renderSourceToJpegBlob(
  source: CanvasImageSource,
  naturalWidth: number,
  naturalHeight: number,
): Promise<Blob | null> {
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return Promise.resolve(null);
  }

  const { width, height } = computeScaledDimensions(naturalWidth, naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return Promise.resolve(null);
  }

  ctx.drawImage(source, 0, 0, width, height);

  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', THUMBNAIL_JPEG_QUALITY);
  });
}

async function generateImageThumbnail(file: File): Promise<Blob | null> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = objectUrl;

    await new Promise<void>((resolve, reject) => {
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => reject(new Error('Failed to decode image.')), {
        once: true,
      });
    });

    return await renderSourceToJpegBlob(img, img.naturalWidth, img.naturalHeight);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function generateVideoThumbnail(file: File): Promise<Blob | null> {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Video thumbnail capture timed out.'));
      }, VIDEO_CAPTURE_TIMEOUT_MS);

      const finish = (error?: Error) => {
        clearTimeout(timer);
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };

      video.addEventListener(
        'loadeddata',
        () => {
          // Seek slightly past 0s when possible so black intro frames are avoided.
          const seekTarget =
            Number.isFinite(video.duration) && video.duration > 0.3
              ? Math.min(0.5, video.duration * 0.1)
              : 0;

          if (seekTarget > 0) {
            video.addEventListener('seeked', () => finish(), { once: true });
            video.currentTime = seekTarget;
          } else {
            finish();
          }
        },
        { once: true },
      );

      video.addEventListener(
        'error',
        () => finish(new Error('Video codec is unsupported for thumbnail capture.')),
        { once: true },
      );
    });

    return await renderSourceToJpegBlob(video, video.videoWidth, video.videoHeight);
  } catch {
    return null;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

// Generates a compact <= 480px JPEG thumbnail in the browser so the grid avoids 4K bitmaps and <video> decoders.
export async function generateMediaThumbnail(file: File): Promise<Blob | null> {
  const mime = file.type.toLowerCase();
  const lowerName = file.name.toLowerCase();

  if (
    mime.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp)$/.test(lowerName)
  ) {
    return generateImageThumbnail(file);
  }

  if (
    mime.startsWith('video/') ||
    /\.(mp4|webm|m4v|mov)$/.test(lowerName)
  ) {
    return generateVideoThumbnail(file);
  }

  return null;
}
