import { desktopCapturer, screen } from 'electron';

export interface DisplayGeometry {
  logicalWidth: number;
  logicalHeight: number;
  scaleFactor: number;
  imageWidth: number;
  imageHeight: number;
}

export interface CapturedScreen {
  base64: string;
  mimeType: 'image/jpeg';
  geometry: DisplayGeometry;
}

const MAX_CAPTURE_WIDTH = 1280;
const JPEG_QUALITY = 82;

export function getDisplayGeometry(): DisplayGeometry {
  const primary = screen.getPrimaryDisplay();
  const logicalWidth = Math.max(1, Math.round(primary.bounds.width));
  const logicalHeight = Math.max(1, Math.round(primary.bounds.height));
  const scaleFactor = primary.scaleFactor || 1;

  const downscale = Math.min(1, MAX_CAPTURE_WIDTH / logicalWidth);
  const imageWidth = Math.max(64, Math.round(logicalWidth * downscale));
  const imageHeight = Math.max(64, Math.round(logicalHeight * downscale));

  return {
    logicalWidth,
    logicalHeight,
    scaleFactor,
    imageWidth,
    imageHeight,
  };
}

/**
 * Captures the primary display using Electron's native desktopCapturer
 * (DXGI/WGC on Windows, ScreenCaptureKit/CGWindow on macOS), preserving aspect
 * ratio and returning an in-memory JPEG base64 string.
 */
export async function capturePrimaryScreen(): Promise<CapturedScreen> {
  const geometry = getDisplayGeometry();
  const primaryId = String(screen.getPrimaryDisplay().id);

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: geometry.imageWidth,
      height: geometry.imageHeight,
    },
    fetchWindowIcons: false,
  });

  if (!sources || sources.length === 0) {
    throw new Error(
      'Screen capture returned no display sources. Verify OS Screen Recording permission.',
    );
  }

  const target =
    sources.find((s) => s.display_id === primaryId) || sources[0];

  if (target.thumbnail.isEmpty()) {
    throw new Error(
      'Captured screen thumbnail is empty. Verify OS Screen Recording permission.',
    );
  }

  const jpegBuffer = target.thumbnail.toJPEG(JPEG_QUALITY);
  return {
    base64: jpegBuffer.toString('base64'),
    mimeType: 'image/jpeg',
    geometry,
  };
}
