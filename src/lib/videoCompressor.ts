declare global {
  interface Window {
    FFmpegWASM: {
      FFmpeg: new () => FFmpegWasmInstance;
    };
  }
}

interface FFmpegWasmInstance {
  load: (config?: { coreURL?: string; wasmURL?: string }) => Promise<void>;
  writeFile: (name: string, data: Uint8Array) => Promise<void>;
  readFile: (name: string) => Promise<Uint8Array>;
  deleteFile: (name: string) => Promise<void>;
  exec: (args: string[]) => Promise<number>;
  on: (event: string, callback: (data: any) => void) => void;
  terminate: () => void;
}

export type VideoBitrateInfo = {
  bitrateKbps: number | null;
  duration: number | null;
  width: number | null;
  height: number | null;
};

// 目标码率按视频短边（min(width, height)，横竖屏统一）分三档
export const VIDEO_BITRATE_TIERS = [
  { minShortSide: 1080, bitrateKbps: 3000, label: '1080p' },
  { minShortSide: 720, bitrateKbps: 2000, label: '720p' },
  { minShortSide: 0, bitrateKbps: 1000, label: '480p 及以下' },
] as const;

// 根据分辨率推导目标码率（前后端保持一致，服务端 server.js 内有同样的一份）
export function getTargetVideoBitrate(width: number | null | undefined, height: number | null | undefined): {
  bitrateKbps: number;
  label: string;
} {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const shortSide = w > 0 && h > 0 ? Math.min(w, h) : 0;
  for (const tier of VIDEO_BITRATE_TIERS) {
    if (shortSide >= tier.minShortSide) {
      return { bitrateKbps: tier.bitrateKbps, label: tier.label };
    }
  }
  return { bitrateKbps: VIDEO_BITRATE_TIERS[VIDEO_BITRATE_TIERS.length - 1].bitrateKbps, label: VIDEO_BITRATE_TIERS[VIDEO_BITRATE_TIERS.length - 1].label };
}

const FFMPEG_BASE = '/ffmpeg';
const UMD_SCRIPT_URL = `${FFMPEG_BASE}/ffmpeg.umd.js`;
const CORE_JS_URL = `${FFMPEG_BASE}/ffmpeg-core.js`;
const CORE_WASM_URL = `${FFMPEG_BASE}/ffmpeg-core.wasm`;

let ffmpegWasmLoaded = false;
let ffmpegWasmLoading: Promise<boolean> | null = null;

export async function estimateVideoBitrate(file: File): Promise<VideoBitrateInfo> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.style.display = 'none';
    const url = URL.createObjectURL(file);
    let resolved = false;

    const done = (bitrateKbps: number | null, duration: number | null, width: number | null = null, height: number | null = null) => {
      if (resolved) return;
      resolved = true;
      video.removeAttribute('src');
      video.load();
      document.body.removeChild(video);
      URL.revokeObjectURL(url);
      resolve({ bitrateKbps, duration, width, height });
    };

    video.onloadedmetadata = () => {
      const duration = video.duration;
      const width = video.videoWidth || null;
      const height = video.videoHeight || null;
      if (duration && duration > 0 && isFinite(duration)) {
        const fileSizeBits = file.size * 8;
        const bitrateKbps = Math.round(fileSizeBits / duration / 1000);
        done(bitrateKbps, duration, width, height);
      } else {
        done(null, null, width, height);
      }
    };

    video.onerror = () => {
      done(null, null);
    };

    document.body.appendChild(video);
    video.src = url;
  });
}

async function loadFFmpegUMD(): Promise<boolean> {
  if (ffmpegWasmLoaded) return true;
  if (ffmpegWasmLoading) return ffmpegWasmLoading;

  ffmpegWasmLoading = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = UMD_SCRIPT_URL;
    script.onload = () => {
      ffmpegWasmLoaded = true;
      resolve(true);
    };
    script.onerror = () => {
      ffmpegWasmLoading = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });

  return ffmpegWasmLoading;
}

async function fetchAsBlobURL(url: string): Promise<string> {
  const response = await fetch(url);
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export async function compressVideoInBrowser(
  file: File,
  onProgress?: (stage: 'loading' | 'compressing', progress: number) => void,
  targetBitrateKbps: number = 3000
): Promise<{ success: true; file: File } | { success: false; message: string }> {
  const bitrate = Math.max(300, Math.min(20000, Math.round(Number(targetBitrateKbps) || 3000)));
  try {
    onProgress?.('loading', 0);
    const umdLoaded = await loadFFmpegUMD();
    if (!umdLoaded || !window.FFmpegWASM) {
      return { success: false, message: 'FFmpeg 组件加载失败，请检查网络连接' };
    }

    onProgress?.('loading', 30);

    const { FFmpeg } = window.FFmpegWASM;
    const ffmpeg = new FFmpeg();

    ffmpeg.on('log', ({ message }: { message: string }) => {
      console.log('FFmpeg:', message);
    });

    ffmpeg.on('progress', ({ progress }: { progress: number }) => {
      onProgress?.('compressing', progress * 100);
    });

    onProgress?.('loading', 50);
    await ffmpeg.load({
      coreURL: await fetchAsBlobURL(CORE_JS_URL),
      wasmURL: await fetchAsBlobURL(CORE_WASM_URL),
    });
    onProgress?.('loading', 100);
    onProgress?.('compressing', 0);

    const inputFileName = 'input' + getFileExtension(file.name);
    const outputFileName = 'output.mp4';

    await ffmpeg.writeFile(inputFileName, new Uint8Array(await file.arrayBuffer()));

    await ffmpeg.exec([
      '-i', inputFileName,
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-b:v', `${bitrate}k`,
      '-maxrate', `${bitrate}k`,
      '-bufsize', `${bitrate * 2}k`,
      '-movflags', '+faststart',
      '-y',
      outputFileName,
    ]);

    const data = await ffmpeg.readFile(outputFileName);
    const newFileName = file.name.replace(/\.[^.]+$/, '.mp4');
    const compressedFile = new File([data], newFileName, { type: 'video/mp4' });

    try {
      await ffmpeg.deleteFile(inputFileName);
      await ffmpeg.deleteFile(outputFileName);
      ffmpeg.terminate();
    } catch (e) { /* ignore */ }

    onProgress?.('compressing', 100);
    return { success: true, file: compressedFile };
  } catch (error) {
    console.error('浏览器压缩失败:', error);
    return { success: false, message: `压缩失败: ${(error as Error).message}` };
  }
}

function getFileExtension(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || 'mp4';
  return '.' + ext;
}