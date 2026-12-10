/**
 * Webcam studio capture:
 *   - Prevents double-click MediaStream leaks via an in-flight lock
 *   - Front / Rear camera switcher (`facingMode: 'user' | 'environment'`), mirroring ONLY front camera
 *   - Fixes initial focus bug (moves focus to Take photo after metadata loads)
 *   - Calls `video.play()` explicitly, handles `readyState >= 1`, `track.onended`, and backdrop cancel
 */
import { toast } from './toast.js';

let active = false;

function describeCameraError(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access was blocked. Allow camera permission for this page to take a photo.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The camera is already in use by another app.';
  }
  return 'Could not start the camera.';
}

async function openStream(facingMode) {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 960 } },
    audio: false,
  });
}

/**
 * Open the camera dialog and resolve with the captured canvas (or null if cancelled/failed).
 * @returns {Promise<HTMLCanvasElement | null>}
 */
export async function takeWebcamPhoto() {
  if (active) return null;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('Camera access needs a secure page (https or localhost).', { type: 'error' });
    return null;
  }

  active = true;
  const dialog = document.getElementById('webcam-dialog');
  const video = dialog.querySelector('video');
  const message = dialog.querySelector('.webcam-msg');
  const shoot = dialog.querySelector('.webcam-shoot');
  const cancel = dialog.querySelector('.webcam-cancel');
  const flip = dialog.querySelector('.webcam-flip');

  let facingMode = 'user';
  let stream = null;
  const stopStream = () => {
    if (stream) {
      stream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      stream = null;
    }
    video.onloadedmetadata = null;
    video.srcObject = null;
  };

  try {
    stream = await openStream(facingMode);
  } catch (err) {
    active = false;
    toast(describeCameraError(err), { type: 'error' });
    return null;
  }

  return new Promise((resolve) => {
    let result = null;
    let switching = false;

    const attachStream = (nextStream, mode) => {
      stopStream();
      stream = nextStream;
      facingMode = mode;
      video.classList.toggle('is-mirrored', mode === 'user');
      message.textContent = 'Starting camera…';
      shoot.disabled = true;

      const onReady = () => {
        message.textContent = '';
        shoot.disabled = false;
        video.play().catch(() => {});
        if (dialog.open) shoot.focus();
      };
      video.onloadedmetadata = onReady;
      video.srcObject = stream;
      if (video.readyState >= 1) onReady();

      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          if (dialog.open && !switching) {
            toast('The camera disconnected.', { type: 'error' });
            dialog.close();
          }
        };
      }
    };

    const onShoot = () => {
      if (!video.videoWidth || shoot.disabled) return;
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      const ctx = c.getContext('2d');
      if (facingMode === 'user') {
        ctx.translate(c.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, 0, 0);
      result = c;
      dialog.close();
    };

    const onFlip = async () => {
      if (switching) return;
      switching = true;
      const target = facingMode === 'user' ? 'environment' : 'user';
      if (flip) flip.disabled = true;
      try {
        // Stop current stream first (some mobile browsers disallow two concurrent cameras).
        stopStream();
        const next = await openStream(target);
        if (!dialog.open) {
          next.getTracks().forEach((t) => t.stop());
          return;
        }
        attachStream(next, target);
      } catch (err) {
        toast('Could not switch cameras on this device.');
        try {
          const fallback = await openStream(facingMode);
          if (dialog.open) attachStream(fallback, facingMode);
          else fallback.getTracks().forEach((t) => t.stop());
        } catch (e) {
          if (dialog.open) dialog.close();
        }
      } finally {
        switching = false;
        if (flip) flip.disabled = false;
      }
    };

    const onCancel = () => dialog.close();
    const onBackdrop = (e) => {
      if (e.target === dialog) dialog.close();
    };
    const onClose = () => {
      shoot.removeEventListener('click', onShoot);
      cancel.removeEventListener('click', onCancel);
      dialog.removeEventListener('click', onBackdrop);
      dialog.removeEventListener('close', onClose);
      if (flip) flip.removeEventListener('click', onFlip);
      stopStream();
      active = false;
      resolve(result);
    };

    shoot.addEventListener('click', onShoot);
    cancel.addEventListener('click', onCancel);
    dialog.addEventListener('click', onBackdrop);
    dialog.addEventListener('close', onClose);
    if (flip) flip.addEventListener('click', onFlip);

    attachStream(stream, facingMode);
    if (!dialog.open) dialog.showModal();
  });
}
