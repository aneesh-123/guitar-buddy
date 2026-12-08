#!/usr/bin/env python3
"""Hear a recording: Basic Pitch notes + a beat grid, as JSON for tools/rhythm-from-audio.js.

  pip install --no-deps basic-pitch && pip install onnxruntime librosa resampy scipy pretty_midi mir_eval
  python3 tools/audio-notes.py song.mp3 > notes.json

Output: {file, duration, bpm, beats:[sec...], notes:[{t, end, midi, amp}]}
The recording stays on your machine; only the timing derived from it goes into the song.
"""
import contextlib, json, os, sys, warnings, logging

warnings.filterwarnings('ignore')
logging.disable(logging.WARNING)

import numpy as np
import librosa
from basic_pitch import ICASSP_2022_MODEL_PATH
from basic_pitch.inference import predict


def main(path):
    model = ICASSP_2022_MODEL_PATH
    onnx = os.path.join(os.path.dirname(str(model)), 'nmp.onnx')
    if os.path.exists(onnx):
        model = onnx
    with contextlib.redirect_stdout(sys.stderr):
        _, _, events = predict(path, model, onset_threshold=0.45, frame_threshold=0.3,
                               minimum_note_length=45, minimum_frequency=70, maximum_frequency=1400,
                               melodia_trick=True)
    notes = sorted(({'t': round(float(s), 4), 'end': round(float(e), 4), 'midi': int(p), 'amp': round(float(a), 3)}
                    for s, e, p, a, _ in events), key=lambda n: (n['t'], n['midi']))

    y, sr = librosa.load(path, sr=22050, mono=True)
    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, units='time', tightness=100)
    tempo = float(np.atleast_1d(tempo)[0])
    json.dump({'file': os.path.basename(path), 'duration': round(len(y) / sr, 3), 'bpm': round(tempo, 2),
               'beats': [round(float(b), 4) for b in beats], 'notes': notes}, sys.stdout)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('usage: audio-notes.py <recording.mp3|wav>')
    main(sys.argv[1])
