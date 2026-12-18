import { separateStemsOffline } from './offline-stem-separator.mjs';

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || msg.type !== 'separate') return;

  try {
    const left = new Float32Array(msg.left);
    const right = msg.right ? new Float32Array(msg.right) : left;
    const stems = separateStemsOffline(left, right, msg.sampleRate || 48000);

    const transfers = [
      stems.drumsL.buffer,
      stems.drumsR.buffer,
      stems.bassL.buffer,
      stems.bassR.buffer,
      stems.vocalsL.buffer,
      stems.vocalsR.buffer,
      stems.otherL.buffer,
      stems.otherR.buffer,
    ];

    self.postMessage(
      {
        type: 'done',
        jobId: msg.jobId,
        stems,
      },
      transfers
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId: msg.jobId,
      error: err?.message || String(err),
    });
  }
};
