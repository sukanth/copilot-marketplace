// Captures the fictional Contoso Uploader example without a live product: a terminal transcript, a code diff and a
// screenshot of a desktop app. Run: node capture/capture.mjs  ->  capture/shots/*.png and meta.json
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSession } from '../engine/capture_lib.mjs';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const s = await openSession({ project: PROJECT });

// The transcript of a run, supplied here: the capture never runs commands. (Invented for this example.)
const RUN = [{
  cmd: 'cu upload ./launch-video.mp4 --to media/launch',
  out: [
    'Uploading launch-video.mp4 (4.0 GB) in 8 MB chunks',
    '  ████████████░░░░░░░░   61%   2.4 GB of 4.0 GB',
    '! Connection lost at chunk 312 of 512',
    '↻ Resuming from chunk 312 (2.4 GB already confirmed)',
    '  ████████████████████  100%   4.0 GB of 4.0 GB',
    '✓ Uploaded launch-video.mp4 in 7 min 12 s (resumed once, 0 bytes re-sent)',
  ],
}];
const TERM = { title: 'bash — cu 3.2' };
await s.terminal('cli', RUN, { ...TERM, marks: { drop: 'Connection lost', resume: 'Resuming from chunk', done: 'Uploaded launch-video.mp4' } });
await s.terminal('cli2', [...RUN, { cmd: 'cu upload --help | grep resume', out: '  --no-resume    Restart interrupted uploads from zero (the 3.1 behavior)' }],
  { ...TERM, marks: { noresume: '--no-resume' } });
await s.code('diff', { file: 'assets/resume.diff', title: 'src/upload.ts · resumable uploads', marks: { offset: [6, 7], retry: [11, 14] } });
// Boxes in the image's own pixels (settings.png is 3200 × 1800).
await s.image('settings', 'assets/settings.png', { boxes: { window: [300, 160, 2600, 1480], toggle: [940, 556, 1880, 140], keep: [940, 892, 1880, 140] } });
await s.close();
