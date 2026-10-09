let ffmpeg = null;
let ffmpegLoadPromise = null;

async function ensureFfmpegLoaded() {
  if (ffmpeg && ffmpeg.loaded) {
    return ffmpeg;
  }
  if (ffmpegLoadPromise) {
    return ffmpegLoadPromise;
  }

  ffmpegLoadPromise = (async () => {
    if (!self.FFmpegWASM || !self.FFmpegWASM.FFmpeg) {
      throw new Error('FFmpegWASM library is not loaded');
    }
    const instance = new self.FFmpegWASM.FFmpeg();

    await instance.load({
      coreURL: chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.js'),
      wasmURL: chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.wasm'),
    });

    ffmpeg = instance;
    return instance;
  })().finally(() => {
    ffmpegLoadPromise = null;
  });

  return ffmpegLoadPromise;
}

function base64ToUint8Array(base64) {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes) {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function getBlobFromIndexedDb(key) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('MiniMaxMediaBridge', 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('blobs')) {
        db.createObjectStore('blobs');
      }
    };
    req.onsuccess = (e) => {
      const db = e.target.result;
      const tx = db.transaction('blobs', 'readwrite');
      const store = tx.objectStore('blobs');
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const blob = getReq.result;
        store.delete(key);
        resolve(blob);
      };
      getReq.onerror = () => reject(getReq.error);
    };
    req.onerror = () => reject(req.error);
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.target !== 'offscreen' && request.action !== 'extractAudioFromVideo') {
    return false;
  }

  if (request.action === 'extractAudioFromVideo') {
    (async () => {
      try {
        const ff = await ensureFfmpegLoaded();
        const durationSec = Math.max(10, Math.min(300, Number(request.durationSec) || 30));

        let inputBytes;
        if (request.dbKey) {
          const blob = await getBlobFromIndexedDb(request.dbKey);
          if (!blob) throw new Error('IndexedDB blob not found: ' + request.dbKey);
          const buf = await blob.arrayBuffer();
          inputBytes = new Uint8Array(buf);
        } else if (typeof request.videoBase64 === 'string') {
          inputBytes = base64ToUint8Array(request.videoBase64);
        } else if (request.videoArray) {
          inputBytes = new Uint8Array(request.videoArray);
        } else {
          throw new Error('Missing video data (dbKey, videoBase64 or videoArray)');
        }

        const inputFileName = 'input_video_' + Date.now();
        const outputFileName = 'output_' + Date.now() + '.mp3';

        await ff.writeFile(inputFileName, inputBytes);

        // Extract first N seconds of audio without video track, 24kHz mono 128kbps mp3
        const args = [
          '-y',
          '-i', inputFileName,
          '-t', String(durationSec),
          '-vn',
          '-ac', '1',
          '-ar', '24000',
          '-c:a', 'libmp3lame',
          '-b:a', '128k',
          outputFileName
        ];

        const exitCode = await ff.exec(args, 60000);

        await ff.deleteFile(inputFileName).catch(() => {});

        if (exitCode !== 0) {
          throw new Error(`FFmpeg failed with exit code ${exitCode}`);
        }

        const outData = await ff.readFile(outputFileName);
        await ff.deleteFile(outputFileName).catch(() => {});

        const outBytes = new Uint8Array(outData.buffer || outData);
        const outBase64 = uint8ArrayToBase64(outBytes);

        sendResponse({
          ok: true,
          audioBase64: outBase64,
          mimeType: 'audio/mpeg',
          fileName: 'trimmed_voice.mp3',
          size: outBytes.byteLength
        });
      } catch (err) {
        sendResponse({
          ok: false,
          reason: err?.message || String(err)
        });
      }
    })();
    return true; // async sendResponse
  }

  return false;
});
